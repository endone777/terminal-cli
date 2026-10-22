import { create } from "zustand";

import { inTauri, ipc } from "@/lib/ipc";
import { newId } from "@/lib/panes";
import type { Layout } from "@/lib/layouts";

/** Saved launch configurations and the "save layout" dialog. */
export const useLayouts = create<{
  layouts: Layout[];
  saving: boolean;
  load: () => Promise<void>;
  add: (layout: Omit<Layout, "id">) => Promise<void>;
  remove: (id: string) => Promise<void>;
}>((set, get) => ({
  layouts: [],
  saving: false,
  async load() {
    if (!inTauri) return;
    const saved = await ipc.stateLoad<Layout[]>("layouts").catch(() => null);
    set({ layouts: Array.isArray(saved) ? saved : [] });
  },
  async add(layout) {
    // Same name: the new layout replaces the old one.
    const layouts = [
      ...get().layouts.filter((l) => l.name !== layout.name),
      { ...layout, id: newId("layout") },
    ];
    set({ layouts });
    await ipc.stateSave("layouts", layouts);
  },
  async remove(id) {
    const layouts = get().layouts.filter((l) => l.id !== id);
    set({ layouts });
    await ipc.stateSave("layouts", layouts);
  },
}));
