import { useEffect } from "react";
import { getCurrentWindow, PhysicalSize } from "@tauri-apps/api/window";

import { CommandPalette } from "@/components/palette/CommandPalette";
import { HistoryPanel } from "@/components/history/HistoryPanel";
import { SaveLayoutDialog } from "@/components/layout/SaveLayoutDialog";
import { useLayouts } from "@/stores/layouts";
import { useHistoryBrowser } from "@/stores/history";
import { FolderDialog } from "@/components/hosts/FolderDialog";
import { HostEditor } from "@/components/hosts/HostEditor";
import { Sidebar } from "@/components/suggest/Sidebar";
import { SnippetEditor } from "@/components/suggest/SnippetEditor";
import { PlaceholderDialog } from "@/components/suggest/PlaceholderDialog";
import { useSnippets } from "@/stores/snippets";
import { ipc as backend } from "@/lib/ipc";
import { PromptDialog } from "@/components/hosts/PromptDialog";
import { VaultDialog } from "@/components/hosts/VaultDialog";
import { t } from "@/i18n";
import { ConfirmDialog } from "@/components/layout/ConfirmDialog";
import { StatusBar } from "@/components/layout/StatusBar";
import { TitleBar } from "@/components/layout/TitleBar";
import { Workspace } from "@/components/terminal/Workspace";
import { handleShortcut } from "@/lib/actions";
import { dropSecretHistory } from "@/lib/historySecrets";
import { inTauri } from "@/lib/ipc";
import { terminals } from "@/lib/terminals";
import { useHosts } from "@/stores/hosts";
import { activeTheme, flushSettings, useSettings } from "@/stores/settings";
import { useTabs } from "@/stores/tabs";
import { useUi } from "@/stores/ui";
import { useVault } from "@/stores/vault";
import { forgetSource, useMetrics, watch } from "@/stores/metrics";
import { ResourcePanel } from "@/components/monitor/ResourcePanel";
import { FilesPanel } from "@/components/files/FilesPanel";
import { TextDialog } from "@/components/layout/TextDialog";
import { TerminalMenu } from "@/components/terminal/TerminalMenu";
import { SettingsWindow } from "@/settings/SettingsWindow";
import { useTermMenu } from "@/stores/termmenu";
import { ring } from "@/lib/bell";
import { withAlpha } from "@/lib/terminals";
import { setLevels } from "@/lib/format";
import { useFiles } from "@/stores/files";
import {
  activeTabOf,
  busyPanes,
  snapshot,
  tabOfPane,
  tabTitle,
  type SavedSession,
} from "@/stores/tabs";
import { notifyCommandDone } from "@/lib/notify";
import { applyQuake } from "@/lib/quake";
import { leaves } from "@/lib/panes";
import { useWindow } from "@/stores/window";
import { EdgeReveal, FocusHint } from "@/components/layout/FocusChrome";
import { TutorialCard } from "@/components/layout/TutorialCard";
import { TableOverlay } from "@/components/db/TableOverlay";
import { tutorialSeen, useTutorial } from "@/lib/tutorial";

terminals.hooks = {
  onTitle: (paneId, title) => useTabs.getState().setPaneTitle(paneId, title),
  onActivity: (paneId) => useTabs.getState().markActivity(paneId),
  onClosed: (paneId) => void useTabs.getState().closePane(paneId, true),
  onCwd: (paneId, cwd) => useTabs.getState().setCwd(paneId, cwd),
  onFocus: (paneId) => useTabs.getState().focusPane(paneId),
  onKey: (e) => handleShortcut(e),
  confirmPaste: (text) =>
    useUi.getState().askConfirm({
      title: t("paste.title", { n: text.split(/\r\n|\r|\n/).length }),
      detail: text.length > 600 ? text.slice(0, 600) + "…" : text,
      confirmLabel: t("paste.confirm"),
    }),
  ensureVault: () => useVault.getState().ensureUnlocked(),
  fillPlaceholders: (command, run) => useUi.getState().askPlaceholders(command, run),
  onBell: (paneId) => ring(paneId, useSettings.getState().config.terminal.bell),
  onContextMenu: (paneId, x, y) => useTermMenu.setState({ menu: { paneId, x, y } }),
  broadcastTargets: (paneId) => {
    const tab = tabOfPane(useTabs.getState(), paneId);
    return tab?.broadcast ? leaves(tab.root).filter((id) => id !== paneId) : [];
  },
  onCommandFinished: (paneId, command, code, seconds) => {
    const after = useSettings.getState().config.terminal.notifyAfterSeconds;
    if (!after || seconds < after) return;
    // Only when nobody saw it end: the window is in the background or the tab is hidden.
    const tabs = useTabs.getState();
    const active = activeTabOf(tabs);
    const visible = !!active && leaves(active.root).includes(paneId);
    if (document.hasFocus() && visible) return;
    const tab = tabOfPane(tabs, paneId);
    void notifyCommandDone(
      command,
      code,
      seconds,
      tab ? tabTitle(tab, tabs.paneTitles, tabs.cwds) : "",
    );
  },
  savedPasswordUser: (hostId) => {
    const h = useHosts.getState().hosts.find((x) => x.id === hostId);
    return h?.passwordSaved ? h.user : null;
  },
  onSession: (paneId, sessionId) => {
    const prev = useTabs.getState().sessions[paneId];
    if (prev && prev !== sessionId) forgetSource(prev);
    useTabs.getState().setSession(paneId, sessionId);
  },
  prompt: (paneId, request) => {
    const term = terminals.get(paneId);
    return useUi.getState().ask({
      paneId,
      request,
      title: term?.label ?? "SSH",
      // Only secrets of saved hosts can be remembered.
      canRemember:
        term?.ssh?.target.type === "host" &&
        (request.kind === "password" || request.kind === "passphrase"),
    });
  },
  cancelPrompts: (paneId) => useUi.getState().cancelPrompts(paneId),
  onLatency: (paneId, ms) => useTabs.getState().setLatency(paneId, ms),
  onHostsChanged: () => void useHosts.getState().load(),
  onPaneOptionsChanged: () => saveSession(),
};

// Push settings into the terminal registry whenever they change.
const syncTerminals = (s = useSettings.getState()) =>
  terminals.configure(s.config, activeTheme(s), s.shells);
syncTerminals();
useSettings.subscribe((s) => syncTerminals(s));

let saveTimer: ReturnType<typeof setTimeout> | undefined;
/** Remembers the open tabs (debounced) for "restore tabs on startup". */
function saveSession() {
  if (!inTauri) return;
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    const s = useTabs.getState();
    if (s.tabs.length) void backend.stateSave("session", snapshot(s)).catch(() => {});
  }, 800);
}

// Ask before closing the window while commands run or SSH sessions are open.
if (inTauri) {
  const win = getCurrentWindow();
  void win.onCloseRequested(async (e) => {
    // A setting changed a moment ago is still waiting for its debounced save.
    await flushSettings();
    const all = useTabs.getState().tabs.flatMap((tab) => leaves(tab.root));
    const busy = busyPanes(all).length;
    // File transfers in flight would be cut off too.
    const transfers = useFiles.getState().transfers.filter((x) => x.status === "running").length;
    if (!useSettings.getState().config.terminal.confirmClose || (!busy && !transfers)) return;
    e.preventDefault();
    const ok = await useUi.getState().askConfirm({
      title: busy ? t("close.window", { n: busy }) : t("close.transfers", { n: transfers }),
      detail: busy && transfers ? t("close.transfers", { n: transfers }) : undefined,
      confirmLabel: t("common.close"),
    });
    if (ok) await win.destroy();
  });
}

/**
 * WSLg lays out a fresh undecorated window a few pixels short: a white strip
 * shows under the status bar and takes its clicks until the window is resized.
 * Nudging the size once after start does that resize.
 */
function useWslFirstLayoutFix() {
  const wsl = useSettings((s) => s.platform?.wsl ?? false);
  useEffect(() => {
    if (!wsl || !inTauri) return;
    const timer = setTimeout(async () => {
      const win = getCurrentWindow();
      if (await win.isFullscreen()) return;
      const size = await win.innerSize();
      await win.setSize(new PhysicalSize(size.width, size.height + 1));
      await win.setSize(new PhysicalSize(size.width, size.height));
    }, 400);
    return () => clearTimeout(timer);
  }, [wsl]);
}

/** The Quake hotkey follows the settings. */
function useQuake() {
  const quake = useSettings((s) => s.config.quake);
  const loaded = useSettings((s) => s.loaded);
  useEffect(() => {
    if (!loaded) return;
    void applyQuake(quake).then((err) => err && console.warn("quake hotkey:", err));
  }, [quake, loaded]);
}

export default function App() {
  const loaded = useSettings((s) => s.loaded);
  useQuake();
  useWslFirstLayoutFix();
  // The tutorial offers itself once, on the first start.
  useEffect(() => {
    if (loaded && !tutorialSeen()) useTutorial.getState().start();
  }, [loaded]);
  const sidebarOpen = useHosts((s) => s.sidebarOpen);
  const panelOpen = useMetrics((s) => s.panelOpen);
  const filesOpen = useFiles((s) => s.panelOpen);
  const focusMode = useWindow((s) => s.focusMode);
  const maximized = useWindow((s) => s.maximized);
  const transparent = useSettings((s) => s.platform?.transparent ?? false);
  const appearance = useSettings((s) => s.config.appearance);
  const monitor = useSettings((s) => s.config.monitor);
  const theme = useSettings((s) => activeTheme(s));
  // Rounded window corners only make sense for a free-floating window.
  const rounded = transparent && appearance.roundedCorners && !maximized && !focusMode;
  const translucent = transparent && appearance.opacity < 1;
  // Appearance settings that live in CSS.
  useEffect(() => {
    const root = document.documentElement;
    root.style.setProperty("--term-pad", `${appearance.padding}px`);
    root.style.setProperty("--ui-scale", String(appearance.uiScale));
    root.classList.toggle("no-anim", !appearance.animations);
    root.style.setProperty(
      "--term-bg",
      translucent
        ? withAlpha(theme.terminal.background, appearance.opacity)
        : theme.terminal.background,
    );
  }, [appearance, translucent, theme]);
  useEffect(() => setLevels(monitor.warnAt, monitor.critAt), [monitor.warnAt, monitor.critAt]);
  useEffect(() => {
    document.documentElement.classList.toggle("transparent-window", transparent);
  }, [transparent]);
  // Metrics follow the active pane: the local machine, or the SSH server it is connected to.
  const activePane = useTabs((s) => activeTabOf(s)?.activePane);
  const activeSession = useTabs((s) => (activePane ? s.sessions[activePane] : undefined));
  useEffect(() => {
    if (!loaded || !activePane) return;
    const isSsh = !!terminals.get(activePane)?.ssh;
    if (!isSsh) void watch({ type: "local" }, panelOpen);
    else
      void watch(activeSession ? { type: "session", sessionId: activeSession } : null, panelOpen);
  }, [loaded, activePane, activeSession, panelOpen]);

  useEffect(() => {
    void useSettings
      .getState()
      .load()
      .then(async () => {
        const cfg = useSettings.getState().config;
        useFiles.setState({ showHidden: cfg.sftp.showHidden });
        if (useTabs.getState().tabs.length) return;
        // Reopen the tabs of the last run, if enabled.
        const saved =
          cfg.terminal.restoreSession && inTauri
            ? await backend.stateLoad<SavedSession>("session").catch(() => null)
            : null;
        if (!saved || !useTabs.getState().restore(saved)) useTabs.getState().newTab();
      });
    void useHosts.getState().load();
    void useVault.getState().refresh();
    void useSnippets.getState().load();
    void useLayouts.getState().load();
    // Seed local suggestions from the shell's own history files.
    if (inTauri)
      void backend
        .historyImportLocal()
        .then(async () => {
          if (useSettings.getState().config.terminal.hideSecrets) await dropSecretHistory();
        })
        .catch(() => {});
  }, []);

  // Shortcuts when focus is outside a terminal (terminals forward their own keys).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement)?.closest?.(".xterm")) return;
      const ui = useUi.getState();
      if (ui.palette || ui.confirm || ui.prompts.length || useHosts.getState().editing) return;
      if (
        useVault.getState().dialog ||
        ui.placeholders ||
        ui.textRequest ||
        ui.settingsSection ||
        useSnippets.getState().editing ||
        useHistoryBrowser.getState().open ||
        useLayouts.getState().saving ||
        useHosts.getState().editingFolder
      )
        return;
      // Let text fields (sidebar search, editors) keep their own keys.
      if ((e.target as HTMLElement)?.closest?.('input, textarea, select, [contenteditable="true"]'))
        return;
      handleShortcut(e);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  useEffect(
    () =>
      useTabs.subscribe((s, prev) => {
        if (s.tabs !== prev.tabs || s.activeTabId !== prev.activeTabId || s.cwds !== prev.cwds)
          saveSession();
        // Closing the last tab closes the window, like other modern terminals.
        if (prev.tabs.length > 0 && s.tabs.length === 0) {
          if (inTauri) void getCurrentWindow().close();
          else s.newTab();
        }
        // Re-assert focus on the active pane after tab switches.
        if (s.activeTabId !== prev.activeTabId) {
          const tab = s.tabs.find((t) => t.id === s.activeTabId);
          if (tab) requestAnimationFrame(() => terminals.get(tab.activePane)?.focus());
        }
      }),
    [],
  );

  return (
    <div
      // overflow-hidden still scrolls from code (focus, scrollIntoView, find in page),
      // which slides the whole UI out of the window; keep it in place.
      onScroll={(e) => {
        e.currentTarget.scrollTop = 0;
        e.currentTarget.scrollLeft = 0;
      }}
      className={`app-root flex h-full flex-col overflow-hidden ${translucent ? "" : "bg-bg"} ${rounded ? "rounded-[10px] border border-line" : ""}`}
    >
      {focusMode ? (
        <>
          <EdgeReveal edge="top">
            <TitleBar />
          </EdgeReveal>
          <FocusHint />
        </>
      ) : (
        <TitleBar />
      )}
      <div className="flex min-h-0 flex-1 gap-1.5 px-1.5">
        {sidebarOpen && <Sidebar />}
        <main className="relative min-w-0 flex-1">{loaded && <Workspace />}</main>
        {filesOpen && <FilesPanel />}
        {panelOpen && <ResourcePanel />}
      </div>
      {focusMode ? (
        <EdgeReveal edge="bottom">
          <StatusBar />
        </EdgeReveal>
      ) : (
        <StatusBar />
      )}
      <TutorialCard />
      <TableOverlay />
      <CommandPalette />
      <HistoryPanel />
      <SaveLayoutDialog />
      <HostEditor />
      <FolderDialog />
      <PromptDialog />
      <SnippetEditor />
      <PlaceholderDialog />
      <TextDialog />
      <TerminalMenu />
      <SettingsWindow />
      <VaultDialog />
      <ConfirmDialog />
    </div>
  );
}
