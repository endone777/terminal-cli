import { describe, expect, it } from "vitest";

import { pastePlan } from "./paste";

const shell = { bracketed: true, atPrompt: true, confirm: true };

describe("pastePlan", () => {
  it("drops the newline of a single line so it does not run", () => {
    expect(pastePlan("ls -la\n", shell)).toEqual({ text: "ls -la", confirm: false });
    expect(pastePlan("ls -la\r\n", shell)).toEqual({ text: "ls -la", confirm: false });
    expect(pastePlan("ls \n  \n", shell)).toEqual({ text: "ls ", confirm: false });
    // Without bracketed paste a newline would be Enter, even outside a prompt.
    const raw = { bracketed: false, atPrompt: false, confirm: true };
    expect(pastePlan("rm -rf build\n", raw)).toEqual({ text: "rm -rf build", confirm: false });
  });

  it("keeps the newline for a full-screen app with bracketed paste", () => {
    const vim = { bracketed: true, atPrompt: false, confirm: true };
    expect(pastePlan("foo\n", vim)).toEqual({ text: "foo\n", confirm: false });
  });

  it("confirms several lines, trailing newline included", () => {
    expect(pastePlan("a\nb\n", shell)).toEqual({ text: "a\nb\n", confirm: true });
    expect(pastePlan("a\rb", shell)).toEqual({ text: "a\rb", confirm: true });
    expect(pastePlan("a\nb", { ...shell, confirm: false })).toEqual({
      text: "a\nb",
      confirm: false,
    });
  });

  it("leaves a plain line alone", () => {
    expect(pastePlan("echo hi", shell)).toEqual({ text: "echo hi", confirm: false });
  });
});
