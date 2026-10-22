// Completion for the SQL console: tables and columns (aliases included) from
// lang-sql with the live schema, plus JOIN conditions from foreign keys, enum
// values after `col =` and the database's own functions.
import {
  autocompletion,
  type Completion,
  type CompletionContext,
  type CompletionResult,
  type CompletionSource,
} from "@codemirror/autocomplete";
import {
  keywordCompletionSource,
  PostgreSQL,
  schemaCompletionSource,
  sql,
  type SQLNamespace,
} from "@codemirror/lang-sql";
import type { Extension } from "@codemirror/state";

import type { DbSchema } from "@/lib/ipc";
import { templateSource, type SqlTemplate } from "@/lib/sqlTemplates";
import { quoteIdent } from "@/lib/db";

const KIND_LABEL: Record<string, string> = {
  table: "table",
  view: "view",
  materialized: "mat. view",
  partitioned: "partitioned",
  foreign: "foreign",
};

export function schemaNamespace(schema: DbSchema): SQLNamespace {
  const ns: Record<string, SQLNamespace> = {};
  for (const s of schema.schemas) ns[s] = { self: { label: s, type: "namespace" }, children: {} };
  for (const t of schema.tables) {
    const parent = (ns[t.schema] ??= {
      self: { label: t.schema, type: "namespace" },
      children: {},
    });
    const children = (parent as { children: Record<string, SQLNamespace> }).children;
    children[t.name] = {
      self: {
        label: t.name,
        type: t.kind === "table" || t.kind === "partitioned" ? "class" : "interface",
        detail: KIND_LABEL[t.kind] ?? t.kind,
        info: t.comment ?? undefined,
      },
      children: t.columns.map((c): Completion => ({
        label: c.name,
        type: "property",
        detail: `${c.dataType}${c.primaryKey ? " · PK" : ""}${c.nullable ? "" : " · not null"}`,
        boost: c.primaryKey ? 1 : 0,
      })),
    };
  }
  return ns;
}

interface TableRef {
  schema: string;
  table: string;
  alias: string;
}

const NOT_ALIAS =
  /^(on|where|join|left|right|inner|full|cross|natural|group|order|limit|offset|having|union|using|set|returning|values|window|lateral)$/i;

/** Tables named in FROM / JOIN / UPDATE / INTO of a statement, with their aliases. */
export function tablesIn(text: string, defaultSchema = "public"): TableRef[] {
  const out: TableRef[] = [];
  const re =
    /\b(?:from|join|update|into)\s+((?:"[^"]+"|\w+)(?:\.(?:"[^"]+"|\w+))?)(?:\s+(?:as\s+)?("[^"]+"|\w+))?/gi;
  for (const m of text.matchAll(re)) {
    const parts = m[1].split(".").map((p) => p.replace(/^"|"$/g, ""));
    const [schema, table] = parts.length === 2 ? parts : [defaultSchema, parts[0]];
    const alias = m[2] && !NOT_ALIAS.test(m[2]) ? m[2].replace(/^"|"$/g, "") : table;
    out.push({ schema, table, alias });
  }
  return out;
}

/** "o.user_id = u.id" for a table just joined and the tables before it. */
export function joinConditions(text: string, schema: DbSchema, defaultSchema = "public"): string[] {
  const m =
    /\bjoin\s+((?:"[^"]+"|\w+)(?:\.(?:"[^"]+"|\w+))?)(?:\s+(?:as\s+)?("[^"]+"|\w+))?\s+on\s+[\w.]*$/i.exec(
      text,
    );
  if (!m) return [];
  const refs = tablesIn(text, defaultSchema);
  const joined = refs[refs.length - 1];
  if (!joined) return [];
  const out: string[] = [];
  const a = (r: TableRef, col: string) => `${quoteIdent(r.alias)}.${quoteIdent(col)}`;
  for (const other of refs.slice(0, -1)) {
    for (const fk of schema.foreignKeys) {
      const pair = (src: TableRef, dst: TableRef) =>
        fk.schema === src.schema &&
        fk.table === src.table &&
        fk.refSchema === dst.schema &&
        fk.refTable === dst.table;
      if (pair(joined, other))
        out.push(
          fk.columns.map((c, i) => `${a(joined, c)} = ${a(other, fk.refColumns[i])}`).join(" AND "),
        );
      else if (pair(other, joined))
        out.push(
          fk.columns.map((c, i) => `${a(joined, fk.refColumns[i])} = ${a(other, c)}`).join(" AND "),
        );
    }
  }
  return [...new Set(out)];
}

/** The current statement up to the cursor (after the last `;`). */
function before(ctx: CompletionContext): string {
  const from = Math.max(0, ctx.pos - 4000);
  const text = ctx.state.sliceDoc(from, ctx.pos);
  return text.slice(text.lastIndexOf(";") + 1);
}

function extraSource(getSchema: () => DbSchema | null, defaultSchema: string) {
  return (ctx: CompletionContext): CompletionResult | null => {
    const schema = getSchema();
    if (!schema) return null;
    const text = before(ctx);

    // JOIN … ON | → the condition from a foreign key.
    const joins = joinConditions(text, schema, defaultSchema);
    if (joins.length) {
      const word = ctx.matchBefore(/[\w.]*$/);
      return {
        from: word ? word.from : ctx.pos,
        options: joins.map((j) => ({
          label: j,
          type: "keyword",
          detail: "foreign key",
          boost: 99,
        })),
        filter: false,
      };
    }

    // col = '| → the labels of the column's enum.
    const enumAt = /((?:\w+\.)?\w+)\s*(?:=|<>|!=|\bin\s*\(\s*(?:'[^']*'\s*,\s*)*)\s*'(\w*)$/i.exec(
      text,
    );
    if (enumAt) {
      const col = enumAt[1].split(".").pop()!;
      const types = new Set(
        tablesIn(text, defaultSchema).flatMap(
          (r) =>
            schema.tables
              .find((t) => t.schema === r.schema && t.name === r.table)
              ?.columns.filter((c) => c.name === col)
              .map((c) => c.dataType.split(".").pop()) ?? [],
        ),
      );
      const e = schema.enums.find((x) => types.has(x.name));
      if (e)
        return {
          from: ctx.pos - enumAt[2].length,
          options: e.labels.map((l) => ({
            label: l,
            type: "enum",
            detail: e.name,
            // The editor may have closed the quote already.
            apply: ctx.state.sliceDoc(ctx.pos, ctx.pos + 1) === "'" ? l : `${l}'`,
          })),
        };
    }

    // Function names of the database.
    const word = ctx.matchBefore(/\w+$/);
    if (!word || word.from === word.to) return null;
    return {
      from: word.from,
      options: schema.functions.slice(0, 2000).map((f) => ({
        label: f.name,
        type: "function",
        detail: `(${f.args}) → ${f.returns}`,
        apply: `${f.name}(`,
        boost: -1,
      })),
      validFor: /^\w*$/,
    };
  };
}

/** Inside a '…' string of the current statement (an odd number of quotes before the cursor). */
function inString(ctx: CompletionContext): boolean {
  return ((before(ctx).match(/'/g) ?? []).length & 1) === 1;
}

/**
 * Highlighting plus completion: our sources first (JOIN conditions, enum
 * values, functions), then lang-sql's schema and keywords, kept out of string
 * literals and (keywords) after a dot.
 */
export function sqlExtensions(
  getSchema: () => DbSchema | null,
  getTemplates: () => SqlTemplate[] = () => [],
  defaultSchema = "public",
): Extension {
  const schema = getSchema();
  const schemaSource = schema
    ? schemaCompletionSource({
        dialect: PostgreSQL,
        schema: schemaNamespace(schema),
        defaultSchema,
      })
    : null;
  const keywords = keywordCompletionSource(PostgreSQL, true);
  const joining = (ctx: CompletionContext) =>
    !!schema && joinConditions(before(ctx), schema, defaultSchema).length > 0;
  const sources: CompletionSource[] = [
    templateSource(getTemplates),
    extraSource(getSchema, defaultSchema),
    (ctx) => (!schemaSource || inString(ctx) || joining(ctx) ? null : schemaSource(ctx)),
    (ctx) => (inString(ctx) || /\.\w*$/.test(before(ctx)) || joining(ctx) ? null : keywords(ctx)),
  ];
  return [
    sql({ dialect: PostgreSQL, upperCaseKeywords: true }),
    autocompletion({
      override: sources,
      icons: false,
      maxRenderedOptions: 80,
      activateOnTyping: true,
    }),
  ];
}
