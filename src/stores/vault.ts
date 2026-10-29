import { create } from "zustand";

import { inTauri, ipc } from "@/lib/ipc";

export type VaultDialogMode = "create" | "unlock" | "change";

interface VaultState {
  exists: boolean;
  unlocked: boolean;
  dialog: VaultDialogMode | null;
  refresh: () => Promise<void>;
  /** Makes sure secrets can be stored: asks to create or unlock the vault. */
  ensureUnlocked: () => Promise<boolean>;
  openDialog: (mode: VaultDialogMode) => Promise<boolean>;
  /** Shows another mode for the same request: whoever waits keeps waiting. */
  switchDialog: (mode: VaultDialogMode) => void;
  closeDialog: (ok: boolean) => void;
  lock: () => Promise<void>;
}

let resolveDialog: ((ok: boolean) => void) | null = null;

export const useVault = create<VaultState>((set, get) => ({
  exists: false,
  unlocked: false,
  dialog: null,

  async refresh() {
    if (!inTauri) return;
    const s = await ipc.vaultStatus();
    if (s.exists !== get().exists || s.unlocked !== get().unlocked) set(s);
  },

  async ensureUnlocked() {
    await get().refresh();
    const { exists, unlocked } = get();
    if (unlocked) return true;
    return get().openDialog(exists ? "unlock" : "create");
  },

  openDialog(mode) {
    resolveDialog?.(false);
    set({ dialog: mode });
    return new Promise((resolve) => (resolveDialog = resolve));
  },

  switchDialog(mode) {
    set({ dialog: mode });
  },

  closeDialog(ok) {
    resolveDialog?.(ok);
    resolveDialog = null;
    set({ dialog: null });
    void get().refresh();
  },

  async lock() {
    await ipc.vaultLock();
    await get().refresh();
  },
}));

// The backend auto-locks after inactivity; keep the indicator honest.
if (typeof window !== "undefined") {
  setInterval(() => void useVault.getState().refresh(), 30_000);
}
