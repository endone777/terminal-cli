import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/terminals", () => ({ terminals: { hooks: null } }));

import type { DbSchema } from "@/lib/ipc";
import { addAliases, expandStar, lintSql, qualifyTables, tableAt, tableUses } from "./sqlAnalysis";

const col = (name: string, primaryKey = false) => ({
  name,
  dataType: "text",
  nullable: true,
  default: null,
  primaryKey,
});
const schema: DbSchema = {
  databases: [],
  schemas: ["public", "shop"],
  tables: [
    {
      schema: "shop",
      name: "orders",
      kind: "table",
      rows: 0,
      bytes: 0,
      comment: null,
      columns: [col("id", true), col("customer_id"), col("status")],
    },
    {
      schema: "shop",
      name: "customers",
      kind: "table",
      rows: 0,
      bytes: 0,
      comment: null,
      columns: [col("id", true), col("email")],
    },
    {
      schema: "public",
      name: "settings",
      kind: "table",
      rows: 0,
      bytes: 0,
      comment: null,
      columns: [col("key")],
    },
  ],
  functions: [],
  enums: [],
  foreignKeys: [],
};

const apply = (sql: string, rs: { from: number; to: number; insert: string }[]) =>
  [...rs]
    .sort((a, b) => b.from - a.from)
    .reduce((s, r) => s.slice(0, r.from) + r.insert + s.slice(r.to), sql);

describe("sql analysis", () => {
  it("reads tables, aliases and comma joins", () => {
    expect(
      tableUses(
        "SELECT * FROM shop.orders o, settings s JOIN customers AS c ON true WHERE 1=1",
      ).map((u) => [u.schema, u.name, u.alias]),
    ).toEqual([
      ["shop", "orders", "o"],
      [null, "settings", "s"],
      [null, "customers", "c"],
    ]);
    // Functions and subqueries are no tables; strings are ignored.
    expect(tableUses("SELECT * FROM generate_series(1, 3) g WHERE x = 'from nope'")).toEqual([]);
  });

  it("finds unknown tables and columns and changes without WHERE", () => {
    const p = lintSql(
      "SELECT o.nope, o.status FROM orders o;\nSELECT * FROM shop.missing;\nDELETE FROM orders;\nWITH x AS (SELECT 1) SELECT * FROM x;\nSELECT * FROM pg_class",
      schema,
      "shop",
    );
    expect(p.map((x) => [x.kind, x.name ?? ""])).toEqual([
      ["column", "nope"],
      ["table", "missing"],
      ["noWhere", ""],
    ]);
  });

  it("knows the table under the cursor", () => {
    const sql = "SELECT o.status FROM orders o";
    expect(tableAt(sql, sql.indexOf("orders") + 2, schema, "shop")?.name).toBe("orders");
    expect(tableAt(sql, sql.indexOf("o.status") + 3, schema, "shop")?.name).toBe("orders");
  });

  it("expands *, qualifies names and adds aliases", () => {
    const one = "SELECT * FROM orders";
    expect(apply(one, [expandStar(one, 3, schema, "shop")!])).toBe(
      "SELECT id, customer_id, status FROM orders",
    );
    const two = "SELECT * FROM orders o JOIN customers c ON c.id = o.customer_id";
    expect(apply(two, [expandStar(two, 3, schema, "shop")!])).toBe(
      "SELECT o.id, o.customer_id, o.status, c.id, c.email FROM orders o JOIN customers c ON c.id = o.customer_id",
    );
    const q = "SELECT * FROM orders JOIN settings ON true";
    expect(apply(q, qualifyTables(q, 3, schema, "shop"))).toBe(
      "SELECT * FROM shop.orders JOIN public.settings ON true",
    );
    expect(apply(q, addAliases(q, 3))).toBe("SELECT * FROM orders o JOIN settings s ON true");
  });
});
