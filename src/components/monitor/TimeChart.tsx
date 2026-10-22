import { useEffect, useRef, useState } from "react";
import uPlot from "uplot";
import "uplot/dist/uPlot.min.css";

import { useTheme } from "@/stores/settings";

export interface ChartSeries {
  label: string;
  color: string;
  values: number[];
}

interface Props {
  t: number[];
  series: ChartSeries[];
  /** Fixed top of the y scale (e.g. 100 for percentages); otherwise fits the data. */
  yMax?: number;
  format: (v: number) => string;
  height?: number;
}

/** Live line chart: one y axis, recessive grid, legend with values under the cursor. */
export function TimeChart({ t, series, yMax, format, height = 110 }: Props) {
  const host = useRef<HTMLDivElement>(null);
  const plot = useRef<uPlot | null>(null);
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);
  // Axis and grid colors are read from the theme when the chart is built.
  const themeId = useTheme().id;
  const shape = series.map((s) => `${s.label}:${s.color}`).join("|");

  useEffect(() => {
    const el = host.current;
    if (!el) return;
    const css = getComputedStyle(document.documentElement);
    const muted = css.getPropertyValue("--ui-text-muted").trim();
    const grid = css.getPropertyValue("--ui-border").trim();
    const opts: uPlot.Options = {
      width: el.clientWidth || 300,
      height,
      legend: { show: false },
      cursor: { drag: { x: false, y: false }, points: { size: 8 } },
      scales: {
        x: { time: true },
        y: { range: (_u, _min, max) => [0, yMax ?? Math.max(max * 1.15, 1)] },
      },
      axes: [
        {
          stroke: muted,
          grid: { show: false },
          ticks: { show: false },
          size: 22,
          font: "10px sans-serif",
        },
        {
          stroke: muted,
          grid: { stroke: grid, width: 1 },
          ticks: { show: false },
          size: 58,
          font: "10px sans-serif",
          values: (_u, vals) => vals.map((v) => format(v)),
          splits: (_u, _i, min, max) => [min, (min + max) / 2, max],
        },
      ],
      series: [
        {},
        ...series.map((s) => ({
          label: s.label,
          stroke: s.color,
          width: 2,
          fill: `${s.color}1f`,
          points: { show: false },
        })),
      ],
      hooks: {
        setCursor: [(u) => setHoverIdx(u.cursor.idx ?? null)],
      },
    };
    plot.current = new uPlot(opts, [t, ...series.map((s) => s.values)], el);
    const ro = new ResizeObserver(() => plot.current?.setSize({ width: el.clientWidth, height }));
    ro.observe(el);
    return () => {
      ro.disconnect();
      plot.current?.destroy();
      plot.current = null;
    };
    // Rebuilt only when the series set or styling changes; data flows through setData.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [shape, yMax, height, themeId]);

  useEffect(() => {
    plot.current?.setData([t, ...series.map((s) => s.values)]);
  }, [t, series]);

  const idx = hoverIdx ?? t.length - 1;
  return (
    <div>
      <div className="mb-1 flex flex-wrap gap-x-3 gap-y-0.5 text-[11px]">
        {series.map((s) => (
          <span key={s.label} className="flex items-center gap-1.5 text-muted">
            <span className="h-2 w-2 rounded-full" style={{ background: s.color }} />
            {s.label}
            <span className="text-fg tabular-nums">
              {idx >= 0 && s.values[idx] !== undefined ? format(s.values[idx]) : "—"}
            </span>
          </span>
        ))}
      </div>
      <div ref={host} className="w-full" onMouseLeave={() => setHoverIdx(null)} />
    </div>
  );
}
