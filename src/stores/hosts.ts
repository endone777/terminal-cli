import { create } from "zustand";

import { inTauri, ipc, type Folder, type Host } from "@/lib/ipc";

export type SidebarTab = "hosts" | "snippets" | "notebooks";

interface HostsState {
  hosts: Host[];
  folders: Folder[];
  /** Folder being edited (its settings dialog); `path: ""` with `parent` creates one. */
  editingFolder: { folder: Folder | null; parent: string } | null;
  saveFolder: (folder: Partial<Folder> & { path: string }) => Promise<void>;
  moveFolder: (from: string, to: string) => Promise<void>;
  deleteFolder: (path: string) => Promise<void>;
  toggleFolder: (path: string) => Promise<void>;
  /** Puts hosts into a folder in this order. */
  arrange: (folder: string, ids: string[]) => Promise<void>;
  setFavorite: (id: string, favorite: boolean) => Promise<void>;
  /** Marks a host as just connected (the backend records it too), for "Recent". */
  markUsed: (id: string) => void;
  /** Orders sibling folders. */
  arrangeFolders: (paths: string[]) => Promise<void>;
  aliases: string[];
  sidebarOpen: boolean;
  sidebarTab: SidebarTab;
  /** Host being edited; `null` id means a new host. */
  editing: Partial<Host> | null;
  load: () => Promise<void>;
  save: (host: Partial<Host>) => Promise<Host>;
  remove: (id: string) => Promise<void>;
  importSshConfig: () => Promise<number>;
  toggleSidebar: (open?: boolean) => void;
  showTab: (tab: SidebarTab) => void;
  edit: (host: Partial<Host> | null) => void;
}

export const useHosts = create<HostsState>((set, get) => ({
  hosts: [],
  folders: [],
  editingFolder: null,
  aliases: [],
  sidebarOpen: false,
  sidebarTab: "hosts",
  editing: null,

  async load() {
    if (!inTauri) return;
    const [hosts, aliases, folders] = await Promise.all([
      ipc.hostsList(),
      ipc.sshConfigAliases(),
      ipc.foldersList().catch(() => []),
    ]);
    set({ hosts, aliases, folders });
  },

  async save(host) {
    const saved = await ipc.hostsSave(host);
    await get().load();
    return saved;
  },

  async saveFolder(folder) {
    const existing = get().folders.find((f) => f.path === folder.path);
    await ipc.foldersSave({ ...defaultFolder(folder.path), ...existing, ...folder });
    await get().load();
  },

  async moveFolder(from, to) {
    await ipc.foldersMove(from, to);
    await get().load();
  },

  async deleteFolder(path) {
    await ipc.foldersDelete(path);
    await get().load();
  },

  async toggleFolder(path) {
    const f = get().folders.find((x) => x.path === path) ?? defaultFolder(path);
    // Optimistic: the tree reacts at once, the database follows.
    set((s) => ({
      folders: s.folders.map((x) => (x.path === path ? { ...x, collapsed: !f.collapsed } : x)),
    }));
    await ipc.foldersSave({ ...f, collapsed: !f.collapsed }).catch(() => {});
  },

  async arrangeFolders(paths) {
    await ipc.foldersArrange(paths);
    await get().load();
  },

  async setFavorite(id, favorite) {
    set((s) => ({ hosts: s.hosts.map((h) => (h.id === id ? { ...h, favorite } : h)) }));
    await ipc.hostsSetFavorite(id, favorite);
  },

  markUsed: (id) =>
    set((s) => ({
      hosts: s.hosts.map((h) =>
        h.id === id ? { ...h, lastUsed: Math.floor(Date.now() / 1000) } : h,
      ),
    })),

  async arrange(folder, ids) {
    await ipc.hostsArrange(folder, ids);
    await get().load();
  },

  async remove(id) {
    await ipc.hostsDelete(id);
    await get().load();
  },

  async importSshConfig() {
    const n = await ipc.hostsImportSshConfig();
    await get().load();
    return n;
  },

  toggleSidebar: (open) => set((s) => ({ sidebarOpen: open ?? !s.sidebarOpen })),
  /** Opens the sidebar on a tab, or closes it if that tab is already shown. */
  showTab: (tab) =>
    set((s) =>
      s.sidebarOpen && s.sidebarTab === tab
        ? { sidebarOpen: false }
        : { sidebarOpen: true, sidebarTab: tab },
    ),
  edit: (editing) => set({ editing }),
}));

export const hostLabel = (h: Host) => h.name || h.host;

export const defaultFolder = (path: string): Folder => ({
  path,
  color: null,
  collapsed: false,
  position: 0,
  user: "",
  port: null,
  keyPath: null,
  jumpHostId: null,
  icon: null,
});

export function hostAddress(h: Pick<Host, "user" | "host" | "port">) {
  const user = h.user ? `${h.user}@` : "";
  return `${user}${h.host}${h.port && h.port !== 22 ? `:${h.port}` : ""}`;
}

/** `[user@]host[:port]`, roughly what the backend accepts for Quick Connect. */
export const looksLikeDestination = (s: string) =>
  /^(?:[^\s@]+@)?(?:\[[0-9a-f:]+\]|[\w.-]+)(?::\d{1,5})?$/i.test(s.trim());
