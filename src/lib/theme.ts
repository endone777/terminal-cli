import type { ITheme } from "@xterm/xterm";

import catppuccin from "@/themes/catppuccin-mocha.json";
import dracula from "@/themes/dracula.json";
import nord from "@/themes/nord.json";
import oneDark from "@/themes/one-dark.json";
import solarizedLight from "@/themes/solarized-light.json";

const ANSI_KEYS = [
  "black",
  "red",
  "green",
  "yellow",
  "blue",
  "magenta",
  "cyan",
  "white",
  "brightBlack",
  "brightRed",
  "brightGreen",
  "brightYellow",
  "brightBlue",
  "brightMagenta",
  "brightCyan",
  "brightWhite",
] as const;

const UI_KEYS = [
  "bg",
  "surface",
  "surface2",
  "border",
  "text",
  "textMuted",
  "accent",
  "accent2",
  "success",
  "warning",
  "danger",
] as const;

export type UiKey = (typeof UI_KEYS)[number];

export interface Theme {
  id: string;
  name: string;
  type: "dark" | "light";
  terminal: Required<Pick<ITheme, "background" | "foreground" | "cursor">> & ITheme;
  ui: Record<UiKey, string>;
}

export const builtinThemes: Theme[] = [
  catppuccin,
  dracula,
  nord,
  oneDark,
  solarizedLight,
] as Theme[];

const isColor = (v: unknown): v is string => typeof v === "string" && /^#[0-9a-f]{3,8}$/i.test(v);

/** Validates a user theme; missing optional colors fall back to the default theme. */
export function parseTheme(raw: unknown): Theme | null {
  if (!raw || typeof raw !== "object") return null;
  const t = raw as Partial<Theme>;
  if (typeof t.id !== "string" || typeof t.name !== "string" || !t.terminal || !t.ui) return null;
  const base = builtinThemes[0];
  const src = t.terminal as unknown as Record<string, unknown>;
  const terminal: Record<string, string> = {
    ...(base.terminal as unknown as Record<string, string>),
  };
  for (const k of [
    "background",
    "foreground",
    "cursor",
    "cursorAccent",
    "selectionBackground",
    ...ANSI_KEYS,
  ]) {
    if (isColor(src[k])) terminal[k] = src[k];
  }
  const ui = { ...base.ui };
  for (const k of UI_KEYS) {
    const v = (t.ui as Record<string, unknown>)[k];
    if (isColor(v)) ui[k] = v;
  }
  return {
    id: t.id,
    name: t.name,
    type: t.type === "light" ? "light" : "dark",
    terminal: terminal as unknown as Theme["terminal"],
    ui,
  };
}

/** Exposes UI colors as CSS variables (`--ui-accent`, ...) consumed by Tailwind. */
export function applyThemeToDocument(theme: Theme) {
  const root = document.documentElement;
  for (const k of UI_KEYS) {
    root.style.setProperty(
      `--ui-${k.replace(/[A-Z0-9]/g, (c) => "-" + c.toLowerCase())}`,
      theme.ui[k],
    );
  }
  root.style.setProperty("--term-bg", theme.terminal.background);
  root.style.colorScheme = theme.type;
}
