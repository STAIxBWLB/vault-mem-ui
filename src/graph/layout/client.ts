import {
  LAYOUT_WORKER_NAME,
  batchIntervalMs,
  inferLayoutSettings,
  type ForceAtlas2Settings,
  type FromWorker,
  type LayoutGraph,
  type ToWorker,
} from "./protocol";

export const WORKER_START_TIMEOUT_MS = 5_000;
/** Backstop for the console shim, which rejects on its own after its 10-second ready deadline. */
export const HOST_WORKER_START_TIMEOUT_MS = 15_000;

export interface LayoutCallbacks {
  onPositions(positions: Float32Array, iterations: number): void;
  onState?(state: "running" | "paused" | "stopped" | "done"): void;
  onError?(message: string): void;
}

export interface LayoutHandle {
  readonly state: "running";
  pause(): void;
  resume(): void;
  /** Pins or releases nodes in the live layout (see ToWorker "fix"). */
  fix(nodes: { index: number; fixed: boolean; position?: [number, number] }[]): void;
  /** Stops iterating; the worker sends the final positions and stays alive until teardown. */
  stop(): void;
  /** Ends the worker. Safe to call more than once. */
  teardown(): void;
}

export interface CachedOnly {
  readonly state: "cached-only";
  /** Cause and next step, ready to show. */
  readonly reason: string;
}

export interface StartLayoutOptions extends LayoutCallbacks {
  /** The panel module's own URL: `new URL(import.meta.url)`. */
  moduleUrl: URL | string;
  graph: LayoutGraph;
  settings?: ForceAtlas2Settings;
  batchMs?: number;
  /** Overrides MAX_LAYOUT_ITERATIONS (the safety cap). */
  maxIterations?: number;
  /** Override CONVERGED_MOVEMENT / CONVERGED_STREAK (the default end condition). */
  convergedMovement?: number;
  convergedStreak?: number;
  /** False to disable direct worker construction when no host worker factory is supplied. */
  workerAllowed?: boolean;
  /** Worker constructor; defaults to the global Worker. */
  createWorker?: (url: URL | string, options: WorkerOptions) => Worker;
  /** Starts the same panel module through a host-provided worker shim. */
  hostWorker?: () => Promise<Worker>;
  signal?: AbortSignal;
  startTimeoutMs?: number;
  /** How long to wait for `hostWorker()` itself; defaults to HOST_WORKER_START_TIMEOUT_MS. */
  hostStartTimeoutMs?: number;
}

const cachedOnly = (cause: string): CachedOnly => ({
  state: "cached-only",
  reason: `live layout is unavailable: ${cause}; showing cached positions only. Open the graph from the standalone vmem-ui or a single acon host to lay it out.`,
});

export async function startLayout(options: StartLayoutOptions): Promise<LayoutHandle | CachedOnly> {
  if (!options.hostWorker && options.workerAllowed === false) return Promise.resolve(cachedOnly("this host does not allow layout workers"));
  const create = options.createWorker ?? (typeof Worker === "undefined" ? undefined : (url: URL | string, o: WorkerOptions) => new Worker(url, o));
  if (!options.hostWorker && !create) return Promise.resolve(cachedOnly("this browser has no Worker support"));

  const startTimeoutMs = options.startTimeoutMs ?? WORKER_START_TIMEOUT_MS;
  let worker: Worker;
  try {
    if (options.hostWorker) {
      // The shim's promise may never settle; a backstop past the console's own deadline covers it, and a late worker is
      // terminated on arrival. The protocol handshake below keeps its own start timeout.
      const pending = options.hostWorker();
      const hostTimeoutMs = options.hostStartTimeoutMs ?? HOST_WORKER_START_TIMEOUT_MS;
      let timer: ReturnType<typeof setTimeout> | undefined;
      const started = await Promise.race([pending, new Promise<null>((done) => { timer = setTimeout(() => done(null), hostTimeoutMs); })])
        .finally(() => clearTimeout(timer));
      if (!started) {
        void pending.then((late) => late.terminate(), () => {});
        return cachedOnly(`the console layout worker did not start within ${hostTimeoutMs / 1000} s`);
      }
      worker = started;
    } else {
      worker = create!(options.moduleUrl, { type: "module", name: LAYOUT_WORKER_NAME });
    }
  } catch (error) {
    const name = error instanceof Error ? error.name : "";
    return Promise.resolve(cachedOnly(name === "SecurityError" ? "the page's security policy refused the layout worker" : `the layout worker could not start (${error instanceof Error ? error.message : String(error)})`));
  }

  if (options.signal?.aborted) {
    worker.terminate();
    return cachedOnly("the graph changed");
  }

  return new Promise((resolve) => {
    let ready = false;
    let ended = false;
    const send = (message: ToWorker, transfer: Transferable[] = []) => { if (!ended) worker.postMessage(message, transfer); };
    const end = () => {
      if (ended) return;
      ended = true;
      clearTimeout(timer);
      options.signal?.removeEventListener("abort", abort);
      worker.terminate();
    };
    const abort = () => {
      end();
      resolve(cachedOnly("the graph changed"));
    };
    const timer = setTimeout(() => {
      if (ready) return;
      end();
      resolve(cachedOnly(`the layout worker did not start within ${startTimeoutMs / 1000} s`));
    }, startTimeoutMs);

    options.signal?.addEventListener("abort", abort, { once: true });

    const handle: LayoutHandle = {
      state: "running",
      pause: () => send({ type: "pause" }),
      resume: () => send({ type: "resume" }),
      fix: (nodes) => send({ type: "fix", nodes }),
      stop: () => send({ type: "stop" }),
      teardown: end,
    };

    worker.addEventListener("message", (event: MessageEvent<FromWorker>) => {
      if (ended) return;
      const message = event.data;
      switch (message.type) {
        case "ready":
          ready = true;
          clearTimeout(timer);
          resolve(handle);
          break;
        case "positions":
          options.onPositions(message.positions, message.iterations);
          break;
        case "state":
          options.onState?.(message.state);
          break;
        case "error":
          if (!ready) { clearTimeout(timer); end(); resolve(cachedOnly(message.message)); } else options.onError?.(message.message);
          break;
      }
    });
    // A script refused by CSP or a failed module load arrives as an error event, not a throw.
    worker.addEventListener("error", (event: Event) => {
      event.preventDefault?.();
      const detail = (event as ErrorEvent).message || "the module could not be loaded";
      if (!ready) { clearTimeout(timer); end(); resolve(cachedOnly(`the layout worker failed to load (${detail})`)); return; }
      end();
      options.onError?.(`graph layout stopped: ${detail}; reload the graph to restart the layout, or keep the cached positions`);
    });

    const graph = options.graph;
    const init: ToWorker = {
      type: "init",
      graph,
      settings: options.settings ?? inferLayoutSettings(graph.nodeCount),
      batchMs: options.batchMs ?? batchIntervalMs(graph.sources.length),
      ...(options.maxIterations !== undefined ? { maxIterations: options.maxIterations } : {}),
      ...(options.convergedMovement !== undefined ? { convergedMovement: options.convergedMovement } : {}),
      ...(options.convergedStreak !== undefined ? { convergedStreak: options.convergedStreak } : {}),
    };
    // Copy, not transfer: the caller keeps its arrays (they may be the cached layout on screen).
    try {
      send(init);
    } catch {
      end();
      resolve(cachedOnly("the layout worker refused its graph"));
    }
  });
}
