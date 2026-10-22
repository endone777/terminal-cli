import { describe, expect, it } from "vitest";

import type { DbSchema, DbTable } from "@/lib/ipc";
import { migrationFor, modelFor, modelName, rowAsPhp } from "./laravel";

const c = (name: string, dataType: string, extra: Partial<DbTable["columns"][number]> = {}) => ({
  name,
  dataType,
  nullable: false,
  default: null,
  primaryKey: false,
  ...extra,
});
const customers: DbTable = {
  schema: "shop",
  name: "customers",
  kind: "table",
  rows: 0,
  bytes: 0,
  comment: null,
  columns: [
    c("id", "integer", { primaryKey: true, default: "nextval('shop.customers_id_seq'::regclass)" }),
    c("email", "text"),
    c("active", "boolean", { default: "true" }),
    c("meta", "jsonb", { nullable: true }),
    c("created_at", "timestamp with time zone", { default: "now()" }),
    c("updated_at", "timestamp with time zone", { nullable: true }),
  ],
};
const orders: DbTable = {
  ...customers,
  name: "orders",
  columns: [
    c("id", "bigint", { primaryKey: true, default: "nextval('shop.orders_id_seq'::regclass)" }),
    c("customer_id", "integer"),
    c("status", "status", { default: "'new'::shop.status" }),
    c("total", "numeric(10,2)", { nullable: true }),
  ],
};
const schema: DbSchema = {
  databases: [],
  schemas: ["shop"],
  tables: [customers, orders],
  functions: [],
  enums: [{ schema: "shop", name: "status", labels: ["new", "paid"] }],
  foreignKeys: [
    {
      schema: "shop",
      table: "orders",
      columns: ["customer_id"],
      refSchema: "shop",
      refTable: "customers",
      refColumns: ["id"],
    },
  ],
};

describe("laravel", () => {
  it("writes a row as a PHP array", () => {
    expect(
      rowAsPhp(
        ["id", "name", "ok", "x"],
        ["5", "O'Neil", "t", null],
        ["integer", "text", "boolean", "text"],
      ),
    ).toBe("[\n    'id' => 5,\n    'name' => 'O\\'Neil',\n    'ok' => true,\n    'x' => null,\n]");
  });

  it("builds a migration from the columns", () => {
    const m = migrationFor(orders, schema);
    expect(m).toContain("$table->id();");
    expect(m).toContain("$table->foreignId('customer_id')->constrained('customers');");
    expect(m).toContain("$table->enum('status', ['new', 'paid'])->default('new');");
    expect(m).toContain("$table->decimal('total', 10, 2)->nullable();");
    expect(migrationFor(customers, schema)).toContain("$table->timestampsTz();");
    expect(migrationFor(customers, schema)).toContain("$table->boolean('active')->default(true);");
  });

  it("builds a model with casts and relations", () => {
    expect(modelName("categories")).toBe("Category");
    const m = modelFor(orders, schema);
    expect(m).toContain("class Order extends Model");
    expect(m).toContain("protected $table = 'shop.orders';");
    expect(m).toContain("public $timestamps = false;");
    expect(m).toContain("'total' => 'decimal:2'");
    expect(m).toContain("return $this->belongsTo(Customer::class, 'customer_id');");
    const cm = modelFor(customers, schema);
    expect(cm).toContain("'active' => 'boolean'");
    expect(cm).toContain("'meta' => 'array'");
    expect(cm).toContain("return $this->hasMany(Order::class, 'customer_id');");
  });
});
