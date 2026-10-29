import { hasKey, t } from "@/i18n";
import { isMac } from "@/lib/platform";
import { ipc } from "@/lib/ipc";
import { comboLabel, defaultPasteKeys, eventCombo, normalizeCombo } from "@/lib/keymap";
import { terminals } from "@/lib/terminals";
import { useHosts } from "@/stores/hosts";
import { useMetrics } from "@/stores/metrics";
import { useSettings } from "@/stores/settings";
import { activeTabOf, useTabs } from "@/stores/tabs";
import { useUi } from "@/stores/ui";
import { useVault } from "@/stores/vault";
import { useWindow } from "@/stores/window";
import { activePane as activeSnippetPane, currentInput } from "@/lib/snippets";
import { useSnippets } from "@/stores/snippets";
import { useFiles } from "@/stores/files";
import { useHistoryBrowser } from "@/stores/history";
import { useLayouts } from "@/stores/layouts";
import { hasSecret, maskSecrets } from "@/lib/secrets";
import { readClipboard } from "@/lib/clipboard";
import { useTutorial } from "@/lib/tutorial";
import type { Block } from "@/lib/blocks";
import { exportBlocks, filterBlock, rerunBlock, toggleSessionLog } from "@/lib/blockActions";
import type { TermInstance } from "@/lib/terminals";

export type ActionGroup =
  "Tabs" | "Panes" | "Terminal" | "Commands" | "SSH" | "Security" | "View" | "App";

/** Titles come from the dictionary (`action.<id>`), see `actionTitle`. */
export interface Action {
  id: string;
  group: ActionGroup;
  keys?: string[];
  /** When set and false, the shortcut is left to the terminal (the palette still runs it). */
  when?: () => boolean;
  run: () => void;
}

const activePane = () => {
  const tab = activeTabOf(useTabs.getState());
  return tab ? terminals.get(tab.activePane) : undefined;
};

/** Removes saved history entries that contain a token or password (all machines). */
async function purgeSecretHistory() {
  const all = await ipc.historyBrowse({ limit: 2000 }).catch(() => []);
  const bad = all.filter((e) => hasSecret(e.command));
  const ok = await useUi.getState().askConfirm({
    title: t("history.purgeTitle", { n: bad.length }),
    detail: bad.length
      ? bad
          .slice(0, 8)
          .map((e) => maskSecrets(e.command))
          .join("\n")
      : undefined,
    confirmLabel: t("common.delete"),
    danger: true,
  });
  if (!ok) return;
  for (const e of bad) await ipc.historyDelete(e.scope, e.command).catch(() => {});
}

/** Ctrl+↑/↓: select the previous / next command block and scroll to it. */
function stepBlock(dir: -1 | 1, extend: boolean) {
  const pane = activePane();
  if (!pane) return;
  const b = pane.blocks.step(dir, extend);
  if (b) pane.reveal(b.prompt.line);
  else if (dir > 0 && !extend) pane.term.scrollToBottom();
}

function stepBookmark(dir: -1 | 1) {
  const pane = activePane();
  if (!pane) return;
  const sel = pane.blocks.selectedBlocks()[0];
  const b = pane.blocks.bookmark(dir, sel?.prompt.line ?? pane.term.buffer.active.viewportY);
  if (!b) return;
  pane.blocks.select(b.id);
  pane.reveal(b.prompt.line);
}

/** Runs `fn` on the first selected block, or on the last finished one. */
function onBlock(fn: (pane: TermInstance, b: Block) => void) {
  const pane = activePane();
  const b = pane?.blocks.targets()[0];
  if (pane && b) fn(pane, b);
}

async function exportCurrent() {
  const pane = activePane();
  if (pane) await exportBlocks(pane);
}

const zoom = (delta: number | null) =>
  terminals.setZoom(delta === null ? 0 : terminals.zoom + delta);

export const actions: Action[] = [
  { id: "vault.unlock", group: "Security", run: () => void useVault.getState().ensureUnlocked() },
  { id: "vault.lock", group: "Security", run: () => void useVault.getState().lock() },
  {
    id: "vault.create",
    group: "Security",
    run: () => void useVault.getState().openDialog("create"),
  },
  {
    id: "vault.change",
    group: "Security",
    run: () => void useVault.getState().openDialog("change"),
  },
  { id: "vault.reset", group: "Security", run: () => void resetVault() },
  {
    id: "app.settings",
    group: "App",
    keys: ["Mod+,"],
    run: () => useUi.getState().openSettings("appearance"),
  },
  {
    id: "app.shortcuts",
    group: "App",
    run: () => useUi.getState().openSettings("keys"),
  },
  {
    id: "settings.sqlTemplates",
    group: "App",
    run: () => useUi.getState().openSettings("sqlTemplates"),
  },
  {
    id: "files.toggle",
    group: "SSH",
    keys: ["Mod+Shift+E"],
    run: () => useFiles.getState().togglePanel(),
  },
  {
    id: "snippets.palette",
    group: "Commands",
    keys: ["Mod+Shift+S"],
    run: () => useUi.getState().openPalette("snippets"),
  },
  {
    id: "db.connect",
    group: "SSH",
    run: () => useHosts.getState().edit({ kind: "postgres", port: 5432, options: {} }),
  },
  {
    id: "help.tutorial",
    group: "App",
    run: () => useTutorial.getState().start(),
  },
  {
    id: "reference.open",
    group: "Commands",
    keys: ["F1"],
    run: () => useUi.getState().openPalette("reference"),
  },
  { id: "env.apply", group: "Tabs", run: () => useUi.getState().openPalette("environments") },
  { id: "history.purgeSecrets", group: "Security", run: () => void purgeSecretHistory() },
  { id: "layout.save", group: "Tabs", run: () => useLayouts.setState({ saving: true }) },
  { id: "layout.open", group: "Tabs", run: () => useUi.getState().openPalette("shells") },
  {
    id: "notebooks.panel",
    group: "Commands",
    run: () => useHosts.getState().showTab("notebooks"),
  },
  {
    id: "snippets.panel",
    group: "Commands",
    keys: ["Mod+Shift+L"],
    run: () => useHosts.getState().showTab("snippets"),
  },
  { id: "snippets.new", group: "Commands", run: () => useSnippets.getState().edit({}) },
  {
    id: "snippets.saveCurrent",
    group: "Commands",
    run: () => useSnippets.getState().edit({ command: currentInput() }),
  },
  {
    id: "suggest.open",
    group: "Commands",
    keys: ["Ctrl+Space"],
    run: () => void activeSnippetPane()?.suggest.open(),
  },
  {
    id: "suggest.toggle",
    group: "Commands",
    run: () =>
      useSettings.getState().update((c) => ({
        ...c,
        suggest: { ...c.suggest, enabled: !c.suggest.enabled },
      })),
  },
  {
    id: "term.prevCommand",
    group: "Terminal",
    keys: ["Mod+Up"],
    run: () => stepBlock(-1, false),
  },
  {
    id: "term.nextCommand",
    group: "Terminal",
    keys: ["Mod+Down"],
    run: () => stepBlock(1, false),
  },
  {
    id: "block.extendUp",
    group: "Terminal",
    keys: ["Mod+Shift+Up"],
    run: () => stepBlock(-1, true),
  },
  {
    id: "block.extendDown",
    group: "Terminal",
    keys: ["Mod+Shift+Down"],
    run: () => stepBlock(1, true),
  },
  {
    id: "history.open",
    group: "Commands",
    keys: ["Ctrl+R"],
    // Only at a shell prompt: Ctrl+R stays redo in vim, search in less…
    when: () => {
      const pane = activePane();
      return !!pane && pane.atPrompt();
    },
    run: () => {
      const pane = activePane();
      if (pane) useHistoryBrowser.getState().show(pane.paneId, currentInput());
    },
  },
  { id: "block.copyCommand", group: "Terminal", run: () => activePane()?.copyBlocks("command") },
  { id: "block.copyOutput", group: "Terminal", run: () => activePane()?.copyBlocks("output") },
  { id: "block.copyAll", group: "Terminal", run: () => activePane()?.copyBlocks("all") },
  { id: "block.rerun", group: "Terminal", run: () => onBlock(rerunBlock) },
  { id: "block.filter", group: "Terminal", run: () => onBlock(filterBlock) },
  {
    id: "block.bookmark",
    group: "Terminal",
    run: () => onBlock((p, b) => p.blocks.toggleBookmark(b.id)),
  },
  { id: "block.prevBookmark", group: "Terminal", run: () => stepBookmark(-1) },
  { id: "block.nextBookmark", group: "Terminal", run: () => stepBookmark(1) },
  { id: "block.export", group: "Terminal", run: () => void exportCurrent() },
  {
    id: "view.focusMode",
    group: "View",
    keys: ["F11"],
    run: () => void useWindow.getState().toggleFocusMode(),
  },
  {
    id: "view.maximize",
    group: "View",
    run: () => void useWindow.getState().toggleMaximize(),
  },
  {
    id: "view.monitor",
    group: "View",
    keys: ["Mod+Shift+M"],
    run: () => useMetrics.getState().togglePanel(),
  },
  {
    id: "view.language",
    group: "View",
    run: () => useUi.getState().openPalette("languages"),
  },
  {
    id: "tab.new",
    group: "Tabs",
    keys: isMac ? ["Meta+T", "Mod+Shift+T"] : ["Mod+Shift+T"],
    run: () => useTabs.getState().newTab(),
  },
  {
    id: "tab.close",
    group: "Tabs",
    keys: isMac ? ["Meta+W"] : [],
    run: () => {
      const id = useTabs.getState().activeTabId;
      if (id) useTabs.getState().closeTab(id);
    },
  },
  {
    id: "tab.next",
    group: "Tabs",
    keys: ["Ctrl+Tab", "Mod+Shift+]"],
    run: () => useTabs.getState().cycleTab(1),
  },
  {
    id: "tab.prev",
    group: "Tabs",
    keys: ["Ctrl+Shift+Tab", "Mod+Shift+["],
    run: () => useTabs.getState().cycleTab(-1),
  },
  {
    id: "tab.reopen",
    group: "Tabs",
    keys: ["Mod+Shift+Z"],
    run: () => useTabs.getState().reopenClosed(),
  },
  {
    id: "pane.log",
    group: "Panes",
    run: () => {
      const pane = activePane();
      if (pane) void toggleSessionLog(pane);
    },
  },
  {
    id: "pane.broadcast",
    group: "Panes",
    keys: ["Mod+Shift+B"],
    run: () => useTabs.getState().toggleBroadcast(),
  },
  {
    id: "tab.rename",
    group: "Tabs",
    keys: ["F2"],
    run: () => useUi.getState().setRenamingTab(useTabs.getState().activeTabId),
  },
  {
    id: "tab.newWithShell",
    group: "Tabs",
    run: () => useUi.getState().openPalette("shells"),
  },

  {
    id: "pane.splitRight",
    group: "Panes",
    keys: isMac ? ["Meta+D", "Alt+Shift+="] : ["Alt+Shift+="],
    run: () => useTabs.getState().split("row"),
  },
  {
    id: "pane.splitDown",
    group: "Panes",
    keys: isMac ? ["Meta+Shift+D", "Alt+Shift+-"] : ["Alt+Shift+-"],
    run: () => useTabs.getState().split("column"),
  },
  {
    id: "pane.close",
    group: "Panes",
    keys: ["Mod+Shift+W"],
    run: () => {
      const tab = activeTabOf(useTabs.getState());
      if (tab) useTabs.getState().closePane(tab.activePane);
    },
  },
  {
    id: "pane.focusLeft",
    group: "Panes",
    keys: [isMac ? "Meta+Alt+Left" : "Alt+Left"],
    run: () => useTabs.getState().focusDir("left"),
  },
  {
    id: "pane.focusRight",
    group: "Panes",
    keys: [isMac ? "Meta+Alt+Right" : "Alt+Right"],
    run: () => useTabs.getState().focusDir("right"),
  },
  {
    id: "pane.focusUp",
    group: "Panes",
    keys: [isMac ? "Meta+Alt+Up" : "Alt+Up"],
    run: () => useTabs.getState().focusDir("up"),
  },
  {
    id: "pane.focusDown",
    group: "Panes",
    keys: [isMac ? "Meta+Alt+Down" : "Alt+Down"],
    run: () => useTabs.getState().focusDir("down"),
  },

  {
    id: "term.copy",
    group: "Terminal",
    keys: isMac ? ["Meta+C"] : ["Ctrl+Shift+C"],
    run: () => activePane()?.copySelection(),
  },
  {
    id: "term.paste",
    group: "Terminal",
    keys: defaultPasteKeys(),
    run: () => {
      const pane = activePane();
      if (pane) void readClipboard().then((t) => pane.paste(t));
    },
  },
  {
    id: "term.find",
    group: "Terminal",
    keys: isMac ? ["Meta+F", "Mod+Shift+F"] : ["Mod+Shift+F"],
    run: () => {
      const tab = activeTabOf(useTabs.getState());
      if (tab) useUi.getState().setSearchPane(tab.activePane);
    },
  },
  {
    id: "term.clear",
    group: "Terminal",
    keys: isMac ? ["Meta+K"] : [],
    run: () => activePane()?.term.clear(),
  },
  {
    id: "term.selectAll",
    group: "Terminal",
    keys: isMac ? ["Meta+A"] : ["Ctrl+Shift+A"],
    run: () => activePane()?.term.selectAll(),
  },

  { id: "view.zoomIn", group: "View", keys: ["Mod+="], run: () => zoom(1) },
  { id: "view.zoomOut", group: "View", keys: ["Mod+-"], run: () => zoom(-1) },
  {
    id: "view.zoomReset",
    group: "View",
    keys: ["Mod+0"],
    run: () => zoom(null),
  },
  {
    id: "view.theme",
    group: "View",
    run: () => useUi.getState().openPalette("themes"),
  },
  {
    id: "view.cursorBlink",
    group: "View",
    run: () =>
      useSettings.getState().update((c) => ({
        ...c,
        appearance: { ...c.appearance, cursorBlink: !c.appearance.cursorBlink },
      })),
  },
  {
    id: "term.copyOnSelect",
    group: "Terminal",
    run: () =>
      useSettings.getState().update((c) => ({
        ...c,
        terminal: { ...c.terminal, copyOnSelect: !c.terminal.copyOnSelect },
      })),
  },

  {
    id: "ssh.connect",
    group: "SSH",
    keys: ["Mod+Shift+O"],
    run: () => useUi.getState().openPalette("hosts"),
  },
  {
    id: "ssh.toggleHosts",
    group: "SSH",
    keys: ["Mod+Shift+H"],
    run: () => useHosts.getState().toggleSidebar(),
  },
  { id: "ssh.newHost", group: "SSH", run: () => useHosts.getState().edit({}) },
  {
    id: "ssh.import",
    group: "SSH",
    run: () => {
      useHosts.getState().toggleSidebar(true);
      void useHosts.getState().importSshConfig();
    },
  },

  {
    id: "app.palette",
    group: "App",
    keys: ["Mod+Shift+P"],
    run: () => useUi.getState().openPalette(),
  },
];

// Ctrl/Cmd+Alt+1..9 jumps to a tab (also plain Cmd+1..9 on macOS).
for (let i = 1; i <= 9; i++) {
  actions.push({
    id: `tab.goto${i}`,
    group: "Tabs",
    keys: isMac ? [`Meta+${i}`, `Mod+Alt+${i}`] : [`Mod+Alt+${i}`],
    run: () => {
      const s = useTabs.getState();
      const tab = i === 9 ? s.tabs[s.tabs.length - 1] : s.tabs[i - 1];
      if (tab) s.activateTab(tab.id);
    },
  });
}

/** Display name of an action in the current language. */
export function actionTitle(a: Action): string {
  const goto = /^tab\.goto(\d)$/.exec(a.id);
  if (goto) return t("action.tab.goto", { n: goto[1] });
  const key = `action.${a.id}`;
  return hasKey(key) ? t(key) : a.id;
}

/** Vault actions that make sense right now (no "unlock" while unlocked, etc.). */
export function actionAvailable(a: Action): boolean {
  const { exists, unlocked } = useVault.getState();
  switch (a.id) {
    case "vault.create":
      return !exists;
    case "vault.unlock":
      return exists && !unlocked;
    case "vault.lock":
      return exists && unlocked;
    case "vault.change":
    case "vault.reset":
      return exists;
    default:
      return true;
  }
}

async function resetVault() {
  const ok = await useUi.getState().askConfirm({
    title: t("vault.resetTitle"),
    detail: t("vault.resetText"),
    confirmLabel: t("vault.reset"),
  });
  if (!ok) return;
  await ipc.vaultReset();
  await useVault.getState().refresh();
  await useHosts.getState().load();
}

/** The shortcuts of an action: the user's override, else the defaults. */
export function actionKeys(a: Action): string[] {
  return useSettings.getState().config.keybindings[a.id] ?? a.keys ?? [];
}

/** Label of the action's first shortcut, e.g. "⌘⇧P"; empty when it has none. */
export function shortcutLabel(id: string): string {
  const a = actions.find((x) => x.id === id);
  const key = a && actionKeys(a)[0];
  return key ? comboLabel(key) : "";
}

let bindings = new Map<string, Action>();

function rebuildBindings() {
  const next = new Map<string, Action>();
  for (const a of actions) for (const k of actionKeys(a)) next.set(normalizeCombo(k), a);
  bindings = next;
}

/** Actions other than `exceptId` that already use this combo. */
export function conflicts(combo: string, exceptId: string): Action[] {
  const n = normalizeCombo(combo);
  return actions.filter(
    (a) => a.id !== exceptId && actionKeys(a).some((k) => normalizeCombo(k) === n),
  );
}

rebuildBindings();
useSettings.subscribe((s, prev) => {
  if (s.config.keybindings !== prev.config.keybindings) rebuildBindings();
});

/** Runs the action bound to this event, if any. Returns true when handled. */
export function handleShortcut(e: KeyboardEvent): boolean {
  const combo = eventCombo(e);
  // Windows-style Ctrl+C copies when there is a selection, otherwise it is SIGINT.
  if (!isMac && combo === "Ctrl+C" && activePane()?.term.hasSelection()) {
    activePane()?.copySelection();
    activePane()?.term.clearSelection();
    e.preventDefault();
    return true;
  }
  const action = bindings.get(combo);
  if (!action || (action.when && !action.when())) return false;
  e.preventDefault();
  action.run();
  return true;
}
