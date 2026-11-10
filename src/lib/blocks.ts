// Command blocks: each command run with shell integration (OSC 133) and its
// output form one block that can be selected, copied, filtered and re-run.
import type { IMarker, Terminal } from "@xterm/xterm";

import type { CommandRecord } from "@/suggest/tracker";

export interface Block {
  id: number;
  prompt: IMarker;
  output: IMarker | null;
  /** Line after the output (OSC 133;D); null while running. */
  end: IMarker | null;
  /** Cursor column at the end: > 0 means the output's last line had no newline. */
  endX: number;
  command: string;
  cwd: string | null;
  startedAt: number;
  started: number;
  /** Seconds; null while running. */
  duration: number | null;
  code: number | null;
  bookmarked: boolean;
}

export type BlockPart = "command" | "output" | "all";

const MAX_BLOCKS = 1000;

/** Commands whose whole job is to clear the screen. */
const CLEARS = /^\s*(?:command\s+)?(?:clear|reset|tput\s+(?:clear|reset))(?:\s|$)/;

export class BlockList {
  private items: Block[] = [];
  private nextId = 1;
  private listeners = new Set<() => void>();
  readonly selected = new Set<number>();
  /** The block a Shift+click or Shift+Ctrl+↑/↓ extends from. */
  private anchor: number | null = null;

  constructor(private term: Terminal) {}

  subscribe(fn: () => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  private changed() {
    for (const fn of this.listeners) fn();
  }

  start(rec: CommandRecord) {
    this.items.push({
      id: this.nextId++,
      prompt: rec.prompt,
      output: rec.output,
      end: null,
      endX: 0,
      command: rec.command,
      cwd: rec.cwd,
      startedAt: rec.startedAt,
      started: rec.started,
      duration: null,
      code: null,
      bookmarked: false,
    });
    while (this.items.length > MAX_BLOCKS) this.drop(this.items[0]);
    this.changed();
  }

  finish(rec: CommandRecord, code: number, end: IMarker | null, endX: number): Block | undefined {
    let b: Block | undefined;
    for (let i = this.items.length - 1; i >= 0 && !b; i--) {
      if (this.items[i].prompt === rec.prompt && this.items[i].end === null) b = this.items[i];
    }
    if (!b) return undefined;
    b.end = end;
    b.endX = endX;
    b.code = code;
    b.duration = (performance.now() - b.started) / 1000;
    this.changed();
    return b;
  }

  private drop(b: Block) {
    this.items = this.items.filter((x) => x !== b);
    this.selected.delete(b.id);
    b.output?.dispose();
    b.end?.dispose();
  }

  /**
   * The screen is erased from buffer line `from` down (ED, e.g. `clear` or Ctrl+L):
   * xterm blanks those lines in place and keeps their markers, so the finished
   * blocks drawn there would linger over the new output. A running command that
   * clears the screen itself (watch, vite, tsc -w) keeps its block; only
   * `clear` / `reset` go with what they erased.
   */
  erased(from: number) {
    const gone = this.list().filter((b) =>
      b.end === null
        ? b.prompt.line >= from && CLEARS.test(b.command)
        : b.prompt.line >= from || this.endLine(b) > from,
    );
    if (!gone.length) return;
    for (const b of gone) this.drop(b);
    this.changed();
  }

  /** Blocks still in the buffer (markers of trimmed or cleared lines are disposed). */
  list(): Block[] {
    const gone = this.items.filter((b) => b.prompt.isDisposed);
    if (gone.length) for (const b of gone) this.drop(b);
    return this.items;
  }

  get(id: number) {
    return this.list().find((b) => b.id === id);
  }

  /** First line after the block (exclusive end). */
  endLine(b: Block): number {
    if (b.end && !b.end.isDisposed) return b.end.line + (b.endX > 0 ? 1 : 0);
    const buf = this.term.buffer.normal;
    return buf.baseY + buf.cursorY + 1;
  }

  /** The block containing buffer line `line`. */
  at(line: number): Block | undefined {
    return this.list().find((b) => b.prompt.line <= line && line < this.endLine(b));
  }

  /** The finished blocks, oldest first. */
  finished(): Block[] {
    return this.list().filter((b) => b.end !== null);
  }

  text(b: Block, part: BlockPart): string {
    if (part === "command") return b.command;
    return this.lines(b, part)
      .map((l) => l.text)
      .join("\n");
  }

  /** Logical lines of the output (or of the whole block) with their buffer line. */
  lines(b: Block, part: "output" | "all"): BufferLine[] {
    const from =
      part === "output" && b.output && !b.output.isDisposed ? b.output.line : b.prompt.line;
    return readLines(this.term, from, this.endLine(b));
  }

  selectedBlocks(): Block[] {
    return this.list().filter((b) => this.selected.has(b.id));
  }

  /** Selected blocks, or the last finished one when nothing is selected. */
  targets(): Block[] {
    const sel = this.selectedBlocks();
    if (sel.length) return sel;
    const last = this.finished().at(-1);
    return last ? [last] : [];
  }

  select(id: number, mode: "replace" | "toggle" | "extend" = "replace") {
    const all = this.finished();
    if (mode === "extend" && this.anchor !== null) {
      const a = all.findIndex((b) => b.id === this.anchor);
      const z = all.findIndex((b) => b.id === id);
      if (a >= 0 && z >= 0) {
        this.selected.clear();
        for (const b of all.slice(Math.min(a, z), Math.max(a, z) + 1)) this.selected.add(b.id);
        this.changed();
        return;
      }
    }
    if (mode === "toggle") {
      if (this.selected.has(id)) this.selected.delete(id);
      else this.selected.add(id);
    } else {
      this.selected.clear();
      this.selected.add(id);
    }
    this.anchor = id;
    this.changed();
  }

  clearSelection() {
    if (!this.selected.size) return;
    this.selected.clear();
    this.anchor = null;
    this.changed();
  }

  /**
   * Moves the selection to the previous (-1) or next (1) block, or extends it.
   * Returns the newly focused block, or null when moving past the last one.
   */
  step(dir: -1 | 1, extend = false): Block | null {
    const all = this.finished();
    if (!all.length) return null;
    // The moving end of the selection; with nothing selected start below the last block.
    const sel = all.filter((b) => this.selected.has(b.id));
    let i: number;
    if (!sel.length) i = all.length;
    else if (extend) {
      const a = all.findIndex((b) => b.id === this.anchor);
      const first = all.indexOf(sel[0]);
      const last = all.indexOf(sel[sel.length - 1]);
      i = first === a ? last : first;
    } else i = all.indexOf(dir < 0 ? sel[0] : sel[sel.length - 1]);
    const next = i + dir;
    if (next < 0) return all[0];
    if (next >= all.length) {
      if (!extend) this.clearSelection();
      return null;
    }
    const b = all[next];
    if (extend && this.anchor !== null) this.select(b.id, "extend");
    else this.select(b.id);
    return b;
  }

  toggleBookmark(id: number) {
    const b = this.get(id);
    if (!b) return;
    b.bookmarked = !b.bookmarked;
    this.changed();
  }

  /** The bookmarked block before (-1) or after (1) buffer line `line`. */
  bookmark(dir: -1 | 1, line: number): Block | undefined {
    const marks = this.list().filter((b) => b.bookmarked);
    return dir < 0
      ? marks.filter((b) => b.prompt.line < line).at(-1)
      : marks.find((b) => b.prompt.line > line);
  }
}

export interface BufferLine {
  /** Buffer line where this (possibly wrapped) line starts. */
  y: number;
  text: string;
}

/**
 * Lines [from, to) of the normal buffer: wrapped rows are joined, trailing
 * spaces and trailing empty lines removed.
 */
export function readLines(term: Terminal, from: number, to: number): BufferLine[] {
  const buf = term.buffer.normal;
  const out: BufferLine[] = [];
  for (let y = Math.max(0, from); y < Math.min(to, buf.length); y++) {
    const line = buf.getLine(y);
    if (!line) break;
    const text = line.translateToString(true);
    if (line.isWrapped && out.length) out[out.length - 1].text += text;
    else out.push({ y, text });
  }
  for (const l of out) l.text = l.text.trimEnd();
  while (out.length && out[out.length - 1].text === "") out.pop();
  return out;
}

/** "0.4s", "12s", "3m 05s", "1h 02m". */
export function formatDuration(s: number): string {
  if (s < 10) return `${s.toFixed(1)}s`;
  if (s < 60) return `${Math.round(s)}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m ${String(Math.round(s % 60)).padStart(2, "0")}s`;
  return `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, "0")}m`;
}
