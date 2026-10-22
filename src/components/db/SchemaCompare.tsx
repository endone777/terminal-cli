import { Loader2, X } from "lucide-react";
import { useEffect, useState } from "react";

import { formatError, useT, type Key } from "@/i18n";
import { writeClipboard } from "@/lib/clipboard";
import type { DbView } from "@/lib/db";
import { ipc, type DbHostOptions, type DbSchema } from "@/lib/ipc";
import { diffSchemas } from "@/lib/schemaDiff";
import { hostLabel, useHosts } from "@/stores/hosts";

/** This database against another saved one: what differs, and the script to align it. */
export function SchemaCompare({
  view,
  schema,
  onClose,
  onInsert,
}: {
  view: DbView;
  schema: DbSchema;
  onClose(): void;
  onInsert(sql: string): void;
}) {
  const t = useT();
  const hosts = useHosts((s) => s.hosts).filter((h) => h.kind === "postgres");
  const self = view.opts.target.type === "host" ? view.opts.target.hostId : null;
  const [hostId, setHostId] = useState(hosts.find((h) => h.id !== self)?.id ?? hosts[0]?.id ?? "");
  const host = hosts.find((h) => h.id === hostId);
  const [database, setDatabase] = useState("");
  const [password, setPassword] = useState("");
  const [needPassword, setNeedPassword] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<ReturnType<typeof diffSchemas> | null>(null);
  const [onlyCurrent, setOnlyCurrent] = useState(true);

  useEffect(() => {
    setDatabase(((host?.options ?? {}) as DbHostOptions).database ?? "");
    setNeedPassword(false);
    setPassword("");
  }, [host]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const compare = async () => {
    if (!host) return;
    setBusy(true);
    setError(null);
    setResult(null);
    try {
      const opened = await ipc.dbConnect(
        { type: "host", hostId: host.id, database: database || undefined },
        password || null,
        false,
        () => {},
      );
      try {
        const other = await ipc.dbSchema(opened.id);
        setResult(diffSchemas(schema, other, onlyCurrent ? [view.currentSchema] : undefined));
      } finally {
        void ipc.dbClose(opened.id);
      }
    } catch (e) {
      const code = (e as { code?: string })?.code;
      if (code === "db.password_required" || code === "db.auth_failed") setNeedPassword(true);
      setError(formatError(e));
    } finally {
      setBusy(false);
    }
  };

  const field =
    "rounded border border-line bg-bg px-2 py-1 text-[12px] text-fg outline-none focus:border-accent";
  return (
    <div
      className="fixed inset-0 z-40 flex items-center justify-center bg-black/40 p-4"
      onMouseDown={onClose}
    >
      <div
        onMouseDown={(e) => e.stopPropagation()}
        className="animate-pop flex max-h-[88vh] w-[min(980px,95vw)] flex-col overflow-hidden rounded-xl border border-line bg-surface shadow-2xl"
      >
        <div className="flex items-center gap-2 border-b border-line px-4 py-2.5 text-[12.5px]">
          <span className="font-semibold text-fg">{t("db.cmp.title")}</span>
          <span className="text-muted">{view.opts.label} → …</span>
          <div className="flex-1" />
          <button
            onClick={onClose}
            className="rounded p-1 text-muted hover:bg-surface-2 hover:text-fg"
          >
            <X size={14} />
          </button>
        </div>
        <form
          className="flex flex-wrap items-center gap-2 border-b border-line px-4 py-2.5 text-[12px] text-muted"
          onSubmit={(e) => {
            e.preventDefault();
            void compare();
          }}
        >
          {t("db.cmp.with")}
          <select value={hostId} onChange={(e) => setHostId(e.target.value)} className={field}>
            {hosts.map((h) => (
              <option key={h.id} value={h.id}>
                {hostLabel(h)}
              </option>
            ))}
          </select>
          {t("db.field.database")}
          <input
            value={database}
            onChange={(e) => setDatabase(e.target.value)}
            placeholder="postgres"
            className={`${field} w-36`}
          />
          {needPassword && (
            <input
              type="password"
              autoFocus
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder={t("db.password")}
              className={`${field} w-40`}
            />
          )}
          <label className="flex items-center gap-1">
            <input
              type="checkbox"
              checked={onlyCurrent}
              onChange={(e) => setOnlyCurrent(e.target.checked)}
            />
            {t("db.cmp.onlySchema", { schema: view.currentSchema })}
          </label>
          <button
            disabled={busy || !host}
            className="ml-auto flex items-center gap-1.5 rounded-md bg-accent px-3 py-1 font-medium text-bg hover:opacity-90 disabled:opacity-50"
          >
            {busy && <Loader2 size={12} className="animate-spin" />}
            {t("db.cmp.run")}
          </button>
        </form>
        {!hosts.length && <p className="p-4 text-[12px] text-muted">{t("db.cmp.noHosts")}</p>}
        {error && (
          <p className="mx-4 mt-3 rounded bg-bad/10 px-3 py-2 text-[12px] text-bad">{error}</p>
        )}
        {result && (
          <div className="grid min-h-0 flex-1 grid-cols-2 gap-0 overflow-hidden">
            <div className="min-h-0 overflow-auto border-r border-line p-3 text-[12px]">
              {result.diffs.length === 0 ? (
                <p className="py-6 text-center text-ok">{t("db.cmp.same")}</p>
              ) : (
                result.diffs.map((d, i) => (
                  <div key={i} className="border-b border-line/40 py-1">
                    <span
                      className={`mr-2 rounded px-1.5 text-[10.5px] font-semibold ${/Extra/.test(d.kind) ? "bg-bad/15 text-bad" : /Missing|Labels/.test(d.kind) ? "bg-ok/15 text-ok" : "bg-warn/15 text-warn"}`}
                    >
                      {t(`db.cmp.kind.${d.kind}` as Key)}
                    </span>
                    <span className="font-mono text-fg">
                      {d.object}
                      {d.column ? `.${d.column}` : ""}
                    </span>
                    {(d.here || d.there) && (
                      <span className="ml-2 font-mono text-[11px] text-muted">
                        {d.here ?? "—"} ⟷ {d.there ?? "—"}
                      </span>
                    )}
                  </div>
                ))
              )}
            </div>
            <div className="flex min-h-0 flex-col">
              {result.heavy.length > 0 && (
                <p className="border-b border-warn/40 bg-warn/10 px-3 py-2 text-[11.5px] text-warn">
                  ⚠ {t("db.cmp.heavy", { tables: result.heavy.join(", ") })}
                </p>
              )}
              <pre className="min-h-0 flex-1 overflow-auto bg-bg p-3 font-mono text-[11.5px] whitespace-pre-wrap text-fg select-text">
                {result.script || "—"}
              </pre>
              {result.script && (
                <div className="flex gap-2 border-t border-line p-2 text-[12px]">
                  <span className="flex-1 text-[11px] text-muted">{t("db.cmp.scriptHint")}</span>
                  <button
                    className="rounded px-2 py-1 text-muted hover:bg-surface-2 hover:text-fg"
                    onClick={() => void writeClipboard(result.script)}
                  >
                    {t("db.copy")}
                  </button>
                  <button
                    className="rounded bg-accent px-2 py-1 font-medium text-bg hover:opacity-90"
                    onClick={() => {
                      onInsert(result.script);
                      onClose();
                    }}
                  >
                    {t("db.cmp.toConsole")}
                  </button>
                </div>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
