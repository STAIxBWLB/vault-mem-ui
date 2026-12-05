// Pairwise ForceAtlas2 for the panel's default linear attraction and strong gravity settings.
// Equations follow graphology-layout-forceatlas2 0.10.1 iterate.js (MIT, see THIRD_PARTY_NOTICES.md).
// Yield within an iteration so dense graphs cannot spend an entire iteration in one frame.

import type { CachedOnly, LayoutCallbacks, LayoutHandle } from "./client";
import { CONVERGED_MOVEMENT, CONVERGED_STREAK, inferLayoutSettings, MAX_LAYOUT_ITERATIONS, type LayoutGraph } from "./protocol";

export const BOUNDED_NODE_LIMIT = 2_500;
export const BOUNDED_FRAME_MS = 8;
export const BOUNDED_FILTER_HINT = "Filter the graph to 2,500 visible notes or fewer to enable live layout.";
const CHUNK = 128;

interface FrameScheduler {
  request(callback: () => void): number;
  cancel(id: number): void;
  now(): number;
}

export function startBoundedLayout(graph: LayoutGraph, callbacks: LayoutCallbacks, frames: FrameScheduler = {
  request: (callback) => requestAnimationFrame(callback),
  cancel: (id) => cancelAnimationFrame(id),
  now: () => performance.now(),
}, publishIntervalMs = 0): LayoutHandle | CachedOnly {
  const count = graph.nodeCount;
  if (count > BOUNDED_NODE_LIMIT) return { state: "cached-only", reason: BOUNDED_FILTER_HINT };
  if (!count) return { state: "cached-only", reason: "No visible notes to lay out." };

  let positions = graph.positions.slice();
  let next = new Float32Array(positions.length);
  const fixed = graph.fixed?.slice() ?? new Uint8Array(count);
  const mass = new Float32Array(count).fill(1);
  let previousForce = new Float32Array(positions.length);
  let force = new Float32Array(positions.length);
  let convergence = new Float32Array(count).fill(1);
  let nextConvergence = new Float32Array(count);
  const { scalingRatio, gravity, slowDown } = inferLayoutSettings(count) as Required<ReturnType<typeof inferLayoutSettings>>;
  let iterations = 0;
  let streak = 0;
  let limit = MAX_LAYOUT_ITERATIONS;
  let frame: number | undefined;
  let state: "running" | "paused" | "stopped" | "done" = "running";

  function* initialize(): Generator<void> {
    for (let edge = 0; edge < graph.sources.length; edge++) {
      mass[graph.sources[edge]!]! += 1;
      mass[graph.targets[edge]!]! += 1;
      if (edge % CHUNK === CHUNK - 1) yield;
    }
  }

  function pairForce(source: number, target: number, coefficient: number): void {
    const x = (positions[source]! - positions[target]!) * coefficient;
    const y = (positions[source + 1]! - positions[target + 1]!) * coefficient;
    force[source]! += x;
    force[source + 1]! += y;
    force[target]! -= x;
    force[target + 1]! -= y;
  }

  function* iterate(): Generator<void> {
    force.fill(0);
    let pairs = 0;
    for (let source = 0; source < count; source++) {
      for (let target = 0; target < source; target++) {
        const dx = positions[2 * source]! - positions[2 * target]!;
        const dy = positions[2 * source + 1]! - positions[2 * target + 1]!;
        const distanceSquared = dx * dx + dy * dy;
        if (distanceSquared > 0) pairForce(2 * source, 2 * target, scalingRatio * mass[source]! * mass[target]! / distanceSquared);
        if (++pairs % CHUNK === 0) yield;
      }
    }
    for (let node = 0; node < count; node++) {
      const index = 2 * node;
      const pull = gravity * mass[node]!;
      force[index]! -= positions[index]! * pull;
      force[index + 1]! -= positions[index + 1]! * pull;
      if (node % CHUNK === CHUNK - 1) yield;
    }
    for (let edge = 0; edge < graph.sources.length; edge++) {
      pairForce(2 * graph.sources[edge]!, 2 * graph.targets[edge]!, -(graph.weights?.[edge] ?? 1));
      if (edge % CHUNK === CHUNK - 1) yield;
    }
    let moved = 0;
    let extent = 0;
    for (let node = 0; node < count; node++) {
      const index = 2 * node;
      const dx = force[index]!, dy = force[index + 1]!;
      const oldX = previousForce[index]!, oldY = previousForce[index + 1]!;
      const damping = 1 + Math.sqrt(mass[node]! * Math.hypot(oldX - dx, oldY - dy));
      const traction = Math.hypot(oldX + dx, oldY + dy) / 2;
      const speed = convergence[node]! * Math.log1p(traction) / damping;
      nextConvergence[node] = fixed[node] ? convergence[node]! : Math.min(1, Math.sqrt(speed * (dx * dx + dy * dy) / damping));
      const step = fixed[node] ? 0 : speed / slowDown;
      const x = next[index] = positions[index]! + dx * step;
      const y = next[index + 1] = positions[index + 1]! + dy * step;
      moved += (x - positions[index]!) ** 2 + (y - positions[index + 1]!) ** 2;
      extent += x * x + y * y;
      if (node % CHUNK === CHUNK - 1) yield;
    }
    [positions, next] = [next, positions];
    [previousForce, force] = [force, previousForce];
    // Convergence commits with positions, so an iteration discarded by fix() leaves no trace.
    [convergence, nextConvergence] = [nextConvergence, convergence];
    iterations++;
    streak = (extent ? Math.sqrt(moved / extent) : moved ? Infinity : 0) < CONVERGED_MOVEMENT ? streak + 1 : 0;
  }

  const initialization = initialize();
  let initialized = false;
  let pending = iterate();
  const schedule = () => { frame ??= frames.request(tick); };
  let unpublished = false;
  let lastPublish = -Infinity;
  let repaintFrame = false;
  function tick(): void {
    frame = undefined;
    if (state !== "running" && state !== "done") return;
    // The frame after a publication belongs to Sigma's repaint, which re-processes the whole graph: no compute there.
    if (repaintFrame) {
      repaintFrame = false;
      if (state === "done" && !unpublished) callbacks.onState?.("done");
      else schedule();
      return;
    }
    // Publishing (canvas write-back and status) gets its own frame, outside the compute budget below, and no more
    // often than the worker path publishes for the same canvas, the final batch included.
    if (unpublished) {
      if (frames.now() - lastPublish < publishIntervalMs) {
        if (state === "done") { schedule(); return; }
      } else {
        unpublished = false;
        lastPublish = frames.now();
        callbacks.onPositions(positions.slice(), iterations);
        repaintFrame = true;
        schedule();
        return;
      }
    }
    if (state !== "running") return;
    const deadline = frames.now() + BOUNDED_FRAME_MS;
    const previousIterations = iterations;
    // Stop before a chunk that would not fit: the last chunk's measured cost is the reserve.
    let chunkCost = 0;
    for (;;) {
      const before = frames.now();
      if (before + chunkCost >= deadline) break;
      if (!initialized) {
        initialized = initialization.next().done === true;
      } else if (pending.next().done) {
        if (streak >= CONVERGED_STREAK || iterations >= limit) {
          state = "done";
          break;
        }
        pending = iterate();
      }
      chunkCost = frames.now() - before;
    }
    unpublished ||= iterations !== previousIterations;
    if (state === "done" && !unpublished) callbacks.onState?.("done");
    else schedule();
  }
  const cancel = () => {
    if (frame !== undefined) frames.cancel(frame);
    frame = undefined;
  };

  schedule();
  return {
    state: "running",
    pause() {
      // The final batch may still be waiting for its publication; that window is pausable too.
      if (state !== "running" && !(state === "done" && unpublished)) return;
      state = "paused";
      cancel();
      callbacks.onState?.("paused");
    },
    resume() {
      if (state !== "paused") return;
      state = "running";
      schedule();
      callbacks.onState?.("running");
    },
    fix(nodes) {
      if (state === "stopped") return;
      for (const { index, fixed: pinned, position } of nodes) {
        fixed[index] = Number(pinned);
        if (position) positions.set(position, index * 2);
      }
      pending = iterate();
      streak = 0;
      if (state === "done") {
        state = "running";
        limit = iterations + MAX_LAYOUT_ITERATIONS;
        schedule();
        callbacks.onState?.("running");
      }
    },
    stop() {
      if (state === "stopped") return;
      state = "stopped";
      cancel();
      callbacks.onState?.("stopped");
    },
    teardown() {
      state = "stopped";
      cancel();
    },
  };
}
