import { describe, expect, it } from "vitest";

import {
  analyze,
  keystrokesFor,
  searchByDescription,
  suggest,
  tokenize,
  type Sources,
} from "./engine";

const src = (over: Partial<Sources> = {}): Sources => ({
  locale: "ru",
  history: [],
  snippets: [],
  paths: null,
  ...over,
});

describe("tokenize/analyze", () => {
  it("handles quotes, escapes and pipelines", () => {
    expect(tokenize(`echo "a b" c\\ d`).tokens.map((t) => t.text)).toEqual(["echo", "a b", "c d"]);
    const a = analyze("cat x | sudo git che");
    expect(a.words).toEqual(["git"]);
    expect(a.current.text).toBe("che");
    expect(analyze("git commit -m ").expectsValue).toBe(true);
    expect(analyze("docker compose up ").node?.name).toBe("up");
  });
});

describe("suggest", () => {
  it("completes subcommands with Russian descriptions", () => {
    const { items } = suggest("git che", src());
    expect(items[0]).toMatchObject({
      kind: "subcommand",
      line: "git checkout ",
      description: "Переключить ветку или восстановить файлы",
    });
  });

  it("completes options and skips used ones", () => {
    const lines = suggest("ls -l -", src()).items.map((i) => i.line);
    expect(lines).toContain("ls -l -a ");
    expect(lines).not.toContain("ls -l -l ");
  });

  it("ranks history and offers ghost text", () => {
    const r = suggest(
      "git p",
      src({
        history: [
          { command: "git push origin main", score: 3 },
          { command: "git pull", score: 1 },
        ],
      }),
    );
    expect(r.items[0].line).toBe("git push origin main");
    expect(r.ghost).toBe("ush origin main");
  });

  it("completes paths with escaping, dirs end with a slash", () => {
    const paths = [
      { name: "my docs", dir: true },
      { name: "main.rs", dir: false },
      { name: "Cargo.toml", dir: false },
    ];
    const lines = suggest("cat m", src({ paths })).items.map((i) => i.line);
    expect(lines).toEqual(expect.arrayContaining(["cat my\\ docs/", "cat main.rs "]));
    expect(suggest("cd m", src({ paths })).items.map((i) => i.line)).toEqual(["cd my\\ docs/"]);
    expect(suggest("git ", src({ paths })).items.every((i) => i.kind !== "file")).toBe(true);
  });

  it("finds commands by description with #", () => {
    const r = suggest("# занятые порты", src());
    expect(r.items.map((i) => i.line)).toContain("sudo ss -tulpn");
    expect(r.items.length).toBeGreaterThan(1);
    const en = searchByDescription("largest files", { locale: "en", snippets: [] });
    expect(en[0].kind).toBe("recipe");
    expect(en[0].needsInput).toBe(true);
  });

  it("includes snippets", () => {
    const snippets = [
      {
        id: "1",
        name: "deploy",
        command: "make deploy ENV=prod",
        description: "выкатить в прод",
        tags: [],
      },
    ];
    expect(suggest("make d", src({ snippets })).items[0]).toMatchObject({
      kind: "snippet",
      snippetId: "1",
    });
    expect(searchByDescription("выкатить", { locale: "ru", snippets })[0].kind).toBe("snippet");
  });
});

describe("keystrokesFor", () => {
  it("edits by common prefix", () => {
    expect(keystrokesFor("git che", "git checkout ")).toBe("ckout ");
    expect(keystrokesFor("# порты", "ss -tulpn")).toBe("\x7f".repeat(7) + "ss -tulpn");
    expect(keystrokesFor("ls ж", "ls жук")).toBe("ук");
  });

  it("treats aliases as what they stand for", () => {
    const aliases = new Map([
      ["g", "git"],
      ["ll", "ls -alF"],
      ["gco", "git checkout"],
      ["k", "sudo kubectl"],
    ]);
    const src = { locale: "en" as const, history: [], snippets: [], paths: null, aliases };
    // Subcommands and options of the aliased command.
    expect(suggest("g chec", src).items.map((s) => s.line)).toContain("g checkout ");
    expect(suggest("gco -", src).items.some((s) => s.kind === "option")).toBe(true);
    expect(suggest("k ge", src).items.map((s) => s.line)).toContain("k get ");
    // Alias names complete, and a typed alias offers its expansion.
    const names = suggest("l", src).items.filter((s) => s.kind === "alias");
    expect(names.map((s) => [s.line, s.description])).toEqual([["ll ", "ls -alF"]]);
    expect(suggest("ll", src).items[0]).toMatchObject({ kind: "alias", line: "ls -alF " });
    // Without aliases nothing changes.
    expect(suggest("g chec", { ...src, aliases: undefined }).items).toEqual([]);
  });
});
