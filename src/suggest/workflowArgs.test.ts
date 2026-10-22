import { describe, expect, it } from "vitest";

import type { Snippet } from "@/lib/ipc";

import { argsOf, BUILTIN_ARGS, formatChoices, parseChoices } from "./workflowArgs";

const snippet = (command: string, args: Snippet["args"]): Snippet => ({
  id: "1",
  name: "",
  command,
  description: "",
  tags: [],
  uses: 0,
  args,
});

describe("workflow arguments", () => {
  it("merges the snippet's own descriptions with built-in choices", () => {
    const cmd = "git checkout {{branch}} && docker logs {{container}} --since {{since}}";
    const own = snippet(cmd, [
      { name: "container", description: "App", default: "", options: ["web", "db"], source: "" },
      { name: "since", description: "", default: "10m", options: [], source: "" },
    ]);
    const args = argsOf(cmd, [own], "ru");
    expect(
      args.map((a) => [a.name, a.description, a.default, a.source, a.options, a.builtin]),
    ).toEqual([
      ["branch", "Ветка git", "", BUILTIN_ARGS.branch.source, [], true],
      // Own fixed choices replace the built-in docker listing.
      ["container", "App", "", "", ["web", "db"], false],
      ["since", "", "10m", "", [], false],
    ]);
    // A recipe or unknown command: only built-ins.
    expect(argsOf("ls {{dir}}", [], "en")[0]).toMatchObject({
      description: "Folder",
      builtin: true,
    });
  });

  it("reads and writes choices as a list or a command", () => {
    expect(parseChoices(" a, b ,, c ")).toEqual({ options: ["a", "b", "c"], source: "" });
    expect(parseChoices("$ git tag")).toEqual({ options: [], source: "git tag" });
    expect(formatChoices({ options: ["x", "y"], source: "" })).toBe("x, y");
    expect(formatChoices({ options: [], source: "git tag" })).toBe("$ git tag");
  });
});
