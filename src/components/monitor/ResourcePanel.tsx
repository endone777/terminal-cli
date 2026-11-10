import { ArrowDown, ArrowUp, Cpu, HardDrive, Monitor, Server, X } from "lucide-react";
import { useMemo, useState } from "react";

import { ResizeHandle, usePanelWidth } from "@/components/layout/ResizeHandle";
import { useT } from "@/i18n";
import type { ProcessInfo, Snapshot } from "@/lib/ipc";
import {
  formatBytes,
  formatPercent,
  formatRate,
  formatUptime,
  levelClass,
  pct,
} from "@/lib/format";
import { useMetrics } from "@/stores/metrics";
import { useTheme } from "@/stores/settings";

import { Gauge, UsageBar } from "./Gauge";
import { TimeChart } from "./TimeChart";

export function ResourcePanel() {
  const t = useT();
  const snap = useMetrics((s) => s.snapshot);
  const history = useMetrics((s) => s.history);
  const unsupported = useMetrics((s) => s.unsupported);
  const key = useMetrics((s) => s.key);
  const theme = useTheme();
  const remote = key?.startsWith("ssh:") ?? false;
  const [width, setWidth] = usePanelWidth("monitor", 340, { min: 280, max: 1000 });

  return (
    <aside
      style={{ width }}
      className="ui-chrome animate-slide-right panel-card relative flex h-full shrink-0 flex-col bg-surface"
    >
      <ResizeHandle
        edge="left"
        width={width}
        min={280}
        max={1000}
        initial={340}
        onChange={setWidth}
      />
      <div className="flex h-9 items-center gap-2 pr-1.5 pl-3">
        {remote ? (
          <Server size={13} className="text-accent" />
        ) : (
          <Monitor size={13} className="text-accent" />
        )}
        <span className="truncate text-[11px] font-semibold tracking-wider text-muted uppercase">
          {t("monitor.title")}
        </span>
        <div className="flex-1" />
        <button
          title={t("monitor.closeHint")}
          onClick={() => useMetrics.getState().togglePanel(false)}
          className="flex h-6 w-6 items-center justify-center rounded text-muted hover:bg-surface-2 hover:text-fg"
        >
          <X size={14} />
        </button>
      </div>

      <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-3 pb-4">
        {unsupported ? (
          <p className="rounded-md bg-surface-2 p-3 text-xs text-muted">
            {t("monitor.unsupported")}
          </p>
        ) : !snap ? (
          <p className="p-3 text-center text-xs text-muted">{t("monitor.waiting")}</p>
        ) : (
          <>
            <HostHeader snap={snap} remote={remote} />
            <div className="grid grid-cols-4 gap-1">
              <Gauge
                value={snap.cpu}
                label={t("monitor.cpu")}
                detail={t("monitor.coresN", { n: snap.cores.length })}
              />
              <Gauge
                value={pct(snap.memUsed, snap.memTotal)}
                label={t("monitor.memory")}
                detail={`${formatBytes(snap.memUsed)} / ${formatBytes(snap.memTotal)}`}
              />
              <Gauge
                value={pct(snap.swapUsed, snap.swapTotal)}
                label={t("monitor.swap")}
                detail={snap.swapTotal ? formatBytes(snap.swapUsed) : "—"}
              />
              <RootDiskGauge snap={snap} />
            </div>

            <Section title={t("monitor.cpuHistory")}>
              <TimeChart
                t={history.t}
                series={[{ label: t("monitor.cpu"), color: theme.ui.accent, values: history.cpu }]}
                yMax={100}
                format={formatPercent}
              />
            </Section>

            <Section title={t("monitor.network")}>
              <TimeChart
                t={history.t}
                series={[
                  { label: `↓ ${t("monitor.in")}`, color: theme.ui.accent2, values: history.rx },
                  { label: `↑ ${t("monitor.out")}`, color: theme.ui.accent, values: history.tx },
                ]}
                format={formatRate}
              />
            </Section>

            {snap.cores.length > 1 && (
              <Section title={t("monitor.cores")} icon={<Cpu size={12} />}>
                <div className="grid grid-cols-8 gap-1">
                  {snap.cores.map((c, i) => (
                    <div
                      key={i}
                      className="flex flex-col items-center gap-0.5"
                      title={`#${i}: ${formatPercent(c)}`}
                    >
                      <div className="relative h-10 w-full overflow-hidden rounded-sm bg-surface-2">
                        <div
                          className={`absolute inset-x-0 bottom-0 ${levelClass(c)}`}
                          style={{
                            height: `${c}%`,
                            background: "currentColor",
                            transition: "height 400ms ease",
                          }}
                        />
                      </div>
                      <span className="text-[9px] text-muted tabular-nums">{Math.round(c)}</span>
                    </div>
                  ))}
                </div>
              </Section>
            )}

            {snap.disks.length > 0 && (
              <Section title={t("monitor.disks")} icon={<HardDrive size={12} />}>
                <div className="space-y-2">
                  {snap.disks.map((d) => {
                    const p = pct(d.used, d.total);
                    return (
                      <div key={d.mount} title={`${d.mount} (${d.fs})`}>
                        <div className="mb-1 flex items-baseline gap-2 text-[11px]">
                          <span className="truncate font-mono text-fg">{d.mount}</span>
                          <span className="ml-auto shrink-0 text-muted tabular-nums">
                            {formatBytes(d.used)} / {formatBytes(d.total)}
                          </span>
                          <span className={`w-9 shrink-0 text-right tabular-nums ${levelClass(p)}`}>
                            {formatPercent(p)}
                          </span>
                        </div>
                        <UsageBar value={p} />
                      </div>
                    );
                  })}
                </div>
              </Section>
            )}

            <Section title={t("monitor.processes")}>
              <ProcessTable procs={snap.procs} />
            </Section>
          </>
        )}
      </div>
    </aside>
  );
}

function HostHeader({ snap, remote }: { snap: Snapshot; remote: boolean }) {
  const t = useT();
  return (
    <div className="rounded-lg bg-bg/60 px-3 py-2">
      <div className="flex items-center gap-2">
        <span className="truncate font-medium text-fg">
          {snap.host || t("monitor.thisComputer")}
        </span>
        {!remote && (
          <span className="rounded bg-surface-2 px-1 text-[10px] text-muted">
            {t("monitor.local")}
          </span>
        )}
      </div>
      <div className="mt-0.5 truncate text-[11px] text-muted">{snap.os}</div>
      <div className="mt-1.5 flex gap-3 text-[11px] text-muted">
        <span>
          {t("monitor.uptime")}{" "}
          <span className="text-fg tabular-nums">{formatUptime(snap.uptime)}</span>
        </span>
        {snap.load && (
          <span title={t("monitor.loadHint")}>
            {t("monitor.load")}{" "}
            <span className="text-fg tabular-nums">
              {snap.load.map((l) => l.toFixed(2)).join(" ")}
            </span>
          </span>
        )}
        <span className="ml-auto flex items-center gap-1 tabular-nums">
          <ArrowDown size={11} className="text-accent-2" />
          {formatRate(snap.rxRate)}
          <ArrowUp size={11} className="ml-1 text-accent" />
          {formatRate(snap.txRate)}
        </span>
      </div>
    </div>
  );
}

function RootDiskGauge({ snap }: { snap: Snapshot }) {
  const t = useT();
  // The system disk: "/" on Unix, else the largest one (e.g. C:\ on Windows).
  const disk =
    snap.disks.find((d) => d.mount === "/") ?? [...snap.disks].sort((a, b) => b.total - a.total)[0];
  if (!disk) return <Gauge value={0} label={t("monitor.disk")} detail="—" />;
  return (
    <Gauge
      value={pct(disk.used, disk.total)}
      label={t("monitor.disk")}
      detail={`${formatBytes(disk.used, 0)} / ${formatBytes(disk.total, 0)}`}
    />
  );
}

type SortKey = "cpu" | "mem" | "name" | "pid";

function ProcessTable({ procs }: { procs: ProcessInfo[] }) {
  const t = useT();
  const [sort, setSort] = useState<{ key: SortKey; desc: boolean }>({ key: "cpu", desc: true });
  const rows = useMemo(() => {
    const sorted = [...procs].sort((a, b) => {
      const d =
        sort.key === "name"
          ? a.name.localeCompare(b.name)
          : (a[sort.key] as number) - (b[sort.key] as number);
      return sort.desc ? -d : d;
    });
    return sorted.slice(0, 25);
  }, [procs, sort]);

  if (procs.length === 0) return <p className="text-xs text-muted">{t("monitor.waiting")}</p>;

  const head = (key: SortKey, label: string, cls = "") => (
    <th
      className={`cursor-pointer py-1 font-medium select-none hover:text-fg ${cls} ${sort.key === key ? "text-fg" : ""}`}
      onClick={() => setSort({ key, desc: sort.key === key ? !sort.desc : key !== "name" })}
      aria-sort={sort.key === key ? (sort.desc ? "descending" : "ascending") : "none"}
    >
      {label}
      {sort.key === key ? (sort.desc ? " ↓" : " ↑") : ""}
    </th>
  );

  return (
    <table className="w-full table-fixed text-[11px]">
      <thead className="text-left text-muted">
        <tr>
          {head("name", t("monitor.process"))}
          {head("pid", "PID", "w-12 text-right")}
          {head("cpu", "CPU", "w-12 text-right")}
          {head("mem", t("monitor.mem"), "w-16 text-right")}
        </tr>
      </thead>
      <tbody>
        {rows.map((p) => (
          <tr key={p.pid} className="border-t border-line/50 hover:bg-surface-2/60">
            <td className="truncate py-0.5 pr-2 text-fg" title={p.name}>
              {p.name}
            </td>
            <td className="text-right text-muted tabular-nums">{p.pid}</td>
            <td className="text-right text-fg tabular-nums">{p.cpu.toFixed(1)}</td>
            <td className="text-right text-muted tabular-nums">{formatBytes(p.mem, 0)}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function Section({
  title,
  icon,
  children,
}: {
  title: string;
  icon?: React.ReactNode;
  children: React.ReactNode;
}) {
  return (
    <section>
      <h3 className="mb-1.5 flex items-center gap-1.5 text-[11px] font-semibold tracking-wide text-muted uppercase">
        {icon}
        {title}
      </h3>
      {children}
    </section>
  );
}
