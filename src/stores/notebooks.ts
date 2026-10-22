import { create } from "zustand";

export const NEW_NOTEBOOK = "# New notebook\n\nWhat this is for.\n\n```bash\n\n```\n";

/** The notebook shown in the sidebar (id null: not saved yet) and whether it is being edited. */
export const useNotebooks = create<{
  open: { id: string | null; content: string } | null;
  editing: boolean;
  show: (open: { id: string | null; content: string }, editing: boolean) => void;
  /** Starts a new, unsaved notebook in the editor. */
  create: () => void;
  /** Leaves the editor: a new notebook is dropped, a saved one is shown again. */
  cancelEdit: () => void;
  /** Back to the list. */
  close: () => void;
}>((set, get) => ({
  open: null,
  editing: false,
  show: (open, editing) => set({ open, editing }),
  create: () => set({ open: { id: null, content: NEW_NOTEBOOK }, editing: true }),
  cancelEdit: () =>
    get().open?.id ? set({ editing: false }) : set({ open: null, editing: false }),
  close: () => set({ open: null, editing: false }),
}));
