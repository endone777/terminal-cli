import { describe, expect, it } from "vitest";

import {
  analyzesWrite,
  changesData,
  estimatedRows,
  explainAsJson,
  explained,
  parsePlan,
  slowestNode,
} from "./explain";

describe("explain", () => {
  it("asks for JSON in every EXPLAIN spelling", () => {
    expect(explainAsJson("EXPLAIN SELECT 1")).toBe("EXPLAIN (FORMAT JSON) SELECT 1");
    expect(explainAsJson("explain analyze verbose SELECT 1")).toBe(
      "explain (ANALYZE, VERBOSE, FORMAT JSON) SELECT 1",
    );
    expect(explainAsJson("EXPLAIN (ANALYZE, BUFFERS) SELECT 1")).toBe(
      "EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) SELECT 1",
    );
    expect(explainAsJson("EXPLAIN (FORMAT TEXT) SELECT 1")).toBeNull();
    expect(explainAsJson("SELECT 1")).toBeNull();
  });

  it("builds the tree with self time and hints", () => {
    const json = JSON.stringify([
      {
        Plan: {
          "Node Type": "Hash Join",
          "Join Type": "Inner",
          "Plan Rows": 10,
          "Actual Rows": 5000,
          "Actual Loops": 1,
          "Actual Total Time": 50,
          "Total Cost": 100,
          "Hash Cond": "(o.customer_id = c.id)",
          Plans: [
            {
              "Node Type": "Seq Scan",
              "Relation Name": "orders",
              "Plan Rows": 100000,
              "Actual Rows": 25000,
              "Actual Loops": 1,
              "Actual Total Time": 40,
              "Total Cost": 80,
              Filter: "(status = 'paid')",
              "Rows Removed by Filter": 75000,
            },
            {
              "Node Type": "Hash",
              "Plan Rows": 2000,
              "Actual Rows": 2000,
              "Actual Loops": 1,
              "Actual Total Time": 2,
              "Total Cost": 10,
            },
          ],
        },
        "Planning Time": 0.3,
        "Execution Time": 51,
      },
    ]);
    const plan = parsePlan(json)!;
    expect(plan.executionMs).toBe(51);
    expect(plan.root.selfTime).toBe(8);
    expect(plan.root.hints).toContain("badEstimate");
    expect(plan.root.children[0].hints).toContain("seqScanFilter");
    expect(slowestNode(plan.root)?.relation).toBe("orders");
  });

  it("reads the rows an UPDATE would touch", () => {
    const json = JSON.stringify([
      {
        Plan: {
          "Node Type": "ModifyTable",
          "Plan Rows": 0,
          "Total Cost": 1,
          Plans: [{ "Node Type": "Seq Scan", "Plan Rows": 25000, "Total Cost": 1 }],
        },
      },
    ]);
    expect(estimatedRows(json)).toBe(25000);
  });
});

describe("explain analyze safety", () => {
  it("knows when EXPLAIN runs a statement that changes data", () => {
    expect(analyzesWrite("EXPLAIN ANALYZE DELETE FROM orders")).toBe(true);
    expect(analyzesWrite("explain (analyze, buffers) update t set a = 1")).toBe(true);
    expect(analyzesWrite("EXPLAIN (ANALYZE false) DELETE FROM orders")).toBe(false);
    expect(analyzesWrite("EXPLAIN DELETE FROM orders")).toBe(false);
    expect(analyzesWrite("EXPLAIN ANALYZE SELECT * FROM orders")).toBe(false);
    expect(changesData("WITH d AS (DELETE FROM t RETURNING *) SELECT * FROM d")).toBe(true);
    expect(changesData("SELECT 'delete from x'")).toBe(false);
    expect(explained("EXPLAIN VERBOSE SELECT 1")).toEqual({ analyze: false, inner: "SELECT 1" });
  });
});
