import { create } from "zustand";

import { defaultConfig, mergeDeep, setPath, type Config } from "@/lib/config";
import { inTauri, ipc, type PlatformInfo, type ShellProfile } from "@/lib/ipc";
import { resolveLocale, setLocale } from "@/i18n";
import { applyThemeToDocument, builtinThemes, parseTheme, type Theme } from "@/lib/theme";

export { defaultConfig };

/** Reads the settings file, migrating keys from older versions. */
export function fromFile(raw: unknown): Config {
  const config = mergeDeep(defaultConfig, raw);
  const old = (raw as { terminal?: { suggestions?: unknown } } | null)?.terminal?.suggestions;
  if (old === false) config.suggest = { ...config.suggest, enabled: false };
  const version = (raw as { configVersion?: unknown } | null)?.configVersion;
  // v1: the list no longer pops up while typing (Tab already goes to the shell:
  // suggestions are taken with `acceptKey`). Older files saved every default,
  // so the old value cannot be told from a choice.
  if (typeof version !== "number" || version < 1)
    config.suggest = { ...config.suggest, autoShow: false };
  return config;
}

interface SettingsState {
  loaded: boolean;
  config: Config;
  themes: Theme[];
  shells: ShellProfile[];
  platform: PlatformInfo | null;
  load: () => Promise<void>;
  update: (fn: (c: Config) => Config) => void;
  /** Sets one setting by dotted path, e.g. set("appearance.lineHeight", 1.4). */
  set: (path: string, value: unknown) => void;
  setTheme: (id: string) => void;
  previewTheme: (id: string | null) => void;
  previewId: string | null;
}

let saveTimer: ReturnType<typeof setTimeout> | undefined;
/** Settings changed in the last 300 ms and not written yet. */
let pending: Config | null = null;

/** Writes settings still waiting for the debounce, e.g. when the window goes away. */
export function flushSettings(): Promise<void> {
  clearTimeout(saveTimer);
  const config = pending;
  pending = null;
  return config ? ipc.saveConfig(config).catch(() => {}) : Promise.resolve();
}

export const useSettings = create<SettingsState>((set, get) => ({
  loaded: false,
  config: defaultConfig,
  themes: builtinThemes,
  shells: [],
  platform: null,
  previewId: null,

  async load() {
    if (!inTauri) {
      set({ loaded: true });
      return;
    }
    const [raw, rawThemes, shells, platform] = await Promise.all([
      ipc.loadConfig(),
      ipc.userThemes(),
      ipc.listShells(),
      ipc.platformInfo(),
    ]);
    const user = rawThemes.map(parseTheme).filter((t): t is Theme => t !== null);
    // User themes with the same id override built-ins.
    const themes = [...builtinThemes.filter((b) => !user.some((u) => u.id === b.id)), ...user];
    set({ config: fromFile(raw), themes, shells, platform, loaded: true });
  },

  update(fn) {
    const config = fn(get().config);
    set({ config });
    clearTimeout(saveTimer);
    if (inTauri) {
      pending = config;
      saveTimer = setTimeout(() => void flushSettings(), 300);
      void ipc.vaultSetAutoLock(config.security.autoLockMinutes);
    }
  },

  set(path, value) {
    get().update((c) => setPath(c, path, value));
  },

  setTheme(id) {
    get().update((c) => ({ ...c, appearance: { ...c.appearance, theme: id } }));
    set({ previewId: null });
  },

  previewTheme(id) {
    set({ previewId: id });
  },
}));

export function activeTheme(s: Pick<SettingsState, "themes" | "config" | "previewId">): Theme {
  const id = s.previewId ?? s.config.appearance.theme;
  return s.themes.find((t) => t.id === id) ?? s.themes[0];
}

export const useTheme = () => useSettings(activeTheme);

// Keep CSS variables and the UI language in sync with the settings.
let lastApplied: Theme | null = null;
useSettings.subscribe((s) => {
  setLocale(resolveLocale(s.config.appearance.language));
  const t = activeTheme(s);
  if (t !== lastApplied) {
    lastApplied = t;
    applyThemeToDocument(t);
  }
});
applyThemeToDocument(builtinThemes[0]);

// A setting toggled right before the window closes or hides is not lost.
if (typeof window !== "undefined") {
  window.addEventListener("pagehide", () => void flushSettings());
  window.addEventListener("beforeunload", () => void flushSettings());
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") void flushSettings();
  });
}
