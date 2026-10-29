import { ArrowDown, ArrowUp, ArrowUpRight, X } from "lucide-react";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";

import { ContextMenu, type MenuItem } from "@/components/layout/ContextMenu";
import { useT } from "@/i18n";
import { readClipboard, writeClipboard } from "@/lib/clipboard";
import { parseDelimited } from "@/lib/dbEdit";
import type { FkLink } from "@/lib/db";
import { macShortcuts } from "@/lib/keymap";

const ROW_H = 24;
const OVERSCAN = 12;
const NUM_W = 48;

type Cell = string | null;

/** Natural order: numbers as numbers, NULLs last. */
function compare(a: Cell, b: Cell): number {
  if (a === b) return 0;
  if (a === null) return 1;
  if (b === null) return -1;
  const na = Number(a);
  const nb = Number(b);
  if (a.trim() !== "" && b.trim() !== "" && !Number.isNaN(na) && !Number.isNaN(nb)) return na - nb;
  return a.localeCompare(b, undefined, { numeric: true });
}

function prettyValue(v: string): string {
  const s = v.trim();
  if ((s.startsWith("{") && s.endsWith("}")) || (s.startsWith("[") && s.endsWith("]"))) {
    try {
      return JSON.stringify(JSON.parse(s), null, 2);
    } catch {
      // Postgres arrays look like {a,b}: not JSON, shown as is.
    }
  }
  return v;
}

export type CellMark = "changed" | "deleted" | "new" | null;

/** What a column holds, for the editor to fit: a choice, a big text, or one line. */
export interface ColumnMeta {
  kind: "bool" | "enum" | "json" | "text";
  /** enum labels */
  options?: string[];
  nullable: boolean;
}

/** Postgres prints booleans as t / f. */
const boolText = (v: Cell) => (v === "t" ? "true" : v === "f" ? "false" : v);

function sameValue(a: Cell, b: Cell, kind?: ColumnMeta["kind"]): boolean {
  if (kind === "bool") return boolText(a) === boolText(b);
  return a === b;
}

export interface GridEditing {
  /** How a cell differs from the database (pending edits). */
  mark(row: number, col: number): CellMark;
  /** A new row's cell left unset: the column default applies. */
  isDefault(row: number, col: number): boolean;
  setCell(row: number, col: number, value: Cell): void;
  toggleDelete(row: number): void;
  /** A new row at the end: empty, or a copy of `copyOf` without its generated key. */
  addRow(copyOf?: number): void;
}

/**
 * Rows on a virtual scroll. With `editing`, cells can be changed in place;
 * with `fks`, foreign-key values link to the row they point at.
 */
export function ResultGrid({
  columns,
  rows,
  editing,
  fks,
  onFollow,
  meta,
  rowLinks,
  onPasteRows,
  flash,
}: {
  /** Cells to highlight briefly ("row:col" of the data, e.g. changed in watch mode). */
  flash?: Set<string>;
  columns: string[];
  rows: Cell[][];
  /** Rows elsewhere that point at a row (shown in its menu). */
  rowLinks?(row: number): { label: string; run(): void }[];
  /** Ctrl+V of TSV / CSV text: new rows, from `startCol` on. */
  onPasteRows?(data: string[][], startCol: number): void;
  meta?: (ColumnMeta | undefined)[];
  editing?: GridEditing;
  fks?: Map<number, FkLink>;
  onFollow?(link: FkLink, value: string): void;
}) {
  const t = useT();
  const [edit, setEdit] = useState<{
    r: number;
    c: number;
    value: string;
    /** inline input, a list to pick from, or a big text box */
    mode: "inline" | "choice" | "multi";
    error?: string;
  } | null>(null);
  const [pick, setPick] = useState(0);
  const [menu, setMenu] = useState<{ x: number; y: number; r: number; c: number } | null>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const [height, setHeight] = useState(300);
  const [top, setTop] = useState(0);
  const [sort, setSort] = useState<{ col: number; desc: boolean } | null>(null);
  const [sel, setSel] = useState<{ r: number; c: number } | null>(null);
  /** Other corner of a range selection (Shift+click / Shift+arrows). */
  const [anchor, setAnchor] = useState<{ r: number; c: number } | null>(null);
  const [find, setFind] = useState<{ q: string; at: number } | null>(null);
  const [viewing, setViewing] = useState<{ col: string; value: Cell } | null>(null);
  const [widths, setWidths] = useState<number[]>([]);

  // Column widths from the header and a sample of values.
  useEffect(() => {
    const sample = rows.slice(0, 200);
    setWidths(
      columns.map((name, i) => {
        const longest = Math.max(
          name.length + 2,
          ...sample.map((r) => Math.min(60, (r[i] ?? "NULL").split("\n")[0].length)),
        );
        return Math.max(70, Math.min(420, longest * 7.4 + 22));
      }),
    );
  }, [columns]);

  // A new result (not an edit of this one) starts at the top, unsorted.
  useEffect(() => {
    setSort(null);
    setSel(null);
    setEdit(null);
    setTop(0);
    scroller.current?.scrollTo({ top: 0 });
  }, [columns]);

  useLayoutEffect(() => {
    const el = scroller.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setHeight(el.clientHeight));
    ro.observe(el);
    setHeight(el.clientHeight);
    return () => ro.disconnect();
  }, []);

  const numeric = useMemo(
    () =>
      columns.map((_, i) => {
        const vals = rows
          .slice(0, 100)
          .map((r) => r[i])
          .filter((v): v is string => v !== null);
        return vals.length > 0 && vals.every((v) => /^-?\d+(\.\d+)?(e[+-]?\d+)?$/i.test(v));
      }),
    [columns, rows],
  );

  const order = useMemo(() => {
    const idx = rows.map((_, i) => i);
    if (sort)
      idx.sort((a, b) => compare(rows[a][sort.col], rows[b][sort.col]) * (sort.desc ? -1 : 1));
    return idx;
  }, [rows, sort]);

  // A removed new row may take the cursor's row with it.
  useEffect(() => {
    if (sel && sel.r >= order.length)
      setSel(order.length ? { r: order.length - 1, c: sel.c } : null);
  }, [order, sel]);

  // A row just added (Insert / Duplicate) gets the cursor once it shows up.
  const focusRow = useRef<number | null>(null);
  const addRow = (copyOf?: number) => {
    if (!editing) return;
    focusRow.current = rows.length;
    editing.addRow(copyOf);
  };
  useEffect(() => {
    const ri = focusRow.current;
    if (ri === null || ri >= rows.length) return;
    focusRow.current = null;
    const r = order.indexOf(ri);
    setAnchor(null);
    setSel({ r, c: sel?.c ?? 0 });
    scrollToRow(r);
    scroller.current?.focus();
  }, [order]);

  const first = Math.max(0, Math.floor(top / ROW_H) - OVERSCAN);
  const last = Math.min(order.length, Math.ceil((top + height) / ROW_H) + OVERSCAN);
  const total = NUM_W + widths.reduce((a, b) => a + b, 0);

  const range =
    sel && anchor
      ? {
          r1: Math.min(sel.r, anchor.r),
          r2: Math.max(sel.r, anchor.r),
          c1: Math.min(sel.c, anchor.c),
          c2: Math.max(sel.c, anchor.c),
        }
      : null;
  const inRange = (r: number, c: number) =>
    !!range && r >= range.r1 && r <= range.r2 && c >= range.c1 && c <= range.c2;

  const copy = async () => {
    if (!sel) return;
    if (range) {
      const lines: string[] = [];
      for (let r = range.r1; r <= range.r2; r++)
        lines.push(
          rows[order[r]]
            .slice(range.c1, range.c2 + 1)
            .map((v) => (v ?? "").replace(/[\t\n]/g, " "))
            .join("\t"),
        );
      await writeClipboard(lines.join("\n"));
      return;
    }
    const v = rows[order[sel.r]]?.[sel.c];
    await writeClipboard(v ?? "");
  };

  // Count / sum / avg / min / max of the selected numbers.
  const stats = useMemo(() => {
    if (!range) return null;
    const cells = (range.r2 - range.r1 + 1) * (range.c2 - range.c1 + 1);
    if (cells < 2 || cells > 200000) return cells > 1 ? { cells, nums: 0 } : null;
    const nums: number[] = [];
    for (let r = range.r1; r <= range.r2; r++)
      for (let c = range.c1; c <= range.c2; c++) {
        const v = rows[order[r]]?.[c];
        if (v !== null && v !== undefined && v.trim() !== "" && !Number.isNaN(Number(v)))
          nums.push(Number(v));
      }
    if (!nums.length) return { cells, nums: 0 };
    const sum = nums.reduce((a, b) => a + b, 0);
    return {
      cells,
      nums: nums.length,
      sum,
      avg: sum / nums.length,
      min: Math.min(...nums),
      max: Math.max(...nums),
    };
  }, [range?.r1, range?.r2, range?.c1, range?.c2, rows, order]);

  // Ctrl+F: cells containing the text, in display order.
  const matches = useMemo(() => {
    if (!find?.q) return [];
    const q = find.q.toLowerCase();
    const out: { r: number; c: number }[] = [];
    for (let r = 0; r < order.length && out.length < 10000; r++) {
      const row = rows[order[r]];
      for (let c = 0; c < row.length; c++)
        if ((row[c] ?? "NULL").toLowerCase().includes(q)) out.push({ r, c });
    }
    return out;
  }, [find?.q, rows, order]);
  const isMatch = (r: number, c: number) =>
    !!find?.q && (rows[order[r]]?.[c] ?? "NULL").toLowerCase().includes(find.q.toLowerCase());
  const scrollToRow = (r: number) => {
    const el = scroller.current;
    if (!el) return;
    const y = r * ROW_H;
    if (y < el.scrollTop || y + ROW_H * 2 > el.scrollTop + el.clientHeight)
      el.scrollTop = Math.max(0, y - el.clientHeight / 2);
  };
  const goMatch = (dir: 1 | -1) => {
    if (!find || !matches.length) return;
    const at = (find.at + dir + matches.length) % matches.length;
    setFind({ ...find, at });
    setSel(matches[at]);
    setAnchor(null);
    scrollToRow(matches[at].r);
  };

  const choices = (c: number): { label: string; value: Cell }[] => {
    const m = meta?.[c];
    const opts = m?.kind === "bool" ? ["true", "false"] : (m?.options ?? []);
    return [
      ...opts.map((o) => ({ label: o, value: o })),
      ...(m?.nullable ? [{ label: "NULL", value: null }] : []),
    ];
  };
  const startEdit = (r: number, c: number) => {
    if (!editing || editing.mark(order[r], c) === "deleted") return;
    const v = rows[order[r]][c];
    const kind = meta?.[c]?.kind ?? "text";
    if (kind === "bool" || kind === "enum") {
      const list = choices(c);
      setPick(
        Math.max(
          0,
          list.findIndex((o) => sameValue(o.value, v, kind)),
        ),
      );
      setEdit({ r, c, value: v ?? "", mode: "choice" });
      return;
    }
    const big = kind === "json" || (v ?? "").includes("\n") || (v ?? "").length > 80;
    const text = kind === "json" && v ? prettyValue(v) : (v ?? "");
    setEdit({ r, c, value: text, mode: big ? "multi" : "inline" });
  };
  /** Keeps a value only if it differs from what the cell showed (an untouched NULL stays NULL). */
  const commitEdit = (ri: number, c: number, value: Cell) => {
    const cur = rows[ri][c];
    const kind = meta?.[c]?.kind;
    if (value !== null && cur === null && value === "") return;
    if (kind === "json" && value !== null && cur !== null) {
      // Re-indented JSON that means the same is no change.
      try {
        if (JSON.stringify(JSON.parse(value)) === JSON.stringify(JSON.parse(cur))) return;
      } catch {
        // not JSON: compared as text below
      }
    }
    if (!sameValue(value, cur, kind)) editing?.setCell(ri, c, value);
  };
  const closeEdit = () => {
    setEdit(null);
    scroller.current?.focus();
  };
  const saveMulti = () => {
    if (!edit) return;
    const ri = order[edit.r];
    if (meta?.[edit.c]?.kind === "json" && edit.value.trim()) {
      try {
        JSON.parse(edit.value);
      } catch (e) {
        setEdit({ ...edit, error: (e as Error).message });
        return;
      }
    }
    commitEdit(ri, edit.c, edit.value);
    closeEdit();
  };
  const left = (c: number) => NUM_W + widths.slice(0, c).reduce((a, b) => a + b, 0);
  /** Keeps a popup of `width` inside the visible part of the grid. */
  const fitLeft = (x: number, width: number) => {
    const el = scroller.current;
    if (!el) return x;
    const max = el.scrollLeft + el.clientWidth - width - 8;
    return Math.max(NUM_W, Math.min(x, max));
  };
  const view = (r: number, c: number) => setViewing({ col: columns[c], value: rows[order[r]][c] });
  const follow = (c: number, v: Cell) => {
    const link = fks?.get(c);
    if (link && v !== null) onFollow?.(link, v);
  };

  const onKey = (e: React.KeyboardEvent) => {
    if ((e.ctrlKey || e.metaKey) && e.code === "KeyV" && onPasteRows && !edit) {
      e.preventDefault();
      e.stopPropagation();
      void readClipboard().then((text) => {
        const data = parseDelimited(text ?? "");
        if (data.length) onPasteRows(data, sel?.c ?? 0);
      });
      return;
    }
    if ((e.ctrlKey || e.metaKey) && e.code === "KeyF") {
      e.preventDefault();
      setFind((f) => f ?? { q: "", at: -1 });
      return;
    }
    if ((e.ctrlKey || e.metaKey) && e.code === "KeyA") {
      e.preventDefault();
      setAnchor({ r: 0, c: 0 });
      setSel({ r: order.length - 1, c: columns.length - 1 });
      return;
    }
    if (!sel || edit) return;
    if (editing && (e.ctrlKey || e.metaKey) && e.code === "KeyD") {
      e.preventDefault();
      e.stopPropagation();
      addRow(order[sel.r]);
      return;
    }
    if (editing && e.altKey && e.key === "Insert") {
      e.preventDefault();
      addRow();
      return;
    }
    if (editing && (e.ctrlKey || e.metaKey) && e.key === "Delete") {
      e.preventDefault();
      editing.toggleDelete(order[sel.r]);
      return;
    }
    const move = (dr: number, dc: number) => {
      e.preventDefault();
      const r = Math.max(0, Math.min(order.length - 1, sel.r + dr));
      const c = Math.max(0, Math.min(columns.length - 1, sel.c + dc));
      // Shift extends the range; plain arrows start over.
      if (e.shiftKey) setAnchor((a) => a ?? sel);
      else setAnchor(null);
      setSel({ r, c });
      const el = scroller.current;
      if (el) {
        const y = r * ROW_H;
        if (y < el.scrollTop) el.scrollTop = y;
        else if (y + ROW_H * 2 > el.scrollTop + el.clientHeight)
          el.scrollTop = y - el.clientHeight + ROW_H * 2;
      }
    };
    if ((e.ctrlKey || e.metaKey) && e.code === "KeyC") {
      e.preventDefault();
      e.stopPropagation();
      void copy();
    } else if (e.key === "ArrowDown") move(1, 0);
    else if (e.key === "ArrowUp") move(-1, 0);
    else if (e.key === "ArrowLeft") move(0, -1);
    else if (e.key === "ArrowRight" || e.key === "Tab") move(0, 1);
    else if (e.key === "PageDown") move(Math.floor(height / ROW_H), 0);
    else if (e.key === "PageUp") move(-Math.floor(height / ROW_H), 0);
    else if (e.key === "Enter" || e.key === "F2") {
      e.preventDefault();
      if (editing && !e.shiftKey) startEdit(sel.r, sel.c);
      else view(sel.r, sel.c);
    } else if (e.key === "Escape") {
      setViewing(null);
      setAnchor(null);
    }
  };

  if (!columns.length) return null;
  return (
    <div className="flex min-h-0 flex-1">
      <div className="relative flex min-h-0 min-w-0 flex-1 flex-col">
        {find && (
          <div className="flex shrink-0 items-center gap-2 border-b border-line bg-surface px-2 py-1 text-[11.5px]">
            <input
              autoFocus
              value={find.q}
              onChange={(e) => setFind({ q: e.target.value, at: -1 })}
              onKeyDown={(e) => {
                e.stopPropagation();
                if (e.key === "Enter") {
                  e.preventDefault();
                  goMatch(e.shiftKey ? -1 : 1);
                } else if (e.key === "Escape") {
                  setFind(null);
                  scroller.current?.focus();
                }
              }}
              placeholder={t("db.grid.find")}
              className="w-56 rounded border border-line bg-bg px-2 py-0.5 text-fg outline-none transition focus:border-accent focus:ring-3 focus:ring-accent/20"
            />
            <span className="text-muted tabular-nums">
              {find.q ? `${matches.length ? find.at + 1 : 0}/${matches.length}` : ""}
            </span>
            <button className="ml-auto text-muted hover:text-fg" onClick={() => setFind(null)}>
              <X size={12} />
            </button>
          </div>
        )}
        <div
          ref={scroller}
          tabIndex={0}
          onKeyDown={onKey}
          onScroll={(e) => setTop(e.currentTarget.scrollTop)}
          className="relative min-h-0 min-w-0 flex-1 overflow-auto font-mono text-[12px] outline-none"
        >
          <div style={{ width: total, height: (order.length + 1) * ROW_H }} className="relative">
            {/* Header */}
            <div
              className="sticky top-0 z-10 flex border-b border-line bg-surface text-[11.5px] text-muted"
              style={{ height: ROW_H, width: total }}
            >
              <div
                className="sticky left-0 z-10 shrink-0 border-r border-line bg-surface"
                style={{ width: NUM_W }}
              />
              {columns.map((c, i) => (
                <button
                  key={i}
                  title={c}
                  onClick={() =>
                    setSort((s) =>
                      s?.col === i
                        ? s.desc
                          ? null
                          : { col: i, desc: true }
                        : { col: i, desc: false },
                    )
                  }
                  className={`flex shrink-0 items-center gap-1 truncate border-r border-line/60 px-2 text-left font-sans font-semibold hover:bg-surface-2 hover:text-fg ${numeric[i] ? "justify-end" : ""}`}
                  style={{ width: widths[i] }}
                >
                  <span className="truncate">{c}</span>
                  {sort?.col === i && (sort.desc ? <ArrowDown size={11} /> : <ArrowUp size={11} />)}
                </button>
              ))}
            </div>
            {/* Visible rows */}
            {order.slice(first, last).map((ri, k) => {
              const r = first + k;
              const row = rows[ri];
              return (
                <div
                  key={ri}
                  className={`absolute left-0 flex ${r % 2 ? "bg-surface-2/25" : ""}`}
                  style={{ top: (r + 1) * ROW_H, height: ROW_H, width: total }}
                >
                  <div
                    className="sticky left-0 shrink-0 border-r border-line bg-surface pr-2 text-right text-[11px] leading-6 text-muted tabular-nums"
                    style={{ width: NUM_W }}
                  >
                    {r + 1}
                  </div>
                  {row.map((v, c) => {
                    const selected = sel?.r === r && sel.c === c;
                    const ranged = inRange(r, c);
                    const found = isMatch(r, c);
                    const flashed = !!flash?.has(`${ri}:${c}`);
                    const mark = editing?.mark(ri, c) ?? null;
                    const isFk = !!fks?.get(c) && v !== null;
                    if (edit && edit.mode === "inline" && edit.r === r && edit.c === c)
                      return (
                        <input
                          key={c}
                          autoFocus
                          value={edit.value}
                          onChange={(e) => setEdit({ ...edit, value: e.target.value })}
                          onBlur={() => {
                            commitEdit(ri, c, edit.value);
                            setEdit(null);
                          }}
                          onKeyDown={(e) => {
                            e.stopPropagation();
                            if (e.key === "Enter" || e.key === "Tab") {
                              e.preventDefault();
                              commitEdit(ri, c, edit.value);
                              setEdit(null);
                              setSel({
                                r: e.key === "Enter" ? Math.min(order.length - 1, r + 1) : r,
                                c: e.key === "Tab" ? Math.min(columns.length - 1, c + 1) : c,
                              });
                              scroller.current?.focus();
                            } else if (e.key === "Escape") {
                              setEdit(null);
                              scroller.current?.focus();
                            }
                          }}
                          className="shrink-0 border border-accent bg-bg px-2 font-mono text-[12px] text-fg outline-none"
                          style={{ width: widths[c] }}
                        />
                      );
                    return (
                      <div
                        key={c}
                        onMouseDown={(e) => {
                          if (e.shiftKey && sel) setAnchor((a) => a ?? sel);
                          else setAnchor(null);
                          setSel({ r, c });
                          if ((e.ctrlKey || e.metaKey) && isFk) follow(c, v);
                        }}
                        onDoubleClick={() => (editing ? startEdit(r, c) : view(r, c))}
                        onContextMenu={(e) => {
                          e.preventDefault();
                          setSel({ r, c });
                          setMenu({ x: e.clientX, y: e.clientY, r, c });
                        }}
                        title={v && v.length > 40 ? v.slice(0, 2000) : undefined}
                        className={`group/cell relative shrink-0 truncate border-r border-line/40 px-2 leading-6 ${numeric[c] ? "text-right tabular-nums" : ""} ${selected ? "bg-accent/25 outline outline-1 -outline-offset-1 outline-accent" : ranged ? "bg-accent/15" : found ? "bg-warn/25" : flashed ? "bg-accent-2/30 transition-colors duration-1000" : ""} ${mark === "changed" ? "bg-warn/20" : mark === "new" ? "bg-ok/15" : ""} ${mark === "deleted" ? "text-bad line-through opacity-60" : v === null ? "text-muted/70 italic" : "text-fg"} ${isFk ? "underline decoration-accent/50 decoration-dotted underline-offset-2" : ""}`}
                        style={{ width: widths[c] }}
                      >
                        {editing?.isDefault(ri, c) && !(edit && edit.r === r && edit.c === c) ? (
                          <span className="text-muted/70 italic">DEFAULT</span>
                        ) : v === null ? (
                          "NULL"
                        ) : meta?.[c]?.kind === "bool" ? (
                          <span className={v === "t" ? "text-ok" : "text-muted"}>
                            {boolText(v)}
                          </span>
                        ) : (
                          v.split("\n")[0]
                        )}
                        {isFk && (
                          <button
                            title={t("db.followFk", { table: fks!.get(c)!.table })}
                            onMouseDown={(e) => e.stopPropagation()}
                            onClick={() => follow(c, v)}
                            className="absolute top-1 right-0.5 hidden rounded bg-surface px-0.5 text-accent group-hover/cell:block"
                          >
                            <ArrowUpRight size={12} />
                          </button>
                        )}
                      </div>
                    );
                  })}
                </div>
              );
            })}
            {edit && edit.mode === "choice" && (
              <div
                tabIndex={-1}
                ref={(el) => el?.focus()}
                onBlur={closeEdit}
                onKeyDown={(e) => {
                  e.stopPropagation();
                  const list = choices(edit.c);
                  if (e.key === "ArrowDown") setPick((p) => Math.min(list.length - 1, p + 1));
                  else if (e.key === "ArrowUp") setPick((p) => Math.max(0, p - 1));
                  else if (e.key === "Enter" || e.key === " ") {
                    e.preventDefault();
                    commitEdit(order[edit.r], edit.c, list[pick]?.value ?? null);
                    closeEdit();
                  } else if (e.key === "Escape") closeEdit();
                }}
                className="absolute z-20 min-w-[120px] overflow-hidden rounded-md border border-line bg-surface py-1 font-sans text-[12px] shadow-xl outline-none"
                style={{
                  left: left(edit.c),
                  top: (edit.r + 2) * ROW_H,
                  width: Math.max(120, widths[edit.c]),
                }}
              >
                {choices(edit.c).map((o, i) => (
                  <button
                    key={o.label}
                    onMouseDown={(e) => e.preventDefault()}
                    onMouseEnter={() => setPick(i)}
                    onClick={() => {
                      commitEdit(order[edit.r], edit.c, o.value);
                      closeEdit();
                    }}
                    className={`block w-full px-2.5 py-1 text-left font-mono ${i === pick ? "bg-accent/25 text-fg" : "text-fg/85"} ${o.value === null ? "text-muted italic" : ""}`}
                  >
                    {o.label}
                  </button>
                ))}
              </div>
            )}
            {edit && edit.mode === "multi" && (
              <div
                className="absolute z-20 flex w-[520px] max-w-[70vw] flex-col gap-1.5 rounded-md border border-accent bg-surface p-2 font-sans shadow-xl"
                style={{ left: fitLeft(left(edit.c), 528), top: (edit.r + 2) * ROW_H }}
              >
                <textarea
                  autoFocus
                  value={edit.value}
                  spellCheck={false}
                  onChange={(e) => setEdit({ ...edit, value: e.target.value, error: undefined })}
                  onKeyDown={(e) => {
                    e.stopPropagation();
                    if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
                      e.preventDefault();
                      saveMulti();
                    } else if (e.key === "Escape") closeEdit();
                  }}
                  rows={Math.min(14, Math.max(4, edit.value.split("\n").length + 1))}
                  className="w-full resize-y rounded border border-line bg-bg p-2 font-mono text-[12px] text-fg outline-none transition focus:border-accent focus:ring-3 focus:ring-accent/20"
                />
                <div className="flex items-center gap-2 text-[11px] text-muted">
                  {edit.error ? (
                    <span className="text-bad">{edit.error}</span>
                  ) : (
                    <span>{t("db.cell.multiHint")}</span>
                  )}
                  <div className="flex-1" />
                  {meta?.[edit.c]?.nullable && (
                    <button
                      className="rounded px-2 py-0.5 hover:bg-surface-2 hover:text-fg"
                      onClick={() => {
                        commitEdit(order[edit.r], edit.c, null);
                        closeEdit();
                      }}
                    >
                      NULL
                    </button>
                  )}
                  <button
                    className="rounded px-2 py-0.5 hover:bg-surface-2 hover:text-fg"
                    onClick={closeEdit}
                  >
                    {t("common.cancel")}
                  </button>
                  <button
                    className="rounded bg-accent px-2 py-0.5 font-medium text-bg hover:opacity-90"
                    onClick={saveMulti}
                  >
                    {t("common.save")}
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>
        {stats && (
          <div className="pointer-events-none absolute right-3 bottom-2 z-10 rounded-md border border-line bg-surface/95 px-2 py-0.5 font-sans text-[11px] text-muted shadow tabular-nums">
            {t("db.grid.cells", { n: stats.cells })}
            {stats.nums > 0 && stats.sum !== undefined && (
              <>
                {" · "}Σ <b className="text-fg">{+stats.sum.toFixed(6)}</b> · avg{" "}
                {+stats.avg!.toFixed(4)} · min {stats.min} · max {stats.max}
              </>
            )}
          </div>
        )}
      </div>
      {menu && (
        <ContextMenu
          menu={menu}
          onClose={() => setMenu(null)}
          items={((): (MenuItem | null)[] => {
            const ri = order[menu.r];
            const v = rows[ri]?.[menu.c] ?? null;
            const link = fks?.get(menu.c);
            const deleted = editing?.mark(ri, menu.c) === "deleted";
            return [
              { label: t("db.cell.view"), run: () => view(menu.r, menu.c) },
              { label: t("db.copy"), run: () => void writeClipboard(v ?? "") },
              link && v !== null
                ? { label: t("db.followFk", { table: link.table }), run: () => follow(menu.c, v) }
                : null,
              ...(rowLinks?.(ri) ?? []),
              ...(editing
                ? [
                    null,
                    {
                      label: t("db.cell.edit"),
                      run: () => startEdit(menu.r, menu.c),
                      disabled: deleted,
                    },
                    {
                      label: t("db.cell.setNull"),
                      run: () => editing.setCell(ri, menu.c, null),
                      disabled: deleted,
                    },
                    null,
                    {
                      label: t("db.cell.duplicateRow"),
                      run: () => addRow(ri),
                      hint: macShortcuts("Ctrl+D"),
                    },
                    {
                      label: t("db.cell.insertRow"),
                      run: () => addRow(),
                      hint: "Alt+Insert",
                    },
                    {
                      label: t(deleted ? "db.cell.restoreRow" : "db.cell.deleteRow"),
                      run: () => editing.toggleDelete(ri),
                      danger: !deleted,
                      hint: macShortcuts("Ctrl+Delete"),
                    },
                  ]
                : []),
            ];
          })()}
        />
      )}
      {viewing && (
        <div className="flex w-[min(380px,40%)] shrink-0 flex-col border-l border-line bg-surface">
          <div className="flex items-center gap-2 border-b border-line px-3 py-1.5 text-[11px] text-muted">
            <span className="min-w-0 flex-1 truncate font-semibold text-fg">{viewing.col}</span>
            <button
              className="rounded px-1.5 py-0.5 hover:bg-surface-2 hover:text-fg"
              onClick={() => void writeClipboard(viewing.value ?? "")}
            >
              {t("db.copy")}
            </button>
            <button
              className="rounded p-0.5 hover:bg-surface-2 hover:text-fg"
              onClick={() => setViewing(null)}
            >
              <X size={13} />
            </button>
          </div>
          <pre className="min-h-0 flex-1 overflow-auto p-3 font-mono text-[12px] whitespace-pre-wrap text-fg select-text">
            {viewing.value === null ? (
              <span className="text-muted italic">NULL</span>
            ) : (
              prettyValue(viewing.value)
            )}
          </pre>
        </div>
      )}
    </div>
  );
}
