// Pending changes to a browsed table (cells, deleted rows, new rows) and the
// SQL that applies them, shown to the user before it runs.
import { qualified, quoteIdent } from "@/lib/db";

type Cell = string | null;

export interface Edits {
  /** Changed cells of existing rows: row index → column index → new value. */
  updates: Record<number, Record<number, Cell>>;
  deletes: number[];
  /** New rows; an absent column keeps its default. */
  inserts: Record<number, Cell>[];
}

export const noEdits = (): Edits => ({ updates: {}, deletes: [], inserts: [] });

export function editCount(e: Edits): number {
  return (
    Object.values(e.updates).filter((r) => Object.keys(r).length).length +
    e.deletes.length +
    e.inserts.length
  );
}

/** A value as an SQL literal: quoted text the server casts to the column's type. */
export const literal = (v: Cell) => (v === null ? "NULL" : `'${v.replace(/'/g, "''")}'`);

function keyOf(columns: string[], pk: string[], row: Cell[]): string {
  return pk
    .map((k) => {
      const v = row[columns.indexOf(k)];
      return v === null ? `${quoteIdent(k)} IS NULL` : `${quoteIdent(k)} = ${literal(v)}`;
    })
    .join(" AND ");
}

/** The statements for `edits`: deletes, updates, then inserts. */
export function editStatements(
  table: { schema: string; name: string },
  columns: string[],
  pk: string[],
  rows: Cell[][],
  edits: Edits,
): string[] {
  const name = qualified(table.schema, table.name);
  const out: string[] = [];
  for (const r of [...edits.deletes].sort((a, b) => a - b))
    out.push(`DELETE FROM ${name} WHERE ${keyOf(columns, pk, rows[r])}`);
  for (const [r, cells] of Object.entries(edits.updates)) {
    const ri = Number(r);
    if (edits.deletes.includes(ri)) continue;
    const sets = Object.entries(cells).map(
      ([c, v]) => `${quoteIdent(columns[Number(c)])} = ${literal(v)}`,
    );
    if (sets.length)
      out.push(`UPDATE ${name} SET ${sets.join(", ")} WHERE ${keyOf(columns, pk, rows[ri])}`);
  }
  // RETURNING the key: the undo deletes exactly these rows.
  const returning = pk.length ? ` RETURNING ${pk.map(quoteIdent).join(", ")}` : "";
  for (const row of edits.inserts) {
    const cols = Object.keys(row).map(Number);
    out.push(
      (cols.length
        ? `INSERT INTO ${name} (${cols.map((c) => quoteIdent(columns[c])).join(", ")}) VALUES (${cols.map((c) => literal(row[c])).join(", ")})`
        : `INSERT INTO ${name} DEFAULT VALUES`) + returning,
    );
  }
  return out;
}

/** CSV / TSV text as rows; the delimiter is guessed from the first line (tab, ;, or ,). */
export function parseDelimited(text: string): string[][] {
  const firstLine = text.split(/\r?\n/, 1)[0] ?? "";
  const counts = ["\t", ";", ","].map((d) => [d, firstLine.split(d).length] as const);
  const delim = counts.sort((a, b) => b[1] - a[1])[0][0];
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') {
        cell += '"';
        i++;
      } else if (ch === '"') quoted = false;
      else cell += ch;
    } else if (ch === '"' && cell === "") quoted = true;
    else if (ch === delim) {
      row.push(cell);
      cell = "";
    } else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && text[i + 1] === "\n") i++;
      row.push(cell);
      rows.push(row);
      row = [];
      cell = "";
    } else cell += ch;
  }
  if (cell !== "" || row.length) {
    row.push(cell);
    rows.push(row);
  }
  return rows.filter((r) => r.length > 1 || r[0] !== "");
}

/**
 * Pasted / imported rows as new rows of a table: by header names when the first
 * row names columns, else by position from `startCol`. Empty cells keep the default.
 */
export function rowsToInserts(
  data: string[][],
  columns: string[],
  startCol = 0,
): Record<number, string | null>[] {
  if (!data.length) return [];
  const lower = columns.map((c) => c.toLowerCase());
  const header = data[0].map((h) => lower.indexOf(h.trim().toLowerCase()));
  const byName = header.filter((i) => i >= 0).length >= Math.max(1, Math.ceil(data[0].length / 2));
  const body = byName ? data.slice(1) : data;
  const map = byName
    ? header
    : data[0].map((_, i) => (startCol + i < columns.length ? startCol + i : -1));
  return body.map((r) => {
    const out: Record<number, string | null> = {};
    r.forEach((v, i) => {
      const c = map[i];
      if (c >= 0 && v !== "") out[c] = v === "NULL" ? null : v;
    });
    return out;
  });
}

/**
 * The statements that undo `edits` once applied: old values back, deleted rows
 * inserted again, new rows (keys from RETURNING) deleted.
 */
export function inverseStatements(
  table: { schema: string; name: string },
  columns: string[],
  pk: string[],
  rows: Cell[][],
  edits: Edits,
  insertedKeys: Cell[][],
): string[] {
  const name = qualified(table.schema, table.name);
  const out: string[] = [];
  for (const k of insertedKeys) {
    const where = pk
      .map((col, i) =>
        k[i] === null ? `${quoteIdent(col)} IS NULL` : `${quoteIdent(col)} = ${literal(k[i])}`,
      )
      .join(" AND ");
    out.push(`DELETE FROM ${name} WHERE ${where}`);
  }
  for (const [r, cells] of Object.entries(edits.updates)) {
    const ri = Number(r);
    if (edits.deletes.includes(ri) || !Object.keys(cells).length) continue;
    const original = rows[ri];
    // The row is found by its key as it is after the change.
    const after = original.map((v, c) => (c in cells ? cells[c] : v));
    const sets = Object.keys(cells).map(
      (c) => `${quoteIdent(columns[Number(c)])} = ${literal(original[Number(c)])}`,
    );
    out.push(`UPDATE ${name} SET ${sets.join(", ")} WHERE ${keyOf(columns, pk, after)}`);
  }
  for (const r of edits.deletes) {
    const row = rows[r];
    out.push(
      `INSERT INTO ${name} (${columns.map(quoteIdent).join(", ")}) VALUES (${row.map(literal).join(", ")})`,
    );
  }
  return out;
}
