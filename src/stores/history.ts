import { create } from "zustand";

/** The history browser (Ctrl+R) and the pane it inserts into. */
export const useHistoryBrowser = create<{
  open: { paneId: string; query: string } | null;
  show: (paneId: string, query: string) => void;
  close: () => void;
}>((set) => ({
  open: null,
  show: (paneId, query) => set({ open: { paneId, query } }),
  close: () => set({ open: null }),
}));
