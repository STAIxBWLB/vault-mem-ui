/**
 * Graph panel: Sigma canvas, layout worker, toolbar and keyboard. Adapted from STAIxBWLB/maru@b33341df
 * src/components/graph/GraphView.tsx (toolbar, local view, path, pins, layout status), reduced to what the
 * vmem provider can supply. The client store assembles provider pages into `reply.graph` before rendering.
 */

import { useCallback, useEffect, useId, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { Empty, Notice } from "../../client/components.tsx";
import { GraphExportButton } from "../../client/graph-export.tsx";
import type { GraphClientCallbacks, GraphHostHooks, GraphNoteTarget } from "../client-types.ts";
import type { GraphPositions } from "../export.ts";
import type { SnapshotReply } from "../../client/host.ts";
import { vaultParam, type ViewProps } from "../../client/views/common.ts";
import { linkAction } from "../../client/write.ts";
import { BOUNDED_FILTER_HINT, BOUNDED_NODE_LIMIT, startBoundedLayout } from "../layout/bounded";
import { startLayout, type LayoutCallbacks, type LayoutHandle } from "../layout/client";
import { batchIntervalMs } from "../layout/protocol";
import { withSemanticSprings } from "../layout/semantic";
import { buildGraphModel, type GraphModel } from "../model";
import type { GraphInput } from "../types";
import { hashPosition, loadCanvasDeps, mountGraphCanvas, type CanvasDeps, type GraphCanvasHandle } from "./canvas";
import type { CacheStorage } from "./cache";
import { LOD_EDGE_THRESHOLD } from "./lod";
import { GraphChainsPanel, GraphFilterPanel, GraphInspector, GraphInsightsPanel, GraphLegend, type LinkProposal, type SimilarNotes } from "./SidePanels";
import { createGraphViewStore, type GraphViewStore, type LayoutStatus } from "./state";
import { OPEN_PROFILE } from "./state";
import { assembleSemanticPages, type SemanticEdge } from "./graph-snapshot";

/** A GraphInput when `value` has the shape; anything else is null (the panel then explains why there is no graph).
 *  Edges to absent nodes are kept: buildGraphModel turns their endpoints into unresolved ghost nodes. */
export function readGraphInput(value: unknown): GraphInput | null {
  if (!value || typeof value !== "object") return null;
  const v = value as Partial<GraphInput>;
  if (!Array.isArray(v.nodes) || !Array.isArray(v.edges)) return null;
  const nodes = v.nodes.filter((n) => n && typeof n.id === "string" && typeof n.label === "string");
  const edges = v.edges.filter((e) => e && typeof e.source === "string" && typeof e.target === "string" && typeof e.relation === "string");
  return { nodes: nodes.map((n) => ({ ...n, relPath: typeof n.relPath === "string" ? n.relPath : null })), edges: edges.map((e) => ({ ...e, fromFrontmatter: e.fromFrontmatter === true, inferred: e.inferred === true })), ...(v.communities ? { communities: v.communities } : {}) };
}

export interface GraphEnv {
  /** The panel module URL the layout worker starts from. */
  moduleUrl?: URL | string;
  workerAllowed?: boolean;
  storage?: CacheStorage;
  canvasDeps?: () => Promise<CanvasDeps>;
  createWorker?: (url: URL | string, options: WorkerOptions) => Worker;
}

let env: GraphEnv = {};
/** Set once by the panel entry (`new URL(import.meta.url)`); tests set fakes. */
export function configureGraph(next: GraphEnv): void {
  env = next;
}

function browserStorage(): CacheStorage | undefined {
  try {
    return typeof localStorage === "undefined" ? undefined : localStorage;
  } catch {
    return undefined;
  }
}

function columnScrolls(column: HTMLElement): boolean {
  return getComputedStyle(column).overflowY === "auto";
}

/** A selection made on the canvas (click, also of the note already selected, or arrow key) scrolls the side-by-side
 *  details column back to the inspector at its top. The host page never scrolls. */
function revealInspector(column: HTMLElement | null): void {
  if (column && column.scrollTop !== 0 && columnScrolls(column)) column.scrollTop = 0;
}

export function layoutLabel(status: LayoutStatus): string {
  switch (status.kind) {
    case "idle": return "Layout not started";
    case "running": return `Laying out (${status.iterations} iterations)`;
    case "paused": return `Layout paused at ${status.iterations} iterations`;
    case "settled": return `Layout settled after ${status.iterations} iterations`;
    case "cached-only": return status.reason;
    // Worker and client messages already name the cause and the next step.
    case "error": return status.message;
  }
}

/** Exact serialized content of a graph input: equal for a resent identical graph, different for any change. */
export function graphContent(input: GraphInput): string {
  return JSON.stringify(input);
}

/** The actions the provider declared for this panel, as its manifest's `capabilities.actions` reached the reply. */
export function declaredActions(reply: SnapshotReply): string[] {
  const capabilities = reply.capabilities;
  if (!capabilities || typeof capabilities !== "object") return [];
  const actions = (capabilities as { actions?: unknown }).actions;
  return Array.isArray(actions) ? actions.filter((action): action is string => typeof action === "string") : [];
}

/** Host hook bookkeeping that must outlive a rebuilt canvas, and for the graph client a remounted panel too. */
export interface HostSession { focusKey: string | number | undefined; selection: string | null }

interface GraphIntegration {
  callbacks?: GraphClientCallbacks & GraphHostHooks;
  hostSession?: { current: HostSession };
  layoutWorkerUrl?: string | URL;
}

export function GraphPanel({ reply, params, navigate, theme, beginWrite, graphSnapshot, hostWorker, allowBoundedLayout, callbacks, layoutWorkerUrl, hostSession: sharedSession }: ViewProps & GraphIntegration) {
  // Every poll or push hands over a new reply object; only a changed graph may rebuild the view (and its worker).
  // Content is compared exactly (no hash, so no collisions); the generation counter is the React key.
  const parsed = useMemo(() => readGraphInput(reply.graph), [reply.graph]);
  // Derived state (React's "store information from previous renders" pattern): a changed content bumps the
  // generation during render; no ref is written while rendering.
  const [seen, setSeen] = useState<{ content: string | null; generation: number }>({ content: null, generation: 0 });
  // The vault is part of the identity: identical content from another vault still starts a fresh view and selection.
  const shownVault = (reply.graphStats as { vault?: string } | undefined)?.vault;
  const content = parsed ? `${shownVault ?? ""}\n${graphContent(parsed)}` : null;
  if (content !== seen.content) setSeen({ content, generation: seen.generation + 1 });
  const generation = content !== seen.content ? seen.generation + 1 : seen.generation;
  const model = useMemo(() => (parsed ? buildGraphModel(parsed) : null), [generation]); // keyed on content, not identity
  // Host hook bookkeeping lives above the generation-keyed canvas: a rebuilt canvas neither replays a consumed focus
  // request nor forgets a selection the host was told about.
  const ownSession = useRef<HostSession>({ focusKey: undefined, selection: null });
  const hostSession = sharedSession ?? ownSession;
  const showsCanvas = typeof reply.error !== "string" && Boolean(model?.nodes.length);
  useEffect(() => {
    if (showsCanvas || hostSession.current.selection === null) return;
    hostSession.current.selection = null;
    callbacks?.onSelectionChange?.(null);
  });
  if (typeof reply.error === "string") return <><Notice tone="err">{reply.error}</Notice>{/restart from the first page/i.test(reply.error) && <button type="button" className="vmem-button" onClick={() => navigate("graph", vaultParam(params))}>First page</button>}</>;
  if (!model) {
    const reason = typeof reply.unavailable === "string" ? reply.unavailable : "this vmem provider does not send a graph snapshot yet (vault-mem #266); update @staix/vault-mem, then reload this panel";
    return <Empty title="Graph not available" hint={reason.charAt(0).toUpperCase() + reason.slice(1) + "."} />;
  }
  if (model.nodes.length === 0) return <Empty title="No notes to graph" hint="Add notes or links to the vault, then reload this panel." />;
  const stats = reply.graphStats as { revision?: string; vault?: string; placeholdersOmitted?: number } | undefined;
  return <>{Number(stats?.placeholdersOmitted) > 0 && <Notice tone="warn">Some unresolved links were omitted by the provider because the graph reached its size limit.</Notice>}<GraphCanvasView key={generation} hostSession={hostSession} hostWorker={hostWorker} allowBoundedLayout={allowBoundedLayout} callbacks={callbacks} layoutWorkerUrl={layoutWorkerUrl} model={model} params={params} navigate={navigate} beginWrite={beginWrite} graphSnapshot={graphSnapshot} enrichment={reply.enrichment !== undefined} vault={stats?.vault} revision={stats?.revision} canLink={declaredActions(reply).includes("link")} themeKey={theme ? theme.mode + ("forced" in theme && theme.forced ? ":forced" : "") + JSON.stringify(theme.tokens ?? {}) : ""} /></>;
}

function GraphCanvasView({ model, params, navigate, beginWrite, graphSnapshot, enrichment, vault, revision, canLink, themeKey, callbacks, layoutWorkerUrl, hostWorker, allowBoundedLayout, hostSession }: GraphIntegration & Pick<ViewProps, "hostWorker" | "allowBoundedLayout"> & { hostSession: { current: HostSession }; model: GraphModel; params: Record<string, string>; navigate: ViewProps["navigate"]; beginWrite: ViewProps["beginWrite"]; graphSnapshot: ViewProps["graphSnapshot"]; enrichment: boolean; vault?: string; revision?: string; canLink: boolean; themeKey: string }) {
  const layoutSave = useRef(callbacks?.onLayoutSave);
  useEffect(() => { layoutSave.current = callbacks?.onLayoutSave; }, [callbacks?.onLayoutSave]);
  const hostLayout = callbacks?.initialLayout !== undefined || callbacks?.onLayoutSave !== undefined;
  const store = useMemo<GraphViewStore>(() => createGraphViewStore(model, hostLayout ? {
    initialLayout: callbacks?.initialLayout,
    onLayoutSave: (layout) => layoutSave.current?.(layout),
  } : { storage: env.storage ?? browserStorage() }), [model, hostLayout]);
  const moduleUrl = layoutWorkerUrl ?? env.moduleUrl;
  const hasSupersedes = useMemo(() => model.edges.some((edge) => edge.relation === "supersedes" || edge.relation === "superseded_by"), [model]);
  const subscribe = useCallback((listener: () => void) => store.subscribe(listener), [store]);
  const state = useSyncExternalStore(subscribe, store.getState, store.getState);
  const selectedTextId = useId();
  const hostRef = useRef<HTMLDivElement | null>(null);
  const sidebarRef = useRef<HTMLElement | null>(null);
  const canvasRef = useRef<GraphCanvasHandle | null>(null);
  const layoutRef = useRef<{ handle: LayoutHandle; model: GraphModel } | null>(null);
  const pausedByPerson = useRef(false);
  const [canvasError, setCanvasError] = useState<string | null>(null);
  const [canvasReady, setCanvasReady] = useState(false);
  const [layoutMode, setLayoutMode] = useState<"worker" | "cached" | "bounded">();
  const [workerRefused, setWorkerRefused] = useState(false);
  const boundedModel = allowBoundedLayout && workerRefused ? state.derived.visibleModel : undefined;
  const [semanticOn, setSemanticOn] = useState(false);
  const [semanticEdges, setSemanticEdges] = useState<SemanticEdge[] | null>(null);
  const [semanticError, setSemanticError] = useState<string | null>(null);
  const [semanticLoading, setSemanticLoading] = useState(false);
  const [similar, setSimilar] = useState<{ path?: string; loading: boolean; hits: { path: string; title: string; score: number }[]; error?: string }>({ loading: false, hits: [] });
  const selected = state.selectedId ? state.derived.visibleModel.nodes.find((n) => n.id === state.selectedId) ?? null : null;

  useEffect(() => { setSemanticError(null); }, [revision, model]);

  useEffect(() => {
    let active = true;
    setSemanticLoading(false);
    if (!semanticOn || !enrichment) {
      setSemanticEdges(null);
      if (!enrichment) setSemanticOn(false);
    }
    if (semanticOn && enrichment && vault && revision && graphSnapshot) {
      setSemanticError(null); setSemanticLoading(true);
      void assembleSemanticPages((input) => graphSnapshot(input), vault, revision, model.nodes.length, () => active)
        .then((result) => { if (!active) return; setSemanticLoading(false); if ("error" in result) { setSemanticOn(false); setSemanticError(result.error); } else setSemanticEdges(result.edges); })
        .catch((error: unknown) => { if (active) { setSemanticLoading(false); setSemanticOn(false); setSemanticError(error instanceof Error ? error.message : String(error)); } });
    }
    return () => { active = false; };
  }, [semanticOn, enrichment, vault, revision, graphSnapshot, model]);

  useEffect(() => {
    let active = true;
    if (!enrichment || !vault || !graphSnapshot || !selected?.relPath) { setSimilar({ loading: false, hits: [] }); return () => { active = false; }; }
    const path = selected.relPath;
    setSimilar({ path, loading: true, hits: [] });
    void graphSnapshot({ vault, similar: path, limit: 10 }).then((reply) => {
      if (!active) return;
      if (typeof reply.error === "string") { setSimilar({ path, loading: false, hits: [], error: reply.error }); return; }
      const hits = Array.isArray(reply.similar) ? reply.similar.filter((item): item is { path: string; title: string; score: number } => Boolean(item && typeof item === "object" && typeof item.path === "string" && typeof item.title === "string" && typeof item.score === "number" && Number.isFinite(item.score))) : [];
      setSimilar({ path, loading: false, hits });
    }).catch((error: unknown) => { if (active) setSimilar({ path, loading: false, hits: [], error: error instanceof Error ? error.message : String(error) }); });
    return () => { active = false; };
  }, [enrichment, vault, graphSnapshot, selected?.relPath]);

  const pendingCenter = useRef<{ id: string; armed: boolean } | null>(null);
  /** A host focus's selection: it shows the inspector, so the column must not scroll back to a focused control. */
  const hostSelected = useRef<string | null>(null);
  useEffect(() => {
    setCanvasReady(false);
    setCanvasError(null);
    let cancelled = false;
    const host = hostRef.current;
    if (!host) return;
    (env.canvasDeps ?? loadCanvasDeps)().then((deps) => {
      if (cancelled) return;
      canvasRef.current = mountGraphCanvas(host, model, store.getState(), store.cachedPositions(), {
        onHover: (id) => store.hover(id),
        onClick: (id) => { store.select(id); if (id) revealInspector(sidebarRef.current); },
        onCamera: (ratio) => store.setCamera(ratio),
      }, deps);
      // A host focus that arrived while no canvas existed centres now, unless the selection has moved on since.
      const pending = pendingCenter.current;
      pendingCenter.current = null;
      if (pending && store.getState().selectedId === pending.id) canvasRef.current.focusNode(pending.id);
      setCanvasReady(true);
    }).catch((error: unknown) => {
      if (cancelled) return;
      const detail = error instanceof Error ? error.message : String(error);
      setCanvasError(`the graph canvas could not start (${detail}); this browser may lack WebGL. Try another browser or enable hardware acceleration.`);
    });
    return () => { cancelled = true; canvasRef.current?.destroy(); canvasRef.current = null; };
  }, [model, store]);

  useEffect(() => {
    if (!canvasReady || !canvasRef.current) return;
    if (boundedModel && (!boundedModel.nodes.length || boundedModel.nodes.length > BOUNDED_NODE_LIMIT)) {
      setLayoutMode("cached");
      store.setLayout({ kind: "cached-only", reason: boundedModel.nodes.length ? BOUNDED_FILTER_HINT : "No visible notes to lay out." });
      return;
    }
    const controller = new AbortController();
    let lastSave = 0;
    let latest: Float32Array | null = null;
    let activeHandle: LayoutHandle | null = null;
    const layoutModel = boundedModel ?? model;
    const fullIndex = boundedModel ? new Map(model.nodes.map(({ id }, index) => [id, index])) : undefined;
    const projection = fullIndex ? layoutModel.nodes.map(({ id }) => fullIndex.get(id)!) : undefined;
    const visibleIndex = projection ? new Map(projection.map((index, visible) => [index, visible])) : undefined;
    const livePosition = (id: string, index: number) => canvasRef.current?.positionOf(id) ?? hashPosition(id, index);
    const springs = visibleIndex && semanticEdges ? semanticEdges.flatMap(({ source, target, score }) => {
      const from = visibleIndex.get(source);
      const to = visibleIndex.get(target);
      return from === undefined || to === undefined ? [] : [{ source: from, target: to, score }];
    }) : semanticEdges ?? [];
    const initial = withSemanticSprings(store.layoutGraph(livePosition, layoutModel), springs);
    // A restart begins at the displayed coordinates, even when a plain cache exists.
    layoutModel.nodes.forEach(({ id }, index) => initial.positions.set(livePosition(id, index), index * 2));

    // Only a layout of every note and link enters the plain cache; a filtered one lacks notes or springs.
    const saveable = !semanticEdges && layoutModel.nodes.length === model.nodes.length && layoutModel.edges.length === model.edges.length;
    // A savable bounded layout is expanded to model order for the cache; any other subset is applied node by node, so
    // publishing a filtered batch costs what the visible cap allows rather than the whole graph.
    const expanded = projection && saveable ? new Float32Array(model.nodes.length * 2) : undefined;
    if (expanded) model.nodes.forEach(({ id }, index) => expanded.set(livePosition(id, index), index * 2));
    const subsetIds = projection && !saveable ? layoutModel.nodes.map(({ id }) => id) : undefined;
    const save = () => {
      if (latest && saveable) {
        store.savePositions(latest);
        latest = null;
        lastSave = Date.now();
      }
    };
    const callbacks: LayoutCallbacks = {
      onPositions(positions, iterations) {
        if (controller.signal.aborted) return;
        if (expanded && projection) {
          projection.forEach((index, visible) => {
            expanded[index * 2] = positions[visible * 2]!;
            expanded[index * 2 + 1] = positions[visible * 2 + 1]!;
          });
        }
        if (subsetIds) {
          canvasRef.current?.applyPositions(positions, subsetIds);
        } else {
          latest = expanded ?? positions;
          canvasRef.current?.applyPositions(latest);
        }
        if (!boundedModel && Date.now() - lastSave > 2_000) save();
        if (store.getState().layout.kind !== "paused") store.setLayout({ kind: "running", iterations });
      },
      onState(s) {
        if (controller.signal.aborted) return;
        const current = store.getState().layout;
        const iterations = "iterations" in current ? current.iterations : 0;
        if (s === "running") store.setLayout({ kind: "running", iterations });
        if (s === "paused") store.setLayout({ kind: "paused", iterations });
        if (s === "done" || s === "stopped") { save(); store.setLayout({ kind: "settled", iterations }); }
      },
      onError: (message) => { if (!controller.signal.aborted) store.setLayout({ kind: "error", message }); },
    };
    // Publication follows the worker's cadence for the full layout input (structural links plus semantic springs),
    // since each batch repaints the whole canvas.
    // A restart from a filter change keeps a layout the person paused paused, even across a filter that made it
    // unavailable for a while.
    const keepPaused = Boolean(boundedModel) && pausedByPerson.current;
    const start = boundedModel ? startBoundedLayout(initial, callbacks, undefined, batchIntervalMs(model.edges.length + (semanticEdges?.length ?? 0))) : startLayout({
      ...callbacks,
      moduleUrl: moduleUrl ?? "",
      workerAllowed: moduleUrl ? env.workerAllowed : false,
      createWorker: env.createWorker,
      hostWorker,
      signal: controller.signal,
      graph: initial,
    });
    void Promise.resolve(start).then((handle) => {
      if (controller.signal.aborted) { if (handle.state === "running") handle.teardown(); return; }
      if (handle.state === "cached-only") {
        setLayoutMode("cached");
        setWorkerRefused(true);
        if (!allowBoundedLayout) setSemanticOn(false);
        store.setLayout({ kind: "cached-only", reason: handle.reason });
        return;
      }
      activeHandle = handle;
      layoutRef.current = { handle, model: layoutModel };
      setLayoutMode(boundedModel ? "bounded" : "worker");
      const drift = layoutModel.nodes.flatMap((node, index) => {
        const pinned = store.getState().pinned.has(node.id);
        if (pinned === (initial.fixed?.[index] === 1)) return [];
        const live = canvasRef.current?.positionOf(node.id);
        return [{ index, fixed: pinned, ...(live ? { position: live } : {}) }];
      });
      if (drift.length) handle.fix(drift);
      store.setLayout({ kind: "running", iterations: 0 });
      if (keepPaused) handle.pause();
    }).catch((error: unknown) => {
      if (controller.signal.aborted) return;
      const detail = error instanceof Error ? error.message : String(error);
      store.setLayout({ kind: "error", message: `the graph layout could not start (${detail}); the canvas keeps the cached positions. Reload the panel to try again.` });
    });
    return () => {
      controller.abort();
      activeHandle?.teardown();
      layoutRef.current = null;
      save();
    };
  }, [model, store, canvasReady, semanticEdges, moduleUrl, hostWorker, allowBoundedLayout, boundedModel]);

  useEffect(() => { canvasRef.current?.update(state); }, [state]);
  // Every render: a host may edit its Map in place, and the canvas compares against the badges it actually shows.
  useEffect(() => { if (canvasReady) canvasRef.current?.setMarks(callbacks?.marks); });

  // Host focus: a new key selects the note, reveals it if a filter or view hides it, centres it and opens its inspector.
  const focusRequest = callbacks?.focus ?? null;
  useEffect(() => {
    if (!focusRequest || Object.is(hostSession.current.focusKey, focusRequest.key)) return;
    hostSession.current.focusKey = focusRequest.key;
    const { target } = focusRequest;
    // A vault-qualified request needs a known, matching vault; an unknown shown vault cannot be verified.
    if (target.vault && target.vault !== (vault ?? params.vault)) return;
    const node = model.nodes.find((item) => item.id === target.id) ?? (target.path ? model.nodes.find((item) => item.relPath === target.path) : undefined);
    if (!node) return;
    if (!store.getState().derived.visibleNodeIds.has(node.id)) { store.setMode("global"); store.setProfile({ ...OPEN_PROFILE }); store.setSearch(""); }
    if (store.getState().selectedId !== node.id) hostSelected.current = node.id;
    store.select(node.id);
    revealInspector(sidebarRef.current);
    // Selection and the inspector work without the canvas; only centring waits for it. The live handle decides:
    // a canvas torn down in this same commit is already null here, while canvasReady still reads true.
    if (canvasRef.current) canvasRef.current.focusNode(node.id);
    else pendingCenter.current = { id: node.id, armed: false };
    // Only a new key is a new request; the target object may be rebuilt on every host render.
  }, [focusRequest?.key]); // eslint-disable-line react-hooks/exhaustive-deps

  // Selection reports: every change, host focus included, and null when cleared or when a rebuilt graph drops it.
  useEffect(() => {
    // Once its note is selected, any selection away from a deferred host focus supersedes it, even if the person later
    // returns to that note. (This effect can run before the focus's own select lands, hence the arming step.)
    const pending = pendingCenter.current;
    if (pending && state.selectedId === pending.id) pending.armed = true;
    else if (pending?.armed) pendingCenter.current = null;
    if (state.selectedId === hostSession.current.selection) return;
    hostSession.current.selection = state.selectedId;
    const node = state.selectedId ? model.nodes.find((item) => item.id === state.selectedId) : undefined;
    callbacks?.onSelectionChange?.(node ? noteTarget(node) : null);
  }, [state.selectedId]); // eslint-disable-line react-hooks/exhaustive-deps
  // A selection made from inside the details column (search results, insights) keeps the focused control in view as
  // the inspector above it grows. Only the column's own scroll moves, never the host page; stacked below the canvas
  // the column does not scroll and nothing moves.
  useEffect(() => {
    if (state.selectedId && state.selectedId === hostSelected.current) { hostSelected.current = null; return; }
    const column = sidebarRef.current;
    const focused = document.activeElement;
    if (!state.selectedId || !column || !(focused instanceof HTMLElement) || !column.contains(focused) || !columnScrolls(column)) return;
    const box = column.getBoundingClientRect(), item = focused.getBoundingClientRect();
    if (item.bottom > box.bottom) column.scrollTop += item.bottom - box.bottom;
    else if (item.top < box.top) column.scrollTop -= box.top - item.top;
  }, [state.selectedId]);
  // The theme reaches the canvas through the container's computed tokens; re-read them after React applied the
  // new data-theme (this effect runs after commit).
  useEffect(() => { canvasRef.current?.refreshTheme(); }, [themeKey]);

  const togglePin = (id: string) => {
    const wasPinned = store.getState().pinned.has(id);
    store.togglePin(id);
    const layout = layoutRef.current;
    const index = layout?.model.nodes.findIndex((n) => n.id === id) ?? -1;
    const live = canvasRef.current?.positionOf(id) ?? undefined;
    if (index >= 0) layout?.handle.fix([{ index, fixed: !wasPinned, ...(live ? { position: live } : {}) }]);
    if (store.getState().layout.kind === "settled" && index >= 0) {
      store.setLayout({ kind: "running", iterations: (store.getState().layout as { iterations: number }).iterations });
    }
  };

  const readVisiblePositions = (): GraphPositions => {
    const positions: Record<string, [number, number]> = Object.create(null);
    for (const node of state.derived.visibleModel.nodes) {
      const point = canvasRef.current?.positionOf(node.id);
      if (point) positions[node.id] = point;
    }
    return positions;
  };
  const semanticOverLimit = Boolean(boundedModel && (!boundedModel.nodes.length || boundedModel.nodes.length > BOUNDED_NODE_LIMIT));
  const semanticAvailable = layoutMode === "worker" || layoutMode === "bounded" || Boolean(boundedModel);
  const running = state.layout.kind === "running";
  const paused = state.layout.kind === "paused";

  const onKey = (event: React.KeyboardEvent<HTMLDivElement>) => {
    // Leave browser and host shortcuts (Ctrl/Cmd+P, Ctrl+L, Alt+arrows) alone.
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    const key = event.key;
    if (key === "ArrowRight" || key === "ArrowDown") store.step(1);
    else if (key === "ArrowLeft" || key === "ArrowUp") store.step(-1);
    else if (key === "Enter" && state.selectedId) openNote(state.selectedId);
    else if (key === "l" && state.selectedId) store.openLocal(state.selectedId);
    else if (key === "p" && state.selectedId) store.pathTo(state.selectedId);
    else if (key === "Escape") { store.pathTo(null); if (state.mode === "chains") store.clearChainFocus(); else { store.openLocal(null); store.select(null); } }
    else return;
    event.preventDefault();
    const id = store.getState().selectedId;
    if (id && key.startsWith("Arrow")) { canvasRef.current?.focusNode(id); revealInspector(sidebarRef.current); }
  };
  const noteTarget = (node: GraphModel["nodes"][number]): GraphNoteTarget => ({ vault: vault ?? params.vault, path: node.relPath ?? "", id: node.id });
  const openNote = useCallback((id: string) => {
    const node = model.nodes.find((n) => n.id === id);
    if (!node?.relPath) return;
    if (callbacks?.onOpenNote) callbacks.onOpenNote({ vault: vault ?? params.vault, path: node.relPath, id });
    else navigate("note", { path: node.relPath, ...vaultParam(params) });
  }, [model, navigate, params, vault, callbacks?.onOpenNote]);
  const focusChain = useCallback((ids: string[]) => { store.focusChain(ids); canvasRef.current?.focusNodes(ids); }, [store]);
  const similarNode = (path: string) => model.nodes.find((item) => item.relPath === (path.startsWith("notes/") ? path : `notes/${path}`));
  const similarNotes: SimilarNotes | undefined = enrichment && selected?.relPath ? { ...(similar.path === selected.relPath ? similar : { loading: true, hits: [] }), select: (path) => {
    const node = similarNode(path);
    if (!node) return;
    if (!store.getState().derived.visibleNodeIds.has(node.id)) { store.setMode("global"); store.setProfile({ ...OPEN_PROFILE }); store.setSearch(""); }
    store.select(node.id); canvasRef.current?.focusNode(node.id);
    // The new selection replaces the similar list and the button that had focus, so focus moves to the inspector's
    // title (kept across the re-render). Side by side, only the column scrolls; stacked, the browser brings it into view.
    const column = sidebarRef.current;
    const title = column?.querySelector<HTMLElement>(".vmem-graph-inspector-title");
    if (column && title && columnScrolls(column)) { title.focus({ preventScroll: true }); revealInspector(column); }
    else title?.focus();
  }, contains: (path) => Boolean(similarNode(path)) } : undefined;
  let exportDisabledReason: string | undefined;
  if (canvasError) exportDisabledReason = "Export unavailable: the graph canvas could not start.";
  else if (!canvasReady) exportDisabledReason = "Export is available when the graph canvas is ready.";
  else if (!state.derived.visibleModel.nodes.length && state.mode === "chains") exportDisabledReason = "No decision nodes match; choose Global view to export.";
  else if (!state.derived.visibleModel.nodes.length) exportDisabledReason = "No nodes match; clear filters or search to export.";
  // A proposed link is a write like any other: the store previews it through the provider's two-step action and the
  // shared dialog confirms it, so the control is only offered when the provider declares that action.
  const link = useMemo<LinkProposal | undefined>(() => (canLink ? { propose: (input) => beginWrite(linkAction({ ...input, ...vaultParam(params) })) } : undefined), [canLink, beginWrite, params]);

  return (
    <section className="vmem-graph" aria-label="Vault graph">
      <div className="vmem-graph-bar" role="toolbar" aria-label="Graph controls">
        <span className="vmem-sub">{state.derived.visibleModel.nodes.length} notes · {state.derived.visibleModel.edges.length} links{model.edges.length > LOD_EDGE_THRESHOLD ? " · large graph, detail reduced while moving" : ""}</span>
        {layoutMode && <span className="vmem-chip">Layout: {layoutMode}</span>}
        <GraphExportButton model={state.derived.visibleModel} positions={readVisiblePositions} disabledReason={exportDisabledReason} />
        <button type="button" className="vmem-button" aria-pressed={state.mode === "global"} onClick={() => store.setMode("global")}>Global view</button>
        <button type="button" className="vmem-button" aria-pressed={state.mode === "local"} disabled={!selected} onClick={() => selected && store.openLocal(selected.id)}>Local view</button>
        <button type="button" className="vmem-button" aria-pressed={state.mode === "chains"} onClick={() => store.setMode("chains")}>Decision chains</button>
        {enrichment && graphSnapshot && semanticAvailable && <button type="button" className="vmem-button" disabled={semanticOverLimit && !semanticOn} aria-pressed={semanticOn} onClick={() => { setSemanticError(null); setSemanticOn(!semanticOn); }}>Semantic layout</button>}
        <button type="button" className="vmem-button" disabled={!selected} aria-pressed={state.pathSourceId !== null && !state.path} onClick={() => selected && store.pathTo(selected.id)}>
          {state.pathSourceId && !state.path ? "Path to…" : "Path from"}
        </button>
        <button type="button" className="vmem-button" disabled={!selected} aria-pressed={selected ? state.pinned.has(selected.id) : false} onClick={() => selected && togglePin(selected.id)}>Pin</button>
        {model.enriched ? <button type="button" className="vmem-button" aria-pressed={state.colorByCommunity} onClick={() => store.setColorByCommunity(!state.colorByCommunity)}>Communities</button> : null}
        {running || paused ? <button type="button" className="vmem-button" onClick={() => { pausedByPerson.current = !paused; if (paused) layoutRef.current?.handle.resume(); else layoutRef.current?.handle.pause(); }}>{paused ? "Resume layout" : "Pause layout"}</button> : null}
      </div>
      <p className="vmem-sub vmem-graph-status" role="status">{layoutLabel(state.layout)}</p>
      {canvasError ? <Notice tone="err">{canvasError}</Notice> : null}
      {semanticLoading && <p role="status">Loading semantic layout...</p>}
      {semanticError && <Notice tone="err">{semanticError}</Notice>}
      {state.derived.focusMissing ? <Notice tone="warn">The focused note is not in this graph. Choose Global view.</Notice> : null}
      {state.pathMissing ? <Notice tone="warn">No path connects these notes. Pick another endpoint.</Notice> : null}
      <div className="vmem-graph-body">
      <div
        ref={hostRef}
        className="vmem-graph-canvas"
        tabIndex={0}
        role="application"
        aria-label="Graph canvas. Arrow keys move between linked notes, Enter opens, L opens the local view, P picks path endpoints, Escape clears."
        aria-describedby={selectedTextId}
        onKeyDown={onKey}
      />
      {/* The inspector comes first, so a clicked note is described without scrolling past the chains or filters. */}
      <aside ref={sidebarRef} className="vmem-graph-sidebar" aria-label="Graph details">
        <GraphInspector node={selected} model={state.derived.visibleModel} open={openNote} link={link} similar={similarNotes} mark={selected ? callbacks?.marks?.get(selected.id) : undefined} actions={selected && callbacks?.inspectorActions ? callbacks.inspectorActions(noteTarget(selected)) : undefined} />
        {state.mode === "chains" && <GraphChainsPanel model={model} visibleIds={state.derived.visibleNodeIds} chainFocusIds={state.chainFocusIds} hasSupersedes={hasSupersedes} search={state.search} focus={focusChain} open={openNote} />}
        <GraphFilterPanel state={state} store={store} />
        <GraphInsightsPanel model={state.derived.analysisModel} visibleIds={state.derived.visibleNodeIds} select={(id) => store.select(id)} />
        <GraphLegend state={state} themeKey={themeKey} />
      </aside>
      </div>
      <p id={selectedTextId} className="vmem-sub" aria-live="polite">
        {selected ? `${callbacks?.marks?.get(selected.id) ? `${callbacks.marks.get(selected.id)!.label}: ` : ""}${selected.label}${selected.relPath ? "" : " (unresolved link)"} · ${selected.degree} links${state.path ? ` · path of ${state.path.length - 1} steps` : ""}` : "No note selected"}
      </p>
    </section>
  );
}
