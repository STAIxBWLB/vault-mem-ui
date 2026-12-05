import { expect, test } from "bun:test";
import { createAconHost } from "../src/client/acon";
import { worker } from "../src/client/panel";
import { BOUNDED_FRAME_MS, BOUNDED_NODE_LIMIT, startBoundedLayout } from "../src/graph/layout/bounded";
import { startLayout } from "../src/graph/layout/client";
import { createLayoutEngine } from "../src/graph/layout/engine";
import { inferLayoutSettings, type FromWorker, type LayoutGraph, type ToWorker } from "../src/graph/layout/protocol";

const small: LayoutGraph = {
  nodeCount: 3,
  positions: new Float32Array([1, 2, 3, 4, -4, 7]),
  sources: new Uint32Array([0, 1]),
  targets: new Uint32Array([1, 2]),
  weights: new Float32Array([1, 0.8]),
  fixed: new Uint8Array([1, 0, 0]),
};

test("the console shim uses the panel's named entry and receives weighted worker positions", async () => {
  let receive!: (event: MessageEvent<ToWorker>) => void;
  let deliver!: (event: MessageEvent<FromWorker>) => void;
  let terminated = false;
  const shim = {
    addEventListener(type: string, listener: typeof deliver) { if (type === "message") deliver = listener; },
    postMessage(data: ToWorker) { receive({ data } as MessageEvent<ToWorker>); },
    terminate() { terminated = true; receive({ data: { type: "teardown" } } as MessageEvent<ToWorker>); },
  };
  const consoleHost = {
    worker() {
      expect(this).toBe(consoleHost);
      worker({
        addEventListener(_type, listener) { receive = listener; },
        postMessage(data) { deliver({ data } as MessageEvent<FromWorker>); },
        close() {},
      });
      return Promise.resolve(shim);
    },
  };
  const host = createAconHost(consoleHost as unknown as Parameters<typeof createAconHost>[0]);
  const { promise, resolve } = Promise.withResolvers<Float32Array>();
  const layout = await startLayout({
    hostWorker: host.worker,
    workerAllowed: false,
    moduleUrl: "https://node.example/p/vmem/panel.js",
    graph: small,
    maxIterations: 1,
    onPositions: resolve,
  });
  expect(layout.state).toBe("running");
  if (layout.state !== "running") return;
  try {
    const expected = createLayoutEngine(small, inferLayoutSettings(small.nodeCount));
    expected.step();
    expect(await promise).toEqual(expected.positions());
  } finally {
    layout.teardown();
  }
  expect(terminated).toBe(true);
});

test("a worker returned after the graph unmounts is terminated before initialization", async () => {
  const controller = new AbortController();
  const { promise, resolve } = Promise.withResolvers<Worker>();
  const pending = startLayout({ hostWorker: () => promise, moduleUrl: "", graph: small, signal: controller.signal, onPositions() {} });
  controller.abort();
  let terminated = false;
  resolve({ terminate() { terminated = true; } } as Worker);
  expect((await pending).state).toBe("cached-only");
  expect(terminated).toBe(true);
});

test("a console worker that never starts falls back after the start timeout, and a late one is terminated", async () => {
  const { promise, resolve } = Promise.withResolvers<Worker>();
  const result = await startLayout({ hostWorker: () => promise, moduleUrl: "", graph: small, hostStartTimeoutMs: 10, onPositions() {} });
  expect(result.state).toBe("cached-only");
  expect((result as { reason: string }).reason).toContain("console layout worker did not start within");
  let terminated = false;
  resolve({ terminate() { terminated = true; } } as Worker);
  await promise;
  await Promise.resolve();
  expect(terminated).toBe(true);
});

function fakeFrames(monotonic = false) {
  let scheduled: (() => void) | undefined;
  let now = 0;
  return {
    request(callback: () => void) { scheduled = callback; return 1; },
    cancel() { scheduled = undefined; },
    now: () => now++,
    step() {
      const callback = scheduled;
      scheduled = undefined;
      const start = monotonic ? now : (now = 0);
      callback?.();
      return now - start;
    },
    get pending() { return Boolean(scheduled); },
  };
}

test("bounded ForceAtlas2 matches the weighted layout, preserves pins, and cancels pending frames", () => {
  const frames = fakeFrames();
  const expected = createLayoutEngine(small, inferLayoutSettings(small.nodeCount));
  let batches = 0;
  const layout = startBoundedLayout(small, { onPositions(positions, iterations) {
    batches++;
    expected.step(iterations - expected.iterations);
    expect([...positions.slice(0, 2)]).toEqual([1, 2]);
    positions.forEach((value, index) => expect(value).toBeCloseTo(expected.positions()[index]!, 4));
  } }, frames);
  if (layout.state !== "running") throw new Error(layout.reason);
  // The compute frame only computes; publication takes the next frame and does no compute work there.
  frames.step();
  expect(batches).toBe(0);
  expect(frames.step()).toBeLessThan(BOUNDED_FRAME_MS);
  expect(batches).toBe(1);
  layout.pause();
  expect(frames.pending).toBe(false);
  layout.resume();
  expect(frames.pending).toBe(true);
  layout.teardown();
  expect(frames.pending).toBe(false);
});

test("bounded publication waits for the canvas batch interval while computing continues", () => {
  const frames = fakeFrames();
  let batches = 0;
  const layout = startBoundedLayout(small, { onPositions() { batches++; } }, frames, 1_000);
  if (layout.state !== "running") throw new Error(layout.reason);
  frames.step();
  expect(batches).toBe(0);
  frames.step();
  expect(batches).toBe(1);
  // The fake clock restarts every frame, so the interval never elapses again; only the final batch may publish.
  for (let i = 0; i < 20 && frames.pending; i++) frames.step();
  expect(batches).toBeLessThanOrEqual(2);
  layout.teardown();
});

test("the frame after a publication is left to the canvas repaint", () => {
  const frames = fakeFrames();
  const count = BOUNDED_NODE_LIMIT;
  const graph = { ...small, nodeCount: count, positions: new Float32Array(count * 2).map((_, i) => i % 97), fixed: undefined, weights: undefined };
  let batches = 0;
  const layout = startBoundedLayout(graph, { onPositions() { batches++; } }, frames);
  if (layout.state !== "running") throw new Error(layout.reason);
  let guard = 0;
  while (batches === 0 && guard++ < 10_000) frames.step();
  expect(batches).toBe(1);
  expect(frames.step()).toBeLessThanOrEqual(2);
  expect(frames.step()).toBe(BOUNDED_FRAME_MS);
  layout.teardown();
});

test("a pause during the final publication window takes effect", () => {
  const frames = fakeFrames(true);
  const states: string[] = [];
  let batches = 0;
  const layout = startBoundedLayout(small, { onPositions() { batches++; }, onState(s) { states.push(s); } }, frames, 1e9);
  if (layout.state !== "running") throw new Error(layout.reason);
  for (let i = 0; i < 50_000 && frames.pending; i++) frames.step();
  expect(batches).toBe(1);
  layout.pause();
  expect(states).toEqual(["paused"]);
  expect(frames.pending).toBe(false);
  layout.teardown();
});

test("the final batch also waits for the publication interval before done", () => {
  const settle = (intervalMs: number) => {
    const frames = fakeFrames(true);
    let batches = 0;
    let done = false;
    const layout = startBoundedLayout(small, { onPositions() { batches++; }, onState(s) { if (s === "done") done = true; } }, frames, intervalMs);
    if (layout.state !== "running") throw new Error(layout.reason);
    for (let i = 0; i < 50_000 && frames.pending; i++) frames.step();
    layout.teardown();
    return { batches, done };
  };
  // With a short interval the layout settles and reports done after its final batch.
  expect(settle(10).done).toBe(true);
  // With an interval longer than the run, the final batch waits like any other: one batch, and done not yet reported.
  expect(settle(1e9)).toEqual({ batches: 1, done: false });
});


test("bounded fallback yields before a full dense iteration and rejects more than 2,500 nodes", () => {
  const frames = fakeFrames();
  const count = BOUNDED_NODE_LIMIT;
  const graph = { ...small, nodeCount: count, positions: new Float32Array(count * 2) };
  let batches = 0;
  const layout = startBoundedLayout(graph, { onPositions() { batches++; } }, frames);
  if (layout.state !== "running") throw new Error(layout.reason);
  expect(frames.step()).toBe(BOUNDED_FRAME_MS);
  expect(batches).toBe(0);
  expect(frames.pending).toBe(true);
  layout.teardown();
  const tooLarge = startBoundedLayout({ ...graph, nodeCount: count + 1 }, { onPositions() {} }, frames);
  expect(tooLarge).toEqual({ state: "cached-only", reason: "Filter the graph to 2,500 visible notes or fewer to enable live layout." });
  expect(frames.pending).toBe(false);
});
