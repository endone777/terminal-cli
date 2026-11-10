import { open, save } from "@tauri-apps/plugin-dialog";
import {
  Activity,
  AlertTriangle,
  Copy,
  Database,
  Download,
  History,
  Loader2,
  Lock,
  LockOpen,
  Play,
  PlayCircle,
  Square,
  X,
} from "lucide-react";
import { useEffect, useMemo, useReducer, useRef, useState } from "react";

import { ResizeHandle, usePanelWidth } from "@/components/layout/ResizeHandle";
import { formatError, useT } from "@/i18n";
import { writeClipboard } from "@/lib/clipboard";
import {
  dbViews,
  formatRows,
  qualified,
  quoteIdent,
  type CopyFormat,
  type DbView,
  type FkLink,
  type ResultTab,
} from "@/lib/db";
import {
  editCount,
  editStatements,
  inverseStatements,
  literal,
  noEdits,
  parseDelimited,
  rowsToInserts,
  type Edits,
} from "@/lib/dbEdit";
import { ipc } from "@/lib/ipc";
import { macShortcuts } from "@/lib/keymap";
import { dangerOf, splitSql, statementAt, type Statement } from "@/lib/sqlSplit";
import { bindParams, findParams } from "@/lib/sqlParams";
import { rowAsPhp } from "@/lib/laravel";
import { useTabs } from "@/stores/tabs";
import { useUi } from "@/stores/ui";

import { Explorer } from "./Explorer";
import { ChartView } from "./ChartView";
import { MonitorView } from "./MonitorView";
import { PlanView } from "./PlanView";
import { ResultGrid, type ColumnMeta, type GridEditing } from "./ResultGrid";
import { SqlEditor, type SqlEditorHandle } from "./SqlEditor";

function useView(paneId: string): DbView | undefined {
  const view = dbViews.get(paneId);
  const [, bump] = useReducer((x: number) => x + 1, 0);
  useEffect(() => view?.subscribe(bump), [view]);
  return view;
}

export function DbPane({ paneId, tabId }: { paneId: string; tabId: string }) {
  const t = useT();
  const view = useView(paneId);
  const active = useTabs((s) => s.tabs.find((x) => x.id === tabId)?.activePane === paneId);
  const editor = useRef<SqlEditorHandle>(null);
  const [editorH, setEditorH] = useState(220);
  const [showHistory, setShowHistory] = useState(false);
  const [showMonitor, setShowMonitor] = useState(false);
  const [params, setParams] = useState<{
    names: string[];
    resolve(values: Record<string, string> | null): void;
  } | null>(null);
  if (!view) return null;
  const state = view.state;

  const run = async (mode: "current" | "all") => {
    const ed = editor.current;
    if (!ed || view.run.running) return;
    let statements: Statement[];
    const sel = ed.selection();
    if (mode === "all") statements = splitSql(ed.text());
    else if (sel)
      statements = splitSql(sel.text).map((s) => ({
        ...s,
        from: s.from + sel.from,
        to: s.to + sel.from,
      }));
    else {
      const st = statementAt(ed.text(), ed.cursor());
      statements = st ? [st] : [];
    }
    if (!statements.length) return;
    // A rolled-back transaction is still pending: continuing without it must be a choice.
    if (view.lostTx && !view.autoCommit) {
      const ok = await useUi.getState().askConfirm({
        title: t("db.lost.continueTitle", { n: view.lostTx.statements.length }),
        detail: view.lostTx.statements.join(";\n") + ";",
        confirmLabel: t("db.lost.continue"),
        danger: true,
      });
      if (!ok) return;
      view.forgetLost();
    }
    // :name / $1 parameters: asked for, then put in as literals.
    const names = [...new Set(statements.flatMap((st) => findParams(st.text)))];
    if (names.length) {
      const values = await new Promise<Record<string, string> | null>((resolve) =>
        setParams({ names, resolve }),
      );
      setParams(null);
      if (!values) return;
      statements = statements.map((st) => ({ ...st, text: bindParams(st.text, values) }));
    }
    // Changes: the planner says how many rows; many rows or no WHERE asks first.
    const notes: string[] = [];
    let ask: string | null = null;
    for (const st of statements) {
      const danger = dangerOf(st.text);
      const changes = /^\s*(update|delete)\b/i.test(st.text);
      const rows = changes ? await view.estimateRows(st.text) : null;
      if (danger || (rows ?? 0) > 1000) {
        ask ??= danger ? t(`db.confirm.${danger}`) : t("db.confirm.many");
        notes.push(
          st.text +
            (rows != null ? `\n-- ${t("db.confirm.estimate", { n: rows.toLocaleString() })}` : ""),
        );
      }
    }
    if (ask) {
      const ok = await useUi.getState().askConfirm({
        title: ask,
        detail: notes.join(";\n\n"),
        confirmLabel: t("db.confirm.run"),
        danger: true,
      });
      if (!ok) return;
    }
    await view.runStatements(statements);
    const at = view.run.error?.at;
    if (at != null) ed.reveal(at);
    else ed.focus();
  };

  const startDrag = (e: React.PointerEvent) => {
    const startY = e.clientY;
    const startH = editorH;
    const move = (ev: PointerEvent) =>
      setEditorH(Math.max(80, Math.min(window.innerHeight - 220, startH + ev.clientY - startY)));
    const up = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
  };

  const info = state.kind === "connected" ? state.info : null;
  const result =
    view.results.find((r) => r.id === view.activeResult) ?? view.results[view.results.length - 1];

  return (
    <div
      data-db-pane={paneId}
      className={`flex h-full min-h-0 flex-col bg-term ${active ? "" : "opacity-95"}`}
      onMouseDown={() => useTabs.getState().focusPane(paneId)}
    >
      {/* Toolbar */}
      <div className="flex h-9 shrink-0 items-center gap-2 overflow-hidden border-b border-line bg-surface px-3 text-[12px] whitespace-nowrap">
        <Database size={14} style={{ color: view.opts.color ?? "var(--ui-accent)" }} />
        <span className="font-semibold text-fg">{view.opts.label}</span>
        {info && (
          <>
            <span className="text-muted">{info.user}@</span>
            <select
              title={t("db.switchDb")}
              value={info.database}
              disabled={view.tx !== "none" || view.run.running}
              onChange={(e) => void view.switchDatabase(e.target.value)}
              className="max-w-[160px] rounded border border-transparent bg-transparent px-0.5 text-[12px] text-fg outline-none hover:border-line focus:border-accent"
            >
              {(view.schema?.databases.length ? view.schema.databases : [info.database]).map(
                (d) => (
                  <option key={d} value={d}>
                    {d}
                  </option>
                ),
              )}
            </select>
            <span className="text-muted">·</span>
            <select
              title={t("db.switchSchema")}
              value={view.currentSchema}
              onChange={(e) => void view.setSchema(e.target.value)}
              className="max-w-[140px] rounded border border-transparent bg-transparent px-0.5 text-[12px] text-accent outline-none hover:border-line focus:border-accent"
            >
              {(view.schema?.schemas.length ? view.schema.schemas : [view.currentSchema]).map(
                (sc) => (
                  <option key={sc} value={sc}>
                    {sc}
                  </option>
                ),
              )}
            </select>
            <span className="hidden rounded bg-surface-2 px-1.5 text-[10.5px] text-muted 2xl:inline">
              PostgreSQL {info.serverVersion.split(" ")[0]}
            </span>
            <span
              title={info.tls ? t("db.tls") : t("db.noTlsHint")}
              className={`flex items-center gap-1 text-[10.5px] ${info.tls ? "text-ok" : "text-warn"}`}
            >
              {info.tls ? <Lock size={11} /> : <LockOpen size={11} />}
              {info.tls ? "TLS" : t("db.noTls")}
            </span>
            {info.readOnly && (
              <span className="rounded bg-warn/20 px-1.5 text-[10.5px] font-semibold text-warn">
                {t("db.readOnly")}
              </span>
            )}
            <TxControls view={view} />
            {view.undoStack.length > 0 && (
              <button
                title={t("db.undo.hint", {
                  table: view.undoStack[view.undoStack.length - 1].title,
                })}
                onMouseDown={(e) => e.preventDefault()}
                onClick={async () => {
                  const last = view.undoStack[view.undoStack.length - 1];
                  const ok = await useUi.getState().askConfirm({
                    title: t("db.undo.title", { table: last.title }),
                    detail: last.statements.join(";\n") + ";",
                    confirmLabel: t("db.undo.run"),
                  });
                  if (ok) await view.undoLast();
                }}
                className="ml-1 rounded px-1.5 py-0.5 text-[10.5px] text-accent hover:bg-surface-2"
              >
                ↶ {t("db.undo.button")}
              </button>
            )}
          </>
        )}
        <div className="flex-1" />
        {info && (
          <>
            <ToolBtn
              title={`${t("db.run")} (${macShortcuts("Ctrl+Enter")})`}
              disabled={view.run.running}
              onClick={() => void run("current")}
              primary
            >
              <Play size={13} /> {t("db.run")}
            </ToolBtn>
            <ToolBtn
              title={`${t("db.runAll")} (${macShortcuts("Ctrl+Shift+Enter")})`}
              disabled={view.run.running}
              onClick={() => void run("all")}
            >
              <PlayCircle size={13} /> {t("db.runAll")}
            </ToolBtn>
            <ToolBtn
              title={t("db.stop")}
              disabled={!view.run.running}
              onClick={() => void view.cancel()}
            >
              <Square size={12} /> {t("db.stop")}
            </ToolBtn>
            <ToolBtn
              title={t("db.mon.title")}
              onClick={() => setShowMonitor((v) => !v)}
              active={showMonitor}
            >
              <Activity size={13} />
            </ToolBtn>
            <ToolBtn
              title={t("db.history")}
              onClick={() => setShowHistory((v) => !v)}
              active={showHistory}
            >
              <History size={13} />
            </ToolBtn>
          </>
        )}
      </div>

      {params && <ParamsDialog view={view} names={params.names} onDone={params.resolve} />}
      {state.kind !== "connected" ? (
        <Connecting view={view} />
      ) : (
        <div className="flex min-h-0 flex-1">
          <ExplorerColumn>
            <Explorer
              view={view}
              schema={view.schema}
              onInsert={(text) => editor.current?.insert(text)}
            />
          </ExplorerColumn>
          <div className="flex min-w-0 flex-1 flex-col">
            <div style={{ height: editorH }} className="shrink-0">
              <SqlEditor
                ref={editor}
                initial={view.consoleText}
                schema={view.schema}
                defaultSchema={view.currentSchema}
                placeholderText={t("db.editorPlaceholder")}
                onChange={(text) => (view.consoleText = text)}
                onRun={(mode) => void run(mode)}
                onOpenTable={(sc, name) => void view.browse(sc, name)}
              />
            </div>
            <div
              onPointerDown={startDrag}
              onDoubleClick={() => setEditorH(220)}
              className="h-1.5 shrink-0 cursor-row-resize border-y border-line bg-surface hover:bg-accent/30"
            />
            {view.lostTx && (
              <div className="flex shrink-0 items-center gap-2 border-y border-bad/40 bg-bad/15 px-3 py-1.5 text-[12px] text-bad">
                <AlertTriangle size={14} className="shrink-0" />
                <span className="min-w-0 flex-1" title={view.lostTx.statements.join(";\n")}>
                  {t(view.lostTx.blocking ? "db.lost.bannerBlocking" : "db.lost.banner", {
                    n: view.lostTx.statements.length,
                    s: view.lostTx.seconds,
                  })}
                </span>
                <button
                  className="rounded bg-bad/20 px-2 py-0.5 font-semibold hover:bg-bad/30"
                  onClick={() => void view.replayLost()}
                >
                  {t("db.lost.replay")}
                </button>
                <button
                  className="rounded px-2 py-0.5 hover:bg-bad/20"
                  onClick={() => view.forgetLost()}
                >
                  {t("db.lost.forget")}
                </button>
              </div>
            )}
            <StatusLine view={view} />
            <div className="flex min-h-0 flex-1">
              <div className="flex min-w-0 flex-1 flex-col">
                {showMonitor ? (
                  <MonitorView view={view} />
                ) : (
                  <>
                    <ResultTabs view={view} current={result} />
                    {result ? <ResultView key={result.id} view={view} tab={result} /> : <Empty />}
                  </>
                )}
              </div>
              {showHistory && (
                <HistoryPanel
                  view={view}
                  onPick={(sql) =>
                    editor.current?.insert(sql.endsWith(";") ? `${sql}\n` : `${sql};\n`)
                  }
                  onClose={() => setShowHistory(false)}
                />
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

function ToolBtn({
  children,
  title,
  onClick,
  disabled,
  primary,
  active,
}: {
  children: React.ReactNode;
  title: string;
  onClick(): void;
  disabled?: boolean;
  primary?: boolean;
  active?: boolean;
}) {
  return (
    <button
      title={title}
      disabled={disabled}
      onMouseDown={(e) => e.preventDefault()}
      onClick={onClick}
      className={`flex items-center gap-1 rounded-md px-2 py-1 transition disabled:opacity-40 ${
        primary
          ? "bg-accent font-medium text-bg hover:opacity-90"
          : active
            ? "bg-surface-2 text-fg"
            : "text-muted hover:bg-surface-2 hover:text-fg"
      }`}
    >
      {children}
    </button>
  );
}

function Connecting({ view }: { view: DbView }) {
  const t = useT();
  const [password, setPassword] = useState("");
  const [remember, setRemember] = useState(true);
  const state = view.state;
  const canRemember = view.opts.target.type === "host";
  return (
    <div className="flex flex-1 items-center justify-center p-6">
      <div className="w-[min(380px,92%)] dialog-card bg-surface p-5 text-[13px]">
        <div className="mb-3 flex items-center gap-2 font-semibold text-fg">
          <Database size={16} className="text-accent" />
          {view.opts.label}
        </div>
        {state.kind === "connecting" && (
          <p className="flex items-center gap-2 text-muted">
            <Loader2 size={14} className="animate-spin" /> {t("db.connecting")}
          </p>
        )}
        {state.kind === "password" && (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void view.connect(password, canRemember && remember);
            }}
            className="space-y-3"
          >
            {state.wrong && <p className="text-xs text-bad">{t("db.wrongPassword")}</p>}
            <input
              autoFocus
              type="password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder={t("db.password")}
              className="w-full rounded-lg border border-line bg-bg px-2.5 py-1.5 text-fg outline-none transition focus:border-accent focus:ring-3 focus:ring-accent/20"
            />
            {canRemember && (
              <label className="flex items-center gap-2 text-xs text-muted">
                <input
                  type="checkbox"
                  checked={remember}
                  onChange={(e) => setRemember(e.target.checked)}
                />
                {t("db.remember")}
              </label>
            )}
            <button className="w-full rounded-md bg-accent py-1.5 font-medium text-bg hover:opacity-90">
              {t("common.connect")}
            </button>
          </form>
        )}
        {state.kind === "closed" && (
          <div className="space-y-3">
            <p className="rounded-md bg-bad/10 px-3 py-2 text-xs whitespace-pre-wrap text-bad">
              {state.reason ?? t("db.closed")}
            </p>
            <button
              className="w-full rounded-md bg-accent py-1.5 font-medium text-bg hover:opacity-90"
              onClick={() => void view.connect()}
            >
              {t("db.reconnect")}
            </button>
          </div>
        )}
      </div>
    </div>
  );
}

function StatusLine({ view }: { view: DbView }) {
  const t = useT();
  const r = view.run;
  if (r.running)
    return (
      <div className="flex shrink-0 items-center gap-2 px-3 py-1 text-[11.5px] text-muted">
        <Loader2 size={12} className="animate-spin" /> {t("db.running")}
      </div>
    );
  if (r.error)
    return (
      <div className="shrink-0 border-b border-bad/30 bg-bad/10 px-3 py-1.5 text-[12px] text-bad">
        <div className="flex items-start gap-1.5">
          <AlertTriangle size={13} className="mt-0.5 shrink-0" />
          <span className="font-medium">{r.error.message}</span>
          {r.error.code && (
            <span className="ml-auto font-mono text-[10.5px] opacity-70">{r.error.code}</span>
          )}
        </div>
        {r.error.detail && <div className="pl-5 text-[11.5px] opacity-90">{r.error.detail}</div>}
        {r.error.hint && <div className="pl-5 text-[11.5px] text-fg/80">💡 {r.error.hint}</div>}
      </div>
    );
  if (!r.summary && !r.notices.length) return null;
  return (
    <div className="shrink-0 px-3 py-1 text-[11.5px] text-muted">
      {r.summary && <span>{t("db.done", { summary: r.summary })}</span>}
      {r.notices.map((n, i) => (
        <div key={i} className="font-mono text-[11px] text-accent-2">
          {n}
        </div>
      ))}
    </div>
  );
}

function ResultTabs({ view, current }: { view: DbView; current?: ResultTab }) {
  if (!view.results.length) return null;
  return (
    <div className="flex shrink-0 gap-0.5 overflow-x-auto border-b border-line px-2 pt-1">
      {view.results.map((r) => (
        <div
          key={r.id}
          onClick={() => view.selectResult(r.id)}
          title={r.sql}
          className={`group flex max-w-[200px] cursor-default items-center gap-1.5 rounded-t-md px-2 py-1 text-[11.5px] ${
            current?.id === r.id ? "bg-surface-2 text-fg" : "text-muted hover:text-fg"
          }`}
        >
          <span className="truncate">{r.title}</span>
          <button
            onClick={(e) => {
              e.stopPropagation();
              view.closeResult(r.id);
            }}
            className="rounded opacity-0 group-hover:opacity-100 hover:bg-surface"
          >
            <X size={11} />
          </button>
        </div>
      ))}
    </div>
  );
}

function ResultView({ view, tab }: { view: DbView; tab: ResultTab }) {
  const t = useT();
  const r = tab.result;
  const [edits, setEdits] = useState<Edits>(noEdits);
  // A fresh result (re-query, other tab) drops the pending edits.
  useEffect(() => setEdits(noEdits()), [r]);
  const info = view.state.kind === "connected" ? view.state.info : null;
  const pk = tab.table ? view.primaryKey(tab.table.schema, tab.table.name) : [];
  const editable =
    !!tab.table && !info?.readOnly && pk.length > 0 && pk.every((k) => r.columns.includes(k));
  const source = tab.table ?? tab.source;
  const fkByName = source
    ? view.foreignKeys(source.schema, source.name)
    : new Map<string, FkLink>();
  const fks = new Map<number, FkLink>();
  r.columns.forEach((c, i) => {
    const l = fkByName.get(c);
    if (l) fks.set(i, l);
  });
  const pending = editCount(edits);
  const [chart, setChart] = useState(false);
  const [watch, setWatch] = useState(0);
  const [flash, setFlash] = useState<Set<string> | undefined>();
  // Watch mode: the same query every N seconds, changed cells flash.
  useEffect(() => {
    if (!watch || pending) return;
    let clear: ReturnType<typeof setTimeout> | undefined;
    const id = setInterval(() => {
      void view.refreshTab(tab.id).then((changed) => {
        if (!changed?.size) return;
        setFlash(changed);
        clearTimeout(clear);
        clear = setTimeout(() => setFlash(undefined), 1800);
      });
    }, watch * 1000);
    return () => {
      clearInterval(id);
      clearTimeout(clear);
    };
  }, [watch, pending, tab.id, view]);

  // Column kinds for the cell editors: booleans and enums pick, JSON gets a text box.
  const table = source ? view.table(source.schema, source.name) : undefined;
  const meta: (ColumnMeta | undefined)[] = r.columns.map((name) => {
    const col = table?.columns.find((c) => c.name === name);
    if (!col) return undefined;
    const type = col.dataType.replace(/"/g, "");
    if (type === "boolean") return { kind: "bool", nullable: col.nullable };
    if (type === "json" || type === "jsonb") return { kind: "json", nullable: col.nullable };
    const e = view.schema?.enums.find((x) => x.name === type || `${x.schema}.${x.name}` === type);
    if (e) return { kind: "enum", options: e.labels, nullable: col.nullable };
    return { kind: "text", nullable: col.nullable };
  });

  // Rows as shown: edits applied, new rows at the end.
  const rows = useMemo(() => {
    const base = r.rows.map((row, ri) => {
      const u = edits.updates[ri];
      return u ? row.map((v, ci) => (ci in u ? u[ci] : v)) : row;
    });
    return [
      ...base,
      ...edits.inserts.map((ins) => r.columns.map((_, ci) => (ci in ins ? ins[ci] : null))),
    ];
  }, [r, edits]);

  const editing: GridEditing | undefined = editable
    ? {
        isDefault: (ri, ci) =>
          ri >= r.rows.length && !(ci in (edits.inserts[ri - r.rows.length] ?? {})),
        mark: (ri, ci) => {
          if (ri >= r.rows.length) return "new";
          if (edits.deletes.includes(ri)) return "deleted";
          return edits.updates[ri] && ci in edits.updates[ri] ? "changed" : null;
        },
        setCell: (ri, ci, value) =>
          setEdits((e) => {
            if (ri >= r.rows.length) {
              const inserts = e.inserts.map((row, i) =>
                i === ri - r.rows.length ? { ...row, [ci]: value } : row,
              );
              return { ...e, inserts };
            }
            const row = { ...(e.updates[ri] ?? {}) };
            if (value === r.rows[ri][ci]) delete row[ci];
            else row[ci] = value;
            return { ...e, updates: { ...e.updates, [ri]: row } };
          }),
        addRow: (copyOf) =>
          setEdits((e) => {
            const row: Record<number, string | null> = {};
            if (copyOf !== undefined)
              rows[copyOf]?.forEach((v, ci) => {
                // Keys and generated values stay unset: the server gives new ones.
                const col = table?.columns.find((c) => c.name === r.columns[ci]);
                if (pk.includes(r.columns[ci]) || /nextval\(/.test(col?.default ?? "")) return;
                if (copyOf >= r.rows.length && !(ci in (e.inserts[copyOf - r.rows.length] ?? {})))
                  return;
                row[ci] = v;
              });
            return { ...e, inserts: [...e.inserts, row] };
          }),
        toggleDelete: (ri) =>
          setEdits((e) => {
            if (ri >= r.rows.length)
              return { ...e, inserts: e.inserts.filter((_, i) => i !== ri - r.rows.length) };
            return {
              ...e,
              deletes: e.deletes.includes(ri)
                ? e.deletes.filter((x) => x !== ri)
                : [...e.deletes, ri],
            };
          }),
      }
    : undefined;

  const applyEdits = async () => {
    if (!tab.table) return;
    const statements = editStatements(tab.table, r.columns, pk, r.rows, edits);
    const ok = await useUi.getState().askConfirm({
      title: t("db.edit.preview", { n: statements.length }),
      detail: statements.join(";\n") + ";",
      confirmLabel: t(view.autoCommit ? "db.edit.apply" : "db.edit.applyTx"),
      danger: edits.deletes.length > 0,
    });
    if (!ok) return;
    const out = await view.applyEdits(statements);
    if (!out) return;
    // New rows' keys come back from RETURNING: the undo deletes exactly them.
    const keys = out.results.filter((x) => x.columns.length && x.rows.length).map((x) => x.rows[0]);
    view.pushUndo(tab.table.name, inverseStatements(tab.table, r.columns, pk, r.rows, edits, keys));
    void view.browse(tab.table.schema, tab.table.name);
  };

  /** Rows of other tables pointing at this row (customer → its orders). */
  const rowLinks = (ri: number): { label: string; run(): void }[] => {
    const asPhp = {
      label: t("db.copyPhp"),
      run: () =>
        void writeClipboard(
          rowAsPhp(
            r.columns,
            rows[ri],
            r.columns.map((n) => table?.columns.find((c) => c.name === n)?.dataType),
          ),
        ),
    };
    if (!source || !view.schema || ri >= r.rows.length) return [asPhp];
    return [
      asPhp,
      ...view.schema.foreignKeys
        .filter(
          (fk) =>
            fk.refSchema === source.schema &&
            fk.refTable === source.name &&
            fk.columns.length === 1,
        )
        .flatMap((fk) => {
          const at = r.columns.indexOf(fk.refColumns[0]);
          const value = at >= 0 ? r.rows[ri][at] : null;
          if (value === null) return [];
          return [
            {
              label: `${t("db.referencing")} ${fk.table}.${fk.columns[0]}`,
              run: () => {
                void view.browse(fk.schema, fk.table, {
                  where: `${quoteIdent(fk.columns[0])} = ${literal(value)}`,
                  orderBy: "",
                  limit: 500,
                });
              },
            },
          ];
        }),
    ];
  };

  /** Pasted or imported rows become pending new rows. */
  const addRows = (data: string[][], startCol: number) =>
    setEdits((e) => ({
      ...e,
      inserts: [...e.inserts, ...rowsToInserts(data, r.columns, startCol)],
    }));

  const importCsv = async () => {
    const path = await open({
      multiple: false,
      filters: [{ name: "CSV", extensions: ["csv", "tsv", "txt"] }],
    });
    if (typeof path !== "string") return;
    const text = await ipc.fileReadText(path).catch((e) => {
      alert(formatError(e));
      return null;
    });
    if (text) addRows(parseDelimited(text).slice(0, 20000), 0);
  };

  const followFk = (link: FkLink, value: string) =>
    void view.browse(link.schema, link.table, {
      where: `${quoteIdent(link.column)} = ${literal(value)}`,
      orderBy: "",
      limit: 500,
    });
  const [where, setWhere] = useState(tab.table?.where ?? "");
  const [orderBy, setOrderBy] = useState(tab.table?.orderBy ?? "");
  const [copied, setCopied] = useState<string | null>(null);
  useEffect(() => {
    setWhere(tab.table?.where ?? "");
    setOrderBy(tab.table?.orderBy ?? "");
  }, [tab.id, tab.table?.where, tab.table?.orderBy]);

  const target = tab.table ? qualified(tab.table.schema, tab.table.name) : "table_name";
  const copyAs = async (format: CopyFormat) => {
    await writeClipboard(formatRows(r.columns, r.rows, format, target));
    setCopied(format);
    setTimeout(() => setCopied(null), 1200);
  };
  const exportCsv = async () => {
    const path = await save({
      defaultPath: `${tab.title.replace(/[^\w.-]+/g, "_")}.csv`,
      filters: [{ name: "CSV", extensions: ["csv"] }],
    });
    if (path)
      await ipc
        .fileWriteText(path, formatRows(r.columns, r.rows, "csv"))
        .catch((e) => alert(formatError(e)));
  };
  const apply = () =>
    tab.table && void view.browse(tab.table.schema, tab.table.name, { where, orderBy, limit: 500 });

  if (tab.plan) return <PlanView plan={tab.plan} />;
  if (!r.columns.length)
    return (
      <div className="p-4 text-[12.5px] text-fg">
        {t("db.affected", { n: r.rowsAffected ?? 0 })}{" "}
        <span className="text-muted">· {r.ms} ms</span>
      </div>
    );

  const input =
    "min-w-0 flex-1 rounded border border-line bg-bg px-2 py-0.5 font-mono text-[11.5px] text-fg outline-none transition focus:border-accent focus:ring-3 focus:ring-accent/20";
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {tab.table && (
        <form
          className="flex shrink-0 items-center gap-2 border-b border-line px-2 py-1 text-[11px] text-muted"
          onSubmit={(e) => {
            e.preventDefault();
            apply();
          }}
        >
          <span className="font-mono">WHERE</span>
          <input
            value={where}
            onChange={(e) => setWhere(e.target.value)}
            className={input}
            placeholder="id > 100"
          />
          <span className="font-mono">ORDER BY</span>
          <input
            value={orderBy}
            onChange={(e) => setOrderBy(e.target.value)}
            className={`${input} max-w-[200px]`}
            placeholder="id DESC"
          />
          <button
            type="submit"
            className="rounded bg-surface-2 px-2 py-0.5 text-fg hover:bg-accent/30"
          >
            {t("db.apply")}
          </button>
        </form>
      )}
      {editable && pending > 0 && (
        <div className="flex shrink-0 items-center gap-2 border-b border-warn/30 bg-warn/10 px-2 py-1 text-[11.5px] text-warn">
          <span>{t("db.edit.pending", { n: pending })}</span>
          <div className="flex-1" />
          <button
            className="rounded px-2 py-0.5 text-muted hover:bg-surface-2 hover:text-fg"
            onClick={() => setEdits(noEdits())}
          >
            {t("db.edit.discard")}
          </button>
          <button
            className="rounded bg-accent px-2 py-0.5 font-medium text-bg hover:opacity-90"
            onClick={() => void applyEdits()}
          >
            {t("db.edit.review")}
          </button>
        </div>
      )}
      {chart ? (
        <ChartView key={r.columns.join("\u0001")} result={r} />
      ) : (
        <ResultGrid
          columns={r.columns}
          rows={rows}
          editing={editing}
          fks={fks}
          onFollow={followFk}
          meta={meta}
          rowLinks={rowLinks}
          onPasteRows={editable ? addRows : undefined}
          flash={flash}
        />
      )}
      <div className="flex shrink-0 items-center gap-2 border-t border-line px-2 py-1 text-[11px] text-muted">
        <span>
          {t("db.rows", { n: r.rows.length })} · {r.ms} ms
        </span>
        {editable ? (
          <button
            className="rounded px-1 text-accent hover:bg-surface-2"
            title={t("db.edit.hint")}
            onClick={() => setEdits((e) => ({ ...e, inserts: [...e.inserts, {}] }))}
          >
            + {t("db.edit.addRow")}
          </button>
        ) : null}
        {editable ? (
          <button
            className="rounded px-1 text-accent hover:bg-surface-2"
            title={t("db.edit.importHint")}
            onClick={() => void importCsv()}
          >
            {t("db.edit.import")}
          </button>
        ) : tab.table && !info?.readOnly && !pk.length ? (
          <span title={t("db.edit.noPkHint")}>{t("db.edit.noPk")}</span>
        ) : null}
        <button
          className={`rounded px-1 hover:bg-surface-2 ${chart ? "text-accent" : ""}`}
          onClick={() => setChart((v) => !v)}
        >
          {t(chart ? "db.chart.table" : "db.chart.show")}
        </button>
        <label className="flex items-center gap-1" title={t("db.watch.hint")}>
          ⟳
          <select
            value={watch}
            onChange={(e) => setWatch(Number(e.target.value))}
            className={`rounded bg-transparent text-[11px] outline-none ${watch ? "text-accent" : ""}`}
          >
            {[0, 2, 5, 10, 30, 60].map((n) => (
              <option key={n} value={n}>
                {n ? `${n} s` : t("db.watch.off")}
              </option>
            ))}
          </select>
        </label>
        {r.truncated && (
          <span className="text-warn" title={t("db.truncatedHint")}>
            {t("db.truncated")}
          </span>
        )}
        {tab.table && r.rows.length >= tab.table.limit && (
          <button
            className="text-accent hover:underline"
            onClick={() =>
              void view.browse(tab.table!.schema, tab.table!.name, {
                limit: tab.table!.limit + 500,
              })
            }
          >
            {t("db.loadMore")}
          </button>
        )}
        <div className="flex-1" />
        <Copy size={11} />
        {(["tsv", "csv", "json", "markdown", "insert"] as const).map((f) => (
          <button
            key={f}
            className="rounded px-1 hover:bg-surface-2 hover:text-fg"
            onClick={() => void copyAs(f)}
          >
            {copied === f ? "✓" : f.toUpperCase()}
          </button>
        ))}
        <button
          className="flex items-center gap-1 rounded px-1 hover:bg-surface-2 hover:text-fg"
          onClick={() => void exportCsv()}
        >
          <Download size={11} /> {t("db.export")}
        </button>
      </div>
    </div>
  );
}

/** The schema tree beside the editor, with a draggable right edge. */
function ExplorerColumn({ children }: { children: React.ReactNode }) {
  const [width, setWidth] = usePanelWidth("db.explorer", 240, {
    min: 160,
    max: 700,
    zoomed: false,
  });
  return (
    <div style={{ width }} className="relative shrink-0 border-r border-line bg-surface/60">
      <ResizeHandle
        edge="right"
        width={width}
        min={160}
        max={700}
        initial={240}
        onChange={setWidth}
      />
      {children}
    </div>
  );
}

function Empty() {
  const t = useT();
  return (
    <div className="flex flex-1 items-center justify-center p-6 text-center text-[12px] text-muted">
      <div className="space-y-1">
        <p>{t("db.emptyHint1")}</p>
        <p>{t("db.emptyHint2")}</p>
      </div>
    </div>
  );
}

function HistoryPanel({
  view,
  onPick,
  onClose,
}: {
  view: DbView;
  onPick(sql: string): void;
  onClose(): void;
}) {
  const t = useT();
  const [q, setQ] = useState("");
  const items = view.history.filter((h) => !q || h.sql.toLowerCase().includes(q.toLowerCase()));
  const [width, setWidth] = usePanelWidth("db.history", 288, { min: 200, max: 900, zoomed: false });
  return (
    <div
      style={{ width }}
      className="relative flex shrink-0 flex-col border-l border-line bg-surface"
    >
      <ResizeHandle
        edge="left"
        width={width}
        min={200}
        max={900}
        initial={288}
        onChange={setWidth}
      />
      <div className="flex items-center gap-2 border-b border-line px-2 py-1.5">
        <input
          autoFocus
          value={q}
          onChange={(e) => setQ(e.target.value)}
          placeholder={t("db.historySearch")}
          className="min-w-0 flex-1 rounded border border-line bg-bg px-2 py-0.5 text-[12px] text-fg outline-none"
        />
        <button onClick={onClose} className="rounded p-0.5 text-muted hover:text-fg">
          <X size={13} />
        </button>
      </div>
      <div className="min-h-0 flex-1 overflow-auto">
        {items.map((h, i) => (
          <button
            key={i}
            onClick={() => onPick(h.sql)}
            title={h.sql}
            className="block w-full border-b border-line/50 px-2 py-1.5 text-left hover:bg-surface-2"
          >
            <div className="line-clamp-3 font-mono text-[11px] whitespace-pre-wrap text-fg/90">
              {h.sql}
            </div>
            <div className={`mt-0.5 text-[10px] ${h.ok ? "text-muted" : "text-bad"}`}>
              {new Date(h.at).toLocaleString()} · {h.ms} ms
            </div>
          </button>
        ))}
        {!items.length && (
          <p className="p-3 text-center text-[11px] text-muted">{t("db.historyEmpty")}</p>
        )}
      </div>
    </div>
  );
}

/** Auto-commit switch; with a transaction open: its state, Commit and Rollback. */
function TxControls({ view }: { view: DbView }) {
  const t = useT();
  const tx = view.tx;
  return (
    <div className="ml-1 flex shrink-0 items-center gap-1 text-[10.5px] whitespace-nowrap">
      <button
        title={t("db.tx.autoHint")}
        onMouseDown={(e) => e.preventDefault()}
        onClick={() => (view.autoCommit = !view.autoCommit)}
        className={`rounded px-1.5 py-0.5 ${view.autoCommit ? "text-muted hover:bg-surface-2 hover:text-fg" : "bg-accent-2/20 text-accent-2"}`}
      >
        {t(view.autoCommit ? "db.tx.auto" : "db.tx.manual")}
      </button>
      {tx !== "none" && (
        <>
          <span
            className={`rounded px-1.5 py-0.5 font-semibold ${tx === "failed" ? "bg-bad/20 text-bad" : "bg-warn/20 text-warn"}`}
            title={t(tx === "failed" ? "db.tx.failedHint" : "db.tx.openHint")}
          >
            {t(tx === "failed" ? "db.tx.failed" : "db.tx.open")}
            {view.txSince != null && ` ${elapsed(Date.now() - view.txSince)}`}
          </span>
          {view.txLocks != null && view.txLocks > 0 && (
            <span className="flex items-center gap-0.5 text-warn" title={t("db.tx.locksHint")}>
              <Lock size={10} /> {view.txLocks}
            </span>
          )}
          {view.txBlocking > 0 && (
            <span
              className="animate-pulse rounded bg-bad/20 px-1.5 py-0.5 font-semibold text-bad"
              title={t("db.tx.blockingHint")}
            >
              {t("db.tx.blocking", { n: view.txBlocking })}
            </span>
          )}
          {view.txRollbackIn != null && (
            <span className="font-semibold text-bad" title={t("db.tx.rollbackHint")}>
              {t("db.tx.rollbackIn", { n: view.txRollbackIn })}
            </span>
          )}
          {tx === "open" && (
            <button
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => void view.commit()}
              className="rounded bg-ok/20 px-1.5 py-0.5 font-semibold text-ok hover:bg-ok/30"
            >
              Commit
            </button>
          )}
          <button
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => void view.rollback()}
            className="rounded bg-bad/15 px-1.5 py-0.5 font-semibold text-bad hover:bg-bad/25"
          >
            Rollback
          </button>
        </>
      )}
    </div>
  );
}

/** Values for :name / $1 parameters; the last ones per connection are suggested. */
function ParamsDialog({
  view,
  names,
  onDone,
}: {
  view: DbView;
  names: string[];
  onDone(values: Record<string, string> | null): void;
}) {
  const t = useT();
  const [values, setValues] = useState<Record<string, string>>(() =>
    Object.fromEntries(names.map((n) => [n, view.lastParams[n] ?? ""])),
  );
  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center dialog-backdrop pt-[15vh]"
      onMouseDown={() => onDone(null)}
    >
      <form
        onMouseDown={(e) => e.stopPropagation()}
        onSubmit={(e) => {
          e.preventDefault();
          view.lastParams = values;
          onDone(values);
        }}
        onKeyDown={(e) => e.key === "Escape" && onDone(null)}
        className="animate-pop w-[min(440px,90vw)] space-y-3 dialog-card bg-surface p-4"
      >
        <h2 className="text-[15px] font-semibold tracking-tight text-fg">{t("db.params.title")}</h2>
        {names.map((n, i) => (
          <label key={n} className="flex items-center gap-3">
            <span className="w-28 shrink-0 truncate font-mono text-[12px] text-accent">
              {n.startsWith("$") ? n : `:${n}`}
            </span>
            <input
              autoFocus={i === 0}
              value={values[n] ?? ""}
              onChange={(e) => setValues((v) => ({ ...v, [n]: e.target.value }))}
              className="min-w-0 flex-1 rounded-lg border border-line bg-bg px-2.5 py-1.5 font-mono text-[12px] text-fg outline-none transition focus:border-accent focus:ring-3 focus:ring-accent/20"
            />
          </label>
        ))}
        <p className="text-[11px] text-muted">{t("db.params.hint")}</p>
        <div className="flex justify-end gap-2">
          <button
            type="button"
            className="rounded-lg px-3 py-1.5 text-muted hover:bg-surface-2 hover:text-fg"
            onClick={() => onDone(null)}
          >
            {t("common.cancel")}
          </button>
          <button className="rounded-md bg-accent px-3 py-1.5 font-medium text-bg hover:opacity-90">
            {t("db.run")}
          </button>
        </div>
      </form>
    </div>
  );
}

/** 0:42, 3:05, 1:02:00 */
function elapsed(ms: number): string {
  const sec = Math.floor(ms / 1000);
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const ss = String(sec % 60).padStart(2, "0");
  return h ? `${h}:${String(m).padStart(2, "0")}:${ss}` : `${m}:${ss}`;
}
