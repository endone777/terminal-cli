import { BookOpen, Server, Zap } from "lucide-react";
import { useState } from "react";

import { HostSidebar } from "@/components/hosts/HostSidebar";
import { ResizeHandle, usePanelWidth } from "@/components/layout/ResizeHandle";
import { useT } from "@/i18n";
import { NotebooksPanel } from "@/components/notebooks/NotebooksPanel";
import { useHosts, type SidebarTab } from "@/stores/hosts";
import { useNotebooks } from "@/stores/notebooks";

import { SnippetsPanel } from "./SnippetsPanel";

/** Left sidebar: saved hosts, saved commands and notebooks. */
export function Sidebar() {
  const t = useT();
  const tab = useHosts((s) => s.sidebarTab);
  // An open notebook needs room to read.
  const wide = useNotebooks((s) => s.open !== null) && tab === "notebooks";
  // A notebook keeps its own width, so reading one does not widen the host list.
  const [narrow, setNarrow] = usePanelWidth("sidebar", 288, { min: 220, max: 900 });
  const [roomy, setRoomy] = usePanelWidth("sidebar.notebook", 440, { min: 300, max: 1200 });
  const width = wide ? roomy : narrow;
  const [dragging, setDragging] = useState(false);
  const btn = (id: SidebarTab, label: string, Icon: typeof Server) => (
    <button
      onClick={() => useHosts.setState({ sidebarTab: id })}
      className={`flex flex-1 items-center justify-center gap-1.5 rounded-md py-1.5 text-xs font-medium transition ${tab === id ? "bg-surface-2 text-fg shadow-sm ring-1 ring-line" : "text-muted hover:text-fg"}`}
    >
      <Icon size={13} className={tab === id ? "text-accent" : ""} />
      {label}
    </button>
  );
  return (
    <aside
      style={{ width }}
      className={`ui-chrome animate-slide-left panel-card relative flex h-full shrink-0 flex-col bg-surface ${dragging ? "" : "transition-[width]"}`}
    >
      <ResizeHandle
        edge="right"
        width={width}
        min={wide ? 300 : 220}
        max={wide ? 1200 : 900}
        initial={wide ? 440 : 288}
        onChange={wide ? setRoomy : setNarrow}
        onDragging={setDragging}
      />
      <div className="m-2 mb-1 flex gap-0.5 rounded-lg bg-bg/70 p-0.5">
        {btn("hosts", t("hosts.title"), Server)}
        {btn("snippets", t("snippets.title"), Zap)}
        {btn("notebooks", t("notebooks.title"), BookOpen)}
      </div>
      {tab === "hosts" ? (
        <HostSidebar />
      ) : tab === "snippets" ? (
        <SnippetsPanel />
      ) : (
        <NotebooksPanel />
      )}
    </aside>
  );
}
