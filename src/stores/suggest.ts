import { create } from "zustand";

import type { CorrectionReason } from "@/suggest/corrections";
import type { Suggestion } from "@/suggest/engine";

export interface PaneSuggest {
  items: Suggestion[];
  ghost: string | null;
  /** The input the ghost continues (to hide secrets that span both). */
  typed?: string;
  /** The ghost is a fix for the command that just failed. */
  correction?: CorrectionReason;
  selected: number;
  /** The list takes the keyboard (after Tab / Ctrl+Space). */
  active: boolean;
  /** Cursor cell where the overlay is anchored. */
  x: number;
  y: number;
}

interface SuggestState {
  panes: Record<string, PaneSuggest>;
  set: (paneId: string, s: PaneSuggest | null) => void;
  patch: (paneId: string, p: Partial<PaneSuggest>) => void;
}

export const useSuggest = create<SuggestState>((set) => ({
  panes: {},
  set: (paneId, s) =>
    set((st) => {
      const panes = { ...st.panes };
      if (s) panes[paneId] = s;
      else delete panes[paneId];
      return { panes };
    }),
  patch: (paneId, p) =>
    set((st) =>
      st.panes[paneId] ? { panes: { ...st.panes, [paneId]: { ...st.panes[paneId], ...p } } } : st,
    ),
}));
