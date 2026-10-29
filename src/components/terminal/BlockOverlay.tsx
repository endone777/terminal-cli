// Draws command blocks over a terminal: separators, a status stripe, hover and
// selection highlight, the block toolbar and the sticky command header.
// xterm decorations hide once their first line scrolls away, so blocks taller
// than the viewport are positioned here from their markers on every render.
import {
  Bookmark,
  BookmarkCheck,
  Check,
  Copy,
  Ellipsis,
  ListFilter,
  RotateCcw,
  SquareTerminal,
} from "lucide-react";
import {
  useEffect,
  useReducer,
  useRef,
  useState,
  type MouseEvent as ReactMouseEvent,
  type ReactNode,
} from "react";

import { t as translate, useT } from "@/i18n";
import { filterBlock, rerunBlock } from "@/lib/blockActions";
import { formatDuration, type Block, type BlockPart } from "@/lib/blocks";
import { writeClipboard } from "@/lib/clipboard";
import { maskSecrets } from "@/lib/secrets";
import { terminals, type TermInstance } from "@/lib/terminals";
import { useSettings } from "@/stores/settings";
import { useTermMenu } from "@/stores/termmenu";

interface Geometry {
  left: number;
  top: number;
  width: number;
  height: number;
  cell: number;
}

function geometry(pane: TermInstance, container: HTMLElement): Geometry | null {
  const screen = pane.el.querySelector(".xterm-screen");
  if (!screen) return null;
  const s = screen.getBoundingClientRect();
  const c = container.getBoundingClientRect();
  if (!s.height || !pane.term.rows) return null;
  return {
    left: s.left - c.left,
    top: s.top - c.top,
    width: s.width,
    height: s.height,
    cell: s.height / pane.term.rows,
  };
}

export function BlockOverlay({ paneId }: { paneId: string }) {
  const cfg = useSettings((s) => s.config.blocks);
  const ref = useRef<HTMLDivElement>(null);
  const [, redraw] = useReducer((n: number) => n + 1, 0);
  const [hover, setHover] = useState<number | null>(null);
  const pane = terminals.get(paneId);

  // Re-render on scroll, output, resize and block changes (at most once a frame).
  useEffect(() => {
    if (!pane || !cfg.enabled) return;
    let frame = 0;
    const tick = () => {
      if (!frame)
        frame = requestAnimationFrame(() => {
          frame = 0;
          redraw();
        });
    };
    const subs = [
      pane.term.onRender(tick),
      pane.term.onScroll(tick),
      pane.term.onResize(tick),
      pane.term.buffer.onBufferChange(tick),
    ];
    const unsub = pane.blocks.subscribe(tick);
    tick();
    return () => {
      cancelAnimationFrame(frame);
      subs.forEach((d) => d.dispose());
      unsub();
    };
  }, [pane, cfg.enabled]);

  // Hover and click-to-select, listened on the terminal element itself.
  useEffect(() => {
    if (!pane || !cfg.enabled) return;
    const el = pane.el;
    let down: { x: number; y: number } | null = null;
    const blockAt = (y: number) => {
      if (pane.term.buffer.active.type === "alternate") return undefined;
      const line = pane.lineAt(y);
      return line === null ? undefined : pane.blocks.at(line);
    };
    const move = (e: MouseEvent) => setHover(blockAt(e.clientY)?.id ?? null);
    const leave = () => setHover(null);
    const press = (e: MouseEvent) => {
      down = e.button === 0 ? { x: e.clientX, y: e.clientY } : null;
    };
    const release = (e: MouseEvent) => {
      const start = down;
      down = null;
      if (!start || !cfg.clickToSelect || e.button !== 0) return;
      if (Math.hypot(e.clientX - start.x, e.clientY - start.y) > 4) return;
      // Apps that use the mouse (mc, htop, vim) and text selections win.
      if (pane.term.modes.mouseTrackingMode !== "none" || pane.term.hasSelection()) return;
      const b = blockAt(e.clientY);
      const blocks = pane.blocks;
      if (!b || b.end === null) return blocks.clearSelection();
      if (e.shiftKey) blocks.select(b.id, "extend");
      else if (blocks.selected.size === 1 && blocks.selected.has(b.id)) blocks.clearSelection();
      else blocks.select(b.id);
    };
    el.addEventListener("mousemove", move, { passive: true });
    el.addEventListener("mouseleave", leave);
    el.addEventListener("mousedown", press, true);
    el.addEventListener("mouseup", release, true);
    return () => {
      el.removeEventListener("mousemove", move);
      el.removeEventListener("mouseleave", leave);
      el.removeEventListener("mousedown", press, true);
      el.removeEventListener("mouseup", release, true);
    };
  }, [pane, cfg.enabled, cfg.clickToSelect]);

  if (!pane || !cfg.enabled) return <div ref={ref} className="hidden" />;
  const term = pane.term;
  const buf = term.buffer.active;
  const container = ref.current?.parentElement;
  const g = container ? geometry(pane, container) : null;
  if (!g || buf.type === "alternate") return <div ref={ref} className="hidden" />;

  // Room for the status stripe in the left padding.
  const gutter = Math.min(8, g.left);
  const vy = buf.viewportY;
  const visible: { b: Block; top: number; bottom: number }[] = [];
  for (const b of pane.blocks.list()) {
    const top = (b.prompt.line - vy) * g.cell;
    const bottom = (pane.blocks.endLine(b) - vy) * g.cell;
    if (bottom > 0 && top < g.height) visible.push({ b, top, bottom });
  }

  // The block whose command scrolled above the top while its output is still on screen.
  const stuck = cfg.stickyHeader
    ? visible.find(({ top, bottom }) => top < 0 && bottom > g.cell * 2)?.b
    : undefined;

  return (
    <div
      ref={ref}
      className="pointer-events-none absolute z-10 overflow-hidden"
      style={{ left: g.left - gutter, top: g.top, width: g.width + gutter, height: g.height }}
    >
      {visible.map(({ b, top, bottom }) => {
        const selected = pane.blocks.selected.has(b.id);
        const hovered = hover === b.id;
        const y = Math.max(0, top);
        const h = Math.min(bottom, g.height) - y;
        const failed = b.code !== null && b.code !== 0;
        return (
          <div key={b.id} className="absolute inset-x-0" style={{ top: y, height: h }}>
            {/* Tint of the whole block. */}
            <div
              style={{ left: gutter }}
              className={`absolute inset-y-0 right-0 rounded-sm transition-colors ${
                selected
                  ? "bg-accent/7 ring-1 ring-accent/40"
                  : failed
                    ? hovered
                      ? "bg-bad/10"
                      : "bg-bad/6"
                    : hovered
                      ? "bg-fg/4"
                      : ""
              }`}
            />
            {/* Separator above the prompt. */}
            {top > 0 && (
              <div className="absolute top-0 right-0 h-px bg-line/70" style={{ left: gutter }} />
            )}
            {/* Status stripe in the left padding. */}
            <div
              title={statusTitle(b)}
              className={`pointer-events-auto absolute top-0.5 bottom-0.5 left-0.5 w-[3px] rounded-full ${
                // Static: an endless pulse repaints the pane for as long as
                // the command runs (hours for `tail -f`), costly on WebKitGTK.
                b.end === null
                  ? "bg-accent"
                  : failed
                    ? "bg-bad"
                    : selected
                      ? "bg-accent"
                      : "bg-ok/55"
              }`}
              onMouseDown={(e) => {
                e.preventDefault();
                if (b.end !== null) pane.blocks.select(b.id, e.shiftKey ? "extend" : "replace");
              }}
            />
            {b.bookmarked && top >= 0 && (
              <BookmarkCheck size={11} className="absolute top-0.5 left-1 text-warn" />
            )}
            {(selected || hovered) && top >= 0 && b !== stuck && (
              <div className="absolute top-0 right-3 flex items-center gap-1">
                <Meta b={b} />
                {selected && <Toolbar pane={pane} b={b} />}
              </div>
            )}
          </div>
        );
      })}
      {stuck && <StickyHeader pane={pane} b={stuck} cell={g.cell} />}
    </div>
  );
}

function statusTitle(b: Block): string {
  const time = new Date(b.startedAt).toLocaleTimeString();
  if (b.code === null) return `${maskSecrets(b.command)}\n${translate("block.running")} · ${time}`;
  const status = translate(b.code === 0 ? "suggest.cmdOk" : "suggest.cmdFailed", {
    code: b.code,
    time: formatDuration(b.duration ?? 0),
  });
  return `${maskSecrets(b.command)}\n${status} · ${time}`;
}

/** Exit code, duration and start time of a block. */
function Meta({ b }: { b: Block }) {
  const t = useT();
  const failed = b.code !== null && b.code !== 0;
  return (
    <span className="flex items-center gap-1.5 rounded bg-surface/90 px-1.5 py-px text-[11px] text-muted tabular-nums shadow-sm">
      {b.code === null ? (
        <span className="text-accent">{t("block.running")}</span>
      ) : (
        <span className={failed ? "text-bad" : "text-ok"}>
          {failed ? t("block.exit", { code: b.code }) : "✓"}
        </span>
      )}
      {b.duration !== null && <span>{formatDuration(b.duration)}</span>}
      <span>
        {new Date(b.startedAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}
      </span>
    </span>
  );
}

function Toolbar({ pane, b }: { pane: TermInstance; b: Block }) {
  const t = useT();
  const [copied, setCopied] = useState<BlockPart | null>(null);
  const copy = (part: BlockPart) => {
    void writeClipboard(pane.blocks.text(b, part));
    setCopied(part);
    setTimeout(() => setCopied(null), 1200);
  };
  return (
    <span
      className="pointer-events-auto flex items-center rounded-md border border-line bg-surface/95 p-px shadow-lg backdrop-blur"
      onMouseDown={(e) => e.stopPropagation()}
      onMouseUp={(e) => e.stopPropagation()}
    >
      <ToolButton title={t("block.copyOutput")} onClick={() => copy("output")}>
        {copied === "output" ? <Check size={13} className="text-ok" /> : <Copy size={13} />}
      </ToolButton>
      <ToolButton title={t("block.copyCommand")} onClick={() => copy("command")}>
        {copied === "command" ? (
          <Check size={13} className="text-ok" />
        ) : (
          <SquareTerminal size={13} />
        )}
      </ToolButton>
      <ToolButton title={t("block.rerun")} onClick={() => rerunBlock(pane, b)}>
        <RotateCcw size={13} />
      </ToolButton>
      <ToolButton title={t("block.filter")} onClick={() => filterBlock(pane, b)}>
        <ListFilter size={13} />
      </ToolButton>
      <ToolButton
        title={t(b.bookmarked ? "block.unbookmark" : "block.bookmark")}
        onClick={() => pane.blocks.toggleBookmark(b.id)}
      >
        {b.bookmarked ? <BookmarkCheck size={13} className="text-warn" /> : <Bookmark size={13} />}
      </ToolButton>
      <ToolButton
        title={t("block.menuTitle")}
        onClick={(e) => {
          const r = e.currentTarget.getBoundingClientRect();
          useTermMenu.setState({
            menu: { paneId: pane.paneId, x: r.left, y: r.bottom + 2, blockId: b.id },
          });
        }}
      >
        <Ellipsis size={13} />
      </ToolButton>
    </span>
  );
}

function ToolButton({
  title,
  onClick,
  children,
}: {
  title: string;
  onClick: (e: ReactMouseEvent<HTMLButtonElement>) => void;
  children: ReactNode;
}) {
  return (
    <button
      title={title}
      onClick={onClick}
      className="rounded p-1 text-muted transition hover:bg-surface-2 hover:text-fg"
    >
      {children}
    </button>
  );
}

function StickyHeader({ pane, b, cell }: { pane: TermInstance; b: Block; cell: number }) {
  const t = useT();
  const selected = pane.blocks.selected.has(b.id);
  return (
    <div
      className="pointer-events-auto absolute inset-x-0 top-0 flex cursor-pointer items-center gap-2 border-b border-line bg-surface/95 pr-3 pl-3 shadow-md backdrop-blur"
      style={{ height: Math.max(22, cell + 4) }}
      title={t("block.toTop")}
      onMouseDown={(e) => {
        e.preventDefault();
        e.stopPropagation();
      }}
      onClick={() => {
        pane.term.scrollToLine(Math.max(0, b.prompt.line - 1));
        if (b.end !== null) pane.blocks.select(b.id);
        pane.focus();
      }}
    >
      <span className="text-accent">❯</span>
      <span className="min-w-0 flex-1 truncate font-mono text-[12px] text-fg">
        {maskSecrets(b.command)}
      </span>
      {b.cwd && <span className="max-w-[30%] truncate text-[11px] text-muted">{b.cwd}</span>}
      <Meta b={b} />
      {selected && <Toolbar pane={pane} b={b} />}
    </div>
  );
}
