// Query parameters in the console: `:name` and `$1` are asked for before
// running and put in as literals (casts `::type` and strings are left alone).
import { maskLiterals } from "@/lib/sqlAnalysis";

const PARAM = /(?<![:\w$])(?::([A-Za-z_]\w*)|\$(\d+))(?![\w$])/g;

/** Parameter names in order of first use: "name" for :name, "$1" for $1. */
export function findParams(sql: string): string[] {
  const out: string[] = [];
  for (const m of maskLiterals(sql).matchAll(PARAM)) {
    const name = m[1] ?? `$${m[2]}`;
    if (!out.includes(name)) out.push(name);
  }
  return out;
}

/** A typed value as SQL: numbers, NULL and booleans as they are, the rest quoted. */
export function paramLiteral(v: string): string {
  const s = v.trim();
  if (/^-?\d+(\.\d+)?$/.test(s) || /^(null|true|false)$/i.test(s)) return s;
  // Already a literal or an expression the user wrote: keep it.
  if (/^'.*'$/s.test(s) || /^(now|current_date|current_timestamp)\b/i.test(s)) return s;
  return `'${v.replace(/'/g, "''")}'`;
}

/** The statement with parameters replaced by their values' literals. */
export function bindParams(sql: string, values: Record<string, string>): string {
  const masked = maskLiterals(sql);
  let out = "";
  let at = 0;
  for (const m of masked.matchAll(PARAM)) {
    const name = m[1] ?? `$${m[2]}`;
    if (!(name in values)) continue;
    out += sql.slice(at, m.index) + paramLiteral(values[name]);
    at = m.index! + m[0].length;
  }
  return out + sql.slice(at);
}
