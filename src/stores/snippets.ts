import { create } from "zustand";

import { inTauri, ipc, type Snippet } from "@/lib/ipc";

interface SnippetsState {
  snippets: Snippet[];
  editing: Partial<Snippet> | null;
  load: () => Promise<void>;
  save: (s: Partial<Snippet>) => Promise<void>;
  remove: (id: string) => Promise<void>;
  edit: (s: Partial<Snippet> | null) => void;
}

export const useSnippets = create<SnippetsState>((set, get) => ({
  snippets: [],
  editing: null,
  async load() {
    if (inTauri) set({ snippets: await ipc.snippetsList() });
  },
  async save(s) {
    await ipc.snippetsSave(s);
    await get().load();
  },
  async remove(id) {
    await ipc.snippetsDelete(id);
    await get().load();
  },
  edit: (editing) => set({ editing }),
}));
