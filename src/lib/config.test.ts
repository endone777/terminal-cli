import { describe, expect, it } from "vitest";

import { defaultConfig, getPath, mergeDeep, setPath } from "./config";

describe("config", () => {
  it("merges partial and invalid files over defaults", () => {
    const merged = mergeDeep(defaultConfig, {
      appearance: { lineHeight: 1.5, fontSize: "huge" },
      terminal: { suggestions: false },
      custom: { x: 1 },
    });
    expect(merged.appearance.lineHeight).toBe(1.5);
    expect(merged.appearance.fontSize).toBe(14);
    expect(merged.suggest.enabled).toBe(true);
    expect((merged as unknown as { custom: { x: number } }).custom.x).toBe(1);
  });

  it("gets and sets dotted paths immutably", () => {
    const next = setPath(defaultConfig, "monitor.warnAt", 50);
    expect(getPath(next, "monitor.warnAt")).toBe(50);
    expect(defaultConfig.monitor.warnAt).toBe(60);
    expect(next.appearance).toBe(defaultConfig.appearance);
  });
});
