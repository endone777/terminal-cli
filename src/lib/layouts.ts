// Launch configurations: named window layouts (tabs, splits, shells or hosts,
// folders and a startup command per pane) that open in one click.
import { newId, type PaneNode } from "@/lib/panes";
import type { CreateOptions } from "@/lib/terminals";
import type { SavedSession } from "@/stores/tabs";

export interface Layout {
  id: string;
  name: string;
  session: SavedSession;
  /** Startup command per pane id of `session`. */
  commands: Record<string, string>;
}

/** Copies a pane tree with fresh pane and split ids; `map` gets old → new pane id. */
export function remapIds(node: PaneNode, map: Map<string, string>): PaneNode {
  if (node.kind === "leaf") {
    const id = newId("pane");
    map.set(node.id, id);
    return { kind: "leaf", id };
  }
  return { ...node, id: newId("split"), a: remapIds(node.a, map), b: remapIds(node.b, map) };
}

/** The tabs of a layout with fresh ids, each pane with its options and startup command. */
export function instantiate(layout: Layout): {
  tabs: { root: PaneNode; activePane: string; customTitle?: string }[];
  panes: Record<string, CreateOptions>;
} {
  const panes: Record<string, CreateOptions> = {};
  const tabs = layout.session.tabs.map((t) => {
    const map = new Map<string, string>();
    const root = remapIds(t.root, map);
    for (const [oldId, id] of map) {
      const opts = layout.session.panes[oldId];
      if (!opts) continue;
      const command = layout.commands[oldId]?.trim();
      panes[id] = command ? { ...opts, startupCommand: command } : { ...opts };
    }
    return {
      root,
      activePane: map.get(t.activePane) ?? [...map.values()][0],
      customTitle: t.customTitle,
    };
  });
  return { tabs, panes };
}
