import { getCurrentWindow } from "@tauri-apps/api/window";
import { create } from "zustand";

import { inTauri } from "@/lib/ipc";
import { useSettings } from "@/stores/settings";

interface WindowState {
  /** Fills the screen (natively, or via fullscreen where maximize is broken). */
  maximized: boolean;
  /** Focus mode: fullscreen with the title and status bars hidden until hovered. */
  focusMode: boolean;
  toggleMaximize: () => Promise<void>;
  toggleFocusMode: () => Promise<void>;
  sync: () => Promise<void>;
}

const viaFullscreen = () => useSettings.getState().platform?.maximizeViaFullscreen ?? false;

export const useWindow = create<WindowState>((set, get) => ({
  maximized: false,
  focusMode: false,

  async toggleMaximize() {
    if (!inTauri) return;
    const w = getCurrentWindow();
    if (get().focusMode) {
      set({ focusMode: false });
      if (!viaFullscreen()) await w.setFullscreen(false);
      set({ maximized: viaFullscreen() });
      return;
    }
    if (viaFullscreen()) {
      // WSLg offsets maximized undecorated windows; fullscreen is placed exactly.
      const next = !get().maximized;
      await w.setFullscreen(next);
      set({ maximized: next });
    } else {
      await w.toggleMaximize();
    }
  },

  async toggleFocusMode() {
    if (!inTauri) return;
    const w = getCurrentWindow();
    const next = !get().focusMode;
    set({ focusMode: next });
    if (viaFullscreen()) {
      // Leaving focus mode keeps the emulated "maximized" fullscreen if it was on.
      await w.setFullscreen(next || get().maximized);
    } else {
      await w.setFullscreen(next);
    }
  },

  async sync() {
    if (!inTauri) return;
    const w = getCurrentWindow();
    if (useSettings.getState().config.security.lockOnMinimize && (await w.isMinimized())) {
      void import("@/stores/vault").then(({ useVault }) => useVault.getState().lock());
    }
    if (viaFullscreen()) {
      const fs = await w.isFullscreen();
      if (!fs) set({ maximized: false, focusMode: false });
    } else {
      const [max, fs] = await Promise.all([w.isMaximized(), w.isFullscreen()]);
      set({ maximized: max, focusMode: fs ? get().focusMode : false });
    }
  },
}));

if (inTauri) {
  void getCurrentWindow().onResized(() => void useWindow.getState().sync());
}
