import { describe, expect, it } from "vitest";

import type { DbSchema, DbTable } from "@/lib/ipc";
import { layoutEr } from "./erLayout";

const tb = (name: string, cols: string[]): DbTable => ({
  schema: "shop",
  name,
  kind: "table",
  rows: 0,
  bytes: 0,
  comment: null,
  columns: cols.map((c) => ({
    name: c,
    dataType: "int",
    nullable: false,
    default: null,
    primaryKey: c === "id",
  })),
});

describe("layoutEr", () => {
  it("puts referenced tables left of the ones pointing at them", () => {
    const schema: DbSchema = {
      databases: [],
      schemas: ["shop"],
      functions: [],
      enums: [],
      tables: [
        tb("items", ["id", "order_id"]),
        tb("orders", ["id", "customer_id"]),
        tb("customers", ["id"]),
      ],
      foreignKeys: [
        {
          schema: "shop",
          table: "orders",
          columns: ["customer_id"],
          refSchema: "shop",
          refTable: "customers",
          refColumns: ["id"],
        },
        {
          schema: "shop",
          table: "items",
          columns: ["order_id"],
          refSchema: "shop",
          refTable: "orders",
          refColumns: ["id"],
        },
      ],
    };
    const { boxes, edges } = layoutEr(schema, "shop");
    const x = (n: string) => boxes.find((b) => b.table.name === n)!.x;
    expect(x("customers")).toBeLessThan(x("orders"));
    expect(x("orders")).toBeLessThan(x("items"));
    expect(edges).toHaveLength(2);
    // The edge leaves from the FK row (customer_id is the 2nd column of orders).
    const o = boxes.find((b) => b.table.name === "orders")!;
    expect(edges[0].from.y).toBeGreaterThan(o.y + 26 + 18);
  });
});
