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

/** ^A…^Z for Ctrl+letter when the key produced a non-Latin character (e.g. "г" for U). */
export function controlChar(e: KeyboardEvent): string | null {
  if (!e.ctrlKey || e.altKey || e.metaKey || e.shiftKey) return null;
  const m = /^Key([A-Z])$/.exec(e.code);
  if (!m || /^[a-z]$/i.test(e.key) || e.key.length !== 1) return null;
  return String.fromCharCode(m[1].charCodeAt(0) - 64);
}
