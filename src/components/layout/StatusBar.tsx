import {
  Activity,
  Languages,
  Lock,
  LockOpen,
  Palette,
  Server,
  Settings,
  SquareTerminal,
} from "lucide-react";
import { useEffect, useState } from "react";

import { useLocale, useT } from "@/i18n";
import { shortcutLabel } from "@/lib/actions";
import { formatBytes, formatPercent, formatRate, levelClass, pct } from "@/lib/format";
import { useMetrics } from "@/stores/metrics";
import { Sparkline } from "@/components/monitor/Gauge";
import { terminals } from "@/lib/terminals";
import { useSettings, useTheme } from "@/stores/settings";
import { activeTabOf, useTabs } from "@/stores/tabs";
import { useUi } from "@/stores/ui";
import { useVault } from "@/stores/vault";

export function StatusBar() {
  const tr = useT();
  const locale = useLocale();
  const vault = { exists: useVault((s) => s.exists), unlocked: useVault((s) => s.unlocked) };
  const tab = useTabs(activeTabOf);
  const theme = useTheme();
  const paneId = tab?.activePane;
  const [size, setSize] = useState("");
  const [shell, setShell] = useState("");
  const isSsh = !!(paneId && terminals.get(paneId)?.ssh);
  const latency = useTabs((s) => (paneId ? s.latency[paneId] : undefined));

  useEffect(() => {
    const t = paneId ? terminals.get(paneId) : undefined;
    if (!t) return;
    const update = () => {
      setSize(`${t.term.cols}×${t.term.rows}`);
      setShell(t.label ?? "");
    };
    update();
    const sub = t.term.onResize(update);
    // Shell name is known only after the session starts.
    const timer = setTimeout(update, 300);
    return () => {
      sub.dispose();
      clearTimeout(timer);
    };
  }, [paneId]);

  const ghost =
    "flex h-5 items-center gap-1.5 rounded-md px-1.5 transition hover:bg-surface-2 hover:text-fg";
  return (
    <footer className="ui-chrome flex h-8 shrink-0 items-center gap-2 px-2.5 text-[11px] text-muted">
      <span className="flex h-5 items-center gap-1.5 rounded-md bg-accent/12 px-1.5 font-medium text-accent">
        {isSsh ? <Server size={12} /> : <SquareTerminal size={12} />}
        {shell || "—"}
      </span>
      {isSsh && latency !== undefined && (
        <span
          className={`flex items-center gap-1 tabular-nums ${latency < 80 ? "text-ok" : latency < 250 ? "text-warn" : "text-bad"}`}
          title={tr("status.rtt")}
        >
          <Activity size={12} />
          {latency} ms
        </span>
      )}
      <span className="tabular-nums">{size}</span>
      <Divider />
      <MetricsChips />
      <div className="flex-1" />
      {vault.exists && (
        <button
          className={`${ghost} ${vault.unlocked ? "text-ok" : ""}`}
          title={tr(vault.unlocked ? "status.vaultUnlocked" : "status.vaultLocked")}
          onClick={() =>
            void (vault.unlocked
              ? useVault.getState().lock()
              : useVault.getState().ensureUnlocked())
          }
        >
          {vault.unlocked ? <LockOpen size={12} /> : <Lock size={12} />}
        </button>
      )}
      <button
        className={ghost}
        title={tr("status.language")}
        onClick={() => useUi.getState().openPalette("languages")}
      >
        <Languages size={12} />
        <span className="uppercase">{locale}</span>
      </button>
      <button
        className={ghost}
        title={tr("action.view.theme")}
        onClick={() => useUi.getState().openPalette("themes")}
      >
        <Palette size={12} />
        {theme.name}
      </button>
      <button
        className={ghost}
        title={tr("action.app.settings")}
        onClick={() => useUi.getState().openSettings("appearance")}
      >
        <Settings size={12} />
      </button>
      <Divider />
      <button
        className={`${ghost} px-0.5`}
        title={tr("action.app.palette")}
        onClick={() => useUi.getState().openPalette()}
      >
        <kbd className="rounded border border-line bg-surface-2 px-1 font-sans text-[10.5px] leading-4 text-fg/80">
          {shortcutLabel("app.palette")}
        </kbd>
      </button>
    </footer>
  );
}

function Divider() {
  return <span className="h-3 w-px shrink-0 bg-line" />;
}

function MetricsChips() {
  const tr = useT();
  const snap = useMetrics((s) => s.snapshot);
  const cpuHistory = useMetrics((s) => s.history.cpu);
  const open = useMetrics((s) => s.panelOpen);
  const show = useSettings((s) => s.config.monitor);
  if (!snap || !(show.statusCpu || show.statusMem || show.statusNet)) return null;
  const mem = pct(snap.memUsed, snap.memTotal);
  return (
    <button
      onClick={() => useMetrics.getState().togglePanel()}
      className={`flex h-5 items-center gap-3 rounded-md px-1.5 transition hover:bg-surface-2 ${open ? "bg-surface-2 text-fg" : ""}`}
    >
      <span
        className={show.statusCpu ? "flex items-center gap-1.5" : "hidden"}
        title={tr("monitor.chipCpu", { host: snap.host })}
      >
        {tr("monitor.cpu")}
        <span className={`w-8 text-right tabular-nums ${levelClass(snap.cpu)}`}>
          {formatPercent(snap.cpu)}
        </span>
        <Sparkline values={cpuHistory.slice(-30)} />
      </span>
      <span
        className={show.statusMem ? "flex items-center gap-1.5" : "hidden"}
        title={tr("monitor.chipMem", {
          used: formatBytes(snap.memUsed),
          total: formatBytes(snap.memTotal),
        })}
      >
        {tr("monitor.memory")}
        <span className={`tabular-nums ${levelClass(mem)}`}>{formatPercent(mem)}</span>
      </span>
      <span
        className={show.statusNet ? "hidden items-center gap-1 tabular-nums md:flex" : "hidden"}
        title={tr("monitor.chipNet", { rx: formatRate(snap.rxRate), tx: formatRate(snap.txRate) })}
      >
        ↓{formatRate(snap.rxRate)} ↑{formatRate(snap.txRate)}
      </span>
    </button>
  );
}
