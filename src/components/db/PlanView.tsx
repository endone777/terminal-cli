import { AlertTriangle, ChevronDown, ChevronRight } from "lucide-react";
import { useState } from "react";

import { useT, type Key } from "@/i18n";
import { slowestNode, type Plan, type PlanNode } from "@/lib/explain";

const fmtMs = (ms: number) =>
  ms >= 1000 ? `${(ms / 1000).toFixed(2)} s` : `${ms.toFixed(ms < 10 ? 2 : 0)} ms`;

/** EXPLAIN as a tree: each node's share of the time, rows estimated vs actual, hints. */
export function PlanView({ plan }: { plan: Plan }) {
  const t = useT();
  const total = plan.root.time ?? plan.root.cost;
  const slowest = slowestNode(plan.root);
  return (
    <div className="min-h-0 flex-1 overflow-auto p-3 text-[12px]">
      <div className="mb-2 flex gap-4 text-[11.5px] text-muted">
        {plan.executionMs != null && (
          <span>
            {t("db.plan.execution")}: <b className="text-fg">{fmtMs(plan.executionMs)}</b>
          </span>
        )}
        {plan.planningMs != null && (
          <span>
            {t("db.plan.planning")}: {fmtMs(plan.planningMs)}
          </span>
        )}
        {plan.root.time == null && <span>{t("db.plan.noAnalyze")}</span>}
      </div>
      <Node node={plan.root} total={total} slowest={slowest} depth={0} />
    </div>
  );
}

function Node({
  node,
  total,
  slowest,
  depth,
}: {
  node: PlanNode;
  total: number;
  slowest: PlanNode | null;
  depth: number;
}) {
  const t = useT();
  const [open, setOpen] = useState(true);
  const own = node.selfTime ?? node.cost;
  const share = total > 0 ? Math.min(1, (node.time ?? node.cost) / total) : 0;
  const hot = node === slowest && (node.selfTime ?? 0) > 0;
  const actual = node.actualRows != null ? node.actualRows * node.loops : null;
  return (
    <div style={{ marginLeft: depth ? 18 : 0 }}>
      <div
        className={`group my-0.5 rounded-md border px-2 py-1 ${hot ? "border-bad/50 bg-bad/10" : "border-line/60 bg-surface/60"}`}
      >
        <div className="flex items-center gap-2">
          {node.children.length > 0 ? (
            <button onClick={() => setOpen((v) => !v)} className="text-muted hover:text-fg">
              {open ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
            </button>
          ) : (
            <span className="w-3" />
          )}
          <span className="font-semibold text-fg">{node.type}</span>
          {node.relation && <span className="font-mono text-accent">{node.relation}</span>}
          {node.index && (
            <span className="font-mono text-[11px] text-accent-2">({node.index})</span>
          )}
          <div className="flex-1" />
          <span className="text-[11px] text-muted tabular-nums" title={t("db.plan.rowsHint")}>
            {t("db.plan.rows")}: {node.estRows.toLocaleString()}
            {actual != null && (
              <>
                {" "}
                → <b className="text-fg">{actual.toLocaleString()}</b>
              </>
            )}
          </span>
          {node.time != null && (
            <span
              className={`w-20 text-right text-[11px] tabular-nums ${hot ? "font-semibold text-bad" : "text-fg"}`}
            >
              {fmtMs(own)}
            </span>
          )}
        </div>
        <div className="mt-1 h-1 overflow-hidden rounded bg-bg">
          <div
            className={`h-full ${hot ? "bg-bad" : "bg-accent/70"}`}
            style={{ width: `${Math.max(1, share * 100)}%` }}
          />
        </div>
        {node.detail.map((d) => (
          <div key={d} className="mt-0.5 truncate pl-5 font-mono text-[11px] text-muted" title={d}>
            {d}
          </div>
        ))}
        {node.hints.map((h) => (
          <div key={h} className="mt-0.5 flex items-center gap-1 pl-5 text-[11px] text-warn">
            <AlertTriangle size={11} /> {t(`db.plan.hint.${h}` as Key)}
          </div>
        ))}
      </div>
      {open &&
        node.children.map((c, i) => (
          <Node key={i} node={c} total={total} slowest={slowest} depth={depth + 1} />
        ))}
    </div>
  );
}
