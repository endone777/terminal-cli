// Colors the command line being typed (via xterm decorations on its cells) and
// underlines command names the shell does not know.
import type { IDecoration, IMarker, ITheme, Terminal } from "@xterm/xterm";

import { ipc } from "@/lib/ipc";

import { tokenize, type TokenKind } from "./highlight";
import type { InputCell, ShellTracker } from "./tracker";

/** How many executed command lines keep their colors. */
const KEEP_FROZEN = 30;

type Palette = Partial<Record<TokenKind | "unknown", string>>;

/** Token colors from the terminal palette (decorations need #RRGGBB). */
export function palette(theme: ITheme): Palette {
  const hex = (c?: string) => {
    if (!c || !c.startsWith("#")) return undefined;
    if (c.length === 4) return "#" + [...c.slice(1)].map((x) => x + x).join("");
    return c.slice(0, 7);
  };
  return {
    command: hex(theme.green),
    subcommand: hex(theme.blue),
    option: hex(theme.cyan),
    string: hex(theme.yellow),
    variable: hex(theme.magenta),
    assignment: hex(theme.magenta),
    operator: hex(theme.brightBlack),
    redirect: hex(theme.brightBlack),
    comment: hex(theme.brightBlack),
    unknown: hex(theme.red),
  };
}

/** Which command names exist: the shell's own names plus the programs on its PATH. */
export class CommandIndex {
  private programs: Set<string> | null = null;
  private learned = new Set<string>();
  private path: string | null = null;
  version = 0;

  constructor(
    private tracker: ShellTracker,
    private sessionId: () => string | null,
    private isSsh: () => boolean,
  ) {}

  /** The shell reported PATH: list its programs (in the background). */
  setPath(path: string) {
    if (path === this.path) return;
    this.path = path;
    const session = this.isSsh() ? this.sessionId() : null;
    if (this.isSsh() && !session) return;
    void ipc
      .listExecutables(session, path)
      .then((names) => {
        if (this.path !== path) return;
        this.programs = new Set(names);
        this.version++;
      })
      .catch(() => {});
  }

  changed() {
    this.version++;
  }

  /** A command that ran without "command not found" exists, whatever the lists say. */
  learn(name: string) {
    if (name && !this.learned.has(name)) {
      this.learned.add(name);
      this.version++;
    }
  }

  /** Every known command name (for corrections). */
  *names(): Iterable<string> {
    yield* this.tracker.shellNames ?? [];
    yield* this.programs ?? [];
    yield* this.learned;
  }

  /** True only when both lists are known and the name is in neither. */
  unknown(name: string): boolean {
    const names = this.tracker.shellNames;
    if (!names || !this.programs) return false;
    // Paths, quoted or computed names are not judged.
    if (/[/'"$`\\~*?[]/.test(name) || name.startsWith(".")) return false;
    return !names.has(name) && !this.programs.has(name) && !this.learned.has(name);
  }
}

interface Painted {
  markers: IMarker[];
  decorations: IDecoration[];
  /** Decorations of unknown command names, dropped once the line runs. */
  unknown: IDecoration[];
}

export class InputHighlighter {
  private current: Painted | null = null;
  private frozen: Painted[] = [];
  private lastKey = "";
  private frame = 0;

  constructor(
    private term: Terminal,
    private tracker: ShellTracker,
    private index: CommandIndex,
    private options: () => { highlight: boolean; unknown: boolean; theme: ITheme },
  ) {}

  schedule() {
    if (this.frame) return;
    this.frame = requestAnimationFrame(() => {
      this.frame = 0;
      this.update();
    });
  }

  /** The typed line was executed: keep its colors, drop "unknown" marks. */
  freeze() {
    // No repaint: the shell is already running the line, so it is no longer "input".
    cancelAnimationFrame(this.frame);
    this.frame = 0;
    const p = this.current;
    this.current = null;
    this.lastKey = "";
    if (!p) return;
    for (const d of p.unknown) d.dispose();
    p.unknown = [];
    this.frozen.push(p);
    while (this.frozen.length > KEEP_FROZEN) release(this.frozen.shift()!);
  }

  private clear() {
    const p = this.current;
    this.current = null;
    this.lastKey = "";
    if (!p) return;
    const lines = p.markers.map((m) => m.line);
    release(p);
    this.repaint(lines);
  }

  /** xterm only redraws rows whose text changed: redraw rows whose colors did. */
  private repaint(lines: number[]) {
    const valid = lines.filter((l) => l >= 0);
    if (!valid.length) return;
    const top = this.term.buffer.active.viewportY;
    const from = Math.max(0, Math.min(...valid) - top);
    const to = Math.min(this.term.rows - 1, Math.max(...valid) - top);
    if (from <= to) this.term.refresh(from, to);
  }

  private update() {
    const opts = this.options();
    if (!opts.highlight || this.term.buffer.active.type === "alternate") return this.clear();
    const input = this.tracker.inputCells();
    if (!input || !input.text.trim()) return this.clear();
    const first = input.cells[0];
    const key = `${first.y}:${first.x}:${this.index.version}:${input.text}`;
    if (key === this.lastKey) return;
    this.clear();
    this.lastKey = key;

    const colors = palette(opts.theme);
    const painted: Painted = { markers: [], decorations: [], unknown: [] };
    const cursorLine = this.term.buffer.active.baseY + this.term.buffer.active.cursorY;
    // Offset in the text → index of its cell.
    const cellAt = new Map<number, number>();
    input.cells.forEach((c, i) => cellAt.set(c.offset, i));

    for (const tok of tokenize(input.text)) {
      let kind: TokenKind | "unknown" = tok.kind;
      if (
        kind === "command" &&
        opts.unknown &&
        this.index.unknown(input.text.slice(tok.start, tok.end))
      )
        kind = "unknown";
      const color = colors[kind];
      if (!color) continue;
      const from = cellAt.get(tok.start);
      if (from === undefined) continue;
      let to = from;
      while (to + 1 < input.cells.length && input.cells[to + 1].offset < tok.end) to++;
      for (const run of rows(input.cells.slice(from, to + 1))) {
        const marker = this.term.registerMarker(run.y - cursorLine);
        if (!marker) continue;
        painted.markers.push(marker);
        const deco = this.term.registerDecoration({
          marker,
          x: run.x,
          width: run.width,
          foregroundColor: color,
          layer: "top",
        });
        if (deco) painted.decorations.push(deco);
        if (deco && kind === "unknown") {
          deco.onRender((el) => el.classList.add("input-unknown"));
          painted.unknown.push(deco);
        }
      }
    }
    this.current = painted;
    this.repaint(painted.markers.map((m) => m.line));
  }

  dispose() {
    cancelAnimationFrame(this.frame);
    this.clear();
    this.frozen.forEach(release);
    this.frozen = [];
  }
}

/**
 * Decorations first: xterm finds a decoration to remove by its marker's line,
 * which a disposed marker no longer has (it would stay behind and break lookups).
 */
function release(p: Painted) {
  p.decorations.forEach((d) => d.dispose());
  p.markers.forEach((m) => m.dispose());
}

/** Splits consecutive cells into one run per terminal row. */
function rows(cells: InputCell[]): { y: number; x: number; width: number }[] {
  const out: { y: number; x: number; width: number }[] = [];
  for (const c of cells) {
    const last = out[out.length - 1];
    if (last && last.y === c.y && last.x + last.width === c.x) last.width += c.width;
    else out.push({ y: c.y, x: c.x, width: c.width });
  }
  return out;
}
