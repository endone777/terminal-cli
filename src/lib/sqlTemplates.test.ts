import { describe, expect, it } from "vitest";

import { allTemplates, BUILTIN_TEMPLATES, matchTemplates, templatePreview } from "./sqlTemplates";

describe("sql templates", () => {
  it("expands sel first, longer abbreviations after", () => {
    const found = matchTemplates(BUILTIN_TEMPLATES, "sel").map((t) => t.abbr);
    expect(found[0]).toBe("sel");
    expect(found).toContain("selw");
    expect(matchTemplates(BUILTIN_TEMPLATES, "SEL")[0].abbr).toBe("sel");
    expect(templatePreview(BUILTIN_TEMPLATES[0].body)).toBe("SELECT * FROM table");
  });

  it("own templates come first and replace built-ins of the same name", () => {
    const all = allTemplates([
      { abbr: "sel", body: "SELECT id FROM ${t}", description: "mine" },
      { abbr: "", body: "ignored", description: "" },
    ]);
    expect(all.filter((t) => t.abbr === "sel")).toEqual([
      { abbr: "sel", body: "SELECT id FROM ${t}", description: "mine" },
    ]);
    expect(all.some((t) => t.body === "ignored")).toBe(false);
  });
});
