import { save } from "@tauri-apps/plugin-dialog";
import { Download, X } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";

import { formatError, useT } from "@/i18n";
import { BOX_W, HEAD_H, layoutEr, ROW_H } from "@/lib/erLayout";
import { ipc, type DbSchema } from "@/lib/ipc";

/** The schema's tables and relations; wheel zooms, dragging moves, click opens a table. */
export function ErDiagram({
  schema,
  initialSchema,
  onClose,
  onOpenTable,
}: {
  schema: DbSchema;
  initialSchema: string;
  onClose(): void;
  onOpenTable(schema: string, name: string): void;
}) {
  const t = useT();
  const [only, setOnly] = useState<string | null>(initialSchema);
  const { boxes, edges, width, height } = useMemo(() => layoutEr(schema, only), [schema, only]);
  const [view, setView] = useState({ x: 0, y: 0, k: 1 });
  const [hover, setHover] = useState<string | null>(null);
  const svg = useRef<SVGSVGElement>(null);
  const drag = useRef<{ x: number; y: number; vx: number; vy: number } | null>(null);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const exportSvg = async () => {
    const el = svg.current;
    if (!el) return;
    const clone = el.cloneNode(true) as SVGSVGElement;
    clone.setAttribute("viewBox", `0 0 ${width} ${height}`);
    clone.querySelector("g")?.removeAttribute("transform");
    // CSS variables mean nothing outside Orbit: put the colors in.
    const css = getComputedStyle(document.documentElement);
    let text = new XMLSerializer().serializeToString(clone);
    for (const v of [
      "--ui-bg",
      "--ui-surface",
      "--ui-surface-2",
      "--ui-border",
      "--ui-text",
      "--ui-text-muted",
      "--ui-accent",
      "--ui-accent-2",
      "--ui-warning",
    ])
      text = text.split(`var(${v})`).join(css.getPropertyValue(v).trim() || "#888");
    const path = await save({
      defaultPath: `${only ?? "schema"}-er.svg`,
      filters: [{ name: "SVG", extensions: ["svg"] }],
    });
    if (path) await ipc.fileWriteText(path, text).catch((e) => alert(formatError(e)));
  };

  return (
    <div
      className="fixed inset-0 z-40 flex items-center justify-center bg-black/40 p-4"
      onMouseDown={onClose}
    >
      <div
        onMouseDown={(e) => e.stopPropagation()}
        className="animate-pop flex h-[88vh] w-[95vw] flex-col overflow-hidden rounded-xl border border-line bg-term shadow-2xl"
      >
        <div className="flex items-center gap-2 border-b border-line bg-surface px-3 py-2 text-[12px]">
          <span className="font-semibold text-fg">{t("db.er.title")}</span>
          <select
            value={only ?? ""}
            onChange={(e) => {
              setOnly(e.target.value || null);
              setView({ x: 0, y: 0, k: 1 });
            }}
            className="rounded border border-line bg-bg px-1.5 py-0.5 text-[12px] text-fg outline-none"
          >
            <option value="">{t("db.er.allSchemas")}</option>
            {schema.schemas.map((s) => (
              <option key={s} value={s}>
                {s}
              </option>
            ))}
          </select>
          <span className="text-muted">
            {t("db.er.count", { tables: boxes.length, links: edges.length })} · {t("db.er.hint")}
          </span>
          <div className="flex-1" />
          <button
            onClick={() => void exportSvg()}
            className="flex items-center gap-1 rounded px-2 py-0.5 text-muted hover:bg-surface-2 hover:text-fg"
          >
            <Download size={12} /> SVG
          </button>
          <button
            onClick={onClose}
            className="rounded p-1 text-muted hover:bg-surface-2 hover:text-fg"
          >
            <X size={14} />
          </button>
        </div>
        <svg
          ref={svg}
          className="min-h-0 flex-1 cursor-grab bg-term select-none active:cursor-grabbing"
          onWheel={(e) => {
            const r = e.currentTarget.getBoundingClientRect();
            const mx = e.clientX - r.left;
            const my = e.clientY - r.top;
            setView((v) => {
              const k = Math.min(3, Math.max(0.2, v.k * (e.deltaY < 0 ? 1.12 : 1 / 1.12)));
              // Zoom around the pointer.
              return { k, x: mx - ((mx - v.x) * k) / v.k, y: my - ((my - v.y) * k) / v.k };
            });
          }}
          onPointerDown={(e) => {
            drag.current = { x: e.clientX, y: e.clientY, vx: view.x, vy: view.y };
            e.currentTarget.setPointerCapture(e.pointerId);
          }}
          onPointerMove={(e) => {
            const d = drag.current;
            if (d) setView((v) => ({ ...v, x: d.vx + e.clientX - d.x, y: d.vy + e.clientY - d.y }));
          }}
          onPointerUp={() => (drag.current = null)}
        >
          <g transform={`translate(${view.x} ${view.y}) scale(${view.k})`}>
            {edges.map((e, i) => {
              const dx = Math.max(40, Math.abs(e.to.x - e.from.x) / 2);
              const sign = e.to.x >= e.from.x ? 1 : -1;
              const hot = hover && e.label.includes(hover);
              return (
                <path
                  key={i}
                  d={`M ${e.from.x} ${e.from.y} C ${e.from.x + dx * sign} ${e.from.y}, ${e.to.x - dx * sign} ${e.to.y}, ${e.to.x} ${e.to.y}`}
                  fill="none"
                  stroke={hot ? "var(--ui-accent)" : "var(--ui-text-muted)"}
                  strokeOpacity={hot ? 1 : 0.55}
                  strokeWidth={hot ? 2 : 1.2}
                >
                  <title>{e.label}</title>
                </path>
              );
            })}
            {boxes.map((b) => {
              const name = `${b.table.schema}.${b.table.name}`;
              return (
                <g
                  key={name}
                  onMouseEnter={() => setHover(b.table.name)}
                  onMouseLeave={() => setHover(null)}
                  onDoubleClick={() => {
                    onClose();
                    onOpenTable(b.table.schema, b.table.name);
                  }}
                  style={{ cursor: "pointer" }}
                >
                  <rect
                    x={b.x}
                    y={b.y}
                    width={b.w}
                    height={b.h}
                    rx={6}
                    fill="var(--ui-surface)"
                    stroke={hover === b.table.name ? "var(--ui-accent)" : "var(--ui-border)"}
                  />
                  <rect
                    x={b.x}
                    y={b.y}
                    width={b.w}
                    height={HEAD_H - 4}
                    rx={6}
                    fill="var(--ui-surface-2)"
                  />
                  <text
                    x={b.x + 10}
                    y={b.y + 16}
                    fontSize={12}
                    fontWeight={600}
                    fill="var(--ui-text)"
                  >
                    {only ? b.table.name : name}
                  </text>
                  {b.table.columns.map((c, i) => {
                    const fk = schema.foreignKeys.some(
                      (f) =>
                        f.schema === b.table.schema &&
                        f.table === b.table.name &&
                        f.columns.includes(c.name),
                    );
                    return (
                      <g key={c.name}>
                        <text
                          x={b.x + 10}
                          y={b.y + HEAD_H + i * ROW_H + 12}
                          fontSize={11}
                          fill={
                            c.primaryKey
                              ? "var(--ui-warning)"
                              : fk
                                ? "var(--ui-accent)"
                                : "var(--ui-text)"
                          }
                          fontFamily="monospace"
                        >
                          {c.primaryKey ? "◆ " : fk ? "→ " : "  "}
                          {c.name}
                        </text>
                        <text
                          x={b.x + BOX_W - 8}
                          y={b.y + HEAD_H + i * ROW_H + 12}
                          fontSize={10}
                          textAnchor="end"
                          fill="var(--ui-text-muted)"
                          fontFamily="monospace"
                        >
                          {c.dataType.length > 18 ? `${c.dataType.slice(0, 17)}…` : c.dataType}
                        </text>
                      </g>
                    );
                  })}
                </g>
              );
            })}
          </g>
        </svg>
      </div>
    </div>
  );
}
