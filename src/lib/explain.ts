// EXPLAIN as a tree: Orbit asks for FORMAT JSON and draws the plan with the
// time spent per node and hints about what looks wrong.

export interface PlanNode {
  type: string;
  relation?: string;
  index?: string;
  /** Join / filter conditions, in short. */
  detail: string[];
  estRows: number;
  actualRows?: number;
  loops: number;
  /** Total time of the node, ms (actual, with loops); null without ANALYZE. */
  time: number | null;
  /** Its own time (minus children). */
  selfTime: number | null;
  cost: number;
  children: PlanNode[];
  hints: string[];
}

export interface Plan {
  root: PlanNode;
  planningMs: number | null;
  executionMs: number | null;
}

/** What an EXPLAIN wraps: whether it runs the statement (ANALYZE) and the statement. */
export function explained(sql: string): { analyze: boolean; inner: string } | null {
  const m =
    /^\s*explain\b(\s*\(([^)]*)\))?((?:\s+(?:analyze|analyse|verbose|costs|buffers|settings|wal|timing|summary)\b)*)/i.exec(
      sql,
    );
  if (!m) return null;
  const opts = `${m[2] ?? ""} ${m[3] ?? ""}`.toLowerCase();
  // ANALYZE in the list (not "ANALYZE false" / "ANALYZE off").
  const analyze = /\banaly[sz]e\b(?!\s*(false|off|0)\b)/.test(opts);
  return { analyze, inner: sql.slice(m[0].length).trim() };
}

/** INSERT / UPDATE / DELETE / MERGE, also inside a WITH: running it changes data. */
export function changesData(sql: string): boolean {
  const s = sql.replace(/'(?:[^']|'')*'/g, "''").replace(/--[^\n]*/g, "");
  if (/^\s*(insert|update|delete|merge|truncate)\b/i.test(s)) return true;
  return (
    /^\s*with\b/i.test(s) &&
    /\b(insert\s+into|update\s+\S+\s+set|delete\s+from|merge\s+into)\b/i.test(s)
  );
}

/** EXPLAIN ANALYZE of a statement that changes data (it would really change it). */
export const analyzesWrite = (sql: string) => {
  const e = explained(sql);
  return !!e?.analyze && changesData(e.inner);
};

/** EXPLAIN … → the same with FORMAT JSON (null if the statement is no EXPLAIN or has a format). */
export function explainAsJson(sql: string): string | null {
  const m = /^(\s*explain)\b(\s*\(([^)]*)\))?/i.exec(sql);
  if (!m) return null;
  if (/\bformat\b/i.test(m[3] ?? "")) return null;
  const rest = sql.slice(m[0].length);
  if (m[2]) return `${m[1]} (${m[3].trim()}, FORMAT JSON)${rest}`;
  // EXPLAIN ANALYZE VERBOSE x → options in parentheses.
  const opts: string[] = [];
  let body = rest;
  for (;;) {
    const o = /^\s+(analyze|analyse|verbose|costs|buffers|settings|wal|timing|summary)\b/i.exec(
      body,
    );
    if (!o) break;
    opts.push(o[1].toUpperCase().replace("ANALYSE", "ANALYZE"));
    body = body.slice(o[0].length);
  }
  return `${m[1]} (${[...opts, "FORMAT JSON"].join(", ")})${body}`;
}

interface RawNode {
  "Node Type": string;
  "Relation Name"?: string;
  "Index Name"?: string;
  "Plan Rows": number;
  "Actual Rows"?: number;
  "Actual Loops"?: number;
  "Actual Total Time"?: number;
  "Total Cost": number;
  Filter?: string;
  "Index Cond"?: string;
  "Hash Cond"?: string;
  "Merge Cond"?: string;
  "Join Filter"?: string;
  "Rows Removed by Filter"?: number;
  "Sort Key"?: string[];
  "Join Type"?: string;
  "Sort Space Type"?: string;
  Plans?: RawNode[];
}

function toNode(r: RawNode): PlanNode {
  const children = (r.Plans ?? []).map(toNode);
  const loops = r["Actual Loops"] ?? 1;
  const time = r["Actual Total Time"] != null ? r["Actual Total Time"] * loops : null;
  const childTime = children.reduce((a, c) => a + (c.time ?? 0), 0);
  const detail = [
    r["Join Type"] && r["Node Type"].includes("Join") ? `${r["Join Type"]} join` : null,
    r["Index Cond"] && `index: ${r["Index Cond"]}`,
    r["Hash Cond"] && `hash: ${r["Hash Cond"]}`,
    r["Merge Cond"] && `merge: ${r["Merge Cond"]}`,
    r["Join Filter"] && `join filter: ${r["Join Filter"]}`,
    r.Filter && `filter: ${r.Filter}`,
    r["Sort Key"] && `sort: ${r["Sort Key"].join(", ")}`,
  ].filter((x): x is string => !!x);
  const node: PlanNode = {
    type: r["Node Type"],
    relation: r["Relation Name"],
    index: r["Index Name"],
    detail,
    estRows: r["Plan Rows"],
    actualRows: r["Actual Rows"],
    loops,
    time,
    selfTime: time != null ? Math.max(0, time - childTime) : null,
    cost: r["Total Cost"],
    children,
    hints: [],
  };
  // What a DBA would point at.
  const actual = node.actualRows != null ? node.actualRows * loops : null;
  if (node.type === "Seq Scan" && (r["Rows Removed by Filter"] ?? 0) > 10000)
    node.hints.push("seqScanFilter");
  if (actual != null && node.estRows > 0) {
    const ratio = actual / Math.max(1, node.estRows);
    if (ratio > 10 || ratio < 0.1) node.hints.push("badEstimate");
  }
  if (node.type === "Sort" && r["Sort Space Type"] === "Disk") node.hints.push("sortOnDisk");
  return node;
}

/** The first cell of an EXPLAIN (FORMAT JSON) result as a plan. */
export function parsePlan(json: string): Plan | null {
  try {
    const data = JSON.parse(json) as {
      Plan: RawNode;
      "Planning Time"?: number;
      "Execution Time"?: number;
    }[];
    const top = data[0];
    if (!top?.Plan) return null;
    return {
      root: toNode(top.Plan),
      planningMs: top["Planning Time"] ?? null,
      executionMs: top["Execution Time"] ?? null,
    };
  } catch {
    return null;
  }
}

/** The node that took the most time on its own (the one to look at first). */
export function slowestNode(root: PlanNode): PlanNode | null {
  let best: PlanNode | null = null;
  const walk = (n: PlanNode) => {
    if (n.selfTime != null && (!best || n.selfTime > (best.selfTime ?? 0))) best = n;
    n.children.forEach(walk);
  };
  walk(root);
  return best;
}

/** Rows the statement would touch, from a plain EXPLAIN (FORMAT JSON) of an UPDATE / DELETE. */
export function estimatedRows(json: string): number | null {
  const plan = parsePlan(json);
  if (!plan) return null;
  // ModifyTable's child carries the row estimate.
  const r = plan.root;
  return r.type === "ModifyTable" ? (r.children[0]?.estRows ?? r.estRows) : r.estRows;
}
