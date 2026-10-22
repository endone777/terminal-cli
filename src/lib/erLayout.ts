// ER diagram layout: tables in layers by foreign keys (referenced tables to the
// left), each table a box of its columns, relations as curves between rows.
import type { DbSchema, DbTable } from "@/lib/ipc";

export const BOX_W = 220;
export const ROW_H = 18;
export const HEAD_H = 26;
const GAP_X = 90;
const GAP_Y = 28;

export interface Box {
  table: DbTable;
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface Edge {
  from: { x: number; y: number };
  to: { x: number; y: number };
  label: string;
}

const key = (schema: string, name: string) => `${schema}.${name}`;

export function layoutEr(
  schema: DbSchema,
  only: string | null,
): { boxes: Box[]; edges: Edge[]; width: number; height: number } {
  const tables = schema.tables
    .filter((t) => (!only || t.schema === only) && t.kind !== "view")
    .slice(0, 200);
  const byKey = new Map(tables.map((t) => [key(t.schema, t.name), t]));
  const fks = schema.foreignKeys.filter(
    (f) => byKey.has(key(f.schema, f.table)) && byKey.has(key(f.refSchema, f.refTable)),
  );
  // Layer: 0 for tables nothing points from; a table goes right of what it references.
  const layer = new Map<string, number>();
  const depth = (k: string, seen = new Set<string>()): number => {
    if (layer.has(k)) return layer.get(k)!;
    if (seen.has(k)) return 0;
    seen.add(k);
    const refs = fks.filter(
      (f) => key(f.schema, f.table) === k && key(f.refSchema, f.refTable) !== k,
    );
    const d = refs.length
      ? 1 + Math.max(...refs.map((f) => depth(key(f.refSchema, f.refTable), seen)))
      : 0;
    layer.set(k, d);
    return d;
  };
  for (const t of tables) depth(key(t.schema, t.name));
  const columns = new Map<number, DbTable[]>();
  for (const t of tables) {
    const l = layer.get(key(t.schema, t.name)) ?? 0;
    columns.set(l, [...(columns.get(l) ?? []), t]);
  }
  const boxes: Box[] = [];
  const pos = new Map<string, Box>();
  let width = 0;
  let height = 0;
  [...columns.keys()]
    .sort((a, b) => a - b)
    .forEach((l, ci) => {
      let y = 20;
      for (const t of columns.get(l)!.sort((a, b) => a.name.localeCompare(b.name))) {
        const h = HEAD_H + t.columns.length * ROW_H + 6;
        const b = { table: t, x: 20 + ci * (BOX_W + GAP_X), y, w: BOX_W, h };
        boxes.push(b);
        pos.set(key(t.schema, t.name), b);
        y += h + GAP_Y;
        width = Math.max(width, b.x + BOX_W + 20);
        height = Math.max(height, y);
      }
    });
  const rowY = (b: Box, col: string) => {
    const i = b.table.columns.findIndex((c) => c.name === col);
    return b.y + HEAD_H + Math.max(0, i) * ROW_H + ROW_H / 2;
  };
  const edges: Edge[] = fks.map((f) => {
    const src = pos.get(key(f.schema, f.table))!;
    const dst = pos.get(key(f.refSchema, f.refTable))!;
    // Leave from the side facing the other box.
    const right = dst.x > src.x;
    return {
      from: { x: right ? src.x + src.w : src.x, y: rowY(src, f.columns[0]) },
      to: { x: right ? dst.x : dst.x + dst.w, y: rowY(dst, f.refColumns[0]) },
      label: `${f.table}.${f.columns.join(", ")} → ${f.refTable}.${f.refColumns.join(", ")}`,
    };
  });
  return { boxes, edges, width, height };
}
