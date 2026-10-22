// Two databases' schemas compared (say dev and prod), and the script that makes
// the second like the first. Removals only come commented out: nothing is
// dropped by accident.
import type { DbColumn, DbSchema, DbTable } from "@/lib/ipc";
import { quoteIdent } from "@/lib/db";

export type DiffKind =
  | "tableMissing"
  | "tableExtra"
  | "columnMissing"
  | "columnExtra"
  | "type"
  | "nullable"
  | "default"
  | "fkMissing"
  | "enumMissing"
  | "enumLabels";

export interface Difference {
  kind: DiffKind;
  /** schema.table or schema.type */
  object: string;
  column?: string;
  /** What it is here / there. */
  here?: string;
  there?: string;
}

const tname = (t: { schema: string; name: string }) =>
  `${quoteIdent(t.schema)}.${quoteIdent(t.name)}`;
const colDef = (c: DbColumn) =>
  `${quoteIdent(c.name)} ${c.dataType}${c.nullable ? "" : " NOT NULL"}${c.default ? ` DEFAULT ${c.default}` : ""}`;

/** Defaults that only differ by a sequence's name are the same thing for a migration. */
const normDefault = (d: string | null) =>
  d ? d.replace(/nextval\('[^']+'::regclass\)/, "nextval(seq)") : null;

const escapeRe = (x: string) => x.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

export function diffSchemas(
  here: DbSchema,
  there: DbSchema,
  schemas?: string[],
): { diffs: Difference[]; script: string; heavy: string[] } {
  const only = new Set(schemas ?? here.schemas);
  // PostgreSQL names a type with or without its schema depending on the
  // session's search_path ("status" vs "shop.status"): compare without it.
  const names = [...new Set([...here.schemas, ...there.schemas])].map(escapeRe);
  const prefix = names.length ? new RegExp(`(^|[^\\w"])(?:${names.join("|")})\\.`, "g") : null;
  const norm = (x: string | null) => (x && prefix ? x.replace(prefix, "$1") : x);
  const diffs: Difference[] = [];
  const sql: string[] = [];
  // Statements that go through the whole table under an exclusive lock: the
  // site can neither read nor write it meanwhile, however long that takes.
  const heavy: string[] = [];
  const warn = (t: DbTable, what: string) => {
    heavy.push(`${t.schema}.${t.name}`);
    return `-- ⚠ ${what} ${t.schema}.${t.name} (~${t.rows} rows) under a full lock: run at a quiet time`;
  };
  const thereTables = new Map(there.tables.map((t) => [`${t.schema}.${t.name}`, t]));
  const hereTables = new Map(here.tables.map((t) => [`${t.schema}.${t.name}`, t]));

  // Enums first: tables may use them.
  for (const e of here.enums.filter((x) => only.has(x.schema))) {
    const other = there.enums.find((x) => x.schema === e.schema && x.name === e.name);
    const name = `${quoteIdent(e.schema)}.${quoteIdent(e.name)}`;
    if (!other) {
      diffs.push({
        kind: "enumMissing",
        object: `${e.schema}.${e.name}`,
        here: e.labels.join(", "),
      });
      sql.push(
        `CREATE TYPE ${name} AS ENUM (${e.labels.map((l) => `'${l.replace(/'/g, "''")}'`).join(", ")});`,
      );
    } else {
      const missing = e.labels.filter((l) => !other.labels.includes(l));
      if (missing.length) {
        diffs.push({
          kind: "enumLabels",
          object: `${e.schema}.${e.name}`,
          here: missing.join(", "),
          there: other.labels.join(", "),
        });
        for (const l of missing)
          sql.push(`ALTER TYPE ${name} ADD VALUE IF NOT EXISTS '${l.replace(/'/g, "''")}';`);
      }
    }
  }

  for (const t of here.tables.filter((x) => only.has(x.schema) && x.kind !== "view")) {
    const k = `${t.schema}.${t.name}`;
    const other = thereTables.get(k);
    if (!other) {
      diffs.push({ kind: "tableMissing", object: k });
      const pk = t.columns.filter((c) => c.primaryKey).map((c) => quoteIdent(c.name));
      const lines = t.columns.map((c) => `  ${colDef(c)}`);
      if (pk.length) lines.push(`  PRIMARY KEY (${pk.join(", ")})`);
      sql.push(`CREATE TABLE ${tname(t)} (\n${lines.join(",\n")}\n);`);
      continue;
    }
    for (const c of t.columns) {
      const oc = other.columns.find((x) => x.name === c.name);
      if (!oc) {
        diffs.push({ kind: "columnMissing", object: k, column: c.name, here: c.dataType });
        sql.push(`ALTER TABLE ${tname(t)} ADD COLUMN ${colDef(c)};`);
        continue;
      }
      if (norm(oc.dataType) !== norm(c.dataType)) {
        diffs.push({
          kind: "type",
          object: k,
          column: c.name,
          here: c.dataType,
          there: oc.dataType,
        });
        sql.push(
          `${warn(other, "Rewrites")}\nALTER TABLE ${tname(t)} ALTER COLUMN ${quoteIdent(c.name)} TYPE ${c.dataType}; -- USING ${quoteIdent(c.name)}::${c.dataType} if needed`,
        );
      }
      if (oc.nullable !== c.nullable) {
        diffs.push({
          kind: "nullable",
          object: k,
          column: c.name,
          here: c.nullable ? "NULL" : "NOT NULL",
          there: oc.nullable ? "NULL" : "NOT NULL",
        });
        const col = quoteIdent(c.name);
        sql.push(
          c.nullable
            ? `ALTER TABLE ${tname(t)} ALTER COLUMN ${col} DROP NOT NULL;`
            : // A NOT VALID check is checked without the full lock; SET NOT NULL then uses it.
              `${warn(other, "Scans")}\n-- Gentler: ALTER TABLE ${tname(t)} ADD CONSTRAINT ${quoteIdent(`${c.name}_not_null`)} CHECK (${col} IS NOT NULL) NOT VALID;\n--          ALTER TABLE ${tname(t)} VALIDATE CONSTRAINT ${quoteIdent(`${c.name}_not_null`)};\nALTER TABLE ${tname(t)} ALTER COLUMN ${col} SET NOT NULL;`,
        );
      }
      if (norm(normDefault(oc.default)) !== norm(normDefault(c.default))) {
        diffs.push({
          kind: "default",
          object: k,
          column: c.name,
          here: c.default ?? "—",
          there: oc.default ?? "—",
        });
        sql.push(
          c.default
            ? `ALTER TABLE ${tname(t)} ALTER COLUMN ${quoteIdent(c.name)} SET DEFAULT ${c.default};`
            : `ALTER TABLE ${tname(t)} ALTER COLUMN ${quoteIdent(c.name)} DROP DEFAULT;`,
        );
      }
    }
    for (const oc of other.columns)
      if (!t.columns.some((c) => c.name === oc.name)) {
        diffs.push({ kind: "columnExtra", object: k, column: oc.name, there: oc.dataType });
        sql.push(`-- ALTER TABLE ${tname(t)} DROP COLUMN ${quoteIdent(oc.name)};`);
      }
  }
  for (const t of there.tables.filter((x) => only.has(x.schema) && x.kind !== "view"))
    if (!hereTables.has(`${t.schema}.${t.name}`)) {
      diffs.push({ kind: "tableExtra", object: `${t.schema}.${t.name}` });
      sql.push(`-- DROP TABLE ${tname(t)};`);
    }

  const fkKey = (f: DbSchema["foreignKeys"][number]) =>
    `${f.schema}.${f.table}(${f.columns.join(",")})>${f.refSchema}.${f.refTable}(${f.refColumns.join(",")})`;
  // PostgreSQL's own naming, so the constraint looks like the one on the first database.
  const fkName = (f: DbSchema["foreignKeys"][number]) =>
    quoteIdent(`${f.table}_${f.columns.join("_")}_fkey`);
  const thereFks = new Set(there.foreignKeys.map(fkKey));
  for (const f of here.foreignKeys.filter((x) => only.has(x.schema)))
    if (!thereFks.has(fkKey(f))) {
      diffs.push({
        kind: "fkMissing",
        object: `${f.schema}.${f.table}`,
        column: f.columns.join(", "),
        here: `${f.refTable}(${f.refColumns.join(", ")})`,
      });
      // NOT VALID + VALIDATE: existing rows are checked without blocking writes.
      sql.push(
        `ALTER TABLE ${tname({ schema: f.schema, name: f.table })} ADD CONSTRAINT ${fkName(f)} FOREIGN KEY (${f.columns.map(quoteIdent).join(", ")}) REFERENCES ${tname({ schema: f.refSchema, name: f.refTable })} (${f.refColumns.map(quoteIdent).join(", ")}) NOT VALID;\n-- then: ALTER TABLE ${tname({ schema: f.schema, name: f.table })} VALIDATE CONSTRAINT ${fkName(f)};`,
      );
    }

  const script = sql.length
    ? `-- Makes the second database like the first. Removals are commented out: check before running.\nBEGIN;\n\n${sql.join("\n\n")}\n\nCOMMIT;\n`
    : "";
  return { diffs, script, heavy: [...new Set(heavy)] };
}

export type { DbTable };
