import type { ReactNode } from "react";

export interface GraphNoteTarget {
  vault?: string;
  path: string;
  id: string;
}

export interface GraphClientLayout {
  positions: Record<string, [number, number]>;
  pinnedIds: string[];
}

export interface GraphClientCallbacks {
  onOpenNote?(target: GraphNoteTarget): void;
  /** Initial coordinates and pins for the current vault, read when the graph view is created. */
  initialLayout?: GraphClientLayout;
  /** Receives plain layout updates and pin changes. */
  onLayoutSave?(layout: GraphClientLayout): void;
}

/** A host request to focus one note; a new `key` re-focuses, even for the same note. */
export interface GraphFocusRequest {
  target: GraphNoteTarget;
  key: string | number;
}

/** A host-owned mark drawn before a node's label; `label` is what assistive technology announces. */
export interface GraphNodeMark {
  badge: string;
  label: string;
}

/** Optional host hooks; the package stores none of this and reads it on every render. */
export interface GraphHostHooks {
  /** When `key` changes, the note is selected, centred and its inspector opened. A note hidden by the current filter
   *  or view is revealed first, as Similar notes does: global view, filters and search cleared. An unknown note is ignored,
   *  as is a target whose `vault` does not match the shown vault, or names one when the shown vault is unknown. */
  focus?: GraphFocusRequest | null;
  /** Fires when the selection changes, including after a host focus, and with null when it is cleared. `path` is
   *  empty for an unresolved link target, which has no file. */
  onSelectionChange?(target: GraphNoteTarget | null): void;
  /** Keyed by note id. Marks change labels only, never layout or filtering. */
  marks?: ReadonlyMap<string, GraphNodeMark>;
  /** Rendered in the selected note's inspector after the built-in actions. */
  inspectorActions?(target: GraphNoteTarget): ReactNode;
}
