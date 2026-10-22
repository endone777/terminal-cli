import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/terminals", () => ({ terminals: { hooks: null } }));

import type { DbSchema } from "@/lib/ipc";
import { joinConditions, tablesIn } from "./dbCompletion";

const schema: DbSchema = {
  databases: [],
  schemas: ["public"],
  tables: [],
  functions: [],
  enums: [],
  foreignKeys: [
    {
      schema: "public",
      table: "orders",
      columns: ["user_id"],
      refSchema: "public",
      refTable: "users",
      refColumns: ["id"],
    },
  ],
};

describe("db completion", () => {
  it("reads tables and aliases of a statement", () => {
    expect(tablesIn("SELECT * FROM users u JOIN billing.invoices AS i ON")).toEqual([
      { schema: "public", table: "users", alias: "u" },
      { schema: "billing", table: "invoices", alias: "i" },
    ]);
    expect(tablesIn("select * from users where id = 1")).toEqual([
      { schema: "public", table: "users", alias: "users" },
    ]);
  });

  it("offers JOIN conditions from foreign keys, both directions", () => {
    expect(joinConditions("SELECT * FROM users u JOIN orders o ON ", schema)).toEqual([
      "o.user_id = u.id",
    ]);
    expect(joinConditions("SELECT * FROM orders o JOIN users u ON ", schema)).toEqual([
      "u.id = o.user_id",
    ]);
    expect(joinConditions("SELECT * FROM users u JOIN orders o ON o.", schema)).toEqual([
      "o.user_id = u.id",
    ]);
    expect(joinConditions("SELECT * FROM users u WHERE ", schema)).toEqual([]);
  });
});
