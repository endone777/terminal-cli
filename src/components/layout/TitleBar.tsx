import { getCurrentWindow } from "@tauri-apps/api/window";
import { ChevronDown, Copy, Minus, PanelLeft, Plus, Server, Square, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { useT } from "@/i18n";
import { inTauri } from "@/lib/ipc";
import { leaves } from "@/lib/panes";
import { isMac } from "@/lib/platform";
import { terminals } from "@/lib/terminals";
import { useHosts } from "@/stores/hosts";
import { useSettings } from "@/stores/settings";
import { useWindow } from "@/stores/window";
import { tabTitle, useTabs, type Tab } from "@/stores/tabs";
import { useUi } from "@/stores/ui";

export function TitleBar() {
  const t = useT();
  const tabs = useTabs((s) => s.tabs);
  const newTab = useTabs((s) => s.newTab);
  const [drag, setDrag] = useState<{ from: number; over: number } | null>(null);
  const nav = useRef<HTMLElement>(null);

  /**
   * Tabs move with pointer events, not HTML drag and drop: WebKitGTK and
   * Windows' title-bar handling both get in the way of the latter.
   */
  const startDrag = (e: React.PointerEvent, from: number) => {
    if (e.button !== 0) return;
    const startX = e.clientX;
    let moved = false;
    let over = from;
    const tabAt = (x: number) => {
      const els = [...(nav.current?.querySelectorAll<HTMLElement>("[data-tab-index]") ?? [])];
      if (!els.length) return from;
      for (const el of els) {
        const r = el.getBoundingClientRect();
        if (x < r.right) return Number(el.dataset.tabIndex);
      }
      return els.length - 1;
    };
    const move = (ev: PointerEvent) => {
      if (!moved && Math.abs(ev.clientX - startX) < 6) return;
      moved = true;
      over = tabAt(ev.clientX);
      setDrag({ from, over });
    };
    const up = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", up);
      if (moved && over !== from) useTabs.getState().moveTab(from, over);
      setDrag(null);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", up);
  };
  // With the system title bar (macOS) the OS draws the window controls.
  const native = useSettings((s) => s.platform?.nativeDecorations ?? false);
  const wsl = useSettings((s) => s.platform?.wsl ?? false);

  return (
    <header
      data-drag
      onMouseDown={onDragAreaMouseDown}
      onDoubleClick={onDragAreaDoubleClick}
      className="ui-chrome flex h-10 shrink-0 items-stretch gap-1 border-b border-line bg-surface pr-0"
      style={{ paddingLeft: isMac && !wsl ? 78 : 8 }}
    >
      {!isMac && <Logo />}
      <SidebarToggle />
      <nav ref={nav} data-drag className="flex min-w-0 items-end gap-0.5 overflow-x-auto pt-1.5">
        {tabs.map((tab, i) => (
          <TabItem
            key={tab.id}
            tab={tab}
            index={i}
            onPointerDown={(e) => startDrag(e, i)}
            dragging={drag?.from === i}
            dropTarget={drag !== null && drag.over === i && drag.from !== i}
          />
        ))}
      </nav>
      <div className="flex items-center gap-0.5 self-center">
        <IconButton title={t("title.newTab")} onClick={() => newTab()}>
          <Plus size={15} />
        </IconButton>
        <IconButton
          title={t("title.chooseShell")}
          onClick={() => useUi.getState().openPalette("shells")}
        >
          <ChevronDown size={14} />
        </IconButton>
      </div>
      <div data-drag className="flex-1" />
      {!native && inTauri && <WindowControls />}
    </header>
  );
}

function Logo() {
  return (
    <div data-drag className="flex items-center pr-2 pl-1">
      <svg width="18" height="18" viewBox="0 0 24 24" className="pointer-events-none">
        <ellipse
          cx="12"
          cy="12"
          rx="10"
          ry="4.5"
          fill="none"
          stroke="var(--ui-accent)"
          strokeWidth="1.6"
          transform="rotate(-25 12 12)"
        />
        <path
          d="M8.5 9.5 11 12l-2.5 2.5"
          fill="none"
          stroke="var(--ui-text)"
          strokeWidth="1.8"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
        <path d="M12.5 15h3" stroke="var(--ui-accent-2)" strokeWidth="1.8" strokeLinecap="round" />
      </svg>
    </div>
  );
}

function TabItem({
  tab,
  index,
  onPointerDown,
  dragging,
  dropTarget,
}: {
  tab: Tab;
  index: number;
  onPointerDown: (e: React.PointerEvent) => void;
  dragging: boolean;
  dropTarget: boolean;
}) {
  const t = useT();
  const active = useTabs((s) => s.activeTabId === tab.id);
  const title = useTabs((s) => tabTitle(tab, s.paneTitles, s.cwds));
  const busy = useTabs((s) => leaves(tab.root).some((p) => s.activity[p]));
  const paneCount = leaves(tab.root).length;
  const ssh = terminals.get(tab.activePane)?.ssh;
  const envId = useTabs((s) => s.envs[tab.activePane]);
  const env = useSettings((s) => s.config.environments.find((e) => e.id === envId));
  const renaming = useUi((s) => s.renamingTab === tab.id);

  return (
    <div
      data-tab-index={index}
      onPointerDown={(e) => {
        if (!renaming) onPointerDown(e);
      }}
      onMouseDown={(e) => {
        if (e.button === 1) {
          e.preventDefault();
          useTabs.getState().closeTab(tab.id);
        } else {
          useTabs.getState().activateTab(tab.id);
        }
      }}
      onDoubleClick={() => useUi.getState().setRenamingTab(tab.id)}
      title={`${title}${index < 9 ? `  (Ctrl+Alt+${index + 1})` : ""}`}
      className={[
        "animate-tab-in group relative flex h-full max-w-[220px] min-w-[120px] cursor-default items-center gap-2 rounded-t-lg pr-1.5 pl-3 transition-colors",
        active ? "bg-term text-fg" : "text-muted hover:bg-surface-2/60 hover:text-fg",
        dropTarget ? "ring-1 ring-accent" : "",
        dragging ? "opacity-60" : "",
      ].join(" ")}
    >
      {active && <span className="absolute inset-x-3 top-0 h-0.5 rounded-full bg-accent" />}
      {ssh ? (
        <Server
          size={12}
          className={`shrink-0 ${busy ? "text-accent-2" : ""}`}
          style={busy ? undefined : { color: ssh.color ?? "var(--ui-accent)" }}
        />
      ) : (
        <span
          className={`h-1.5 w-1.5 shrink-0 rounded-full ${busy ? "bg-accent-2" : active ? "bg-ok" : "bg-muted/50"}`}
        />
      )}
      {renaming ? (
        <RenameInput tabId={tab.id} initial={title} />
      ) : (
        <span className="truncate">{title}</span>
      )}
      {env && (
        <span
          className="shrink-0 rounded px-1 text-[10px] font-semibold uppercase"
          style={{ color: env.color, background: `${env.color}26` }}
          title={t("env.badge", { name: env.name })}
        >
          {env.name}
        </span>
      )}
      {tab.broadcast && (
        <span
          className="shrink-0 rounded bg-warn/20 px-1 text-[10px] font-semibold text-warn"
          title={t("action.pane.broadcast")}
        >
          ⇉
        </span>
      )}
      {paneCount > 1 && (
        <span className="rounded bg-surface-2 px-1 text-[10px] text-muted">{paneCount}</span>
      )}
      <button
        onMouseDown={(e) => e.stopPropagation()}
        onClick={() => useTabs.getState().closeTab(tab.id)}
        className="ml-auto rounded p-0.5 opacity-0 transition group-hover:opacity-100 hover:bg-surface-2"
        aria-label={t("title.closeTab")}
      >
        <X size={13} />
      </button>
    </div>
  );
}

function RenameInput({ tabId, initial }: { tabId: string; initial: string }) {
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => ref.current?.select(), []);
  const finish = (value: string | null) => {
    if (value !== null) useTabs.getState().renameTab(tabId, value);
    useUi.getState().setRenamingTab(null);
  };
  return (
    <input
      ref={ref}
      defaultValue={initial}
      onMouseDown={(e) => e.stopPropagation()}
      onBlur={(e) => finish(e.currentTarget.value)}
      onKeyDown={(e) => {
        if (e.key !== "Enter" && e.key !== "Escape") return;
        finish(e.key === "Enter" ? e.currentTarget.value : null);
        // Keyboard done: typing goes back to the terminal (a click elsewhere keeps its own focus).
        const tab = useTabs.getState().tabs.find((x) => x.id === tabId);
        if (tab) requestAnimationFrame(() => terminals.get(tab.activePane)?.focus());
      }}
      className="w-full min-w-0 rounded bg-surface-2 px-1 text-fg outline-none ring-1 ring-accent"
    />
  );
}

function SidebarToggle() {
  const t = useT();
  const open = useHosts((s) => s.sidebarOpen);
  return (
    <div className="flex items-center self-center pr-1">
      <button
        title={t("title.hosts")}
        onClick={() => useHosts.getState().toggleSidebar()}
        className={`flex h-7 w-7 items-center justify-center rounded-md transition hover:bg-surface-2 ${open ? "text-accent" : "text-muted hover:text-fg"}`}
      >
        <PanelLeft size={15} />
      </button>
    </div>
  );
}

function IconButton(props: React.ButtonHTMLAttributes<HTMLButtonElement>) {
  return (
    <button
      {...props}
      className="flex h-7 w-7 items-center justify-center rounded-md text-muted transition hover:bg-surface-2 hover:text-fg"
    />
  );
}

/**
 * Window dragging and double-click maximize are handled here rather than with
 * Tauri's drag regions, whose built-in maximize misplaces windows under WSLg.
 */
function isDragTarget(e: React.MouseEvent) {
  return (e.target as HTMLElement).hasAttribute("data-drag");
}

function onDragAreaMouseDown(e: React.MouseEvent) {
  if (e.button !== 0 || e.detail > 1 || !isDragTarget(e) || !inTauri) return;
  void getCurrentWindow().startDragging();
}

function onDragAreaDoubleClick(e: React.MouseEvent) {
  if (isDragTarget(e)) void useWindow.getState().toggleMaximize();
}

function WindowControls() {
  const t = useT();
  const win = getCurrentWindow();
  const maximized = useWindow((s) => s.maximized);

  const btn = "flex h-full w-11 items-center justify-center text-muted transition hover:text-fg";
  return (
    <div className="flex">
      <button
        className={`${btn} hover:bg-surface-2`}
        onClick={() => void win.minimize()}
        aria-label={t("title.minimize")}
      >
        <Minus size={15} />
      </button>
      <button
        className={`${btn} hover:bg-surface-2`}
        onClick={() => void useWindow.getState().toggleMaximize()}
        aria-label={t("title.maximize")}
      >
        {maximized ? <Copy size={12} className="-scale-x-100" /> : <Square size={12} />}
      </button>
      <button
        className={`${btn} hover:bg-bad hover:text-white`}
        onClick={() => void win.close()}
        aria-label={t("title.close")}
      >
        <X size={16} />
      </button>
    </div>
  );
}
