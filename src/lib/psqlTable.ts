// psql's aligned output in a terminal block, read back as a table:
//  id | email
// ----+--------
//   1 | a@x
// (1 row)

export interface ParsedTable {
  columns: string[];
  rows: (string | null)[][];
}

/** The first psql table in the text, or null. */
export function parsePsqlTable(text: string): ParsedTable | null {
  const lines = text.split(/\r?\n/);
  const sep = lines.findIndex((l) => /^\s*-{2,}(\+-+)*\s*$/.test(l));
  if (sep < 1) return null;
  // Column boundaries from the separator's "+" positions.
  const ruler = lines[sep];
  const cuts: number[] = [];
  for (let i = 0; i < ruler.length; i++) if (ruler[i] === "+") cuts.push(i);
  const split = (line: string) => {
    const out: string[] = [];
    let from = 0;
    for (const cut of cuts) {
      out.push(line.slice(from, cut).replace(/\|$/, "").trim());
      from = cut + 1;
    }
    out.push(line.slice(from).trim());
    return out;
  };
  const columns = split(lines[sep - 1]);
  if (columns.some((c) => !c)) return null;
  const rows: (string | null)[][] = [];
  for (let i = sep + 1; i < lines.length; i++) {
    const l = lines[i];
    if (/^\(\d+ rows?\)$/.test(l.trim()) || /^\(\d+ строк/.test(l.trim()) || !l.trim()) break;
    // A "+" at the end continues the cell on the next line (psql wraps newlines).
    const cells = split(l).map((v) => v.replace(/\s*\+$/, ""));
    if (cells.length !== columns.length) break;
    rows.push(cells.map((v) => (v === "" ? null : v)));
  }
  return { columns, rows };
}
