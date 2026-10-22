import { Activity, Gauge, HardDrive, RefreshCw } from "lucide-react";
import { useEffect, useState } from "react";

import { useT } from "@/i18n";
import type { DbView } from "@/lib/db";
import type { DbQueryResult } from "@/lib/ipc";
import { useUi } from "@/stores/ui";

import { ResultGrid } from "./ResultGrid";

type Page = "activity" | "slow" | "sizes";

const QUERIES: Record<Page, string> = {
  activity: `SELECT pid, usename AS "user", datname AS db, state,
  COALESCE(wait_event_type || ': ' || wait_event, '') AS waiting,
  to_char(now() - query_start, 'HH24:MI:SS') AS running,
  NULLIF(array_to_string(pg_blocking_pids(pid), ', '), '') AS blocked_by,
  left(regexp_replace(query, '\\s+', ' ', 'g'), 500) AS query
FROM pg_stat_activity
WHERE pid <> pg_backend_pid() AND state IS DISTINCT FROM 'idle' AND backend_type = 'client backend'
ORDER BY query_start NULLS LAST`,
  slow: `SELECT calls, round(total_exec_time::numeric, 1) AS total_ms, round(mean_exec_time::numeric, 2) AS mean_ms,
  rows, left(regexp_replace(query, '\\s+', ' ', 'g'), 500) AS query
FROM pg_stat_statements ORDER BY total_exec_time DESC LIMIT 50`,
  sizes: `SELECT n.nspname AS schema, c.relname AS table, pg_size_pretty(pg_total_relation_size(c.oid)) AS total,
  pg_size_pretty(pg_relation_size(c.oid)) AS data, pg_size_pretty(pg_indexes_size(c.oid)) AS indexes,
  c.reltuples::bigint AS rows, s.n_dead_tup AS dead_rows, s.last_autovacuum
FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
LEFT JOIN pg_stat_user_tables s ON s.relid = c.oid
WHERE c.relkind IN ('r', 'm', 'p') AND n.nspname NOT IN ('pg_catalog', 'information_schema') AND n.nspname NOT LIKE 'pg_toast%'
ORDER BY pg_total_relation_size(c.oid) DESC LIMIT 100`,
};

/** PostgreSQL at a glance: running queries (with locks), the slowest ones, table sizes. */
export function MonitorView({ view }: { view: DbView }) {
  const t = useT();
  const [page, setPage] = useState<Page>("activity");
  const [result, setResult] = useState<DbQueryResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [auto, setAuto] = useState(true);
  const [tick, setTick] = useState(0);

  useEffect(() => {
    let live = true;
    void view.monitorQuery(QUERIES[page]).then((out) => {
      if (!live) return;
      if (!out) setError(t("db.mon.noConn"));
      else if (out.error)
        setError(
          page === "slow" && out.error.code === "42P01"
            ? t("db.mon.noStatements")
            : out.error.message,
        );
      else {
        setError(null);
        setResult(out.results[out.results.length - 1] ?? null);
      }
    });
    return () => {
      live = false;
    };
  }, [page, tick, view, t]);

  // Activity refreshes itself every 2 s.
  useEffect(() => {
    if (page !== "activity" || !auto) return;
    const id = setInterval(() => setTick((x) => x + 1), 2000);
    return () => clearInterval(id);
  }, [page, auto]);

  const act = async (pid: string, kill: boolean) => {
    if (kill) {
      const ok = await useUi.getState().askConfirm({
        title: t("db.mon.terminateTitle", { pid }),
        confirmLabel: t("db.mon.terminate"),
        danger: true,
      });
      if (!ok) return;
    }
    await view.monitorQuery(
      `SELECT ${kill ? "pg_terminate_backend" : "pg_cancel_backend"}(${Number(pid)})`,
    );
    setTick((x) => x + 1);
  };

  const tabs: { id: Page; icon: typeof Activity; label: string }[] = [
    { id: "activity", icon: Activity, label: t("db.mon.activity") },
    { id: "slow", icon: Gauge, label: t("db.mon.slow") },
    { id: "sizes", icon: HardDrive, label: t("db.mon.sizes") },
  ];
  const pidCol = result?.columns.indexOf("pid") ?? -1;
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex shrink-0 items-center gap-1 border-b border-line px-2 py-1 text-[11.5px]">
        {tabs.map((x) => (
          <button
            key={x.id}
            onClick={() => {
              setResult(null);
              setPage(x.id);
            }}
            className={`flex items-center gap-1 rounded px-2 py-0.5 ${page === x.id ? "bg-surface-2 text-fg" : "text-muted hover:text-fg"}`}
          >
            <x.icon size={12} /> {x.label}
          </button>
        ))}
        <div className="flex-1" />
        {page === "activity" && (
          <label className="flex items-center gap-1 text-muted">
            <input type="checkbox" checked={auto} onChange={(e) => setAuto(e.target.checked)} />
            {t("db.mon.auto")}
          </label>
        )}
        <button
          title={t("db.explorer.refresh")}
          onClick={() => setTick((x) => x + 1)}
          className="rounded p-1 text-muted hover:bg-surface-2 hover:text-fg"
        >
          <RefreshCw size={12} />
        </button>
      </div>
      {error && <p className="p-3 text-[12px] text-warn">{error}</p>}
      {!error && result && result.rows.length === 0 && (
        <p className="p-4 text-center text-[12px] text-muted">{t("db.mon.empty")}</p>
      )}
      {!error && result && result.rows.length > 0 && (
        <ResultGrid
          columns={result.columns}
          rows={result.rows}
          rowLinks={
            pidCol >= 0
              ? (ri) => {
                  const pid = result.rows[ri]?.[pidCol];
                  return pid
                    ? [
                        { label: t("db.mon.cancel"), run: () => void act(pid, false) },
                        { label: t("db.mon.terminate"), run: () => void act(pid, true) },
                      ]
                    : [];
                }
              : undefined
          }
        />
      )}
      {page === "activity" && result && result.rows.length > 0 && (
        <p className="shrink-0 border-t border-line px-2 py-1 text-[11px] text-muted">
          {t("db.mon.hint")}
        </p>
      )}
    </div>
  );
}
