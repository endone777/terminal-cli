// What the SQL console knows about the text: which table or column a name
// means, what looks wrong before running, and the Alt+Enter rewrites.
import type { DbSchema, DbTable } from "@/lib/ipc";
import { qualified, quoteIdent } from "@/lib/db";
import { splitSql } from "@/lib/sqlSplit";

/** The text with strings, quoted names' insides kept, and comments blanked (same offsets). */
export function maskLiterals(sql: string): string {
  return sql
    .replace(
      /'(?:[^']|'')*'?/g,
      (m) => "'" + " ".repeat(Math.max(0, m.length - 2)) + (m.length > 1 ? "'" : ""),
    )
    .replace(/--[^\n]*/g, (m) => " ".repeat(m.length))
    .replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, " "))
    .replace(/\$(\w*)\$[\s\S]*?\$\1\$/g, (m) => m.replace(/[^\n]/g, " "));
}

const unquote = (s: string) =>
  s.startsWith('"') ? s.slice(1, -1).replace(/""/g, '"') : s.toLowerCase();
const IDENT = String.raw`(?:"(?:[^"]|"")+"|[A-Za-z_][\w$]*)`;

export interface TableUse {
  schema: string | null;
  name: string;
  alias: string | null;
  /** Range of the (maybe qualified) name in the statement. */
  from: number;
  to: number;
}

const NOT_ALIAS = new Set(
  "on where join left right inner full outer cross natural group order limit offset having union intersect except using set returning values window lateral as for fetch tablesample".split(
    " ",
  ),
);

/** An alias is any name but these keywords (a lookahead, so the keyword is not eaten). */
const ALIAS = String.raw`(?!(?:${[...NOT_ALIAS].join("|")})\b)${IDENT}`;

/** Tables named after FROM / JOIN / UPDATE / INTO / TABLE, with aliases and positions. */
export function tableUses(statement: string): TableUse[] {
  const text = maskLiterals(statement);
  const re = new RegExp(
    String.raw`\b(?:from|join|update|into|table)\s+(?:only\s+)?(${IDENT})(?:\.(${IDENT}))?(?![\w$."])(?!\s*\()(?:\s+(?:as\s+)?(${ALIAS}))?`,
    "gi",
  );
  const out: TableUse[] = [];
  for (const m of text.matchAll(re)) {
    const first = m[1];
    const second = m[2];
    const start = m.index! + m[0].indexOf(first);
    const end = start + first.length + (second ? second.length + 1 : 0);
    let alias = m[3] ? unquote(m[3]) : null;
    if (alias && NOT_ALIAS.has(alias.toLowerCase())) alias = null;
    out.push({
      schema: second ? unquote(first) : null,
      name: unquote(second ?? first),
      alias,
      from: start,
      to: end,
    });
    // FROM a, b: more tables after commas.
    let rest = text.slice(m.index! + m[0].length);
    const comma = new RegExp(
      String.raw`^\s*,\s*(${IDENT})(?:\.(${IDENT}))?(?:\s+(?:as\s+)?(${ALIAS}))?`,
      "i",
    );
    let offset = m.index! + m[0].length;
    for (let c = comma.exec(rest); c; c = comma.exec(rest)) {
      const s = offset + c[0].indexOf(c[1]);
      let a = c[3] ? unquote(c[3]) : null;
      if (a && NOT_ALIAS.has(a.toLowerCase())) a = null;
      out.push({
        schema: c[2] ? unquote(c[1]) : null,
        name: unquote(c[2] ?? c[1]),
        alias: a,
        from: s,
        to: s + c[1].length + (c[2] ? c[2].length + 1 : 0),
      });
      offset += c[0].length;
      rest = rest.slice(c[0].length);
    }
  }
  return out;
}

/** Names defined by WITH in the statement (they are no tables). */
export function cteNames(statement: string): Set<string> {
  const text = maskLiterals(statement);
  const out = new Set<string>();
  for (const m of text.matchAll(
    new RegExp(
      String.raw`(?:\bwith(?:\s+recursive)?|,)\s*(${IDENT})\s*(?:\([^)]*\)\s*)?as\s*(?:not\s+)?(?:materialized\s*)?\(`,
      "gi",
    ),
  ))
    out.add(unquote(m[1]));
  return out;
}

export function findTable(
  schema: DbSchema,
  name: string,
  inSchema: string | null,
  defaultSchema: string,
): DbTable | undefined {
  const t = schema.tables;
  if (inSchema) return t.find((x) => x.schema === inSchema && x.name === name);
  return (
    t.find((x) => x.schema === defaultSchema && x.name === name) ??
    t.find((x) => x.schema === "public" && x.name === name)
  );
}

export interface Problem {
  from: number;
  to: number;
  severity: "error" | "warning";
  message: string;
  /** "table" | "column" | "noWhere": for the message text. */
  kind: "table" | "column" | "noWhere";
  name?: string;
}

/** Problems found without running: unknown tables / columns, changes without WHERE. */
export function lintSql(sql: string, schema: DbSchema, defaultSchema: string): Problem[] {
  const out: Problem[] = [];
  const userSchemas = new Set(schema.schemas);
  for (const st of splitSql(sql)) {
    const text = st.text;
    const masked = maskLiterals(text);
    const ctes = cteNames(text);
    const uses = tableUses(text);
    const byAlias = new Map<string, DbTable>();
    for (const u of uses) {
      if (ctes.has(u.name)) continue;
      // Only what we can know: user schemas (not pg_catalog, information_schema…).
      if (u.schema && !userSchemas.has(u.schema)) continue;
      if (!u.schema && u.name.startsWith("pg_")) continue;
      const table = findTable(schema, u.name, u.schema, defaultSchema);
      if (!table) {
        out.push({
          from: st.from + u.from,
          to: st.from + u.to,
          severity: "error",
          kind: "table",
          name: u.name,
          message: "",
        });
        continue;
      }
      byAlias.set(u.alias ?? u.name, table);
      if (!u.alias) byAlias.set(u.name, table);
    }
    // alias.column with a known alias and a column it does not have.
    const ref = new RegExp(String.raw`(?<![\w."])(${IDENT})\.(${IDENT})(?![\w"(.])`, "g");
    for (const m of masked.matchAll(ref)) {
      const table = byAlias.get(unquote(m[1]));
      if (!table) continue;
      const col = unquote(m[2]);
      if (col === "*" || table.columns.some((c) => c.name === col)) continue;
      // schema.table names are handled above.
      if (userSchemas.has(unquote(m[1]))) continue;
      const at = st.from + m.index! + m[1].length + 1;
      out.push({
        from: at,
        to: at + m[2].length,
        severity: "error",
        kind: "column",
        name: col,
        message: "",
      });
    }
    const verb = /^\s*(delete|update)\b/i.exec(masked);
    if (verb && !/\bwhere\b/i.test(masked)) {
      const at = st.from + verb.index + verb[0].length - verb[1].length;
      out.push({
        from: at,
        to: at + verb[1].length,
        severity: "warning",
        kind: "noWhere",
        message: "",
      });
    }
  }
  return out;
}

/** The identifier (maybe qualified: a.b) at a position. */
export function identAt(
  sql: string,
  pos: number,
): { from: number; to: number; parts: string[] } | null {
  const re = new RegExp(`${IDENT}(?:\\.${IDENT})*`, "g");
  for (const m of sql.matchAll(re)) {
    const from = m.index!;
    const to = from + m[0].length;
    if (pos >= from && pos <= to) {
      const parts = m[0].match(new RegExp(IDENT, "g"))!.map(unquote);
      return { from, to, parts };
    }
    if (from > pos) break;
  }
  return null;
}

/** The table a name at `pos` means: a table name, or the table of an alias / column. */
export function tableAt(
  sql: string,
  pos: number,
  schema: DbSchema,
  defaultSchema: string,
): DbTable | null {
  const st = splitSql(sql).find((s) => pos >= s.from && pos <= s.to);
  if (!st) return null;
  const id = identAt(sql, pos);
  if (!id) return null;
  const uses = tableUses(st.text);
  const [a, b] = id.parts;
  // schema.table or table
  const direct = b
    ? findTable(schema, b, a, defaultSchema)
    : findTable(schema, a, null, defaultSchema);
  if (direct && (!b || schema.schemas.includes(a))) return direct;
  // alias or alias.column
  const u = uses.find((x) => (x.alias ?? x.name) === a);
  if (u) return findTable(schema, u.name, u.schema, defaultSchema) ?? null;
  return direct ?? null;
}

// ---------- Alt+Enter rewrites ----------

export interface Rewrite {
  from: number;
  to: number;
  insert: string;
}

/** SELECT * → the column list (with aliases when the statement has several tables). */
export function expandStar(
  sql: string,
  pos: number,
  schema: DbSchema,
  defaultSchema: string,
): Rewrite | null {
  const st = splitSql(sql).find((s) => pos >= s.from && pos <= s.to + 1);
  if (!st) return null;
  const masked = maskLiterals(st.text);
  const star = /\bselect\s+(?:distinct\s+)?((?:\w+\.)?\*)/i.exec(masked);
  if (!star) return null;
  const uses = tableUses(st.text).filter((u) => findTable(schema, u.name, u.schema, defaultSchema));
  if (!uses.length) return null;
  const target = star[1].includes(".") ? star[1].split(".")[0].toLowerCase() : null;
  const pick = target ? uses.filter((u) => (u.alias ?? u.name) === target) : uses;
  const prefix = uses.length > 1 || target;
  const cols = pick.flatMap((u) =>
    findTable(schema, u.name, u.schema, defaultSchema)!.columns.map((c) =>
      prefix ? `${quoteIdent(u.alias ?? u.name)}.${quoteIdent(c.name)}` : quoteIdent(c.name),
    ),
  );
  const at = st.from + star.index + star[0].length - star[1].length;
  return { from: at, to: at + star[1].length, insert: cols.join(", ") };
}

/** Writes the schema in front of every table name that lacks it. */
export function qualifyTables(
  sql: string,
  pos: number,
  schema: DbSchema,
  defaultSchema: string,
): Rewrite[] {
  const st = splitSql(sql).find((s) => pos >= s.from && pos <= s.to + 1);
  if (!st) return [];
  return tableUses(st.text)
    .filter((u) => !u.schema)
    .map((u) => {
      const t = findTable(schema, u.name, null, defaultSchema);
      return t
        ? {
            from: st.from + u.from,
            to: st.from + u.to,
            insert: `${quoteIdent(t.schema)}.${quoteIdent(t.name)}`,
          }
        : null;
    })
    .filter((r): r is Rewrite => r !== null);
}

/** A short alias for tables used without one: orders → o, order_items → oi. */
export function addAliases(sql: string, pos: number): Rewrite[] {
  const st = splitSql(sql).find((s) => pos >= s.from && pos <= s.to + 1);
  if (!st) return [];
  const uses = tableUses(st.text);
  const taken = new Set(uses.map((u) => u.alias).filter(Boolean) as string[]);
  const out: Rewrite[] = [];
  for (const u of uses) {
    if (u.alias) continue;
    let alias = u.name
      .split("_")
      .map((p) => p[0] ?? "")
      .join("")
      .toLowerCase();
    if (!alias || NOT_ALIAS.has(alias)) alias = u.name.slice(0, 2).toLowerCase();
    let n = 2;
    const base = alias;
    while (taken.has(alias)) alias = `${base}${n++}`;
    taken.add(alias);
    const end = st.from + u.to;
    out.push({ from: end, to: end, insert: ` ${alias}` });
  }
  return out;
}

/** Text of a table for Ctrl+Q: columns with types and keys, foreign keys, size. */
export function tableDoc(t: DbTable, schema: DbSchema, defaultSchema: string) {
  const fks = schema.foreignKeys.filter((f) => f.schema === t.schema && f.table === t.name);
  const refs = schema.foreignKeys.filter((f) => f.refSchema === t.schema && f.refTable === t.name);
  return {
    title: qualified(t.schema, t.name, defaultSchema === t.schema ? t.schema : "\u0000"),
    kind: t.kind,
    rows: t.rows,
    bytes: t.bytes,
    comment: t.comment,
    columns: t.columns.map((c) => ({
      ...c,
      fk: fks.find((f) => f.columns.length === 1 && f.columns[0] === c.name),
    })),
    referencedBy: refs.map((f) => `${f.schema}.${f.table} (${f.columns.join(", ")})`),
  };
}
