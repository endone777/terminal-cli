import { create } from "zustand";

import type { PromptRequest } from "@/lib/ipc";
import type { SectionId } from "@/settings/schema";
import type { PromptAnswer } from "@/lib/terminals";

export type PaletteMode =
  | "commands"
  | "themes"
  | "shells"
  | "hosts"
  | "languages"
  | "snippets"
  | "environments"
  | "reference";

export interface TextRequest {
  title: string;
  initial: string;
  confirmLabel: string;
  /** Select only the part before the extension (for renames). */
  selectStem?: boolean;
  resolve: (value: string | null) => void;
}

interface PlaceholderRequest {
  command: string;
  /** The command runs right after (the button says so). */
  run?: boolean;
  resolve: (filled: string | null) => void;
}

export interface PendingPrompt {
  key: number;
  paneId: string;
  /** Who is asking, e.g. the host label. */
  title: string;
  canRemember: boolean;
  request: PromptRequest;
  resolve: (a: PromptAnswer) => void;
}

let promptKey = 0;

interface ConfirmRequest {
  title: string;
  detail?: string;
  confirmLabel?: string;
  /** Destructive: red button, and Enter does not confirm (Cancel has the focus). */
  danger?: boolean;
  resolve: (ok: boolean) => void;
}

interface UiState {
  palette: PaletteMode | null;
  searchPane: string | null;
  renamingTab: string | null;
  confirm: ConfirmRequest | null;
  placeholders: PlaceholderRequest | null;
  /** Open settings section, or null when the window is closed. */
  settingsSection: SectionId | null;
  openSettings: (section: SectionId | null) => void;
  textRequest: TextRequest | null;
  askText: (req: Omit<TextRequest, "resolve">) => Promise<string | null>;
  resolveText: (value: string | null) => void;
  askPlaceholders: (command: string, run?: boolean) => Promise<string | null>;
  resolvePlaceholders: (filled: string | null) => void;
  /** Connection questions, answered one at a time. */
  prompts: PendingPrompt[];
  ask: (p: Omit<PendingPrompt, "key" | "resolve">) => Promise<PromptAnswer>;
  answer: (key: number, a: PromptAnswer) => void;
  cancelPrompts: (paneId: string) => void;
  openPalette: (mode?: PaletteMode) => void;
  closePalette: () => void;
  setSearchPane: (paneId: string | null) => void;
  setRenamingTab: (tabId: string | null) => void;
  askConfirm: (req: Omit<ConfirmRequest, "resolve">) => Promise<boolean>;
  resolveConfirm: (ok: boolean) => void;
}

export const useUi = create<UiState>((set, get) => ({
  palette: null,
  searchPane: null,
  renamingTab: null,
  confirm: null,
  placeholders: null,
  settingsSection: null,
  openSettings: (settingsSection) => set({ settingsSection }),
  textRequest: null,
  askText(req) {
    get().textRequest?.resolve(null);
    return new Promise((resolve) => set({ textRequest: { ...req, resolve } }));
  },
  resolveText(value) {
    get().textRequest?.resolve(value);
    set({ textRequest: null });
  },
  askPlaceholders(command, run) {
    get().placeholders?.resolve(null);
    return new Promise((resolve) => set({ placeholders: { command, run, resolve } }));
  },
  resolvePlaceholders(filled) {
    get().placeholders?.resolve(filled);
    set({ placeholders: null });
  },
  prompts: [],
  ask(p) {
    return new Promise((resolve) =>
      set((s) => ({ prompts: [...s.prompts, { ...p, key: ++promptKey, resolve }] })),
    );
  },
  answer(key, a) {
    get()
      .prompts.find((p) => p.key === key)
      ?.resolve(a);
    set((s) => ({ prompts: s.prompts.filter((p) => p.key !== key) }));
  },
  cancelPrompts(paneId) {
    const mine = get().prompts.filter((p) => p.paneId === paneId);
    mine.forEach((p) => p.resolve({ value: null }));
    if (mine.length) set((s) => ({ prompts: s.prompts.filter((p) => p.paneId !== paneId) }));
  },
  openPalette: (mode = "commands") => set({ palette: mode }),
  closePalette: () => set({ palette: null }),
  setSearchPane: (searchPane) => set({ searchPane }),
  setRenamingTab: (renamingTab) => set({ renamingTab }),
  askConfirm(req) {
    get().confirm?.resolve(false);
    return new Promise((resolve) => set({ confirm: { ...req, resolve } }));
  },
  resolveConfirm(ok) {
    get().confirm?.resolve(ok);
    set({ confirm: null });
  },
}));
