import { BookOpen, Server, Zap } from "lucide-react";

import { HostSidebar } from "@/components/hosts/HostSidebar";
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
      className={`ui-chrome animate-slide-left panel-card flex h-full shrink-0 flex-col bg-surface transition-[width] ${wide ? "w-[440px]" : "w-72"}`}
    >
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
