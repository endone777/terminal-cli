import { create } from "zustand";

import {
  leaf,
  leaves,
  neighbor,
  newId,
  removeLeaf,
  setRatio,
  splitLeaf,
  type PaneNode,
  type SplitDir,
} from "@/lib/panes";
import { t } from "@/i18n";
import { terminals, type CreateOptions, type SshOptions } from "@/lib/terminals";
import { vncViews, type VncOptions } from "@/lib/vnc";
import { dbViews } from "@/lib/db";
import { remapIds } from "@/lib/layouts";
import { useSettings } from "@/stores/settings";
import { useUi } from "@/stores/ui";
import { useSuggest } from "@/stores/suggest";
import { useBlockFilter } from "@/stores/blocks";
import { useHistoryBrowser } from "@/stores/history";
import { useTermMenu } from "@/stores/termmenu";

/** Panes whose closing would lose work: a running command or an open SSH connection. */
export function busyPanes(paneIds: string[]): string[] {
  return paneIds.filter((id) => {
    if (vncViews.get(id)?.connected) return true;
    if (dbViews.get(id)?.busy) return true;
    const p = terminals.get(id);
    if (!p || !p.hasSession) return false;
    return p.suggest.tracker.state === "running" || !!p.ssh;
  });
}

/** Asks before closing busy panes, if the setting is on. */
export async function confirmClosing(paneIds: string[]): Promise<boolean> {
  if (!useSettings.getState().config.terminal.confirmClose) return true;
  const busy = busyPanes(paneIds);
  if (!busy.length) return true;
  return useUi.getState().askConfirm({
    title: t("close.title", { n: busy.length }),
    detail: busy
      .map(
        (id) =>
          terminals.get(id)?.label ??
          vncViews.get(id)?.opts.label ??
          dbViews.get(id)?.opts.label ??
          id,
      )
      .join("\n"),
    confirmLabel: t("common.close"),
  });
}

export interface Tab {
  id: string;
  /** Input typed in one pane goes to every terminal pane of the tab. */
  broadcast?: boolean;
  /** User-set title; overrides the title reported by the shell. */
  customTitle?: string;
  root: PaneNode;
  activePane: string;
}

interface TabsState {
  tabs: Tab[];
  activeTabId: string | null;
  /** Titles reported by the shell (OSC 0/2), per pane. */
  paneTitles: Record<string, string>;
  /** Panes that produced output while their tab was in the background. */
  activity: Record<string, boolean>;
  /** SSH round-trip time per pane, in ms. */
  latency: Record<string, number>;
  /** Backend session id per pane, while the session is running. */
  sessions: Record<string, string>;
  /** Working directory per pane (from shell integration). */
  cwds: Record<string, string>;
  /** Environment set per pane (dev / stage / prod). */
  envs: Record<string, string>;
  /** Recently closed tabs and panes, newest last. */
  closed: Closed[];
  /** Reopens the last closed tab or pane. */
  reopenClosed: () => void;
  toggleBroadcast: (tabId?: string) => void;
  setEnv: (paneId: string, envId: string | null) => void;
  setCwd: (paneId: string, cwd: string | null) => void;
  /** Recreates tabs saved by `snapshot()`. */
  restore: (saved: SavedSession) => boolean;
  /** Adds ready-made tabs (a launch configuration) and activates the first. */
  addTabs: (
    tabs: { root: PaneNode; activePane: string; customTitle?: string }[],
    panes: Record<string, CreateOptions>,
  ) => void;

  newTab: (shellId?: string) => void;
  newSshTab: (ssh: SshOptions) => void;
  newVncTab: (vnc: VncOptions) => void;
  openTab: (opts: CreateOptions) => void;
  /** `force` skips the "close running sessions?" question. */
  closeTab: (tabId: string, force?: boolean) => Promise<void>;
  activateTab: (tabId: string) => void;
  cycleTab: (delta: number) => void;
  moveTab: (from: number, to: number) => void;
  renameTab: (tabId: string, title: string | undefined) => void;

  split: (dir: SplitDir) => void;
  closePane: (paneId: string, force?: boolean) => Promise<void>;
  focusPane: (paneId: string) => void;
  focusDir: (dir: "left" | "right" | "up" | "down") => void;
  resizeSplit: (tabId: string, splitId: string, ratio: number) => void;

  setPaneTitle: (paneId: string, title: string) => void;
  setLatency: (paneId: string, ms: number | null) => void;
  setSession: (paneId: string, sessionId: string | null) => void;
  markActivity: (paneId: string) => void;
}

export const activeTabOf = (s: Pick<TabsState, "tabs" | "activeTabId">) =>
  s.tabs.find((t) => t.id === s.activeTabId) ?? null;

export const tabOfPane = (s: Pick<TabsState, "tabs">, paneId: string) =>
  s.tabs.find((t) => leaves(t.root).includes(paneId)) ?? null;

/** Keeps a closed tab or pane for "reopen closed". */
function remember(get: () => TabsState, set: (p: Partial<TabsState>) => void, item: Closed) {
  set({ closed: [...get().closed, item].slice(-CLOSED_KEEP) });
}

/** Creates a pane (a terminal or a VNC view), remembering its environment set. */
function createPane(id: string, opts: CreateOptions) {
  if (opts.vnc) {
    vncViews.create(id, opts.vnc);
    return;
  }
  if (opts.db) {
    dbViews.create(id, opts.db);
    return;
  }
  terminals.create(id, opts);
  if (opts.envId) useTabs.getState().setEnv(id, opts.envId);
}

function disposePane(id: string) {
  terminals.dispose(id);
  vncViews.dispose(id);
  dbViews.dispose(id);
  forgetPane(id);
}

/** Drops what the stores keep per pane (after disposing: its hooks may still report). */
function forgetPane(id: string) {
  const s = useTabs.getState();
  const patch: Partial<TabsState> = {};
  for (const key of ["paneTitles", "activity", "latency", "sessions", "cwds", "envs"] as const) {
    if (!(id in s[key])) continue;
    const next: Record<string, unknown> = { ...s[key] };
    delete next[id];
    Object.assign(patch, { [key]: next });
  }
  if (Object.keys(patch).length) useTabs.setState(patch);
  if (useSuggest.getState().panes[id]) useSuggest.getState().set(id, null);
  if (useBlockFilter.getState().filter?.paneId === id) useBlockFilter.getState().close();
  if (useHistoryBrowser.getState().open?.paneId === id) useHistoryBrowser.getState().close();
  if (useTermMenu.getState().menu?.paneId === id) useTermMenu.setState({ menu: null });
  if (useUi.getState().searchPane === id) useUi.getState().setSearchPane(null);
}

function focusPaneView(id: string) {
  (terminals.get(id) ?? vncViews.get(id) ?? dbViews.get(id))?.focus();
}

export const useTabs = create<TabsState>((set, get) => ({
  tabs: [],
  activeTabId: null,
  paneTitles: {},
  activity: {},
  latency: {},
  sessions: {},
  cwds: {},
  envs: {},
  closed: [],

  toggleBroadcast(tabId) {
    const id = tabId ?? get().activeTabId;
    set((s) => ({
      tabs: s.tabs.map((t) => (t.id === id ? { ...t, broadcast: !t.broadcast } : t)),
    }));
  },

  reopenClosed() {
    const last = get().closed.at(-1);
    if (!last) return;
    set((s) => ({ closed: s.closed.slice(0, -1) }));
    if (last.kind === "pane") {
      const tab = get().tabs.find((t) => t.id === last.tabId);
      if (!tab) return get().openTab(last.opts);
      // Back beside the pane that took its place.
      const id = newId("pane");
      createPane(id, last.opts);
      set((s) => ({
        tabs: s.tabs.map((t) =>
          t.id === tab.id
            ? { ...t, root: splitLeaf(t.root, t.activePane, "row", id), activePane: id }
            : t,
        ),
        activeTabId: tab.id,
      }));
      return;
    }
    const map = new Map<string, string>();
    const root = remapIds(last.tab.root, map);
    for (const [oldId, id] of map) createPane(id, last.panes[oldId] ?? {});
    const tab: Tab = {
      id: newId("tab"),
      root,
      activePane: map.get(last.tab.activePane) ?? [...map.values()][0],
      customTitle: last.tab.customTitle,
    };
    set((s) => {
      const tabs = [...s.tabs];
      tabs.splice(Math.min(last.index, tabs.length), 0, tab);
      return { tabs, activeTabId: tab.id };
    });
  },

  setEnv(paneId, envId) {
    set((s) => {
      const envs = { ...s.envs };
      if (envId) envs[paneId] = envId;
      else delete envs[paneId];
      return { envs };
    });
  },

  setCwd(paneId, cwd) {
    set((s) => {
      const cwds = { ...s.cwds };
      if (cwd) cwds[paneId] = cwd;
      else delete cwds[paneId];
      return { cwds };
    });
  },

  restore(saved) {
    const tabs: Tab[] = [];
    for (const st of saved.tabs) {
      const ids = leaves(st.root);
      if (!ids.length || !ids.every((id) => saved.panes[id])) continue;
      for (const id of ids) createPane(id, saved.panes[id]);
      tabs.push({
        id: newId("tab"),
        root: st.root,
        activePane: ids.includes(st.activePane) ? st.activePane : ids[0],
        customTitle: st.customTitle,
      });
    }
    if (!tabs.length) return false;
    set({ tabs, activeTabId: tabs[Math.min(saved.active, tabs.length - 1)].id });
    return true;
  },

  addTabs(list, panes) {
    const added: Tab[] = [];
    for (const st of list) {
      const ids = leaves(st.root);
      if (!ids.length || !ids.every((id) => panes[id])) continue;
      for (const id of ids) createPane(id, panes[id]);
      added.push({
        id: newId("tab"),
        root: st.root,
        activePane: st.activePane,
        customTitle: st.customTitle,
      });
    }
    if (added.length) set((s) => ({ tabs: [...s.tabs, ...added], activeTabId: added[0].id }));
  },

  newTab(shellId) {
    get().openTab({ shellId });
  },

  newSshTab(ssh) {
    get().openTab({ ssh });
  },

  newVncTab(vnc) {
    get().openTab({ vnc });
  },

  openTab(opts) {
    const pane = leaf();
    createPane(pane.id, opts);
    const tab: Tab = { id: newId("tab"), root: pane, activePane: pane.id };
    const afterCurrent = useSettings.getState().config.terminal.newTabPosition === "afterCurrent";
    set((s) => {
      const tabs = [...s.tabs];
      const at = afterCurrent ? tabs.findIndex((x) => x.id === s.activeTabId) + 1 : tabs.length;
      tabs.splice(at > 0 ? at : tabs.length, 0, tab);
      return { tabs, activeTabId: tab.id };
    });
  },

  async closeTab(tabId, force = false) {
    const tab = get().tabs.find((t) => t.id === tabId);
    if (!tab) return;
    if (!force && !(await confirmClosing(leaves(tab.root)))) return;
    remember(get, set, {
      kind: "tab",
      index: get().tabs.findIndex((t) => t.id === tabId),
      tab: { root: tab.root, activePane: tab.activePane, customTitle: tab.customTitle },
      panes: Object.fromEntries(
        leaves(tab.root).flatMap((id) => {
          const o = paneOptions(id, get().cwds, get().envs);
          return o ? [[id, o]] : [];
        }),
      ),
    });
    leaves(tab.root).forEach((p) => disposePane(p));
    set((s) => {
      const idx = s.tabs.findIndex((t) => t.id === tabId);
      const tabs = s.tabs.filter((t) => t.id !== tabId);
      const activeTabId =
        s.activeTabId === tabId
          ? (tabs[Math.min(idx, tabs.length - 1)]?.id ?? null)
          : s.activeTabId;
      return { tabs, activeTabId };
    });
  },

  activateTab(tabId) {
    const tab = get().tabs.find((t) => t.id === tabId);
    if (!tab) return;
    set((s) => {
      const activity = { ...s.activity };
      leaves(tab.root).forEach((p) => delete activity[p]);
      return { activeTabId: tabId, activity };
    });
  },

  cycleTab(delta) {
    const { tabs, activeTabId } = get();
    if (tabs.length < 2) return;
    const idx = tabs.findIndex((t) => t.id === activeTabId);
    get().activateTab(tabs[(idx + delta + tabs.length) % tabs.length].id);
  },

  moveTab(from, to) {
    set((s) => {
      const tabs = [...s.tabs];
      const [t] = tabs.splice(from, 1);
      tabs.splice(to, 0, t);
      return { tabs };
    });
  },

  renameTab(tabId, title) {
    set((s) => ({
      tabs: s.tabs.map((t) =>
        t.id === tabId ? { ...t, customTitle: title?.trim() || undefined } : t,
      ),
    }));
  },

  split(dir) {
    const tab = activeTabOf(get());
    if (!tab) return;
    // A split of an SSH pane opens another connection to the same host.
    const current = terminals.get(tab.activePane);
    const id = newId("pane");
    // The new pane keeps the folder-independent parts: shell or host, and the environment.
    createPane(id, {
      shellId: current?.shellId,
      ssh: current?.ssh,
      envId: get().envs[tab.activePane],
    });
    set((s) => ({
      tabs: s.tabs.map((t) =>
        t.id === tab.id
          ? { ...t, root: splitLeaf(t.root, t.activePane, dir, id), activePane: id }
          : t,
      ),
    }));
  },

  async closePane(paneId, force = false) {
    const tab = tabOfPane(get(), paneId);
    if (!tab) return;
    if (!force && !(await confirmClosing([paneId]))) return;
    const root = removeLeaf(tab.root, paneId);
    const opts = paneOptions(paneId, get().cwds, get().envs);
    if (root && opts) remember(get, set, { kind: "pane", tabId: tab.id, opts });
    if (!root) {
      await get().closeTab(tab.id, true);
      return;
    }
    disposePane(paneId);
    const remaining = leaves(root);
    const activePane = remaining.includes(tab.activePane) ? tab.activePane : remaining[0];
    set((s) => ({ tabs: s.tabs.map((t) => (t.id === tab.id ? { ...t, root, activePane } : t)) }));
    focusPaneView(activePane);
  },

  focusPane(paneId) {
    const tab = tabOfPane(get(), paneId);
    if (!tab || tab.activePane === paneId) return;
    set((s) => ({ tabs: s.tabs.map((t) => (t.id === tab.id ? { ...t, activePane: paneId } : t)) }));
  },

  focusDir(dir) {
    const tab = activeTabOf(get());
    if (!tab) return;
    const target = neighbor(tab.root, tab.activePane, dir);
    if (target) {
      get().focusPane(target);
      focusPaneView(target);
    }
  },

  resizeSplit(tabId, splitId, ratio) {
    set((s) => ({
      tabs: s.tabs.map((t) =>
        t.id === tabId ? { ...t, root: setRatio(t.root, splitId, ratio) } : t,
      ),
    }));
  },

  setPaneTitle(paneId, title) {
    set((s) => ({ paneTitles: { ...s.paneTitles, [paneId]: title } }));
  },

  setSession(paneId, sessionId) {
    set((s) => {
      const sessions = { ...s.sessions };
      if (sessionId === null) delete sessions[paneId];
      else sessions[paneId] = sessionId;
      return { sessions };
    });
  },

  setLatency(paneId, ms) {
    set((s) => {
      const latency = { ...s.latency };
      if (ms === null) delete latency[paneId];
      else latency[paneId] = ms;
      return { latency };
    });
  },

  markActivity(paneId) {
    const s = get();
    if (s.activity[paneId]) return;
    if (tabOfPane(s, paneId)?.id === s.activeTabId) return;
    set({ activity: { ...s.activity, [paneId]: true } });
  },
}));

export interface SavedSession {
  tabs: { root: PaneNode; activePane: string; customTitle?: string }[];
  panes: Record<string, CreateOptions>;
  active: number;
}

/** What is needed to reopen the current tabs on the next start. */
/** What reopens a pane: its shell and folder, its host, its environment or its VNC view. */
function paneOptions(
  id: string,
  cwds: Record<string, string>,
  envs: Record<string, string>,
): CreateOptions | null {
  const v = vncViews.get(id);
  if (v) return { vnc: v.opts };
  const d = dbViews.get(id);
  if (d) return { db: d.opts };
  const p = terminals.get(id);
  if (!p) return null;
  // A password typed into Quick Connect is used once and never kept.
  const ssh =
    p.ssh?.target.type === "quick" && p.ssh.target.password !== undefined
      ? { ...p.ssh, target: { type: "quick" as const, destination: p.ssh.target.destination } }
      : p.ssh;
  const base: CreateOptions = ssh ? { ssh } : { shellId: p.shellId, cwd: cwds[id] };
  return envs[id] ? { ...base, envId: envs[id] } : base;
}

/** A closed tab or pane, kept to reopen it (Ctrl+Shift+Z). */
type Closed =
  | {
      kind: "tab";
      index: number;
      tab: { root: PaneNode; activePane: string; customTitle?: string };
      panes: Record<string, CreateOptions>;
    }
  | { kind: "pane"; tabId: string; opts: CreateOptions };

const CLOSED_KEEP = 10;

export function snapshot(
  s: Pick<TabsState, "tabs" | "activeTabId" | "cwds"> & Partial<Pick<TabsState, "envs">>,
): SavedSession {
  const envs = s.envs ?? {};
  const panes: Record<string, CreateOptions> = {};
  for (const tab of s.tabs) {
    for (const id of leaves(tab.root)) {
      const opts = paneOptions(id, s.cwds, envs);
      if (opts) panes[id] = opts;
    }
  }
  return {
    tabs: s.tabs.map((x) => ({
      root: x.root,
      activePane: x.activePane,
      customTitle: x.customTitle,
    })),
    panes,
    active: Math.max(
      0,
      s.tabs.findIndex((x) => x.id === s.activeTabId),
    ),
  };
}

export function tabTitle(
  tab: Tab,
  paneTitles: Record<string, string>,
  cwds: Record<string, string> = {},
): string {
  const term = terminals.get(tab.activePane);
  if (tab.customTitle) return tab.customTitle;
  const vnc = vncViews.get(tab.activePane);
  if (vnc) return vnc.opts.label;
  const db = dbViews.get(tab.activePane);
  if (db) return db.opts.label;
  // SSH tabs keep the host name; remote shells often set noisy titles.
  if (term?.ssh) return term.ssh.label;
  const mode = useSettings.getState().config.terminal.tabTitle;
  const cwd = cwds[tab.activePane];
  if (mode === "folder" && cwd) return cwd.replace(/\/+$/, "").split("/").pop() || "/";
  if (mode === "shell") return term?.label ?? "Terminal";
  return paneTitles[tab.activePane] ?? term?.label ?? "Terminal";
}
