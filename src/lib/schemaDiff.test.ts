import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/terminals", () => ({ terminals: { hooks: null } }));

import type { DbSchema, DbTable } from "@/lib/ipc";
import { diffSchemas } from "./schemaDiff";

const col = (name: string, dataType = "text", extra = {}) => ({
  name,
  dataType,
  nullable: true,
  default: null,
  primaryKey: false,
  ...extra,
});
const table = (name: string, columns: DbTable["columns"]): DbTable => ({
  schema: "shop",
  name,
  kind: "table",
  rows: 0,
  bytes: 0,
  comment: null,
  columns,
});
const base = (tables: DbTable[], extra: Partial<DbSchema> = {}): DbSchema => ({
  databases: [],
  schemas: ["shop"],
  tables,
  functions: [],
  enums: [],
  foreignKeys: [],
  ...extra,
});

describe("diffSchemas", () => {
  it("finds what the other database lacks and writes the script", () => {
    const dev = base(
      [
        table("orders", [
          col("id", "bigint", {
            primaryKey: true,
            nullable: false,
            default: "nextval('a'::regclass)",
          }),
          col("total", "numeric(10,2)"),
          col("status", "status", { nullable: false }),
        ]),
        table("coupons", [col("code", "text", { primaryKey: true, nullable: false })]),
      ],
      { enums: [{ schema: "shop", name: "status", labels: ["new", "paid", "refunded"] }] },
    );
    const prod = base(
      [
        table("orders", [
          col("id", "bigint", {
            primaryKey: true,
            nullable: false,
            default: "nextval('b'::regclass)",
          }),
          col("total", "numeric(8,2)"),
          col("legacy"),
        ]),
        table("old_log", [col("msg")]),
      ],
      { enums: [{ schema: "shop", name: "status", labels: ["new", "paid"] }] },
    );
    const { diffs, script } = diffSchemas(dev, prod);
    expect(diffs.map((d) => `${d.kind}:${d.object}${d.column ? "." + d.column : ""}`)).toEqual([
      "enumLabels:shop.status",
      "type:shop.orders.total",
      "columnMissing:shop.orders.status",
      "columnExtra:shop.orders.legacy",
      "tableMissing:shop.coupons",
      "tableExtra:shop.old_log",
    ]);
    expect(script).toContain("ALTER TYPE shop.status ADD VALUE IF NOT EXISTS 'refunded';");
    expect(script).toContain("ALTER TABLE shop.orders ALTER COLUMN total TYPE numeric(10,2);");
    expect(script).toContain("-- ⚠ Rewrites shop.orders");
    expect(diffSchemas(dev, prod).heavy).toEqual(["shop.orders"]);
    expect(script).toContain("ALTER TABLE shop.orders ADD COLUMN status status NOT NULL;");
    expect(script).toContain("-- ALTER TABLE shop.orders DROP COLUMN legacy;");
    expect(script).toContain(
      "CREATE TABLE shop.coupons (\n  code text NOT NULL,\n  PRIMARY KEY (code)\n);",
    );
    expect(script).toContain("-- DROP TABLE shop.old_log;");
    // Different sequence names are no difference.
    expect(diffs.some((d) => d.kind === "default")).toBe(false);
  });

  it("says nothing for equal schemas", () => {
    const s = base([table("a", [col("x")])]);
    expect(diffSchemas(s, s)).toEqual({ diffs: [], script: "", heavy: [] });
  });

  it("ignores schema prefixes that depend on search_path", () => {
    const a = base([table("o", [col("s", "status", { default: "'new'::status" })])]);
    const b = base([table("o", [col("s", "shop.status", { default: "'new'::shop.status" })])]);
    expect(diffSchemas(a, b).diffs).toEqual([]);
  });
});
