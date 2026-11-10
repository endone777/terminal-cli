import {
  Database,
  ChevronDown,
  ChevronRight,
  Ellipsis,
  FileDown,
  Folder as FolderIcon,
  FolderOpen,
  FolderPlus,
  KeyRound,
  Monitor,
  Pencil,
  Play,
  Plus,
  Search,
  Server,
  Star,
  Trash2,
  X,
  type LucideProps,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState, type DragEvent } from "react";

import { ContextMenu } from "@/components/layout/ContextMenu";
import { FOLDER_ICONS } from "@/components/hosts/folderIcons";
import { formatError, t, useT } from "@/i18n";
import {
  allHosts,
  arranged,
  buildTree,
  filterTree,
  folderMatches,
  gridOf,
  hostMatches,
  kindFits,
  searchWords,
  type FolderNode,
  type KindFilter,
} from "@/lib/folderTree";
import type { Host } from "@/lib/ipc";
import { newId } from "@/lib/panes";
import { keepVisible } from "@/lib/scroll";
import { connectHost, quickConnect } from "@/lib/ssh";
import { hostAddress, hostLabel, looksLikeDestination, useHosts } from "@/stores/hosts";
import { useTabs } from "@/stores/tabs";
import { useUi } from "@/stores/ui";

/** What is being dragged: a host (by id) or a folder (by path). */
type Drag = { kind: "host"; id: string } | { kind: "folder"; path: string };
let dragging: Drag | null = null;

/** Per-viewer sidebar choices, kept in localStorage (may be unavailable). */
function stored<T>(key: string, fallback: T): T {
  try {
    const v = localStorage.getItem(key);
    return v === null ? fallback : (JSON.parse(v) as T);
  } catch {
    return fallback;
  }
}

function useStored<T>(key: string, fallback: T) {
  const [value, setValue] = useState<T>(() => stored(key, fallback));
  useEffect(() => {
    try {
      localStorage.setItem(key, JSON.stringify(value));
    } catch {
      // Not remembered, still works.
    }
  }, [key, value]);
  return [value, setValue] as const;
}

const RECENT = 5;

/** Hosts in the order the tree draws them: subfolders first, then the folder's own. */
const inDrawOrder = (n: FolderNode): Host[] => [...n.children.flatMap(inDrawOrder), ...n.hosts];

export function HostSidebar() {
  const t = useT();
  const hosts = useHosts((s) => s.hosts);
  const folders = useHosts((s) => s.folders);
  const [query, setQuery] = useState("");
  const [cursor, setCursor] = useState(0);
  const [notice, setNotice] = useState<string | null>(null);
  const [rootOver, setRootOver] = useState(false);
  const [kindChoice, setKind] = useStored<KindFilter>("orbit.hosts.kind", "all");
  const [closed, setClosed] = useStored<Record<string, boolean>>("orbit.hosts.sections", {});

  // The servers / databases switch only matters when there are both.
  const mixed =
    hosts.some((h) => h.kind === "postgres") && hosts.some((h) => h.kind !== "postgres");
  const kind: KindFilter = mixed ? kindChoice : "all";
  const fits = (h: Host) => kindFits(h, kind);

  const tree = useMemo(() => buildTree(folders, hosts), [folders, hosts]);
  const words = useMemo(() => searchWords(query), [query]);
  const searching = words.length > 0;
  const shown = useMemo(
    () =>
      searching
        ? filterTree(tree, (h) => hostMatches(h, words), {
            whole: (p) => folderMatches(p, words),
            base: (h) => kindFits(h, kind),
          })
        : filterTree(tree, (h) => kindFits(h, kind), { keepEmpty: kind === "all" }),
    [tree, words, searching, kind],
  );
  const found = useMemo(() => (searching && shown ? inDrawOrder(shown) : []), [searching, shown]);
  const active = found[Math.min(cursor, found.length - 1)]?.id ?? null;
  useEffect(() => setCursor(0), [query, kind]);
  const listRef = useRef<HTMLDivElement>(null);
  useEffect(
    () => keepVisible(listRef.current, listRef.current?.querySelector("[data-active]")),
    [active],
  );

  const favorites = hosts
    .filter((h) => h.favorite && fits(h))
    .sort((a, b) => hostLabel(a).localeCompare(hostLabel(b), undefined, { sensitivity: "base" }));
  const recent = hosts
    .filter((h) => h.lastUsed && !h.favorite && fits(h))
    .sort((a, b) => (b.lastUsed ?? 0) - (a.lastUsed ?? 0))
    .slice(0, RECENT);
  const toggleSection = (id: string) => setClosed((c) => ({ ...c, [id]: !c[id] }));

  const importConfig = async () => {
    try {
      const n = await useHosts.getState().importSshConfig();
      setNotice(n ? t("hosts.imported", { n }) : t("hosts.nothingNew"));
    } catch (err) {
      setNotice(formatError(err));
    }
    setTimeout(() => setNotice(null), 4000);
  };

  const fail = (err: unknown) => {
    setNotice(formatError(err));
    setTimeout(() => setNotice(null), 4000);
  };

  // Dropping on the empty area: hosts go to the end of the root, folders to the top level.
  const dropOnRoot = (e: DragEvent) => {
    e.preventDefault();
    setRootOver(false);
    void dropInto("", null, false).catch(fail);
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex h-9 items-center gap-1 pr-1.5 pl-3">
        <span className="text-[11px] text-muted tabular-nums">
          {hosts.length > 0 && t("hosts.count", { n: hosts.length })}
        </span>
        <div className="flex-1" />
        <SmallButton title={t("hosts.new")} onClick={() => useHosts.getState().edit({})}>
          <Plus size={14} />
        </SmallButton>
        <SmallButton title={t("folders.new")} onClick={() => newFolder("")}>
          <FolderPlus size={14} />
        </SmallButton>
        <SmallButton title={t("hosts.import")} onClick={() => void importConfig()}>
          <FileDown size={14} />
        </SmallButton>
        <SmallButton
          title={t("hosts.closeHint")}
          onClick={() => useHosts.getState().toggleSidebar(false)}
        >
          <X size={14} />
        </SmallButton>
      </div>

      <div className="px-2 pb-2">
        <div className="flex items-center gap-2 rounded-lg border border-line bg-bg px-2.5 transition focus-within:border-accent focus-within:ring-3 focus-within:ring-accent/20">
          <Search size={13} className="text-muted" />
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "ArrowDown" || e.key === "ArrowUp") {
                e.preventDefault();
                const n = found.length;
                if (n)
                  setCursor((c) => (Math.min(c, n - 1) + (e.key === "ArrowDown" ? 1 : n - 1)) % n);
              } else if (e.key === "Escape" && query) {
                e.stopPropagation();
                setQuery("");
              } else if (e.key === "Enter") {
                const h = found.find((x) => x.id === active);
                if (h) connectHost(h);
                else if (looksLikeDestination(query)) quickConnect(query);
              }
            }}
            placeholder={t("hosts.search")}
            className="w-full bg-transparent py-1.5 text-fg outline-none placeholder:text-muted"
          />
          {query && (
            <button className="text-muted hover:text-fg" onClick={() => setQuery("")}>
              <X size={12} />
            </button>
          )}
        </div>
        {mixed && (
          <div className="mt-1.5 flex rounded-md bg-surface-2/60 p-0.5 text-[11.5px]">
            {(["all", "servers", "databases"] as const).map((k) => (
              <button
                key={k}
                onClick={() => setKind(k)}
                className={`flex flex-1 items-center justify-center gap-1 rounded px-1 py-0.5 transition ${
                  kind === k ? "bg-bg text-fg shadow-sm" : "text-muted hover:text-fg"
                }`}
              >
                {k === "servers" && <Server size={11} />}
                {k === "databases" && <Database size={11} />}
                {t(`hosts.filter.${k}`)}
                <span className="text-[10px] text-muted">
                  {hosts.filter((h) => kindFits(h, k)).length}
                </span>
              </button>
            ))}
          </div>
        )}
      </div>

      {notice && (
        <div className="mx-2 mb-2 rounded-md bg-accent/10 px-2 py-1.5 text-xs text-fg">
          {notice}
        </div>
      )}

      <div
        ref={listRef}
        className={`min-h-0 flex-1 overflow-y-auto px-1 pb-6 ${rootOver ? "bg-accent/5" : ""}`}
        onDragOver={(e) => {
          if (!dragging || e.defaultPrevented) return;
          e.preventDefault();
          setRootOver(true);
        }}
        onDragLeave={() => setRootOver(false)}
        onDrop={dropOnRoot}
      >
        {hosts.length === 0 && folders.length === 0 && (
          <EmptyState onImport={() => void importConfig()} />
        )}
        {searching ? (
          found.length && shown ? (
            <FolderBody node={shown} depth={0} onError={fail} search={{ active }} />
          ) : (
            <div className="px-3 py-4 text-center text-xs text-muted">
              {looksLikeDestination(query) ? (
                <button className="text-accent hover:underline" onClick={() => quickConnect(query)}>
                  {t("hosts.connectTo", { q: query })}
                </button>
              ) : (
                t("hosts.noMatches")
              )}
            </div>
          )
        ) : (
          <>
            {favorites.length > 0 && (
              <Section
                title={t("hosts.favorites")}
                icon={<Star size={11} />}
                count={favorites.length}
                closed={!!closed.favorites}
                onToggle={() => toggleSection("favorites")}
                onDropHost={(id) => void useHosts.getState().setFavorite(id, true).catch(fail)}
              >
                {favorites.map((h) => (
                  <HostRow key={h.id} host={h} showPath onError={fail} />
                ))}
              </Section>
            )}
            {recent.length > 0 && (
              <Section
                title={t("hosts.recent")}
                count={recent.length}
                closed={!!closed.recent}
                onToggle={() => toggleSection("recent")}
              >
                {recent.map((h) => (
                  <HostRow key={h.id} host={h} showPath onError={fail} />
                ))}
              </Section>
            )}
            {(favorites.length > 0 || recent.length > 0) && (
              <div className="mx-2 my-1 border-t border-line/60" />
            )}
            {shown && <FolderBody node={shown} depth={0} onError={fail} />}
          </>
        )}
      </div>
    </div>
  );
}

/** Search results: every folder open, nothing draggable, one row picked for Enter. */
interface SearchView {
  active: string | null;
}

/** A collapsible group above the tree (favorites, recent). */
function Section({
  title,
  icon,
  count,
  closed,
  onToggle,
  onDropHost,
  children,
}: {
  title: string;
  icon?: React.ReactNode;
  count: number;
  closed: boolean;
  onToggle: () => void;
  /** A host dropped here (favorites pin it); without it a drop does nothing. */
  onDropHost?: (id: string) => void;
  children: React.ReactNode;
}) {
  const [over, setOver] = useState(false);
  return (
    <div
      className={`rounded-md ${over ? "bg-accent/10 ring-1 ring-accent/40" : ""}`}
      onDragOver={(e) => {
        if (dragging?.kind !== "host") return;
        // Taken here so the tree below never moves the host into another folder.
        e.preventDefault();
        e.stopPropagation();
        if (onDropHost) setOver(true);
      }}
      onDragLeave={() => setOver(false)}
      onDrop={(e) => {
        if (dragging?.kind !== "host") return;
        e.preventDefault();
        e.stopPropagation();
        setOver(false);
        const id = dragging.id;
        dragging = null;
        onDropHost?.(id);
      }}
    >
      <div
        onClick={onToggle}
        className="flex cursor-default items-center gap-1 rounded-md py-1 pr-2 pl-1 text-[11px] font-semibold tracking-wide text-muted uppercase hover:bg-surface-2/70"
      >
        {closed ? <ChevronRight size={12} /> : <ChevronDown size={12} />}
        {icon}
        <span className="flex-1">{title}</span>
        <span className="text-[10.5px] font-normal">{count}</span>
      </div>
      {!closed && children}
    </div>
  );
}

/** Subfolders first, then the folder's own hosts. */
function FolderBody({
  node,
  depth,
  onError,
  search,
}: {
  node: FolderNode;
  depth: number;
  onError: (e: unknown) => void;
  search?: SearchView;
}) {
  return (
    <>
      {node.children.map((c) => (
        <FolderItem key={c.path} node={c} depth={depth} onError={onError} search={search} />
      ))}
      {node.hosts.map((h) => (
        <div key={h.id} style={{ paddingLeft: depth * 12 }}>
          <HostRow
            host={h}
            siblings={search ? undefined : node.hosts}
            locked={!!search}
            active={search?.active === h.id}
            onError={onError}
          />
        </div>
      ))}
    </>
  );
}

/** Moves what is being dragged into `folder` (before / after a host there, or at the end). */
async function dropInto(folder: string, target: Host | null, after: boolean) {
  const d = dragging;
  dragging = null;
  if (!d) return;
  const store = useHosts.getState();
  if (d.kind === "folder") {
    const name = d.path.slice(d.path.lastIndexOf("/") + 1);
    const to = folder ? `${folder}/${name}` : name;
    if (to !== d.path) await store.moveFolder(d.path, to);
    return;
  }
  const siblings = store.hosts
    .filter((h) => h.group === folder)
    .sort((a, b) => a.position - b.position)
    .map((h) => h.id);
  await store.arrange(folder, arranged(siblings, d.id, target?.id ?? null, after));
}

function FolderItem({
  node,
  depth,
  onError,
  search,
}: {
  node: FolderNode;
  depth: number;
  onError: (e: unknown) => void;
  search?: SearchView;
}) {
  const t = useT();
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  const [over, setOver] = useState<"before" | "into" | "after" | null>(null);
  const collapsed = !search && (node.folder?.collapsed ?? false);
  const Icon = (node.folder?.icon && FOLDER_ICONS[node.folder.icon]) || null;
  const count = allHosts(node).length;
  const color = node.folder?.color ?? undefined;

  return (
    <div>
      <div
        draggable={!search}
        onDragStart={(e) => {
          dragging = { kind: "folder", path: node.path };
          e.dataTransfer.effectAllowed = "move";
          e.dataTransfer.setData("text/plain", node.path);
        }}
        onDragOver={(e) => {
          if (!dragging) return;
          // A folder cannot go into itself or below itself.
          if (dragging.kind === "folder" && (node.path + "/").startsWith(dragging.path + "/"))
            return;
          e.preventDefault();
          e.stopPropagation();
          // Folders dropped near the top or bottom edge go beside this one.
          const r = e.currentTarget.getBoundingClientRect();
          const y = (e.clientY - r.top) / r.height;
          setOver(
            dragging.kind === "folder" ? (y < 0.3 ? "before" : y > 0.7 ? "after" : "into") : "into",
          );
        }}
        onDragLeave={() => setOver(null)}
        onDrop={(e) => {
          e.preventDefault();
          e.stopPropagation();
          const where = over;
          setOver(null);
          const done =
            where === "into" || !where
              ? dropInto(node.path, null, false)
              : placeFolderBeside(node.path, where === "after");
          void done.catch(onError);
        }}
        onClick={() => !search && void useHosts.getState().toggleFolder(node.path)}
        onContextMenu={(e) => {
          e.preventDefault();
          setMenu({ x: e.clientX, y: e.clientY });
        }}
        style={{ paddingLeft: 4 + depth * 12 }}
        className={`group relative flex cursor-default items-center gap-1 rounded-md py-1 pr-1 text-[12px] ${
          over === "into" ? "bg-accent/15 ring-1 ring-accent/50" : "hover:bg-surface-2/70"
        } ${over === "before" ? "before:absolute before:inset-x-1 before:top-0 before:h-0.5 before:bg-accent" : ""} ${
          over === "after"
            ? "after:absolute after:inset-x-1 after:bottom-0 after:h-0.5 after:bg-accent"
            : ""
        }`}
      >
        {collapsed ? (
          <ChevronRight size={12} className="shrink-0 text-muted" />
        ) : (
          <ChevronDown size={12} className="shrink-0 text-muted" />
        )}
        {Icon ? (
          <Icon size={13} className="shrink-0" style={{ color: color ?? "var(--ui-text-muted)" }} />
        ) : collapsed ? (
          <FolderIcon
            size={13}
            className="shrink-0"
            style={{ color: color ?? "var(--ui-text-muted)" }}
          />
        ) : (
          <FolderOpen
            size={13}
            className="shrink-0"
            style={{ color: color ?? "var(--ui-text-muted)" }}
          />
        )}
        <span className="min-w-0 flex-1 truncate font-medium text-fg/90">{node.name}</span>
        <span className="text-[10.5px] text-muted group-hover:hidden">{count}</span>
        <div className="hidden items-center group-hover:flex" onClick={(e) => e.stopPropagation()}>
          {count > 0 && (
            <SmallButton title={t("folders.connectAll")} onClick={() => connectAll(node, "tabs")}>
              <Play size={12} />
            </SmallButton>
          )}
          <SmallButton
            title={t("folders.newHostHere")}
            onClick={() => useHosts.getState().edit({ group: node.path })}
          >
            <Plus size={12} />
          </SmallButton>
          <SmallButton
            title={t("folders.menu")}
            onClick={(e) => {
              const r = e.currentTarget.getBoundingClientRect();
              setMenu({ x: r.left, y: r.bottom + 2 });
            }}
          >
            <Ellipsis size={12} />
          </SmallButton>
        </div>
      </div>
      {menu && (
        <ContextMenu
          menu={menu}
          onClose={() => setMenu(null)}
          items={[
            {
              label: t("folders.connectAll"),
              run: () => connectAll(node, "tabs"),
              disabled: !count,
            },
            {
              label: t("folders.connectAllSplit"),
              run: () => connectAll(node, "split"),
              disabled: count < 2,
            },
            null,
            {
              label: t("folders.newHostHere"),
              run: () => useHosts.getState().edit({ group: node.path }),
            },
            { label: t("folders.newSubfolder"), run: () => newFolder(node.path) },
            { label: t("folders.settings"), run: () => openFolderSettings(node) },
            { label: t("folders.rename"), run: () => void renameFolder(node.path).catch(onError) },
            null,
            {
              label: t("folders.delete"),
              danger: true,
              run: () => void deleteFolder(node.path).catch(onError),
            },
          ]}
        />
      )}
      {!collapsed && <FolderBody node={node} depth={depth + 1} onError={onError} search={search} />}
    </div>
  );
}

/** Puts the dragged folder next to `target` (same parent), before or after it. */
async function placeFolderBeside(target: string, after: boolean) {
  const d = dragging;
  dragging = null;
  if (d?.kind !== "folder" || d.path === target) return;
  const store = useHosts.getState();
  const parent = target.slice(0, Math.max(0, target.lastIndexOf("/")));
  const name = d.path.slice(d.path.lastIndexOf("/") + 1);
  let path = d.path;
  if (d.path.slice(0, Math.max(0, d.path.lastIndexOf("/"))) !== parent) {
    path = parent ? `${parent}/${name}` : name;
    await store.moveFolder(d.path, path);
  }
  const siblings = buildTree(useHosts.getState().folders, useHosts.getState().hosts);
  const level = parent ? (findNode(siblings, parent)?.children ?? []) : siblings.children;
  const order = arranged(
    level.map((c) => c.path),
    path,
    target,
    after,
  );
  await store.arrangeFolders(order);
}

function findNode(node: FolderNode, path: string): FolderNode | undefined {
  if (node.path === path) return node;
  for (const c of node.children) {
    const hit = findNode(c, path);
    if (hit) return hit;
  }
  return undefined;
}

function newFolder(parent: string) {
  useHosts.setState({ editingFolder: { folder: null, parent } });
}

function openFolderSettings(node: FolderNode) {
  useHosts.setState({
    editingFolder: {
      folder: node.folder ?? {
        path: node.path,
        color: null,
        collapsed: false,
        position: 0,
        user: "",
        port: null,
        keyPath: null,
        jumpHostId: null,
        icon: null,
      },
      parent: node.path.slice(0, Math.max(0, node.path.lastIndexOf("/"))),
    },
  });
}

async function renameFolder(path: string) {
  const name = path.slice(path.lastIndexOf("/") + 1);
  const value = await useUi.getState().askText({
    title: t("folders.renameTitle"),
    initial: name,
    confirmLabel: t("common.save"),
  });
  const next = value?.trim().replace(/\//g, "-");
  if (!next || next === name) return;
  const parent = path.slice(0, Math.max(0, path.lastIndexOf("/")));
  await useHosts.getState().moveFolder(path, parent ? `${parent}/${next}` : next);
}

async function deleteFolder(path: string) {
  // All hosts inside, also those the servers / databases switch hides.
  const count = useHosts
    .getState()
    .hosts.filter((h) => h.group === path || h.group.startsWith(`${path}/`)).length;
  const ok = await useUi.getState().askConfirm({
    title: t("folders.deleteTitle", { name: path.slice(path.lastIndexOf("/") + 1) }),
    detail: count ? t("folders.deleteText", { n: count }) : undefined,
    confirmLabel: t("common.delete"),
  });
  if (ok) await useHosts.getState().deleteFolder(path);
}

/** Opens every host of a folder: one tab each, or all in one tab as a grid of splits. */
function connectAll(node: FolderNode, mode: "tabs" | "split") {
  const hosts = allHosts(node);
  if (mode === "tabs" || hosts.length < 2) {
    hosts.forEach(connectHost);
    return;
  }
  const ids = hosts.map(() => newId("pane"));
  const panes = Object.fromEntries(
    hosts.map((h, i) => [
      ids[i],
      {
        ssh: {
          target: { type: "host" as const, hostId: h.id },
          label: hostLabel(h),
          color: h.color,
        },
      },
    ]),
  );
  useTabs
    .getState()
    .addTabs([{ root: gridOf(ids), activePane: ids[0], customTitle: node.name }], panes);
}

/** VNC through the host's SSH connection, to a port on the host itself. */
async function openVncVia(host: Host) {
  const value = await useUi.getState().askText({
    title: t("vnc.viaHostPort", { host: hostLabel(host) }),
    initial: "5900",
    confirmLabel: t("common.connect"),
  });
  const port = Number(value?.trim());
  if (!value || !Number.isInteger(port) || port < 1 || port > 65535) return;
  useTabs.getState().newVncTab({
    target: { type: "tunnel", ssh: { type: "host", hostId: host.id }, host: "127.0.0.1", port },
    label: `${hostLabel(host)} · VNC`,
    color: host.color,
  });
}

function HostRow({
  host,
  siblings,
  showPath,
  locked,
  active,
  onError,
}: {
  host: Host;
  siblings?: Host[];
  showPath?: boolean;
  /** Not draggable (search results). */
  locked?: boolean;
  /** The row Enter connects to. */
  active?: boolean;
  onError: (e: unknown) => void;
}) {
  const t = useT();
  const [drop, setDrop] = useState<"before" | "after" | null>(null);
  const remove = async () => {
    const ok = await useUi.getState().askConfirm({
      title: t("hosts.deleteTitle", { name: hostLabel(host) }),
      detail: t("hosts.deleteText"),
      confirmLabel: t("common.delete"),
    });
    if (ok) await useHosts.getState().remove(host.id);
  };

  return (
    <div
      draggable={!showPath && !locked}
      data-active={active || undefined}
      onDragStart={(e) => {
        dragging = { kind: "host", id: host.id };
        e.dataTransfer.effectAllowed = "move";
        e.dataTransfer.setData("text/plain", host.id);
      }}
      onDragOver={(e) => {
        if (dragging?.kind !== "host" || !siblings) return;
        e.preventDefault();
        e.stopPropagation();
        const r = e.currentTarget.getBoundingClientRect();
        setDrop(e.clientY < r.top + r.height / 2 ? "before" : "after");
      }}
      onDragLeave={() => setDrop(null)}
      onDrop={(e) => {
        // Rows outside the tree (favorites, recent) leave the drop to their section.
        if (!siblings) return;
        e.preventDefault();
        e.stopPropagation();
        const after = drop === "after";
        setDrop(null);
        void dropInto(host.group, host, after).catch(onError);
      }}
      onDoubleClick={() => connectHost(host)}
      className={`group relative flex cursor-default items-center gap-2.5 rounded-lg px-2 py-2 transition-colors ${
        active ? "bg-accent/15" : "hover:bg-surface-2/70"
      } ${
        drop === "before"
          ? "before:absolute before:inset-x-1 before:top-0 before:h-0.5 before:bg-accent"
          : ""
      } ${drop === "after" ? "after:absolute after:inset-x-1 after:bottom-0 after:h-0.5 after:bg-accent" : ""}`}
      title={`${hostAddress(host)}
${t("hosts.dblClick")}`}
    >
      <span
        className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg"
        style={{
          background: `color-mix(in srgb, ${host.color ?? "var(--ui-accent)"} 18%, transparent)`,
        }}
      >
        <KindIcon host={host} size={13} style={{ color: host.color ?? "var(--ui-accent)" }} />
      </span>
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-1 truncate text-fg">
          {hostLabel(host)}
          {(host.passwordSaved || host.passphraseSaved) && (
            <KeyRound size={10} className="shrink-0 text-muted" />
          )}
          {host.favorite && (
            <Star size={10} className="shrink-0 fill-current text-amber-400 group-hover:hidden" />
          )}
        </div>
        <div className="truncate text-[11px] text-muted">
          {showPath && host.group ? `${host.group} · ` : ""}
          {hostAddress(host)}
        </div>
      </div>
      <div className="hidden items-center group-hover:flex">
        <SmallButton title={t("common.connect")} onClick={() => connectHost(host)}>
          <Play size={12} />
        </SmallButton>
        <SmallButton
          title={t(host.favorite ? "hosts.unfavorite" : "hosts.favorite")}
          onClick={() =>
            void useHosts.getState().setFavorite(host.id, !host.favorite).catch(onError)
          }
        >
          <Star size={12} className={host.favorite ? "fill-current text-amber-400" : ""} />
        </SmallButton>
        {host.kind !== "vnc" && (
          <SmallButton title={t("vnc.viaHost")} onClick={() => void openVncVia(host)}>
            <Monitor size={12} />
          </SmallButton>
        )}
        <SmallButton title={t("hosts.edit")} onClick={() => useHosts.getState().edit(host)}>
          <Pencil size={12} />
        </SmallButton>
        <SmallButton title={t("common.delete")} onClick={() => void remove()}>
          <Trash2 size={12} />
        </SmallButton>
      </div>
    </div>
  );
}

/** The icon of a host's kind: server (SSH), folder (SFTP), monitor (VNC). */
export function KindIcon({ host, ...props }: { host: Host } & LucideProps) {
  const Icon =
    host.kind === "vnc"
      ? Monitor
      : host.kind === "sftp"
        ? FolderOpen
        : host.kind === "postgres"
          ? Database
          : Server;
  return <Icon {...props} />;
}

function EmptyState({ onImport }: { onImport: () => void }) {
  const t = useT();
  return (
    <div className="m-2 flex flex-col items-center gap-3 rounded-xl border border-dashed border-line px-4 py-8 text-center">
      <span className="flex h-12 w-12 items-center justify-center rounded-2xl bg-accent/12 text-accent">
        <Server size={22} />
      </span>
      <p className="text-xs leading-relaxed text-muted">{t("hosts.empty")}</p>
      <button
        className="w-full rounded-lg bg-accent px-3 py-1.5 font-medium text-bg transition hover:opacity-90"
        onClick={() => useHosts.getState().edit({})}
      >
        {t("hosts.add")}
      </button>
      <button
        className="w-full rounded-lg border border-line px-3 py-1.5 text-fg transition hover:bg-surface-2"
        onClick={onImport}
      >
        {t("hosts.import")}
      </button>
    </div>
  );
}

function SmallButton(props: React.ButtonHTMLAttributes<HTMLButtonElement>) {
  return (
    <button
      {...props}
      onDoubleClick={(e) => e.stopPropagation()}
      className="flex h-6 w-6 items-center justify-center rounded-md text-muted transition hover:bg-surface-2 hover:text-fg"
    />
  );
}
