import { useMemo, useState } from "react";

import { useT } from "@/i18n";
import type { DbQueryResult } from "@/lib/ipc";

const isNum = (v: string | null) => v !== null && v.trim() !== "" && !Number.isNaN(Number(v));

/** A quick chart of a result: bars for categories, a line for many points. */
export function ChartView({ result }: { result: DbQueryResult }) {
  const t = useT();
  const numeric = result.columns.map((_, i) => result.rows.slice(0, 200).some((r) => isNum(r[i])));
  // Y: a number that is no id (total, count…) if there is one.
  const isId = (c: string) => c === "id" || /_id$/.test(c);
  const valueCol = numeric.findIndex((x, i) => x && i > 0 && !isId(result.columns[i]));
  const firstNum = valueCol >= 0 ? valueCol : numeric.findIndex((x, i) => x && i > 0);
  const [x, setX] = useState(0);
  const [y, setY] = useState(firstNum >= 0 ? firstNum : numeric.indexOf(true));
  const [kind, setKind] = useState<"bar" | "line">(result.rows.length > 40 ? "line" : "bar");

  const points = useMemo(
    () =>
      result.rows
        .slice(0, 2000)
        .filter((r) => isNum(r[y]))
        .map((r) => ({ label: r[x] ?? "NULL", value: Number(r[y]) })),
    [result, x, y],
  );
  const W = 900;
  const H = 320;
  const pad = { l: 56, r: 12, t: 12, b: 56 };
  const max = Math.max(0, ...points.map((p) => p.value));
  const min = Math.min(0, ...points.map((p) => p.value));
  const span = max - min || 1;
  const sy = (v: number) => pad.t + (H - pad.t - pad.b) * (1 - (v - min) / span);
  const step = (W - pad.l - pad.r) / Math.max(1, points.length);
  const ticks = [0, 0.25, 0.5, 0.75, 1].map((f) => min + span * f);
  const select =
    "rounded border border-line bg-bg px-1.5 py-0.5 text-[11.5px] text-fg outline-none transition focus:border-accent focus:ring-3 focus:ring-accent/20";

  if (y < 0) return <p className="p-4 text-[12px] text-muted">{t("db.chart.noNumbers")}</p>;
  return (
    <div className="flex min-h-0 flex-1 flex-col p-3">
      <div className="mb-2 flex flex-wrap items-center gap-2 text-[11.5px] text-muted">
        X
        <select value={x} onChange={(e) => setX(Number(e.target.value))} className={select}>
          {result.columns.map((c, i) => (
            <option key={i} value={i}>
              {c}
            </option>
          ))}
        </select>
        Y
        <select value={y} onChange={(e) => setY(Number(e.target.value))} className={select}>
          {result.columns.map((c, i) =>
            numeric[i] ? (
              <option key={i} value={i}>
                {c}
              </option>
            ) : null,
          )}
        </select>
        <select
          value={kind}
          onChange={(e) => setKind(e.target.value as "bar" | "line")}
          className={select}
        >
          <option value="bar">{t("db.chart.bar")}</option>
          <option value="line">{t("db.chart.line")}</option>
        </select>
        <span>{t("db.chart.points", { n: points.length })}</span>
      </div>
      <svg viewBox={`0 0 ${W} ${H}`} className="min-h-0 w-full flex-1" preserveAspectRatio="none">
        {ticks.map((v) => (
          <g key={v}>
            <line
              x1={pad.l}
              x2={W - pad.r}
              y1={sy(v)}
              y2={sy(v)}
              stroke="var(--ui-border)"
              strokeWidth={1}
            />
            <text
              x={pad.l - 6}
              y={sy(v) + 4}
              textAnchor="end"
              fontSize={11}
              fill="var(--ui-text-muted)"
            >
              {+v.toPrecision(4)}
            </text>
          </g>
        ))}
        {kind === "bar" ? (
          points.map((p, i) => (
            <rect
              key={i}
              x={pad.l + i * step + step * 0.15}
              width={Math.max(1, step * 0.7)}
              y={Math.min(sy(p.value), sy(0))}
              height={Math.abs(sy(p.value) - sy(0))}
              fill="var(--ui-accent)"
              opacity={0.85}
            >
              <title>{`${p.label}: ${p.value}`}</title>
            </rect>
          ))
        ) : (
          <polyline
            fill="none"
            stroke="var(--ui-accent)"
            strokeWidth={2}
            points={points.map((p, i) => `${pad.l + i * step + step / 2},${sy(p.value)}`).join(" ")}
          />
        )}
        {points.map((p, i) =>
          points.length <= 40 || i % Math.ceil(points.length / 20) === 0 ? (
            <text
              key={`l${i}`}
              x={pad.l + i * step + step / 2}
              y={H - pad.b + 14}
              fontSize={10.5}
              fill="var(--ui-text-muted)"
              textAnchor="end"
              transform={`rotate(-35 ${pad.l + i * step + step / 2} ${H - pad.b + 14})`}
            >
              {p.label.length > 16 ? `${p.label.slice(0, 15)}…` : p.label}
            </text>
          ) : null,
        )}
      </svg>
    </div>
  );
}
