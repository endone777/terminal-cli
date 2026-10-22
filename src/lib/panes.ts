// Pure helpers for the split-pane tree of a tab.

export type SplitDir = "row" | "column";

export type PaneNode =
  | { kind: "leaf"; id: string }
  | { kind: "split"; id: string; dir: SplitDir; ratio: number; a: PaneNode; b: PaneNode };

let counter = 0;
export const newId = (prefix: string) =>
  `${prefix}-${Date.now().toString(36)}-${(counter++).toString(36)}`;

export const leaf = (id = newId("pane")): PaneNode => ({ kind: "leaf", id });

export function leaves(node: PaneNode): string[] {
  return node.kind === "leaf" ? [node.id] : [...leaves(node.a), ...leaves(node.b)];
}

/** Replaces leaf `target` with a split holding it and `newLeafId`. */
export function splitLeaf(
  node: PaneNode,
  target: string,
  dir: SplitDir,
  newLeafId: string,
): PaneNode {
  if (node.kind === "leaf") {
    if (node.id !== target) return node;
    return { kind: "split", id: newId("split"), dir, ratio: 0.5, a: node, b: leaf(newLeafId) };
  }
  return {
    ...node,
    a: splitLeaf(node.a, target, dir, newLeafId),
    b: splitLeaf(node.b, target, dir, newLeafId),
  };
}

/** Removes leaf `target`; its sibling takes the parent's place. Returns null if the tree becomes empty. */
export function removeLeaf(node: PaneNode, target: string): PaneNode | null {
  if (node.kind === "leaf") return node.id === target ? null : node;
  const a = removeLeaf(node.a, target);
  const b = removeLeaf(node.b, target);
  if (!a) return b;
  if (!b) return a;
  return a === node.a && b === node.b ? node : { ...node, a, b };
}

export function setRatio(node: PaneNode, splitId: string, ratio: number): PaneNode {
  if (node.kind === "leaf") return node;
  if (node.id === splitId) return { ...node, ratio: Math.min(0.9, Math.max(0.1, ratio)) };
  return { ...node, a: setRatio(node.a, splitId, ratio), b: setRatio(node.b, splitId, ratio) };
}

type Rect = { x: number; y: number; w: number; h: number };

function layout(node: PaneNode, r: Rect, out: Map<string, Rect>) {
  if (node.kind === "leaf") {
    out.set(node.id, r);
    return;
  }
  if (node.dir === "row") {
    const w = r.w * node.ratio;
    layout(node.a, { ...r, w }, out);
    layout(node.b, { ...r, x: r.x + w, w: r.w - w }, out);
  } else {
    const h = r.h * node.ratio;
    layout(node.a, { ...r, h }, out);
    layout(node.b, { ...r, y: r.y + h, h: r.h - h }, out);
  }
}

/** Finds the nearest pane in a direction from `from`, using normalized geometry. */
export function neighbor(
  root: PaneNode,
  from: string,
  dir: "left" | "right" | "up" | "down",
): string | null {
  const rects = new Map<string, Rect>();
  layout(root, { x: 0, y: 0, w: 1, h: 1 }, rects);
  const cur = rects.get(from);
  if (!cur) return null;
  const cx = cur.x + cur.w / 2;
  const cy = cur.y + cur.h / 2;
  const eps = 1e-6;
  let best: string | null = null;
  let bestDist = Infinity;
  for (const [id, r] of rects) {
    if (id === from) continue;
    const ok =
      dir === "left"
        ? r.x + r.w <= cur.x + eps && r.y < cur.y + cur.h && r.y + r.h > cur.y
        : dir === "right"
          ? r.x >= cur.x + cur.w - eps && r.y < cur.y + cur.h && r.y + r.h > cur.y
          : dir === "up"
            ? r.y + r.h <= cur.y + eps && r.x < cur.x + cur.w && r.x + r.w > cur.x
            : r.y >= cur.y + cur.h - eps && r.x < cur.x + cur.w && r.x + r.w > cur.x;
    if (!ok) continue;
    const d = Math.hypot(r.x + r.w / 2 - cx, r.y + r.h / 2 - cy);
    if (d < bestDist) {
      bestDist = d;
      best = id;
    }
  }
  return best;
}
