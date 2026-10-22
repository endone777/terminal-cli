import { describe, expect, it } from "vitest";

import { keysymOf } from "./keysym";

const k = (key: string, code = "") => keysymOf({ key, code });

describe("keysymOf", () => {
  it("maps characters, named keys and modifiers", () => {
    expect(k("a", "KeyA")).toBe(0x61);
    expect(k("A", "KeyA")).toBe(0x41);
    expect(k("é")).toBe(0xe9);
    expect(k("ж", "KeySemicolon")).toBe(0x01000436);
    expect(k(" ", "Space")).toBe(0x20);
    expect(k("Enter", "Enter")).toBe(0xff0d);
    expect(k("Enter", "NumpadEnter")).toBe(0xff0d);
    expect(k("F1")).toBe(0xffbe);
    expect(k("F12")).toBe(0xffc9);
    expect(k("Control", "ControlRight")).toBe(0xffe4);
    expect(k("Shift", "ShiftLeft")).toBe(0xffe1);
    expect(k("5", "Numpad5")).toBe(0xffb5);
    expect(k("Dead", "Quote")).toBeNull();
    expect(k("Unidentified")).toBeNull();
  });
});
