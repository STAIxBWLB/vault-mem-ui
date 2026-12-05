import { useEffect, useMemo, useSyncExternalStore } from "react";
import { Notice, WriteDialog } from "../../client/components.tsx";
import type { Host } from "../../client/host.ts";
import { createStore } from "../../client/store.ts";
import type { GraphClientCallbacks, GraphHostHooks } from "../client-types.ts";
import { GraphPanel } from "./GraphView.tsx";

export interface VaultGraphSurfaceProps extends GraphClientCallbacks, GraphHostHooks {
  host: Host;
  vault?: string;
  /** Same-origin URL of the built panel module, which also runs the layout worker. */
  layoutWorkerUrl?: string | URL;
}

/** Embeds the graph and its write dialog using the consumer's provider and theme. */
export function VaultGraphSurface(props: VaultGraphSurfaceProps) {
  return <GraphSession key={props.vault || ""} {...props} />;
}

function GraphSession({ host, vault, layoutWorkerUrl, ...callbacks }: VaultGraphSurfaceProps) {
  const store = useMemo(() => createStore(host, { initialPanel: "graph" }), [host]);
  const state = useSyncExternalStore(store.subscribe, store.getState, store.getState);
  useEffect(() => store.start(), [store]);
  useEffect(() => { store.show("graph", vault ? { vault } : {}); }, [store, vault]);

  return (
    <div className="vmem" data-theme={state.theme.mode}>
      <main className="vmem-main">
        {state.error && <Notice tone="err">{state.error}</Notice>}
        {state.phase === "loading" && <p className="vmem-sub">Loading Graph…</p>}
        {state.reply && (
          <GraphPanel
            reply={state.reply}
            params={state.params}
            theme={state.theme}
            navigate={(panel, params) => {
              if (panel === "graph") store.show(panel, params);
              else host.navigate?.(panel, params);
            }}
            graphSnapshot={store.graphSnapshot}
            beginWrite={(input) => void store.beginWrite(input)}
            callbacks={callbacks}
            layoutWorkerUrl={layoutWorkerUrl}
          />
        )}
      </main>
      <WriteDialog state={state.write} onConfirm={() => void store.confirmWriteNow()} onCancel={() => store.setWrite({ phase: "idle" })} />
    </div>
  );
}
