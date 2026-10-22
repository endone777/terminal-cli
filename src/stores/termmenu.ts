import { create } from "zustand";

/** The right-click menu of a terminal pane; `blockId` when opened for a command block. */
export const useTermMenu = create<{
  menu: { paneId: string; x: number; y: number; blockId?: number } | null;
}>(() => ({ menu: null }));
