import { describe, expect, it } from "vitest";

import type { Folder, Host } from "@/lib/ipc";

import { allHosts, arranged, buildTree, gridOf } from "./folderTree";
import { leaves } from "./panes";

const host = (id: string, group: string, position = 0) =>
  ({ id, name: id, group, host: `${id}.x`, position }) as Host;
const folder = (path: string, position = 0) => ({ path, position }) as Folder;

describe("folder tree", () => {
  it("nests folders from paths and keeps host order", () => {
    const tree = buildTree(
      [folder("Work"), folder("Lab", -1), folder("Work/A/prod")],
      [
        host("b", "Work/A/prod", 1),
        host("a", "Work/A/prod", 0),
        host("root", ""),
        host("x", "Old"),
      ],
    );
    expect(tree.hosts.map((h) => h.id)).toEqual(["root"]);
    // Lab has a lower position; "Old" exists only through its host.
    expect(tree.children.map((c) => c.path)).toEqual(["Lab", "Old", "Work"]);
    const work = tree.children[2];
    expect(work.children[0].path).toBe("Work/A");
    expect(work.children[0].folder).toBeNull();
    expect(work.children[0].children[0].hosts.map((h) => h.id)).toEqual(["a", "b"]);
    expect(allHosts(work).map((h) => h.id)).toEqual(["a", "b"]);
  });

  it("orders hosts after a drop", () => {
    expect(arranged(["a", "b", "c"], "c", "a", false)).toEqual(["c", "a", "b"]);
    expect(arranged(["a", "b", "c"], "a", "b", true)).toEqual(["b", "a", "c"]);
    expect(arranged(["a", "b"], "z", null, false)).toEqual(["a", "b", "z"]);
    expect(arranged(["a", "b"], "z", "b", false)).toEqual(["a", "z", "b"]);
  });

  it("lays panes out in an even grid", () => {
    const g = gridOf(["1", "2", "3"]);
    expect(leaves(g)).toEqual(["1", "2", "3"]);
    expect(g).toMatchObject({
      dir: "column",
      ratio: 0.5,
      a: { dir: "row", ratio: 0.5 },
      b: { kind: "leaf" },
    });
    expect(gridOf(["only"])).toEqual({ kind: "leaf", id: "only" });
  });
});
