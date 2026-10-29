// Keyboard shortcuts. Combos are matched on `KeyboardEvent.code`, so they work
// regardless of the active keyboard layout (e.g. Russian).
import { isMac } from "@/lib/platform";

const CODE_NAMES: Record<string, string> = {
  Minus: "-",
  Equal: "=",
  BracketLeft: "[",
  BracketRight: "]",
  Comma: ",",
  Period: ".",
  Slash: "/",
  Backquote: "`",
  ArrowLeft: "Left",
  ArrowRight: "Right",
  ArrowUp: "Up",
  ArrowDown: "Down",
  NumpadAdd: "=",
  NumpadSubtract: "-",
};

function keyName(code: string): string {
  if (code.startsWith("Key")) return code.slice(3);
  if (code.startsWith("Digit")) return code.slice(5);
  return CODE_NAMES[code] ?? code;
}

/** Canonical combo string for an event, e.g. "Ctrl+Shift+T". */
export function eventCombo(e: KeyboardEvent): string {
  const parts: string[] = [];
  if (e.ctrlKey) parts.push("Ctrl");
  if (e.altKey) parts.push("Alt");
  if (e.shiftKey) parts.push("Shift");
  if (e.metaKey) parts.push("Meta");
  // No physical code (some remote / virtual keyboards): fall back to the character.
  parts.push(e.code ? keyName(e.code) : /^[a-z0-9]$/i.test(e.key) ? e.key.toUpperCase() : e.key);
  return parts.join("+");
}

/** Expands "Mod" to Meta on macOS and Ctrl elsewhere, and orders modifiers canonically. */
export function normalizeCombo(combo: string): string {
  const parts = combo.split("+").map((p) => (p === "Mod" ? (isMac ? "Meta" : "Ctrl") : p));
  const key = parts.pop()!;
  const order = ["Ctrl", "Alt", "Shift", "Meta"];
  return [...order.filter((m) => parts.includes(m)), key].join("+");
}

/** Human-readable label, using macOS symbols where appropriate. */
export function comboLabel(combo: string): string {
  const n = normalizeCombo(combo);
  if (!isMac) return n;
  return n.replace("Ctrl+", "⌃").replace("Alt+", "⌥").replace("Shift+", "⇧").replace("Meta+", "⌘");
}

/**
 * Help text names shortcuts the Windows / Linux way; on macOS the app takes
 * Cmd for them, so "Ctrl+Shift+P" reads "⇧⌘P". Ctrl+R, Ctrl+Tab, Ctrl+Space
 * and the like stay: they are Ctrl on every platform.
 */
export function macShortcuts(text: string): string {
  if (!isMac || !text.includes("Ctrl+")) return text;
  return text
    .replace(/Ctrl\+Shift\+([CV])\b/g, "⌘$1")
    .replace(/Ctrl\+Shift\+(?!Tab)/g, "⇧⌘")
    .replace(/Ctrl\+(?=[,=0-]|Enter|Delete|[BDFSV]\b)/g, "⌘");
}

/**
 * Default paste shortcuts. Elsewhere than macOS plain Ctrl+V stays with the
 * terminal: visual block in vim, quoted insert in readline.
 */
export function defaultPasteKeys(mac = isMac): string[] {
  return mac ? ["Meta+V"] : ["Ctrl+Shift+V", "Shift+Insert"];
}

/** ^A…^Z for Ctrl+letter when the key produced a non-Latin character (e.g. "г" for U). */
export function controlChar(e: KeyboardEvent): string | null {
  if (!e.ctrlKey || e.altKey || e.metaKey || e.shiftKey) return null;
  const m = /^Key([A-Z])$/.exec(e.code);
  if (!m || /^[a-z]$/i.test(e.key) || e.key.length !== 1) return null;
  return String.fromCharCode(m[1].charCodeAt(0) - 64);
}

/**
 * What the Option key does on macOS: "meta" sends Esc+key (Alt of readline,
 * Emacs), "chars" types what the layout puts there (@ [ { | ~ on German or
 * French layouts), "left" makes the left Option Meta and the right one type,
 * "auto" decides per key (see `optionIsMeta`).
 */
export type OptionKeyMode = "auto" | "meta" | "chars" | "left";

/**
 * Whether Option+key goes to the terminal as Meta rather than as the
 * character the layout types. Keys that type nothing (arrows, Backspace…)
 * always stay Meta, so Option+arrows keep moving by words.
 *
 * "auto": the US layout never types ASCII with Option (only ∫ ƒ © and the
 * like, which nobody types in a shell), while European layouts put @ [ ] { }
 * | \ ~ there. So an ASCII character is typed, anything else is Meta. Dead
 * keys (Option+N for ~ on many layouts) compose only when the layout is
 * known not to be US-like (`layoutHint`); on US they stay Meta (M-n, M-u…).
 */
export function optionIsMeta(
  e: Pick<KeyboardEvent, "key">,
  mode: OptionKeyMode,
  rightOption: boolean,
  nonUsLayout: boolean,
): boolean {
  if (e.key !== "Dead" && e.key.length !== 1) return true;
  if (mode === "meta") return true;
  if (mode === "chars") return false;
  if (mode === "left") return !rightOption;
  if (e.key === "Dead") return !nonUsLayout;
  return !/^[\x20-\x7e]$/.test(e.key);
}

/** US characters of punctuation keys that most other Latin layouts move. */
const US_PUNCT: Record<string, string> = {
  Semicolon: ";",
  Quote: "'",
  BracketLeft: "[",
  BracketRight: "]",
  Minus: "-",
  Slash: "/",
};

/**
 * What a plain keystroke tells about the active Latin layout: true for a
 * non-US one (z on KeyY, ö on Semicolon, a on KeyQ), false for a US-like one,
 * null when it says nothing (most letters, Cyrillic, modifiers held).
 */
export function layoutHint(e: KeyboardEvent): boolean | null {
  if (e.ctrlKey || e.altKey || e.metaKey || e.key.length !== 1) return null;
  const k = e.key.toLowerCase();
  // Latin letters and Latin-1 / Extended-A/B ones (ö, é, ø, ł…) only.
  if (!/^[\x21-\x7e\u00c0-\u024f]$/.test(k)) return null;
  const letter = /^Key([A-Z])$/.exec(e.code);
  if (letter) return k === letter[1].toLowerCase() ? null : true;
  const us = US_PUNCT[e.code];
  if (us && !e.shiftKey) return k !== us;
  return null;
}
