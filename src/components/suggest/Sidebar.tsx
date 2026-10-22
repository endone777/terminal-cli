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
  const btn = (id: SidebarTab, label: string) => (
    <button
      onClick={() => useHosts.setState({ sidebarTab: id })}
      className={`flex-1 rounded-md py-1 text-xs transition ${tab === id ? "bg-surface-2 text-fg" : "text-muted hover:text-fg"}`}
    >
      {label}
    </button>
  );
  return (
    <aside
      className={`ui-chrome animate-slide-left flex h-full shrink-0 flex-col border-r border-line bg-surface transition-[width] ${wide ? "w-[440px]" : "w-72"}`}
    >
      <div className="flex gap-1 px-2 pt-2">
        {btn("hosts", t("hosts.title"))}
        {btn("snippets", t("snippets.title"))}
        {btn("notebooks", t("notebooks.title"))}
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
