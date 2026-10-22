import { formatPercent, levelClass } from "@/lib/format";

/** Ring meter: the percentage is always printed, the color only reinforces it. */
export function Gauge({ value, label, detail }: { value: number; label: string; detail?: string }) {
  const r = 26;
  const c = 2 * Math.PI * r;
  const v = Math.min(100, Math.max(0, value));
  const level = levelClass(v);
  return (
    <div
      className="flex flex-col items-center gap-1"
      title={detail ? `${label}: ${detail}` : label}
    >
      <svg
        width="64"
        height="64"
        viewBox="0 0 64 64"
        role="img"
        aria-label={`${label} ${formatPercent(v)}`}
      >
        <circle cx="32" cy="32" r={r} fill="none" stroke="var(--ui-surface-2)" strokeWidth="6" />
        <circle
          cx="32"
          cy="32"
          r={r}
          fill="none"
          className={level}
          stroke="currentColor"
          strokeWidth="6"
          strokeLinecap="round"
          strokeDasharray={`${(v / 100) * c} ${c}`}
          transform="rotate(-90 32 32)"
          style={{ transition: "stroke-dasharray 400ms ease" }}
        />
        <text
          x="32"
          y="36"
          textAnchor="middle"
          fontSize="13"
          fontWeight="600"
          fill="var(--ui-text)"
        >
          {formatPercent(v)}
        </text>
      </svg>
      <span className="text-[11px] font-medium text-fg">{label}</span>
      {detail && <span className="-mt-1 text-[10px] text-muted tabular-nums">{detail}</span>}
    </div>
  );
}

/** Thin horizontal usage bar with the value printed beside it. */
export function UsageBar({ value }: { value: number }) {
  const v = Math.min(100, Math.max(0, value));
  return (
    <div className="h-1.5 w-full overflow-hidden rounded-full bg-surface-2">
      <div
        className={`h-full rounded-full ${levelClass(v)}`}
        style={{ width: `${v}%`, background: "currentColor", transition: "width 400ms ease" }}
      />
    </div>
  );
}

export function Sparkline({
  values,
  max = 100,
  width = 36,
  height = 12,
}: {
  values: number[];
  max?: number;
  width?: number;
  height?: number;
}) {
  if (values.length < 2) return <svg width={width} height={height} />;
  const step = width / (values.length - 1);
  const pts = values.map(
    (v, i) =>
      `${(i * step).toFixed(1)},${(height - 1 - (Math.min(v, max) / max) * (height - 2)).toFixed(1)}`,
  );
  return (
    <svg width={width} height={height} aria-hidden>
      <polyline
        points={pts.join(" ")}
        fill="none"
        stroke="var(--ui-accent)"
        strokeWidth="1.5"
        strokeLinejoin="round"
      />
    </svg>
  );
}
