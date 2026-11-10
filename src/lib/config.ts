// The full settings model. The file on disk may be partial or older: it is
// merged over these defaults, so every setting always has a value.

import type { EnvSet } from "@/lib/environments";
import type { SqlTemplate } from "@/lib/sqlTemplates";

export type CursorStyle = "block" | "underline" | "bar";
export type FontWeight =
  "normal" | "bold" | "100" | "200" | "300" | "400" | "500" | "600" | "700" | "800" | "900";

export interface Config {
  appearance: {
    language: "auto" | "en" | "ru";
    theme: string;
    fontFamily: string;
    fontSize: number;
    fontWeight: FontWeight;
    fontWeightBold: FontWeight;
    lineHeight: number;
    letterSpacing: number;
    cursorStyle: CursorStyle;
    cursorBlink: boolean;
    cursorWidth: number;
    cursorInactiveStyle: "outline" | "block" | "bar" | "underline" | "none";
    /** Space around the text, px. */
    padding: number;
    minimumContrastRatio: number;
    boldIsBright: boolean;
    /** Terminal background opacity (transparent windows only). */
    opacity: number;
    /** Scale of the interface around the terminal. */
    uiScale: number;
    roundedCorners: boolean;
    /** GPU compositing of the Linux webview: "auto" turns it off without a GPU. */
    gpu: "auto" | "on" | "off";
    animations: boolean;
  };
  terminal: {
    defaultShell: string;
    startDirectory: string;
    scrollback: number;
    wordSeparators: string;
    bell: "off" | "visual" | "sound" | "both";
    copyOnSelect: boolean;
    trimOnCopy: boolean;
    rightClick: "menu" | "paste" | "none";
    linkModifier: "ctrl" | "none";
    confirmMultilinePaste: boolean;
    /** macOS: Option as Meta (Esc+key) or for typing characters; see `optionIsMeta`. */
    optionKey: "auto" | "meta" | "chars" | "left";
    /** A click inside the typed command moves the cursor there. */
    clickMovesCursor: boolean;
    /** Cover tokens, keys and passwords in the output (a click shows them). */
    hideSecrets: boolean;
    /** Notify when a command that ran at least this long ends unseen (0: never). */
    notifyAfterSeconds: number;
    /** Git branch, virtualenv, kube context… at the right of the prompt line. */
    promptChips: boolean;
    confirmClose: boolean;
    restoreSession: boolean;
    tabTitle: "process" | "folder" | "shell";
    newTabPosition: "end" | "afterCurrent";
    shellIntegration: boolean;
    /** Load the same integration into bash/zsh on SSH servers, once per connection. */
    sshIntegration: boolean;
  };
  blocks: {
    /** Group each command and its output into a block (needs shell integration). */
    enabled: boolean;
    /** A click on a finished block selects it. */
    clickToSelect: boolean;
    /** Keep the command of a long output visible at the top while scrolling. */
    stickyHeader: boolean;
  };
  suggest: {
    enabled: boolean;
    ghostText: boolean;
    /** Show the list while typing (otherwise only on Tab / Ctrl+Space). */
    autoShow: boolean;
    /**
     * Key that opens the list and picks a suggestion. With "capslock" Tab is
     * left to the shell and Caps Lock no longer switches case in the terminal.
     */
    acceptKey: "capslock" | "tab" | "none";
    maxItems: number;
    history: boolean;
    specs: boolean;
    paths: boolean;
    snippets: boolean;
    /** Color the command line being typed. */
    highlight: boolean;
    /** After a failed command, offer a fixed one (typo, subcommand, sudo). */
    corrections: boolean;
    /** Underline command names the shell does not know (needs shell integration). */
    unknownCommands: boolean;
  };
  ssh: {
    keepaliveSeconds: number;
    connectTimeout: number;
    defaultUser: string;
  };
  sftp: {
    showHidden: boolean;
    conflict: "rename" | "overwrite" | "skip";
  };
  vnc: {
    /** System shortcuts (Alt+F4, Alt+Tab, Super) go to the remote desktop. */
    grabKeyboard: boolean;
  };
  monitor: {
    intervalMs: number;
    warnAt: number;
    critAt: number;
    statusCpu: boolean;
    statusMem: boolean;
    statusNet: boolean;
  };
  security: {
    autoLockMinutes: number;
    lockOnMinimize: boolean;
  };
  /** Quake mode: a global hotkey shows / hides the window. */
  quake: {
    /** "Ctrl+`", "Super+T"…; empty turns it off. */
    hotkey: string;
    /** Drop down from the top of the screen, full width, over other windows. */
    dropdown: boolean;
    heightPercent: number;
  };
  /** Environment sets (dev / stage / prod) a tab can use. */
  environments: EnvSet[];
  /** Own live templates of the SQL console (`sel` → `SELECT * FROM …`). */
  sqlTemplates: SqlTemplate[];
  db: {
    /** A statement waits for a lock at most this long (0: no limit): no queue builds up behind it. */
    lockTimeoutSeconds: number;
    /** An open transaction with nothing running is rolled back after this long (0: never). */
    idleTransactionSeconds: number;
  };
  /** Shortcut overrides: action id → combos (empty array = unbound). */
  keybindings: Record<string, string[]>;
  /** Bumped when a migration changes saved values (see `fromFile`). */
  configVersion: number;
}

export const defaultConfig: Config = {
  appearance: {
    language: "auto",
    theme: "catppuccin-mocha",
    fontFamily: '"JetBrains Mono", "Cascadia Code", "Fira Code", Menlo, Consolas, monospace',
    fontSize: 14,
    fontWeight: "normal",
    fontWeightBold: "bold",
    lineHeight: 1.2,
    letterSpacing: 0,
    cursorStyle: "bar",
    cursorBlink: true,
    cursorWidth: 2,
    cursorInactiveStyle: "outline",
    padding: 8,
    minimumContrastRatio: 1,
    boldIsBright: false,
    opacity: 1,
    uiScale: 1,
    roundedCorners: true,
    gpu: "auto",
    animations: true,
  },
  terminal: {
    defaultShell: "",
    startDirectory: "",
    scrollback: 10000,
    wordSeparators: " ()[]{}',\"`│",
    bell: "visual",
    copyOnSelect: false,
    trimOnCopy: true,
    rightClick: "menu",
    linkModifier: "ctrl",
    confirmMultilinePaste: true,
    optionKey: "auto",
    clickMovesCursor: true,
    hideSecrets: true,
    notifyAfterSeconds: 10,
    promptChips: true,
    confirmClose: true,
    restoreSession: true,
    tabTitle: "process",
    newTabPosition: "end",
    shellIntegration: true,
    sshIntegration: true,
  },
  blocks: { enabled: true, clickToSelect: true, stickyHeader: true },
  suggest: {
    enabled: true,
    ghostText: true,
    autoShow: false,
    acceptKey: "capslock",
    maxItems: 8,
    history: true,
    specs: true,
    paths: true,
    snippets: true,
    highlight: true,
    corrections: true,
    unknownCommands: true,
  },
  ssh: { keepaliveSeconds: 15, connectTimeout: 15, defaultUser: "" },
  sftp: { showHidden: false, conflict: "rename" },
  vnc: { grabKeyboard: true },
  monitor: {
    intervalMs: 1500,
    warnAt: 60,
    critAt: 85,
    statusCpu: true,
    statusMem: true,
    statusNet: true,
  },
  security: { autoLockMinutes: 15, lockOnMinimize: false },
  quake: { hotkey: "", dropdown: true, heightPercent: 45 },
  environments: [],
  sqlTemplates: [],
  db: { lockTimeoutSeconds: 5, idleTransactionSeconds: 60 },
  keybindings: {},
  configVersion: 1,
};

const isObject = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === "object" && !Array.isArray(v);

/**
 * Overlays `value` on `base`. Values of the wrong type are ignored, so a
 * hand-edited file cannot break the app. Unknown keys are kept.
 */
export function mergeDeep<T>(base: T, value: unknown): T {
  if (!isObject(base) || !isObject(value)) {
    if (value === undefined || value === null) return base;
    if (typeof base === typeof value || base === undefined) return value as T;
    return base;
  }
  const out: Record<string, unknown> = { ...base };
  for (const [k, v] of Object.entries(value)) {
    out[k] = k in base ? mergeDeep((base as Record<string, unknown>)[k], v) : v;
  }
  return out as T;
}

/** Reads a dotted path such as "appearance.lineHeight". */
export function getPath(obj: unknown, path: string): unknown {
  return path.split(".").reduce<unknown>((o, k) => (isObject(o) ? o[k] : undefined), obj);
}

/** Returns a copy of `obj` with the dotted path set to `value`. */
export function setPath<T>(obj: T, path: string, value: unknown): T {
  const [head, ...rest] = path.split(".");
  const src = (isObject(obj) ? obj : {}) as Record<string, unknown>;
  return { ...src, [head]: rest.length ? setPath(src[head], rest.join("."), value) : value } as T;
}
