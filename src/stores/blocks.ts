import { create } from "zustand";

/** The block whose output is shown in the filter panel. */
export const useBlockFilter = create<{
  filter: { paneId: string; blockId: number } | null;
  open: (paneId: string, blockId: number) => void;
  close: () => void;
}>((set) => ({
  filter: null,
  open: (paneId, blockId) => set({ filter: { paneId, blockId } }),
  close: () => set({ filter: null }),
}));
