// Quake mode: a global hotkey shows and hides the window; as a drop-down it
// slides in at the top of the current monitor, over other windows.
import { register, unregisterAll } from "@tauri-apps/plugin-global-shortcut";
import {
  currentMonitor,
  getCurrentWindow,
  PhysicalPosition,
  PhysicalSize,
} from "@tauri-apps/api/window";

import type { Config } from "@/lib/config";
import { inTauri } from "@/lib/ipc";

let applied = "";

/** Registers the hotkey from the settings (again only when they changed). */
export async function applyQuake(q: Config["quake"]): Promise<string | null> {
  const key = JSON.stringify(q);
  if (!inTauri || key === applied) return null;
  applied = key;
  await unregisterAll().catch(() => {});
  if (!q.hotkey.trim()) return null;
  try {
    await register(q.hotkey.trim(), (e) => {
      if (e.state === "Pressed") void toggle(q);
    });
    return null;
  } catch (err) {
    applied = "";
    return String(err);
  }
}

async function toggle(q: Config["quake"]) {
  const win = getCurrentWindow();
  if ((await win.isVisible()) && (await win.isFocused())) {
    await win.hide();
    return;
  }
  if (q.dropdown) {
    const m = await currentMonitor();
    if (m) {
      await win.setPosition(new PhysicalPosition(m.position.x, m.position.y));
      await win.setSize(
        new PhysicalSize(m.size.width, Math.round((m.size.height * q.heightPercent) / 100)),
      );
    }
    await win.setAlwaysOnTop(true);
  }
  await win.show();
  await win.setFocus();
}
