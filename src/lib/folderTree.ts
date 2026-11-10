// The host sidebar as a tree: folders (from paths) holding hosts and subfolders.
import type { Folder, Host } from "@/lib/ipc";
import { leaf, newId, type PaneNode } from "@/lib/panes";

export interface FolderNode {
  /** "" for the root. */
  path: string;
  name: string;
  folder: Folder | null;
  children: FolderNode[];
  hosts: Host[];
}

export const folderName = (path: string) => path.slice(path.lastIndexOf("/") + 1);
export const parentPath = (path: string) => path.slice(0, Math.max(0, path.lastIndexOf("/")));

export function buildTree(folders: Folder[], hosts: Host[]): FolderNode {
  const root: FolderNode = { path: "", name: "", folder: null, children: [], hosts: [] };
  const nodes = new Map<string, FolderNode>([["", root]]);
  const node = (path: string): FolderNode => {
    const found = nodes.get(path);
    if (found) return found;
    const n: FolderNode = {
      path,
      name: folderName(path),
      folder: folders.find((f) => f.path === path) ?? null,
      children: [],
      hosts: [],
    };
    nodes.set(path, n);
    node(parentPath(path)).children.push(n);
    return n;
  };
  for (const f of folders) node(f.path);
  for (const h of hosts) node(h.group).hosts.push(h);
  const sort = (n: FolderNode) => {
    n.children.sort(
      (a, b) =>
        (a.folder?.position ?? 0) - (b.folder?.position ?? 0) ||
        a.name.localeCompare(b.name, undefined, { sensitivity: "base" }),
    );
    n.hosts.sort((a, b) => a.position - b.position);
    n.children.forEach(sort);
  };
  sort(root);
  return root;
}

/** Every host in a folder and its subfolders, in tree order. */
export function allHosts(n: FolderNode): Host[] {
  return [...n.hosts, ...n.children.flatMap(allHosts)];
}

/**
 * The new order of a folder's hosts after dropping `dragged` before or after
 * `target` (or at the end when there is no target).
 */
export function arranged(
  siblings: string[],
  dragged: string,
  target: string | null,
  after: boolean,
): string[] {
  const rest = siblings.filter((id) => id !== dragged);
  if (target === null || target === dragged) return [...rest, dragged];
  const i = rest.indexOf(target);
  if (i < 0) return [...rest, dragged];
  rest.splice(after ? i + 1 : i, 0, dragged);
  return rest;
}

/** Splits for several panes in one tab: a grid, rows of up to `cols` panes. */
export function gridOf(ids: string[], cols = 2): PaneNode {
  const split = (a: PaneNode, b: PaneNode, dir: "row" | "column", ratio: number): PaneNode => ({
    kind: "split",
    id: newId("split"),
    dir,
    ratio,
    a,
    b,
  });
  // Equal sizes: the first of n panes gets 1/n, the rest share the remainder.
  const line = (nodes: PaneNode[], dir: "row" | "column"): PaneNode =>
    nodes.length === 1
      ? nodes[0]
      : split(nodes[0], line(nodes.slice(1), dir), dir, 1 / nodes.length);
  const rows: PaneNode[] = [];
  for (let i = 0; i < ids.length; i += cols)
    rows.push(
      line(
        ids.slice(i, i + cols).map((id) => leaf(id)),
        "row",
      ),
    );
  return line(rows, "column");
}

/** Sidebar filter by what a host opens: servers (SSH, SFTP, VNC) or databases. */
export type KindFilter = "all" | "servers" | "databases";

export const kindFits = (h: Host, f: KindFilter) =>
  f === "all" || (f === "databases") === (h.kind === "postgres");

/**
 * A copy of the tree with only the hosts `keep` accepts. A folder `whole`
 * accepts keeps all its hosts (that `base` accepts). Folders left without
 * hosts go, except when `keepEmpty`.
 */
export function filterTree(
  n: FolderNode,
  keep: (h: Host) => boolean,
  opts: {
    whole?: (path: string) => boolean;
    base?: (h: Host) => boolean;
    keepEmpty?: boolean;
  } = {},
  inWhole = false,
): FolderNode | null {
  const base = opts.base ?? (() => true);
  const whole = inWhole || (!!n.path && !!opts.whole?.(n.path));
  const hosts = n.hosts.filter((h) => base(h) && (whole || keep(h)));
  const children = n.children
    .map((c) => filterTree(c, keep, opts, whole))
    .filter((c): c is FolderNode => c !== null);
  if (n.path && !hosts.length && !children.length && !(opts.keepEmpty || whole)) return null;
  return { ...n, hosts, children };
}

/** Lowercase words of a search; every one must match (in any order). */
export const searchWords = (q: string) => q.toLowerCase().split(/\s+/).filter(Boolean);

/** Whether a host matches every word: name, address, user, folder, database, kind. */
export function hostMatches(h: Host, words: string[]): boolean {
  const db = typeof h.options?.database === "string" ? h.options.database : "";
  const hay = [
    h.name,
    h.host,
    h.user,
    h.group,
    `${h.user}@${h.host}:${h.port}`,
    db,
    h.kind === "postgres" ? "postgres pg sql" : h.kind,
    h.notes,
  ]
    .join("\n")
    .toLowerCase();
  return words.every((w) => hay.includes(w));
}

/** Whether a folder's own name matches every word. */
export const folderMatches = (path: string, words: string[]) =>
  words.length > 0 && words.every((w) => folderName(path).toLowerCase().includes(w));
