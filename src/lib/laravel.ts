// For PHP / Laravel work: a row as a PHP array, and a table as a Laravel
// migration or an Eloquent model (casts from the column types, relations from
// the foreign keys).
import type { DbSchema, DbTable } from "@/lib/ipc";

const phpString = (s: string) => `'${s.replace(/\\/g, "\\\\").replace(/'/g, "\\'")}'`;

function phpValue(v: string | null, type?: string): string {
  if (v === null) return "null";
  if (type === "boolean") return v === "t" || v === "true" ? "true" : "false";
  if (
    /^(smallint|integer|bigint|numeric|real|double precision)/.test(type ?? "") &&
    /^-?\d+(\.\d+)?$/.test(v)
  )
    return v;
  return phpString(v);
}

/** One row as a PHP array: ['id' => 1, 'email' => 'a@x', …]. */
export function rowAsPhp(
  columns: string[],
  row: (string | null)[],
  types: (string | undefined)[] = [],
): string {
  const body = columns
    .map((c, i) => `    ${phpString(c)} => ${phpValue(row[i], types[i])},`)
    .join("\n");
  return `[\n${body}\n]`;
}

const studly = (s: string) =>
  s
    .split(/[_\s-]+/)
    .filter(Boolean)
    .map((p) => p[0].toUpperCase() + p.slice(1))
    .join("");
const camel = (s: string) => {
  const x = studly(s);
  return x[0].toLowerCase() + x.slice(1);
};

/** English plural → singular, the common cases (orders → order, categories → category). */
export function singular(word: string): string {
  if (/ies$/.test(word)) return word.slice(0, -3) + "y";
  if (/(ss|us|is)$/.test(word)) return word;
  if (/(xes|ches|shes|sses)$/.test(word)) return word.slice(0, -2);
  if (/s$/.test(word)) return word.slice(0, -1);
  return word;
}

export const modelName = (table: string) => studly(singular(table));

function columnLine(c: DbTable["columns"][number], schema: DbSchema, t: DbTable): string | null {
  const type = c.dataType;
  const name = phpString(c.name);
  const fk = schema.foreignKeys.find(
    (f) =>
      f.schema === t.schema &&
      f.table === t.name &&
      f.columns.length === 1 &&
      f.columns[0] === c.name,
  );
  const serial = /nextval\(/.test(c.default ?? "");
  if (c.primaryKey && serial && c.name === "id") return "$table->id();";
  let call: string;
  if (fk && /^(bigint|integer)$/.test(type) && fk.refColumns[0] === "id")
    call = `foreignId(${name})->constrained(${phpString(fk.refTable)})`;
  else {
    const vc = /^character varying\((\d+)\)$/.exec(type);
    const num = /^numeric\((\d+),(\d+)\)$/.exec(type);
    const en = schema.enums.find((e) => e.name === type || `${e.schema}.${e.name}` === type);
    call = vc
      ? `string(${name}, ${vc[1]})`
      : num
        ? `decimal(${name}, ${num[1]}, ${num[2]})`
        : en
          ? `enum(${name}, [${en.labels.map(phpString).join(", ")}])`
          : `${
              {
                "character varying": "string",
                text: "text",
                integer: "integer",
                bigint: "bigInteger",
                smallint: "smallInteger",
                boolean: "boolean",
                numeric: "decimal",
                real: "float",
                "double precision": "double",
                date: "date",
                "timestamp with time zone": "timestampTz",
                "timestamp without time zone": "timestamp",
                "time without time zone": "time",
                json: "json",
                jsonb: "jsonb",
                uuid: "uuid",
                bytea: "binary",
                inet: "ipAddress",
              }[type] ?? "text"
            }(${name})`;
    if (serial && !c.primaryKey) call = `${call}->autoIncrement()`;
  }
  let line = `$table->${call}`;
  if (c.nullable) line += "->nullable()";
  const d = c.default;
  if (d && !serial) {
    const lit = /^'(.*)'::/.exec(d)?.[1] ?? (/^(-?\d+(\.\d+)?|true|false)$/.test(d) ? d : null);
    if (lit !== null)
      line += `->default(${/^(-?\d+(\.\d+)?|true|false)$/.test(lit) ? lit : phpString(lit)})`;
    else if (/^(now\(\)|CURRENT_TIMESTAMP)$/i.test(d)) line += "->useCurrent()";
  }
  if (c.primaryKey && !(serial && c.name === "id")) line += "->primary()";
  return `${line};`;
}

/** A Laravel migration creating the table. */
export function migrationFor(t: DbTable, schema: DbSchema): string {
  const names = t.columns.map((c) => c.name);
  const stamps = names.includes("created_at") && names.includes("updated_at");
  const tz = /time zone/.test(t.columns.find((c) => c.name === "created_at")?.dataType ?? "");
  const lines = t.columns
    .filter((c) => !(stamps && (c.name === "created_at" || c.name === "updated_at")))
    .map((c) => columnLine(c, schema, t))
    .filter(Boolean);
  if (stamps) lines.push(tz ? "$table->timestampsTz();" : "$table->timestamps();");
  const table = t.schema === "public" ? t.name : `${t.schema}.${t.name}`;
  return `<?php

use Illuminate\\Database\\Migrations\\Migration;
use Illuminate\\Database\\Schema\\Blueprint;
use Illuminate\\Support\\Facades\\Schema;

return new class extends Migration
{
    public function up(): void
    {
        Schema::create(${phpString(table)}, function (Blueprint $table) {
${lines.map((l) => `            ${l}`).join("\n")}
        });
    }

    public function down(): void
    {
        Schema::dropIfExists(${phpString(table)});
    }
};
`;
}

function castFor(type: string, schema: DbSchema): string | null {
  if (type === "boolean") return "boolean";
  if (type === "json" || type === "jsonb") return "array";
  if (/^(integer|bigint|smallint)$/.test(type)) return "integer";
  const num = /^numeric\(\d+,(\d+)\)$/.exec(type);
  if (num) return `decimal:${num[1]}`;
  if (type === "real" || type === "double precision") return "float";
  if (type === "date") return "date";
  if (/^timestamp/.test(type)) return "datetime";
  if (schema.enums.some((e) => e.name === type)) return null;
  return null;
}

/** An Eloquent model: $table, $fillable, $casts and the relations. */
export function modelFor(t: DbTable, schema: DbSchema, namespace = "App\\Models"): string {
  const cls = modelName(t.name);
  const names = t.columns.map((c) => c.name);
  const pk = t.columns.filter((c) => c.primaryKey).map((c) => c.name);
  const stamps = names.includes("created_at") && names.includes("updated_at");
  const fillable = names.filter((n) => !pk.includes(n) && n !== "created_at" && n !== "updated_at");
  const casts = t.columns
    .filter((c) => !pk.includes(c.name) && c.name !== "created_at" && c.name !== "updated_at")
    .map((c) => [c.name, castFor(c.dataType, schema)] as const)
    .filter((x): x is readonly [string, string] => x[1] !== null);
  const belongs = schema.foreignKeys.filter(
    (f) => f.schema === t.schema && f.table === t.name && f.columns.length === 1,
  );
  const many = schema.foreignKeys.filter(
    (f) => f.refSchema === t.schema && f.refTable === t.name && f.columns.length === 1,
  );
  const parts: string[] = [];
  const defaultTable = `${singular(t.name)}s` === t.name || t.name.endsWith("ies");
  if (t.schema !== "public" || !defaultTable)
    parts.push(
      `    protected $table = ${phpString(t.schema === "public" ? t.name : `${t.schema}.${t.name}`)};`,
    );
  if (pk.length === 1 && pk[0] !== "id")
    parts.push(`    protected $primaryKey = ${phpString(pk[0])};`);
  if (!stamps) parts.push("    public $timestamps = false;");
  parts.push(
    `    protected $fillable = [\n${fillable.map((n) => `        ${phpString(n)},`).join("\n")}\n    ];`,
  );
  if (casts.length)
    parts.push(
      `    protected function casts(): array\n    {\n        return [\n${casts.map(([n, c]) => `            ${phpString(n)} => ${phpString(c)},`).join("\n")}\n        ];\n    }`,
    );
  const imports = new Set<string>(["Illuminate\\Database\\Eloquent\\Model"]);
  for (const f of belongs) {
    imports.add("Illuminate\\Database\\Eloquent\\Relations\\BelongsTo");
    const method = camel(f.columns[0].replace(/_id$/, "") || singular(f.refTable));
    parts.push(
      `    public function ${method}(): BelongsTo\n    {\n        return $this->belongsTo(${modelName(f.refTable)}::class, ${phpString(f.columns[0])});\n    }`,
    );
  }
  for (const f of many) {
    imports.add("Illuminate\\Database\\Eloquent\\Relations\\HasMany");
    parts.push(
      `    public function ${camel(f.table)}(): HasMany\n    {\n        return $this->hasMany(${modelName(f.table)}::class, ${phpString(f.columns[0])});\n    }`,
    );
  }
  return `<?php

namespace ${namespace};

${[...imports]
  .sort()
  .map((i) => `use ${i};`)
  .join("\n")}

class ${cls} extends Model
{
${parts.join("\n\n")}
}
`;
}
