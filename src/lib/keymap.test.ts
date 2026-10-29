import { describe, expect, it } from "vitest";

import {
  controlChar,
  defaultPasteKeys,
  eventCombo,
  layoutHint,
  normalizeCombo,
  optionIsMeta,
} from "./keymap";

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

  it("decides per key whether Option is Meta", () => {
    const k = (key: string) => ({ key });
    // US: Option+B gives ∫, so it is Meta (word back); German: Option+L gives @.
    expect(optionIsMeta(k("∫"), "auto", false, false)).toBe(true);
    expect(optionIsMeta(k("@"), "auto", false, true)).toBe(false);
    expect(optionIsMeta(k("|"), "auto", false, false)).toBe(false);
    // Dead keys (Option+N → ~) compose only on a layout known to be non-US.
    expect(optionIsMeta(k("Dead"), "auto", false, false)).toBe(true);
    expect(optionIsMeta(k("Dead"), "auto", false, true)).toBe(false);
    // Arrows and the like stay Meta whatever the mode: Option+Left moves by words.
    expect(optionIsMeta(k("ArrowLeft"), "chars", true, true)).toBe(true);
    expect(optionIsMeta(k("@"), "meta", false, true)).toBe(true);
    expect(optionIsMeta(k("∫"), "chars", false, false)).toBe(false);
    expect(optionIsMeta(k("@"), "left", false, true)).toBe(true);
    expect(optionIsMeta(k("@"), "left", true, true)).toBe(false);
  });

  it("tells a non-US Latin layout from plain keystrokes", () => {
    expect(layoutHint(ev({ code: "KeyY", key: "z" }))).toBe(true);
    expect(layoutHint(ev({ code: "Semicolon", key: "ö" }))).toBe(true);
    expect(layoutHint(ev({ code: "Semicolon", key: ";" }))).toBe(false);
    expect(layoutHint(ev({ code: "KeyA", key: "a" }))).toBeNull();
    // Cyrillic says nothing about the Latin layout; neither do shortcuts.
    expect(layoutHint(ev({ code: "Semicolon", key: "ж" }))).toBeNull();
    expect(layoutHint(ev({ code: "KeyY", key: "z", ctrlKey: true }))).toBeNull();
  });

  it("leaves plain Ctrl+V to the terminal outside macOS", () => {
    expect(defaultPasteKeys(false)).toEqual(["Ctrl+Shift+V", "Shift+Insert"]);
    expect(defaultPasteKeys(true)).toEqual(["Meta+V"]);
    // The combos match what eventCombo makes of the keystrokes.
    expect(eventCombo(ev({ shiftKey: true, code: "Insert", key: "Insert" }))).toBe(
      normalizeCombo("Shift+Insert"),
    );
    expect(eventCombo(ev({ ctrlKey: true, shiftKey: true, code: "KeyV", key: "V" }))).toBe(
      normalizeCombo("Ctrl+Shift+V"),
    );
  });
});
