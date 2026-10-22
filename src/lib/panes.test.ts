import { describe, expect, it } from "vitest";
import { leaf, leaves, neighbor, removeLeaf, setRatio, splitLeaf, type PaneNode } from "./panes";

describe("pane tree", () => {
  it("splits and removes leaves", () => {
    let root: PaneNode = leaf("a");
    root = splitLeaf(root, "a", "row", "b");
    root = splitLeaf(root, "b", "column", "c");
    expect(leaves(root)).toEqual(["a", "b", "c"]);
    root = removeLeaf(root, "b")!;
    expect(leaves(root)).toEqual(["a", "c"]);
    expect(removeLeaf(leaf("x"), "x")).toBeNull();
  });

  it("clamps ratio", () => {
    const root = splitLeaf(leaf("a"), "a", "row", "b");
    const r = setRatio(root, root.id, 2);
    expect(r.kind === "split" && r.ratio).toBe(0.9);
  });

  it("finds neighbors geometrically", () => {
    // a | (b / c)
    let root: PaneNode = splitLeaf(leaf("a"), "a", "row", "b");
    root = splitLeaf(root, "b", "column", "c");
    expect(neighbor(root, "a", "right")).toBe("b");
    expect(neighbor(root, "c", "left")).toBe("a");
    expect(neighbor(root, "b", "down")).toBe("c");
    expect(neighbor(root, "c", "up")).toBe("b");
    expect(neighbor(root, "a", "left")).toBeNull();
  });
});
