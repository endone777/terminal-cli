import { describe, expect, it } from "vitest";

import { commandOf, isShellBlock, parseInline, parseMarkdown } from "./markdown";

describe("markdown", () => {
  it("parses notebook blocks", () => {
    const md = [
      "# Title #",
      "",
      "Some *text* with `code`",
      "and a [link](https://x.y).",
      "",
      "- one",
      "- two",
      "  continued",
      "1. first",
      "> quote",
      "---",
      "```bash",
      "uptime",
      "df -h",
      "```",
      "```",
      "unclosed",
    ].join("\n");
    const b = parseMarkdown(md);
    expect(b.map((x) => x.t)).toEqual([
      "heading",
      "para",
      "list",
      "list",
      "quote",
      "rule",
      "code",
      "code",
    ]);
    expect(b[0]).toEqual({ t: "heading", level: 1, v: [{ t: "text", v: "Title" }] });
    expect(b[1]).toEqual({
      t: "para",
      v: [
        { t: "text", v: "Some " },
        { t: "em", v: [{ t: "text", v: "text" }] },
        { t: "text", v: " with " },
        { t: "code", v: "code" },
        { t: "text", v: " and a " },
        { t: "link", v: [{ t: "text", v: "link" }], href: "https://x.y" },
        { t: "text", v: "." },
      ],
    });
    expect(b[2]).toMatchObject({ ordered: false });
    expect((b[2] as { items: unknown[] }).items).toHaveLength(2);
    expect(b[6]).toEqual({ t: "code", lang: "bash", v: "uptime\ndf -h", line: 11 });
    expect(b[7]).toMatchObject({ lang: "", v: "unclosed" });
  });

  it("keeps snake_case and escapes as text", () => {
    expect(parseInline("run my_script_name now \\*not em\\*")).toEqual([
      { t: "text", v: "run my_script_name now *not em*" },
    ]);
    expect(parseInline("**bold** end")[0]).toEqual({ t: "bold", v: [{ t: "text", v: "bold" }] });
  });

  it("knows which blocks run and what they run", () => {
    expect(isShellBlock("bash") && isShellBlock("") && !isShellBlock("json")).toBe(true);
    expect(commandOf({ lang: "console", v: "$ ls -la\ntotal 0\n$ pwd\n/home" })).toBe(
      "ls -la\npwd",
    );
    expect(commandOf({ lang: "bash", v: "  make\n" })).toBe("make");
  });
});
