// Live templates for the SQL console (as in JetBrains IDEs): an abbreviation
// such as `sel` expands to `SELECT * FROM |`, then Tab walks the ${fields}.
import {
  snippetCompletion,
  type Completion,
  type CompletionContext,
  type CompletionResult,
} from "@codemirror/autocomplete";

export interface SqlTemplate {
  abbr: string;
  /** CodeMirror snippet text: ${name} is a field to fill, ${} an empty one. */
  body: string;
  description: string;
}

const tpl = (abbr: string, body: string, description: string): SqlTemplate => ({
  abbr,
  body,
  description,
});

export const BUILTIN_TEMPLATES: SqlTemplate[] = [
  tpl("sel", "SELECT * FROM ${table}", "SELECT * FROM …"),
  tpl("selw", "SELECT * FROM ${table} WHERE ${condition}", "SELECT … WHERE"),
  tpl("sell", "SELECT * FROM ${table} LIMIT ${100}", "SELECT … LIMIT"),
  tpl("selc", "SELECT count(*) FROM ${table}", "SELECT count(*)"),
  tpl("seld", "SELECT DISTINCT ${column} FROM ${table}", "SELECT DISTINCT"),
  tpl(
    "selg",
    "SELECT ${column}, count(*)\nFROM ${table}\nGROUP BY ${column}\nORDER BY count(*) DESC",
    "Group and count",
  ),
  tpl("ins", "INSERT INTO ${table} (${columns})\nVALUES (${values})", "INSERT INTO … VALUES"),
  tpl(
    "insr",
    "INSERT INTO ${table} (${columns})\nVALUES (${values})\nRETURNING *",
    "INSERT … RETURNING *",
  ),
  tpl(
    "upd",
    "UPDATE ${table}\nSET ${column} = ${value}\nWHERE ${condition}",
    "UPDATE … SET … WHERE",
  ),
  tpl("del", "DELETE FROM ${table}\nWHERE ${condition}", "DELETE … WHERE"),
  tpl("j", "JOIN ${table} ON ${}", "JOIN … ON"),
  tpl("lj", "LEFT JOIN ${table} ON ${}", "LEFT JOIN … ON"),
  tpl("w", "WHERE ${condition}", "WHERE"),
  tpl("gb", "GROUP BY ${column}", "GROUP BY"),
  tpl("ob", "ORDER BY ${column} DESC", "ORDER BY … DESC"),
  tpl("lim", "LIMIT ${100} OFFSET ${0}", "LIMIT … OFFSET"),
  tpl("cte", "WITH ${name} AS (\n  ${query}\n)\nSELECT * FROM ${name}", "WITH … AS (…)"),
  tpl("case", "CASE WHEN ${condition} THEN ${value} ELSE ${other} END", "CASE WHEN … END"),
  tpl("exp", "EXPLAIN (ANALYZE, BUFFERS) ${query}", "EXPLAIN ANALYZE"),
  tpl("tx", "BEGIN;\n${}\nCOMMIT;", "Transaction"),
  tpl(
    "ct",
    "CREATE TABLE ${name} (\n  id bigserial PRIMARY KEY,\n  ${column} ${text} NOT NULL,\n  created_at timestamptz NOT NULL DEFAULT now()\n)",
    "CREATE TABLE",
  ),
  tpl("ac", "ALTER TABLE ${table} ADD COLUMN ${column} ${type}", "ALTER TABLE … ADD COLUMN"),
  tpl("ci", "CREATE INDEX CONCURRENTLY ON ${table} (${column})", "CREATE INDEX"),
  tpl(
    "size",
    "SELECT relname, pg_size_pretty(pg_total_relation_size(oid)) AS size\nFROM pg_class\nWHERE relkind = 'r'\nORDER BY pg_total_relation_size(oid) DESC\nLIMIT 20",
    "Largest tables",
  ),
  tpl(
    "act",
    "SELECT pid, usename, state, now() - query_start AS running, query\nFROM pg_stat_activity\nWHERE state <> 'idle'\nORDER BY running DESC",
    "Running queries",
  ),
  tpl("kill", "SELECT pg_cancel_backend(${pid})", "Cancel a query by pid"),
];

/** Built-ins with the user's own on top; a user template replaces a built-in of the same name. */
export function allTemplates(user: SqlTemplate[]): SqlTemplate[] {
  const own = user.filter((t) => t.abbr.trim() && t.body.trim());
  const taken = new Set(own.map((t) => t.abbr.trim().toLowerCase()));
  return [...own, ...BUILTIN_TEMPLATES.filter((t) => !taken.has(t.abbr))];
}

/** The text a template inserts, fields shown by name: for previews. */
export const templatePreview = (body: string) =>
  body.replace(/\$\{([^}]*)\}/g, (_, n: string) => n);

/** Templates whose abbreviation starts with the typed word; the exact one first. */
export function matchTemplates(templates: SqlTemplate[], word: string): SqlTemplate[] {
  const w = word.toLowerCase();
  if (w.length < 1) return [];
  return templates
    .filter((t) => t.abbr.toLowerCase().startsWith(w))
    .sort(
      (a, b) =>
        Number(b.abbr.toLowerCase() === w) - Number(a.abbr.toLowerCase() === w) ||
        a.abbr.length - b.abbr.length,
    );
}

/** Completion source: templates for the word before the cursor (not inside strings). */
export function templateSource(getTemplates: () => SqlTemplate[]) {
  return (ctx: CompletionContext): CompletionResult | null => {
    const word = ctx.matchBefore(/[A-Za-z_]\w*$/);
    if (!word) return null;
    const line = ctx.state.doc.lineAt(ctx.pos);
    const before = line.text.slice(0, ctx.pos - line.from);
    // After a dot it is a column, inside quotes a value.
    if (/\.\w*$/.test(before) || ((before.match(/'/g) ?? []).length & 1) === 1) return null;
    const found = matchTemplates(getTemplates(), word.text);
    if (!found.length) return null;
    return {
      from: word.from,
      options: found.map((t, i): Completion =>
        snippetCompletion(t.body, {
          label: t.abbr,
          detail: t.description,
          info: templatePreview(t.body),
          type: "text",
          // Above keywords and tables: typing the abbreviation means the template.
          boost: t.abbr.toLowerCase() === word.text.toLowerCase() ? 99 : 50 - i,
        }),
      ),
      validFor: /^\w*$/,
    };
  };
}
