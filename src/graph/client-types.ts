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
