import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/terminals", () => ({}));
vi.mock("@/stores/tabs", () => ({}));

import { instantiate, type Layout } from "./layouts";
import { leaves, type PaneNode } from "./panes";

const tree: PaneNode = {
  kind: "split",
  id: "s1",
  dir: "row",
  ratio: 0.3,
  a: { kind: "leaf", id: "p1" },
  b: { kind: "leaf", id: "p2" },
};

const layout: Layout = {
  id: "l1",
  name: "Work",
  session: {
    tabs: [
      { root: tree, activePane: "p2", customTitle: "dev" },
      { root: { kind: "leaf", id: "p3" }, activePane: "p3" },
    ],
    panes: {
      p1: { shellId: "bash", cwd: "/srv/app" },
      p2: { ssh: { target: { type: "host", hostId: "h1" }, label: "web" } },
      p3: { shellId: "bash" },
    },
    active: 0,
  },
  commands: { p1: " npm run dev ", p3: "  " },
};

describe("layouts", () => {
  it("opens with fresh ids, keeping splits, options and startup commands", () => {
    const a = instantiate(layout);
    const b = instantiate(layout);
    const ids = a.tabs.flatMap((t) => leaves(t.root));
    expect(ids).toHaveLength(3);
    expect(ids.some((id) => ["p1", "p2", "p3"].includes(id))).toBe(false);
    // Opening twice never reuses a pane id.
    expect(b.tabs.flatMap((t) => leaves(t.root)).some((id) => ids.includes(id))).toBe(false);

    const [first, second] = a.tabs;
    expect(first.root).toMatchObject({ kind: "split", dir: "row", ratio: 0.3 });
    expect(first.customTitle).toBe("dev");
    const [left, right] = leaves(first.root);
    expect(first.activePane).toBe(right);
    expect(a.panes[left]).toEqual({
      shellId: "bash",
      cwd: "/srv/app",
      startupCommand: "npm run dev",
    });
    expect(a.panes[right].ssh?.label).toBe("web");
    expect(a.panes[right].startupCommand).toBeUndefined();
    // A blank command is no command.
    expect(a.panes[leaves(second.root)[0]]).toEqual({ shellId: "bash" });
  });
});
