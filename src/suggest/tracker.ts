// Follows the shell's state inside one terminal: prompt/command boundaries
// (OSC 133), the working directory (OSC 7) and the line being typed.
import type { IMarker, Terminal } from "@xterm/xterm";

export interface CommandRecord {
  /** First line of the prompt (OSC 133;A). */
  prompt: IMarker;
  /** First line of the output (OSC 133;C). */
  output: IMarker | null;
  /** performance.now() when the command started. */
  started: number;
  /** Date.now() when the command started. */
  startedAt: number;
  command: string;
  /** Typed with a leading space or as a comment: kept out of history. */
  hidden: boolean;
  cwd: string | null;
}

export interface TrackerEvents {
  onStart?(cmd: CommandRecord): void;
  onFinished?(cmd: CommandRecord, code: number, end: IMarker | null, endX: number): void;
  onCwd?(cwd: string | null): void;
  /** The shell reported its own command names (see `shellNames`). */
  onCommands?(): void;
  /** The shell reported its PATH. */
  onPath?(path: string): void;
}

/** One character cell of the typed input. */
export interface InputCell {
  y: number;
  x: number;
  /** 1, or 2 for wide characters. */
  width: number;
  /** Offset of the character in `InputCells.text`. */
  offset: number;
}

export interface InputCells {
  text: string;
  cells: InputCell[];
  /** Index in `cells` of the character under the cursor (cells.length at the end). */
  cursor: number;
}

type State = "unknown" | "prompt" | "input" | "running";

/** Earliest typical prompt terminator followed by a space ("$ ", "# ", "❯ "…). */
/** bash / readline incremental search, which replaces the prompt while it runs. */
const SEARCH_PROMPT = /^\((?:failed )?(?:reverse-|bck-|fwd-)?i-search\)/;
const PROMPT_END = /^.{0,160}?[$#%>❯»➜λ](\s)/u;

export class ShellTracker {
  /** Seen OSC 133 from this shell, so boundaries are exact. */
  integrated = false;
  state: State = "unknown";
  cwd: string | null = null;
  private promptEnd: { marker: IMarker; x: number } | null = null;
  private promptStart: IMarker | null = null;
  private running: CommandRecord | null = null;
  readonly prompts: IMarker[] = [];
  /** Aliases, functions, builtins and keywords the shell reported (OSC 6973). */
  shellNames: Set<string> | null = null;
  /** Alias name → what it expands to, as reported by the shell. */
  aliases = new Map<string, string>();
  /** Prompt context from the hooks: git, venv, conda, kube, aws (empty values dropped). */
  context: Record<string, string> = {};
  private contextListeners = new Set<() => void>();

  /**
   * A new shell in the same pane (restart, SSH reconnect): it has to report
   * OSC 133 again, or the remote hooks are never re-sent and input is lost.
   */
  resetSession() {
    this.integrated = false;
    this.state = "unknown";
    this.promptEnd = null;
    this.promptStart = null;
    this.running = null;
    this.shellNames = null;
  }

  onContext(fn: () => void): () => void {
    this.contextListeners.add(fn);
    return () => this.contextListeners.delete(fn);
  }

  constructor(
    private term: Terminal,
    private events: TrackerEvents = {},
  ) {
    term.parser.registerOscHandler(133, (data) => {
      this.integrated = true;
      this.osc133(data);
      return true;
    });
    // Orbit's own reports from the shell hooks: "commands;a b c" and "path;/bin:…".
    term.parser.registerOscHandler(6973, (data) => {
      const i = data.indexOf(";");
      const kind = i < 0 ? data : data.slice(0, i);
      const value = i < 0 ? "" : data.slice(i + 1);
      if (kind === "commands") {
        this.shellNames = new Set(value.split(" ").filter(Boolean));
        this.events.onCommands?.();
      } else if (kind === "path") {
        this.events.onPath?.(value);
      } else if (kind === "aliases") {
        this.aliases = parseAliases(value);
      } else if (kind === "context") {
        const next = Object.fromEntries([...parseAliases(value)].filter(([, v]) => v));
        if (JSON.stringify(next) !== JSON.stringify(this.context)) {
          this.context = next;
          this.contextListeners.forEach((fn) => fn());
        }
      }
      return true;
    });
    term.parser.registerOscHandler(7, (data) => {
      const cwd = parseFileUrl(data);
      if (cwd !== this.cwd) {
        this.cwd = cwd;
        this.events.onCwd?.(cwd);
      }
      return true;
    });
  }

  private osc133(data: string) {
    const [kind, arg] = data.split(";");
    const buf = this.term.buffer.active;
    switch (kind) {
      case "A": {
        const m = this.term.registerMarker(0);
        if (m) {
          this.promptStart = m;
          this.prompts.push(m);
          if (this.prompts.length > 500) this.prompts.shift()?.dispose();
        }
        this.state = "prompt";
        break;
      }
      case "B": {
        const m = this.term.registerMarker(0);
        if (m) this.promptEnd = { marker: m, x: buf.cursorX };
        this.state = "input";
        break;
      }
      case "C": {
        // bash prints PS0 for every line of a multi-line command: keep the first.
        if (this.state === "running" && this.running) break;
        // Read the typed command while the prompt state still describes it.
        const typed = this.input()?.text ?? "";
        const command = typed.trim();
        this.state = "running";
        if (this.promptStart) {
          this.running = {
            prompt: this.promptStart,
            output: this.term.registerMarker(0) ?? null,
            started: performance.now(),
            startedAt: Date.now(),
            command,
            hidden: typed.startsWith(" ") || command.startsWith("#"),
            cwd: this.cwd,
          };
          this.events.onStart?.(this.running);
        }
        break;
      }
      case "D":
        if (this.running) {
          const end = this.term.registerMarker(0) ?? null;
          this.events.onFinished?.(this.running, Number(arg ?? 0) || 0, end, buf.cursorX);
          this.running = null;
        }
        this.state = "prompt";
        break;
    }
  }

  /** Where the typed input starts, if the cursor is in a prompt line. */
  private inputStart(): { startY: number; startX: number } | null {
    const buf = this.term.buffer.active;
    if (buf.type === "alternate") return null;
    const cursorY = buf.baseY + buf.cursorY;
    if (this.integrated) {
      if (this.state !== "input" || !this.promptEnd || this.promptEnd.marker.isDisposed)
        return null;
      const startY = this.promptEnd.marker.line;
      if (cursorY < startY || cursorY - startY > 20) return null;
      // Readline's Ctrl+R search redraws the line over the prompt: no input to read.
      if (SEARCH_PROMPT.test(buf.getLine(startY)?.translateToString(true, 0, this.term.cols) ?? ""))
        return null;
      return { startY, startX: this.promptEnd.x };
    }
    // No integration: find the prompt on the (possibly wrapped) cursor line.
    let startY = cursorY;
    while (startY > 0 && buf.getLine(startY)?.isWrapped) startY--;
    const first = buf.getLine(startY)?.translateToString(true) ?? "";
    const m = PROMPT_END.exec(first);
    if (!m || SEARCH_PROMPT.test(first)) return null;
    return { startY, startX: m[0].length };
  }

  /** The whole typed input (also after the cursor) with the cell of each character. */
  inputCells(): InputCells | null {
    const start = this.inputStart();
    if (!start) return null;
    const buf = this.term.buffer.active;
    const cursorY = buf.baseY + buf.cursorY;
    let endY = cursorY;
    while (endY - start.startY < 40 && buf.getLine(endY + 1)?.isWrapped) endY++;
    let text = "";
    const cells: InputCell[] = [];
    let cursor = -1;
    for (let y = start.startY; y <= endY; y++) {
      const line = buf.getLine(y);
      if (!line) return null;
      for (let x = y === start.startY ? start.startX : 0; x < this.term.cols; x++) {
        if (y === cursorY && x === buf.cursorX) cursor = cells.length;
        const cell = line.getCell(x);
        if (!cell || cell.getWidth() === 0) continue;
        const chars = cell.getChars() || " ";
        cells.push({ y, x, width: cell.getWidth(), offset: text.length });
        text += chars;
      }
      // Rows of a multi-line command: drop the row's blank tail, keep a newline (no cell).
      if (y < endY && !buf.getLine(y + 1)?.isWrapped) {
        let keep = cells.length;
        while (
          keep > 0 &&
          cells[keep - 1].y === y &&
          text[cells[keep - 1].offset] === " " &&
          keep > cursor
        )
          keep--;
        if (keep < cells.length) text = text.slice(0, cells[keep].offset);
        if (cursor > keep) cursor = keep;
        cells.length = keep;
        text += "\n";
      }
    }
    // Trailing blanks are the empty rest of the row, not typed spaces.
    let keep = cells.length;
    while (keep > 0 && text[cells[keep - 1].offset] === " " && keep > cursor) keep--;
    if (keep < cells.length) text = text.slice(0, cells[keep].offset);
    cells.length = keep;
    return { text, cells, cursor: cursor < 0 || cursor > keep ? keep : cursor };
  }

  /** The text typed after the prompt, if the cursor is in a prompt line. */
  input(): { text: string; atEnd: boolean } | null {
    const start = this.inputStart();
    if (!start) return null;
    const buf = this.term.buffer.active;
    const cursorY = buf.baseY + buf.cursorY;
    const { startY, startX } = start;

    let text = "";
    for (let y = startY; y <= cursorY; y++) {
      const line = buf.getLine(y);
      if (!line) return null;
      const from = y === startY ? startX : 0;
      const to = y === cursorY ? buf.cursorX : this.term.cols;
      // A row that does not wrap into the next one ends a line of a multi-line command.
      const ends = y < cursorY && !buf.getLine(y + 1)?.isWrapped;
      text += ends
        ? line.translateToString(true, from, to) + "\n"
        : line.translateToString(false, from, to);
    }
    const rest = buf.getLine(cursorY)?.translateToString(true, buf.cursorX) ?? "";
    return { text, atEnd: rest.trim() === "" };
  }

  /** Line of the previous / next prompt relative to the viewport top. */
  promptLine(dir: -1 | 1): number | null {
    const top = this.term.buffer.active.viewportY;
    const lines = this.prompts.filter((m) => !m.isDisposed).map((m) => m.line);
    const target = dir < 0 ? lines.filter((l) => l < top).pop() : lines.find((l) => l > top);
    return target ?? null;
  }
}

/** "ll=ls -alF␟g=git␟" → { ll: "ls -alF", g: "git" } (␟ is U+241F). */
export function parseAliases(value: string): Map<string, string> {
  const map = new Map<string, string>();
  for (const item of value.split("\u241f")) {
    const eq = item.indexOf("=");
    if (eq > 0) map.set(item.slice(0, eq), item.slice(eq + 1));
  }
  return map;
}

/** "file://host/path%20x" → "/path x" (and "/C:/x" → "C:/x" on Windows). */
export function parseFileUrl(data: string): string | null {
  try {
    const url = new URL(data);
    if (url.protocol !== "file:") return null;
    let path = decodeURIComponent(url.pathname);
    if (/^\/[A-Za-z]:/.test(path)) path = path.slice(1);
    return path;
  } catch {
    return null;
  }
}
