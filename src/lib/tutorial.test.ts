import { describe, expect, it } from "vitest";

import { hasKey } from "@/i18n";
import { STEPS, type Snapshot } from "./tutorialSteps";

const base: Snapshot = {
  tabs: 1,
  tabOrder: "a",
  panes: 1,
  activePane: "p1",
  broadcast: false,
  search: false,
  palette: null,
  history: false,
  sidebar: false,
  closed: 0,
  commands: 0,
  multiline: 0,
  selectedBlocks: 0,
  ratios: "",
};
const step = (id: string) => STEPS.find((s) => s.id === id)!;

describe("tutorial steps", () => {
  it("every step has its texts", () => {
    for (const s of STEPS) {
      expect(hasKey(`tutorial.${s.id}.title`), s.id).toBe(true);
      expect(hasKey(`tutorial.${s.id}.body`), s.id).toBe(true);
    }
  });

  it("notice what the user did", () => {
    expect(step("run").done!({ ...base, commands: 1 }, base, [])).toBe(true);
    expect(step("run").done!(base, base, [])).toBe(false);
    expect(step("split").done!({ ...base, panes: 2 }, base, [])).toBe(true);
    expect(
      step("moveTab").done!(
        { ...base, tabs: 2, tabOrder: "b,a" },
        { ...base, tabs: 2, tabOrder: "a,b" },
        [],
      ),
    ).toBe(true);
    // A new tab is not a move.
    expect(step("moveTab").done!({ ...base, tabs: 2, tabOrder: "a,b" }, base, [])).toBe(false);
  });

  it("broadcast needs on, then off", () => {
    const on = { ...base, broadcast: true };
    const b = step("broadcast").done!;
    expect(b(on, base, [base, on])).toBe(false);
    expect(b(base, base, [base, on, base])).toBe(true);
    expect(b(base, base, [base])).toBe(false);
  });

  it("reopen needs something closed and brought back", () => {
    const r = step("reopen").done!;
    const closed = { ...base, closed: 1 };
    expect(r(closed, base, [base, closed])).toBe(false);
    expect(r(base, base, [base, closed, base])).toBe(true);
  });
});
