/**
 * Bundle entry. `acon` imports this file as its panel module and calls the default export with its host;
 * the standalone page mounts this bundle with its HTTP host adapter.
 */

import { createRoot } from "react-dom/client";
import { attachLayoutWorker, isLayoutWorkerContext, runLayoutWorker } from "../graph/layout/worker";
import { configureGraph } from "../graph/view/GraphView.tsx";
import { createAconHost } from "./acon.ts";
import { createStandaloneHost } from "./standalone.ts";
import { App, createClient } from "./App.tsx";
import type { Host } from "./host.ts";

// This module is also the layout worker: started as `new Worker(new URL(import.meta.url), {type: "module"})` under
// LAYOUT_WORKER_NAME it runs ForceAtlas2 and nothing else. Module evaluation must stay DOM- and WebGL-free.
if (isLayoutWorkerContext()) runLayoutWorker();
else configureGraph({ moduleUrl: new URL(import.meta.url) });

/** Entry called by the acon shim, which creates an unnamed module worker. */
export function worker(scope: Parameters<typeof attachLayoutWorker>[0]): void {
  attachLayoutWorker(scope);
}

export type { ActionResult, ActionInput, Host, SnapshotReply, Theme } from "./host.ts";
export { createClient } from "./App.tsx";
export { createStore } from "./store.ts";
export { DEFAULT_PREFS, readPrefs, writePrefs, type Prefs } from "./prefs.ts";
export { createAconHost } from "./acon.ts";
export { GraphExportButton, downloadGraphHtml } from "./graph-export.tsx";

export interface ClientHandle {
  show(panel: string, params?: Record<string, string>): void;
  hide(): void;
  destroy(): void;
}

/** Mount the client into `host.mount` and return the handle the host drives. */
export function mountClient(host: Host, options: { initialPanel?: string; autoLoad?: boolean; allowBoundedLayout?: boolean } = {}): ClientHandle {
  const store = createClient(host, { initialPanel: options.initialPanel });
  const element = document.createElement("div");
  element.className = "vmem-root";
  host.mount.append(element);
  const root = createRoot(element);
  root.render(<App store={store} hostWorker={host.worker} allowBoundedLayout={options.allowBoundedLayout} />);
  const stop = store.start();
  if (options.autoLoad !== false) void store.refresh();
  return {
    show(panel, params = {}) {
      store.show(panel, params);
    },
    hide() {
      // The shell hides by detaching the mount element; state survives so coming back does not refetch blindly.
    },
    destroy() {
      stop();
      root.unmount();
      element.remove();
    },
  };
}

/** `acon` panel factory: the console's host is adapted, the client itself is host-agnostic. */
export default function panel(panelHost: Parameters<typeof createAconHost>[0]): ClientHandle {
  return mountClient(createAconHost(panelHost), { allowBoundedLayout: true });
}

// The standalone page owns this root; acon's shell does not create it.
if (typeof document !== "undefined") {
  const standaloneRoot = document.getElementById("vmem-ui-root");
  if (standaloneRoot) mountClient(createStandaloneHost(standaloneRoot));
}
