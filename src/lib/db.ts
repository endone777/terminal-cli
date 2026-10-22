// Database tabs (PostgreSQL): one DbView per pane holds the connection, the
// schema for the explorer and completion, the console text and the results.
import { formatError, t } from "@/i18n";
import {
  inTauri,
  ipc,
  type DbErrorInfo,
  type DbInfo,
  type DbQueryOutput,
  type DbQueryResult,
  type DbSchema,
  type DbTable,
  type DbTarget,
} from "@/lib/ipc";
import { splitSql, type Statement } from "@/lib/sqlSplit";
import { analyzesWrite, estimatedRows, explainAsJson, parsePlan, type Plan } from "@/lib/explain";
import { terminals } from "@/lib/terminals";
import { defaultConfig } from "@/lib/config";

/** An idle transaction that blocks other sessions is rolled back after this many seconds. */
const BLOCKING_IDLE_SECONDS = 15;

/** Lock / idle limits from the settings (the terminal registry carries the config). */
const dbSettings = () => ({ ...defaultConfig.db, ...terminals.config?.db });

export interface DbOptions {
  target: DbTarget;
  /** Shown in the tab: the host's name. */
  label: string;
  color?: string | null;
}

export type DbState =
  | { kind: "connecting" }
  | { kind: "password"; wrong: boolean }
  | { kind: "connected"; info: DbInfo }
  | { kind: "closed"; reason: string | null };

/** One result tab: a statement's rows (or its row count), or a table being browsed. */
export interface ResultTab {
  id: number;
  title: string;
  sql: string;
  result: DbQueryResult;
  /** Set when browsing a table: re-queried with these clauses. */
  table?: { schema: string; name: string; where: string; orderBy: string; limit: number };
  /** The one table a console SELECT reads (for foreign-key links). */
  source?: { schema: string; name: string };
  /** An EXPLAIN result, drawn as a tree. */
  plan?: Plan;
}

/** Transaction of the session: none, open, or failed (only ROLLBACK helps). */
export type TxState = "none" | "open" | "failed";

/** Where a foreign-key column points. */
export interface FkLink {
  schema: string;
  table: string;
  column: string;
}

export interface RunState {
  running: boolean;
  /** Error of the last run, with where it happened in the console text. */
  error: (DbErrorInfo & { at: number | null; statement: string }) | null;
  notices: string[];
  /** "3 statements · 120 ms" */
  summary: string | null;
}

const MAX_ROWS = 5000;
const HISTORY_KEEP = 300;

const store = {
  get(key: string): string | null {
    try {
      return localStorage.getItem(key);
    } catch {
      return null;
    }
  },
  set(key: string, value: string) {
    try {
      localStorage.setItem(key, value);
    } catch {
      // Private mode: the console just is not remembered.
    }
  },
};

export interface HistoryItem {
  sql: string;
  at: number;
  ok: boolean;
  ms: number;
}

export class DbView {
  state: DbState = { kind: "connecting" };
  schema: DbSchema | null = null;
  schemaError: string | null = null;
  results: ResultTab[] = [];
  activeResult = 0;
  run: RunState = { running: false, error: null, notices: [], summary: null };
  tx: TxState = "none";
  /** When the open transaction started / last ran something (ms). */
  txSince: number | null = null;
  private txIdleSince = 0;
  /** Locks the transaction holds (counted through the monitor connection). */
  txLocks: number | null = null;
  /** Sessions waiting for this transaction's locks right now. */
  txBlocking = 0;
  /** Statements of the open transaction (what an automatic rollback would lose). */
  private txStatements: string[] = [];
  /** A transaction Orbit rolled back by itself: its statements are not saved. */
  lostTx: { statements: string[]; seconds: number; blocking: number } | null = null;
  /** Seconds until the idle transaction is rolled back, when it is close. */
  txRollbackIn: number | null = null;
  private txTimer: ReturnType<typeof setInterval> | null = null;
  private backendPid: number | null = null;
  private id: string | null = null;
  private disposed = false;
  private listeners = new Set<() => void>();
  private nextTab = 1;
  /** Lets the console stop between statements of "Run all". */
  private stopRequested = false;

  constructor(
    readonly paneId: string,
    /** Changes when switching databases (the tab then reopens on the new one). */
    public opts: DbOptions,
  ) {}

  /** Key for what is remembered per connection (console text, history). */
  private get key(): string {
    const t = this.opts.target;
    return t.type === "host" ? t.hostId : `${t.user}@${t.host}:${t.port}/${t.database}`;
  }

  get consoleText(): string {
    return store.get(`orbit.db.console.${this.key}`) ?? "SELECT now();\n";
  }
  set consoleText(v: string) {
    store.set(`orbit.db.console.${this.key}`, v);
  }

  get history(): HistoryItem[] {
    try {
      return JSON.parse(store.get(`orbit.db.history.${this.key}`) ?? "[]") as HistoryItem[];
    } catch {
      return [];
    }
  }
  private addHistory(item: HistoryItem) {
    const all = [item, ...this.history.filter((h) => h.sql !== item.sql)].slice(0, HISTORY_KEEP);
    store.set(`orbit.db.history.${this.key}`, JSON.stringify(all));
  }

  subscribe(fn: () => void): () => void {
    this.listeners.add(fn);
    return () => {
      this.listeners.delete(fn);
    };
  }
  private changed() {
    for (const fn of this.listeners) fn();
  }

  get connected() {
    return this.state.kind === "connected";
  }

  /** Closing would lose something: a running query or an open transaction. */
  get busy() {
    return this.run.running || this.tx !== "none";
  }

  /** Off: statements run inside a transaction until Commit / Rollback. */
  get autoCommit(): boolean {
    return store.get(`orbit.db.autocommit.${this.key}`) !== "0";
  }
  set autoCommit(on: boolean) {
    store.set(`orbit.db.autocommit.${this.key}`, on ? "1" : "0");
    this.changed();
  }

  /** Follows BEGIN / COMMIT / ROLLBACK, typed or sent by Orbit. */
  private trackTx(sql: string, failed: boolean) {
    const verb = /^\s*(\w+)(\s+\w+)?/.exec(sql);
    const v = verb?.[1].toLowerCase();
    const second = verb?.[2]?.trim().toLowerCase();
    if (v === "begin" || (v === "start" && second === "transaction"))
      this.tx = failed ? this.tx : "open";
    else if (
      v === "commit" ||
      v === "end" ||
      v === "abort" ||
      (v === "rollback" && second !== "to")
    )
      this.tx = "none";
    else if (v === "prepare" && second === "transaction") this.tx = "none";
    else if (failed && this.tx === "open") this.tx = "failed";
  }

  /**
   * Keeps an eye on an open transaction: it holds locks that can stall other
   * sessions (a live site), so after `idleTransactionSeconds` without a
   * statement it is rolled back.
   */
  private watchTx() {
    if (this.tx === "none") {
      this.txStatements = [];
      if (this.txTimer) clearInterval(this.txTimer);
      this.txTimer = null;
      this.txSince = null;
      this.txLocks = null;
      this.txBlocking = 0;
      this.txRollbackIn = null;
      return;
    }
    this.txIdleSince = Date.now();
    this.txSince ??= Date.now();
    if (this.txTimer) return;
    let ticks = 0;
    this.txTimer = setInterval(() => {
      if (this.tx === "none") return this.watchTx();
      // Others waiting for our locks: a much shorter fuse (a live site stalls meanwhile).
      const base = dbSettings().idleTransactionSeconds;
      const limit = this.txBlocking > 0 && base > 0 ? Math.min(base, BLOCKING_IDLE_SECONDS) : base;
      const idle = this.run.running ? 0 : (Date.now() - this.txIdleSince) / 1000;
      if (this.run.running) this.txIdleSince = Date.now();
      this.txRollbackIn =
        limit > 0 && limit - idle <= 15 ? Math.max(0, Math.ceil(limit - idle)) : null;
      if (limit > 0 && idle >= limit) {
        const blocking = this.txBlocking;
        const lost = this.txStatements;
        void this.control("ROLLBACK").then(() => {
          // Kept in sight: a later Commit would otherwise save only what came after.
          if (lost.length) this.lostTx = { statements: lost, seconds: limit, blocking };
          this.run.notices.push(
            blocking
              ? t("db.tx.autoRolledBackBlocking", { n: limit, sessions: blocking })
              : t("db.tx.autoRolledBack", { n: limit }),
          );
          this.changed();
        });
        return;
      }
      if (ticks++ % 5 === 0 && this.backendPid)
        void this.monitorQuery(
          `SELECT (SELECT count(*) FROM pg_locks WHERE pid = ${this.backendPid} AND granted AND locktype <> 'virtualxid'),
                  (SELECT count(*) FROM pg_stat_activity WHERE ${this.backendPid} = ANY (pg_blocking_pids(pid)))`,
        ).then((out) => {
          const row = out?.results[0]?.rows[0];
          const n = Number(row?.[0]);
          this.txLocks = Number.isFinite(n) ? n : null;
          this.txBlocking = Number(row?.[1]) || 0;
          this.changed();
        });
      this.changed();
    }, 1000);
  }

  /** Lock and idle-transaction limits for this session (from the settings). */
  private async applySessionLimits() {
    if (!this.id) return;
    const { lockTimeoutSeconds: lock, idleTransactionSeconds: idle } = dbSettings();
    // The server's own limit is a little longer: it acts only if Orbit is gone.
    const sql = [
      `SET lock_timeout = '${Math.max(0, Math.round(lock))}s'`,
      `SET idle_in_transaction_session_timeout = '${idle > 0 ? Math.round(idle) + 30 : 0}s'`,
      "SELECT pg_backend_pid()",
    ].join("; ");
    const out = await ipc.dbQuery(this.id, sql, 1).catch(() => null);
    const pid = Number(out?.results[out.results.length - 1]?.rows[0]?.[0]);
    this.backendPid = Number.isFinite(pid) ? pid : null;
  }

  /** Runs the rolled-back statements again (in a new transaction in manual mode). */
  async replayLost() {
    const lost = this.lostTx;
    if (!lost) return;
    this.lostTx = null;
    await this.runStatements(lost.statements.map((text) => ({ text, from: 0, to: 0 })));
  }

  forgetLost() {
    this.lostTx = null;
    this.changed();
  }

  async commit() {
    await this.control("COMMIT");
  }
  async rollback() {
    await this.control("ROLLBACK");
  }
  private async control(sql: string) {
    if (!this.id) return;
    const out = await ipc.dbQuery(this.id, sql, 1).catch(() => null);
    if (out && !out.error) this.tx = "none";
    else if (out?.error) this.run.error = { ...out.error, at: null, statement: sql };
    this.watchTx();
    this.run.summary = `${sql} · ${out?.ms ?? 0} ms`;
    this.changed();
    // A browsed table shows what is in the database now.
    for (const r of this.results) if (r.table) void this.browse(r.table.schema, r.table.name);
  }

  /** Rows an UPDATE / DELETE would touch, from the planner (nothing runs). */
  async estimateRows(sql: string): Promise<number | null> {
    if (!this.id) return null;
    const out = await ipc.dbQuery(this.id, `EXPLAIN (FORMAT JSON) ${sql}`, 1).catch(() => null);
    const cell = out?.results[0]?.rows[0]?.[0];
    return cell ? estimatedRows(cell) : null;
  }

  /** Single-column foreign keys of a table, by column name. */
  foreignKeys(schema: string, name: string): Map<string, FkLink> {
    const m = new Map<string, FkLink>();
    for (const fk of this.schema?.foreignKeys ?? [])
      if (fk.schema === schema && fk.table === name && fk.columns.length === 1)
        m.set(fk.columns[0], {
          schema: fk.refSchema,
          table: fk.refTable,
          column: fk.refColumns[0],
        });
    return m;
  }

  /** Primary key columns of a table (empty: rows cannot be told apart, no editing). */
  primaryKey(schema: string, name: string): string[] {
    return (
      this.table(schema, name)
        ?.columns.filter((c) => c.primaryKey)
        .map((c) => c.name) ?? []
    );
  }

  /**
   * Runs edit statements: as one implicit transaction in auto-commit (all or
   * nothing), or inside the open transaction otherwise. True when they ran.
   */
  /** A second connection for the monitor: it answers while the console is busy. */
  private monitorId: string | null = null;

  async monitorQuery(sql: string): Promise<DbQueryOutput | null> {
    if (!this.monitorId) {
      const opened = await ipc
        .dbConnect(this.opts.target, this.typedPassword, false, () => {})
        .catch(() => null);
      if (!opened || this.disposed) return null;
      this.monitorId = opened.id;
    }
    return ipc.dbQuery(this.monitorId, sql, 500).catch(() => null);
  }

  /** Applied table edits that can be undone (newest last). */
  undoStack: { title: string; statements: string[] }[] = [];

  pushUndo(title: string, statements: string[]) {
    if (!statements.length) return;
    this.undoStack = [...this.undoStack, { title, statements }].slice(-20);
    this.changed();
  }

  /** Runs the newest undo; it is dropped once it ran. */
  async undoLast(): Promise<boolean> {
    const last = this.undoStack[this.undoStack.length - 1];
    if (!last) return false;
    if (!(await this.applyEdits(last.statements))) return false;
    this.undoStack = this.undoStack.slice(0, -1);
    this.changed();
    for (const r of this.results) if (r.table) void this.browse(r.table.schema, r.table.name);
    return true;
  }

  async applyEdits(statements: string[]): Promise<DbQueryOutput | null> {
    if (!this.id || !statements.length) return null;
    if (!this.autoCommit && this.tx === "none") {
      await ipc.dbQuery(this.id, "BEGIN", 1);
      this.tx = "open";
    }
    const sql = statements.join(";\n");
    const out = await ipc.dbQuery(this.id, sql, 1).catch(() => null);
    const error =
      out?.error ??
      (out ? null : { message: "failed", code: null, detail: null, hint: null, position: null });
    if (error) {
      if (this.tx === "open") this.tx = "failed";
      this.run.error = { ...error, at: null, statement: sql };
      this.watchTx();
      this.changed();
      return null;
    }
    this.addHistory({ sql, at: Date.now(), ok: true, ms: out!.ms });
    if (this.tx === "open") this.txStatements.push(...statements);
    this.run.error = null;
    this.run.summary = `${statements.length} · ${out!.ms} ms`;
    this.watchTx();
    this.changed();
    return out;
  }

  /** Values given to :name / $1 parameters last time. */
  get lastParams(): Record<string, string> {
    try {
      return JSON.parse(store.get(`orbit.db.params.${this.key}`) ?? "{}") as Record<string, string>;
    } catch {
      return {};
    }
  }
  set lastParams(v: Record<string, string>) {
    store.set(`orbit.db.params.${this.key}`, JSON.stringify({ ...this.lastParams, ...v }));
  }

  /** A password typed in the form, kept in memory for switching databases. */
  private typedPassword: string | null = null;

  /** Schema that unqualified names mean (the session's search_path). */
  get currentSchema(): string {
    return store.get(`orbit.db.schema.${this.key}`) ?? "public";
  }

  /** Makes `schema` the default: `SELECT * FROM orders` then means `schema.orders`. */
  async setSchema(schema: string) {
    if (!this.id) return;
    const path = schema === "public" ? "public" : `${quoteIdent(schema)}, public`;
    const out = await ipc.dbQuery(this.id, `SET search_path TO ${path}`, 1).catch(() => null);
    if (!out || out.error) return;
    store.set(`orbit.db.schema.${this.key}`, schema);
    this.changed();
  }

  /** Reconnects the tab to another database of the same server. */
  async switchDatabase(database: string) {
    const t = this.opts.target;
    if (this.tx !== "none" || this.run.running) return;
    if (this.id) void ipc.dbClose(this.id);
    this.id = null;
    this.schema = null;
    this.results = [];
    this.opts = {
      ...this.opts,
      target: t.type === "host" ? { ...t, database } : { ...t, database },
    };
    terminals.hooks?.onPaneOptionsChanged?.(this.paneId);
    await this.connect(this.typedPassword);
  }

  async connect(password: string | null = null, remember = false) {
    if (!inTauri || this.disposed) return;
    if (password) this.typedPassword = password;
    this.state = { kind: "connecting" };
    this.changed();
    try {
      const opened = await ipc.dbConnect(this.opts.target, password, remember, (e) => {
        if (e.type !== "prompt") return;
        void (async () => {
          const answer = (await terminals.hooks?.prompt(this.paneId, e.request)) ?? { value: null };
          await ipc.promptReply(e.id, answer.value);
        })();
      });
      if (this.disposed) {
        void ipc.dbClose(opened.id);
        return;
      }
      this.id = opened.id;
      const { id: _id, ...info } = opened;
      this.state = { kind: "connected", info };
      if (remember) terminals.hooks?.onHostsChanged();
      this.changed();
      await this.applySessionLimits();
      // The schema chosen last time for this connection.
      if (this.currentSchema !== "public") await this.setSchema(this.currentSchema);
      void this.loadSchema();
    } catch (err) {
      const code = (err as { code?: string })?.code;
      if (code === "db.password_required" || code === "db.auth_failed") {
        this.state = { kind: "password", wrong: code === "db.auth_failed" && password !== null };
      } else {
        this.state = { kind: "closed", reason: formatError(err) };
      }
      this.changed();
    }
  }

  async loadSchema() {
    if (!this.id) return;
    try {
      this.schema = await ipc.dbSchema(this.id);
      this.schemaError = null;
    } catch (e) {
      this.schemaError = formatError(e);
    }
    this.changed();
  }

  table(schema: string, name: string): DbTable | undefined {
    return this.schema?.tables.find((t) => t.schema === schema && t.name === name);
  }

  /**
   * Runs statements one by one (each its own result tab), stopping at the
   * first error; `base` maps error positions back into the console text.
   */
  async runStatements(statements: Statement[]): Promise<void> {
    if (!this.id || this.run.running || !statements.length) return;
    this.stopRequested = false;
    this.run = { running: true, error: null, notices: [], summary: null };
    const fresh: ResultTab[] = [];
    this.changed();
    const started = performance.now();
    let changedSchema = false;
    let done = 0;
    // Manual commit: everything runs in a transaction until Commit / Rollback.
    if (
      !this.autoCommit &&
      this.tx === "none" &&
      !/^\s*(begin|start|commit|rollback|end)\b/i.test(statements[0].text)
    ) {
      const begun = await ipc.dbQuery(this.id, "BEGIN", 1).catch(() => null);
      if (begun && !begun.error) this.tx = "open";
    }
    for (const st of statements) {
      if (this.stopRequested) break;
      // EXPLAIN runs as FORMAT JSON so the plan can be drawn.
      const explain = explainAsJson(st.text);
      // EXPLAIN ANALYZE really runs the statement: a change is rolled back right after
      // (a savepoint inside an open transaction). Separate calls, so the rollback
      // happens even when the statement fails.
      const guard = analyzesWrite(st.text);
      const inTx = this.tx !== "none";
      if (guard)
        await ipc.dbQuery(this.id, inTx ? "SAVEPOINT orbit_explain" : "BEGIN", 1).catch(() => null);
      const out = await ipc
        .dbQuery(this.id, explain ?? st.text, MAX_ROWS)
        .catch((e): Awaited<ReturnType<typeof ipc.dbQuery>> => ({
          results: [],
          error: { message: formatError(e), code: null, detail: null, hint: null, position: null },
          notices: [],
          ms: 0,
        }));
      if (guard) {
        await ipc
          .dbQuery(this.id, inTx ? "ROLLBACK TO SAVEPOINT orbit_explain" : "ROLLBACK", 1)
          .catch(() => null);
        this.run.notices.push(t("db.explainRolledBack"));
      }
      this.run.notices.push(...out.notices);
      // One result: the whole round trip is its time (per-statement timing is coarse).
      for (const r of out.results) {
        const tab = this.tab(st.text, out.results.length === 1 ? { ...r, ms: out.ms } : r);
        if (explain && r.rows[0]?.[0]) {
          const plan = parsePlan(r.rows[0][0]);
          if (plan) Object.assign(tab, { plan, title: "EXPLAIN" });
        }
        fresh.push(tab);
      }
      this.addHistory({ sql: st.text, at: Date.now(), ok: !out.error, ms: out.ms });
      this.trackTx(st.text, !!out.error);
      if (this.tx === "open" && !out.error && !guard && !/^\s*(begin|start)\b/i.test(st.text))
        this.txStatements.push(st.text);
      if (/^\s*(create|alter|drop|comment)\b/i.test(st.text) && !out.error) changedSchema = true;
      // Stopped on request: no error, just the end of the run.
      if (out.error?.code === "57014" && this.stopRequested) {
        this.run.notices.push(t("db.stopped"));
        break;
      }
      if (out.error) {
        // lock_timeout: say who to look at instead of a bare error.
        if (out.error.code === "55P03")
          out.error = {
            ...out.error,
            hint: t("db.lockTimeoutHint", { n: dbSettings().lockTimeoutSeconds }),
          };
        this.run.error = {
          ...out.error,
          at: out.error.position != null ? st.from + out.error.position - 1 : st.from,
          statement: st.text,
        };
        break;
      }
      done++;
    }
    // Keep the browsed tables; new results replace the previous console output.
    this.results = [...this.results.filter((r) => r.table), ...fresh];
    if (fresh.length) this.activeResult = fresh[fresh.length - 1].id;
    const ms = Math.round(performance.now() - started);
    this.run.running = false;
    this.run.summary = `${done}/${statements.length} · ${ms} ms`;
    this.watchTx();
    this.changed();
    if (changedSchema) void this.loadSchema();
  }

  runScript(text: string) {
    return this.runStatements(splitSql(text));
  }

  private tab(sql: string, result: DbQueryResult): ResultTab {
    const verb = /^\s*(\w+)/.exec(sql)?.[1]?.toUpperCase() ?? "SQL";
    const from = /\bfrom\s+([\w."]+)/i.exec(sql)?.[1]?.replace(/"/g, "");
    // A plain SELECT from one table: its foreign keys can be followed.
    let source: ResultTab["source"];
    if (verb === "SELECT" && from && !/\bjoin\b|,\s*[\w"]+\s*(where|$)/i.test(sql)) {
      const parts = from.split(".");
      source =
        parts.length === 2
          ? { schema: parts[0], name: parts[1] }
          : { schema: this.currentSchema, name: parts[0] };
    }
    return {
      id: this.nextTab++,
      title: from && verb === "SELECT" ? from : verb,
      sql,
      result,
      source,
    };
  }

  /** Opens (or refreshes) a table in a result tab: its rows with filters. */
  async browse(schema: string, name: string, patch: Partial<NonNullable<ResultTab["table"]>> = {}) {
    if (!this.id) return;
    const existing = this.results.find(
      (r) => r.table && r.table.schema === schema && r.table.name === name,
    );
    const table = {
      schema,
      name,
      where: "",
      orderBy: "",
      limit: 500,
      ...existing?.table,
      ...patch,
    };
    const sql = browseSql(table);
    this.run = { ...this.run, running: true, error: null };
    this.changed();
    const out = await ipc.dbQuery(this.id, sql, table.limit).catch(() => null);
    this.run.running = false;
    if (!out || out.error) {
      this.run.error = out?.error
        ? { ...out.error, at: null, statement: sql }
        : {
            message: "failed",
            code: null,
            detail: null,
            hint: null,
            position: null,
            at: null,
            statement: sql,
          };
      this.changed();
      return;
    }
    const result = out.results[out.results.length - 1];
    const tab: ResultTab = existing
      ? { ...existing, sql, result, table }
      : { id: this.nextTab++, title: name, sql, result, table };
    this.results = existing
      ? this.results.map((r) => (r.id === existing.id ? tab : r))
      : [...this.results, tab];
    this.activeResult = tab.id;
    this.changed();
  }

  /** Runs a result tab's query again in place (watch mode); returns the cells that changed. */
  async refreshTab(id: number): Promise<Set<string> | null> {
    const tab = this.results.find((r) => r.id === id);
    if (!tab || !this.id || this.run.running) return null;
    const out = await ipc.dbQuery(this.id, tab.sql, MAX_ROWS).catch(() => null);
    const result = out?.results[out.results.length - 1];
    if (!out || out.error || !result) return null;
    const before = tab.result.rows;
    const changed = new Set<string>();
    result.rows.forEach((row, r) =>
      row.forEach((v, c) => {
        if (before[r]?.[c] !== v) changed.add(`${r}:${c}`);
      }),
    );
    this.results = this.results.map((x) =>
      x.id === id ? { ...x, result: { ...result, ms: out.ms } } : x,
    );
    this.changed();
    return changed;
  }

  closeResult(id: number) {
    this.results = this.results.filter((r) => r.id !== id);
    if (this.activeResult === id)
      this.activeResult = this.results[this.results.length - 1]?.id ?? 0;
    this.changed();
  }

  selectResult(id: number) {
    this.activeResult = id;
    this.changed();
  }

  async cancel() {
    this.stopRequested = true;
    if (this.id && this.run.running) await ipc.dbCancel(this.id).catch(() => {});
  }

  focus() {
    document.querySelector<HTMLElement>(`[data-db-pane="${this.paneId}"] .cm-content`)?.focus();
  }

  dispose() {
    this.disposed = true;
    if (this.txTimer) clearInterval(this.txTimer);
    if (this.monitorId) void ipc.dbClose(this.monitorId);
    if (this.id) void ipc.dbClose(this.id);
    this.id = null;
    this.listeners.clear();
  }
}

class DbRegistry {
  private map = new Map<string, DbView>();

  create(paneId: string, opts: DbOptions) {
    const v = new DbView(paneId, opts);
    this.map.set(paneId, v);
    void v.connect();
    return v;
  }
  get(paneId: string) {
    return this.map.get(paneId);
  }
  dispose(paneId: string) {
    this.map.get(paneId)?.dispose();
    this.map.delete(paneId);
  }
}

export const dbViews = new DbRegistry();

// ---------- helpers ----------

/** An identifier as SQL: plain when it can be, else in double quotes. */
export function quoteIdent(name: string): string {
  return /^[a-z_][a-z0-9_$]*$/.test(name) && !RESERVED.has(name)
    ? name
    : `"${name.replace(/"/g, '""')}"`;
}

const RESERVED = new Set(
  "all analyse analyze and any array as asc asymmetric both case cast check collate column constraint create current_catalog current_date current_role current_time current_timestamp current_user default deferrable desc distinct do else end except false fetch for foreign from grant group having in initially intersect into lateral leading limit localtime localtimestamp not null offset on only or order placing primary references returning select session_user some symmetric table then to trailing true union unique user using variadic when where window with".split(
    " ",
  ),
);

/** schema.name, or just the name in the default schema. */
export function qualified(schema: string, name: string, current = "public"): string {
  return schema === current ? quoteIdent(name) : `${quoteIdent(schema)}.${quoteIdent(name)}`;
}

export function browseSql(t: {
  schema: string;
  name: string;
  where: string;
  orderBy: string;
  limit: number;
}) {
  return (
    `SELECT * FROM ${qualified(t.schema, t.name)}` +
    (t.where.trim() ? ` WHERE ${t.where.trim()}` : "") +
    (t.orderBy.trim() ? ` ORDER BY ${t.orderBy.trim()}` : "") +
    ` LIMIT ${t.limit}`
  );
}

export type CopyFormat = "tsv" | "csv" | "json" | "markdown" | "insert";

/** Rows as text for the clipboard or a file. */
export function formatRows(
  columns: string[],
  rows: (string | null)[][],
  format: CopyFormat,
  table = "table_name",
): string {
  const csv = (v: string | null) =>
    v === null ? "" : /[",\n\r]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v;
  switch (format) {
    case "tsv":
      return [columns, ...rows]
        .map((r) => r.map((v) => (v ?? "").replace(/[\t\n]/g, " ")).join("\t"))
        .join("\n");
    case "csv":
      return [columns.map(csv), ...rows.map((r) => r.map(csv))].map((r) => r.join(",")).join("\n");
    case "json":
      return JSON.stringify(
        rows.map((r) => Object.fromEntries(columns.map((c, i) => [c, r[i]]))),
        null,
        2,
      );
    case "markdown": {
      const esc = (v: string | null) => (v ?? "NULL").replace(/\|/g, "\\|").replace(/\n/g, " ");
      return [
        `| ${columns.map(esc).join(" | ")} |`,
        `| ${columns.map(() => "---").join(" | ")} |`,
        ...rows.map((r) => `| ${r.map(esc).join(" | ")} |`),
      ].join("\n");
    }
    case "insert": {
      const lit = (v: string | null) => (v === null ? "NULL" : `'${v.replace(/'/g, "''")}'`);
      const cols = columns.map(quoteIdent).join(", ");
      return rows
        .map((r) => `INSERT INTO ${table} (${cols}) VALUES (${r.map(lit).join(", ")});`)
        .join("\n");
    }
  }
}

/** 1234567 → "1.2 M" rows; bytes → "12 MB". */
export function compactNumber(n: number): string {
  if (n < 1000) return String(n);
  const units = ["K", "M", "B"];
  let v = n;
  let u = -1;
  while (v >= 1000 && u < units.length - 1) {
    v /= 1000;
    u++;
  }
  return `${v < 10 ? v.toFixed(1) : Math.round(v)} ${units[u]}`;
}
