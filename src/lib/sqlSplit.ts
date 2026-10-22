// Splits a PostgreSQL script into statements, as a console runs them: on `;`
// outside quotes, identifiers, dollar-quoted bodies and comments.

export interface Statement {
  /** Offsets in the script; `text` is the trimmed statement without its `;`. */
  from: number;
  to: number;
  text: string;
}

export function splitSql(sql: string): Statement[] {
  const out: Statement[] = [];
  let start = 0;
  let i = 0;
  const n = sql.length;
  const push = (end: number) => {
    const raw = sql.slice(start, end);
    const lead = raw.length - raw.trimStart().length;
    const text = raw.trim();
    if (text && !isOnlyComments(text))
      out.push({ from: start + lead, to: start + lead + text.length, text });
  };
  while (i < n) {
    const c = sql[i];
    const next = sql[i + 1];
    if (c === "-" && next === "-") {
      const eol = sql.indexOf("\n", i);
      i = eol < 0 ? n : eol + 1;
    } else if (c === "/" && next === "*") {
      // Block comments nest in PostgreSQL.
      let depth = 1;
      i += 2;
      while (i < n && depth > 0) {
        if (sql[i] === "/" && sql[i + 1] === "*") (depth++, (i += 2));
        else if (sql[i] === "*" && sql[i + 1] === "/") (depth--, (i += 2));
        else i++;
      }
    } else if (c === "'" || c === '"') {
      // E'…' strings allow backslash escapes; doubled quotes escape everywhere.
      const escapes = c === "'" && /[eE]/.test(sql[i - 1] ?? "") && !/\w/.test(sql[i - 2] ?? "");
      i++;
      while (i < n) {
        if (escapes && sql[i] === "\\") i += 2;
        else if (sql[i] === c && sql[i + 1] === c) i += 2;
        else if (sql[i] === c) {
          i++;
          break;
        } else i++;
      }
    } else if (c === "$") {
      const m = /^\$([A-Za-z_][A-Za-z0-9_]*)?\$/.exec(sql.slice(i));
      // $1 parameters and identifiers like a$b are no dollar quotes.
      if (m && !/[\w$]/.test(sql[i - 1] ?? "")) {
        const tag = m[0];
        const end = sql.indexOf(tag, i + tag.length);
        i = end < 0 ? n : end + tag.length;
      } else i++;
    } else if (c === ";") {
      push(i);
      start = i + 1;
      i++;
    } else i++;
  }
  push(n);
  return out;
}

function isOnlyComments(s: string): boolean {
  return (
    s
      .replace(/--[^\n]*/g, "")
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .trim() === ""
  );
}

/** The statement to run for a cursor: the one it is in, else the closest before it. */
export function statementAt(sql: string, pos: number): Statement | null {
  const all = splitSql(sql);
  let best: Statement | null = null;
  for (const s of all) {
    if (pos >= s.from && pos <= s.to + 1) return s;
    if (s.to < pos) best = s;
  }
  return best ?? all[0] ?? null;
}

/** First keyword of a statement, lowercase ("select", "with", "delete"…). */
export function verbOf(text: string): string {
  const clean = text.replace(/^(\s|--[^\n]*\n|\/\*[\s\S]*?\*\/)+/, "");
  return /^[a-z]+/i.exec(clean)?.[0].toLowerCase() ?? "";
}

/**
 * Why a statement deserves a confirmation, or null: changes without WHERE,
 * dropping, truncating or altering objects.
 */
export function dangerOf(text: string): "noWhere" | "drop" | "truncate" | "alter" | null {
  const verb = verbOf(text);
  const body = text.replace(/'(?:[^']|'')*'/g, "''").toLowerCase();
  if (verb === "drop") return "drop";
  if (verb === "truncate") return "truncate";
  if (verb === "alter") return "alter";
  if ((verb === "delete" || verb === "update") && !/\bwhere\b/.test(body)) return "noWhere";
  return null;
}
