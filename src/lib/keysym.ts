// Browser keyboard events → X11 keysyms, as the RFB protocol expects.

const NAMED: Record<string, number> = {
  Backspace: 0xff08,
  Tab: 0xff09,
  Enter: 0xff0d,
  Escape: 0xff1b,
  Delete: 0xffff,
  Home: 0xff50,
  ArrowLeft: 0xff51,
  ArrowUp: 0xff52,
  ArrowRight: 0xff53,
  ArrowDown: 0xff54,
  PageUp: 0xff55,
  PageDown: 0xff56,
  End: 0xff57,
  Insert: 0xff63,
  Pause: 0xff13,
  ScrollLock: 0xff14,
  PrintScreen: 0xff61,
  ContextMenu: 0xff67,
  NumLock: 0xff7f,
  CapsLock: 0xffe5,
  AltGraph: 0xfe03,
};

/** Left / right modifier keysyms, by `KeyboardEvent.code`. */
const MODIFIERS: Record<string, number> = {
  ShiftLeft: 0xffe1,
  ShiftRight: 0xffe2,
  ControlLeft: 0xffe3,
  ControlRight: 0xffe4,
  AltLeft: 0xffe9,
  AltRight: 0xffea,
  MetaLeft: 0xffeb,
  MetaRight: 0xffec,
  OSLeft: 0xffeb,
  OSRight: 0xffec,
};

/** The keysym of a key event, or null for keys that have none (dead keys, IME). */
export function keysymOf(e: Pick<KeyboardEvent, "key" | "code">): number | null {
  if (MODIFIERS[e.code]) return MODIFIERS[e.code];
  if (e.key === "Shift") return 0xffe1;
  if (e.key === "Control") return 0xffe3;
  if (e.key === "Alt") return 0xffe9;
  if (e.key === "Meta") return 0xffeb;
  if (NAMED[e.key]) return NAMED[e.key];
  const f = /^F([1-9]|1[0-9]|2[0-4])$/.exec(e.key);
  if (f) return 0xffbe + Number(f[1]) - 1;
  // Keypad keys send their keypad keysym so apps can tell them apart.
  if (e.code.startsWith("Numpad") && e.key.length === 1) {
    if (/[0-9]/.test(e.key)) return 0xffb0 + Number(e.key);
    const pad: Record<string, number> = {
      "*": 0xffaa,
      "+": 0xffab,
      "-": 0xffad,
      ".": 0xffae,
      "/": 0xffaf,
    };
    if (pad[e.key]) return pad[e.key];
  }
  if (e.code === "NumpadEnter") return 0xff8d;
  const chars = [...e.key];
  if (chars.length !== 1) return null;
  const cp = chars[0].codePointAt(0)!;
  // Latin-1 keysyms equal the code point; everything else is Unicode + 0x01000000.
  if ((cp >= 0x20 && cp <= 0x7e) || (cp >= 0xa0 && cp <= 0xff)) return cp;
  return 0x01000000 + cp;
}

/** Ctrl+Alt+Del as press/release pairs. */
export const CTRL_ALT_DEL: [number, boolean][] = [
  [0xffe3, true],
  [0xffe9, true],
  [0xffff, true],
  [0xffff, false],
  [0xffe9, false],
  [0xffe3, false],
];
