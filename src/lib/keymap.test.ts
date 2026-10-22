import { describe, expect, it } from "vitest";

import { controlChar, eventCombo } from "./keymap";

const ev = (p: Partial<KeyboardEvent>) =>
  ({
    ctrlKey: false,
    altKey: false,
    shiftKey: false,
    metaKey: false,
    key: "",
    code: "",
    ...p,
  }) as KeyboardEvent;

describe("keymap", () => {
  it("gives control characters for Ctrl+letter under a non-Latin layout", () => {
    expect(controlChar(ev({ ctrlKey: true, code: "KeyU", key: "г" }))).toBe("\x15");
    expect(controlChar(ev({ ctrlKey: true, code: "KeyC", key: "с" }))).toBe("\x03");
    // Latin keys stay with xterm; Ctrl+Shift is a shortcut, not a control character.
    expect(controlChar(ev({ ctrlKey: true, code: "KeyU", key: "u" }))).toBeNull();
    expect(controlChar(ev({ ctrlKey: true, shiftKey: true, code: "KeyC", key: "С" }))).toBeNull();
  });

  it("matches shortcuts on the physical key, or the character without one", () => {
    expect(eventCombo(ev({ ctrlKey: true, code: "KeyR", key: "к" }))).toBe("Ctrl+R");
    expect(eventCombo(ev({ ctrlKey: true, code: "", key: "r" }))).toBe("Ctrl+R");
  });
});
