// Per-terminal suggestion logic: computes suggestions after the shell echoes
// input, owns the keys while the list is active, and applies the chosen one.
import type { ITheme, Terminal } from "@xterm/xterm";

import { currentLocale } from "@/i18n";
import type { Config } from "@/lib/config";
import { ipc } from "@/lib/ipc";
import { isMac } from "@/lib/platform";
import { useSnippets } from "@/stores/snippets";
import { useSuggest } from "@/stores/suggest";

import {
  analyze,
  keystrokesFor,
  pathKind,
  suggest,
  type PathEntry,
  type Suggestion,
} from "./engine";
import { placeholders } from "./recipes";
import { hasSecret } from "@/lib/secrets";
import { correct, type Correction } from "./corrections";
import { CommandIndex, InputHighlighter } from "./inputHighlight";
import { ShellTracker, type TrackerEvents } from "./tracker";

export interface ControllerHost {
  paneId: string;
  term: Terminal;
  sessionId(): string | null;
  isSsh(): boolean;
  /** History scope: "local" or an identifier of the server. */
  scope(): string;
  send(data: string): void;
  /** Asks for {{placeholder}} values; null if cancelled. */
  fillPlaceholders(command: string, run?: boolean): Promise<string | null>;
  enabled(): boolean;
  options(): Config["suggest"];
  onCwd(cwd: string | null): void;
  theme(): ITheme;
  /** Leave commands that contain secrets out of the history. */
  keepSecretsOut(): boolean;
  /** Shell integration saw a command start / finish (OSC 133 C / D). */
  events: Pick<TrackerEvents, "onStart" | "onFinished">;
}

const TYPING_WINDOW = 2000;
const PATH_TTL = 4000;

export class SuggestController {
  readonly tracker: ShellTracker;
  readonly commands: CommandIndex;
  private highlighter: InputHighlighter;
  private lastTyped = 0;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private seq = 0;
  private lastLine: string | null = null;
  private pathCache = new Map<string, { at: number; entries: PathEntry[] }>();
  /** A fix for the command that just failed, shown at the next empty prompt. */
  private correction: Correction | null = null;

  constructor(private host: ControllerHost) {
    this.tracker = new ShellTracker(host.term, {
      onStart: (cmd) => {
        this.highlighter.freeze();
        host.events.onStart?.(cmd);
      },
      onFinished: (cmd, code, end, endX) => {
        // 127 is "command not found"; anything else proves the name exists.
        if (code !== 127) this.commands.learn(cmd.command.split(/\s+/)[0] ?? "");
        host.events.onFinished?.(cmd, code, end, endX);
      },
      onCwd: (cwd) => host.onCwd(cwd),
      onCommands: () => this.commands.changed(),
      onPath: (path) => this.commands.setPath(path),
    });
    this.commands = new CommandIndex(
      this.tracker,
      () => host.sessionId(),
      () => host.isSsh(),
    );
    this.highlighter = new InputHighlighter(host.term, this.tracker, this.commands, () => ({
      highlight: host.options().highlight,
      unknown: host.options().unknownCommands,
      theme: host.theme(),
    }));
    host.term.onWriteParsed(() => {
      this.schedule();
      this.highlighter.schedule();
    });
  }

  private get state() {
    return useSuggest.getState().panes[this.host.paneId];
  }

  dispose() {
    this.clear();
    this.highlighter.dispose();
  }

  clear() {
    this.lastLine = null;
    if (this.state) useSuggest.getState().set(this.host.paneId, null);
  }

  /** Called with every chunk the user sends to the shell. */
  noteInput(data: string) {
    this.lastTyped = performance.now();
    this.correction = null;
    if (data === "\r") {
      this.recordHistory();
      this.clear();
    } else if (data === "\x03" || data === "\x04" || data === "\x1b") {
      this.clear();
    }
  }

  private recordHistory() {
    // The whole line, also after the cursor (Enter works anywhere in it).
    const cmd = this.tracker.inputCells()?.text ?? "";
    // A leading space keeps a command out of history, as in bash/zsh.
    if (!cmd.trim() || cmd.startsWith(" ") || cmd.trimStart().startsWith("#")) return;
    // Commands carrying a token or password stay out of the history file.
    if (this.host.keepSecretsOut() && hasSecret(cmd)) return;
    void ipc.historyRecord(this.host.scope(), cmd.trim(), this.tracker.cwd ?? "").catch(() => {});
  }

  private schedule() {
    if (!this.host.enabled()) return;
    if (performance.now() - this.lastTyped > TYPING_WINDOW) return;
    clearTimeout(this.timer);
    this.timer = setTimeout(() => void this.compute(), 35);
  }

  /** Opens the list explicitly (Ctrl+Space), even before typing. */
  async open() {
    this.lastTyped = performance.now();
    this.lastLine = null;
    await this.compute(true);
  }

  private async cwd(): Promise<string> {
    if (this.tracker.cwd) return this.tracker.cwd;
    const id = this.host.sessionId();
    if (id && !this.host.isSsh()) return (await ipc.sessionCwd(id).catch(() => null)) ?? "";
    return "";
  }

  private async paths(prefix: string): Promise<PathEntry[]> {
    const dir = prefix.slice(0, prefix.lastIndexOf("/") + 1);
    const cwd = await this.cwd();
    const key = `${cwd}\0${dir}`;
    const hit = this.pathCache.get(key);
    if (hit && performance.now() - hit.at < PATH_TTL) return hit.entries;
    const sessionId = this.host.isSsh() ? this.host.sessionId() : null;
    // Ask for the whole directory once; the engine filters by the typed name.
    const entries = await ipc.completePath(sessionId, cwd, dir).catch(() => []);
    this.pathCache.set(key, { at: performance.now(), entries });
    return entries;
  }

  /** A command failed: offer a fix at the next prompt (see corrections.ts). */
  offerCorrection(command: string, code: number, output: string) {
    if (!this.host.enabled() || !this.host.options().corrections) return;
    this.correction = correct({ command, code, output, names: this.commands.names() });
    // Let the next prompt's output run compute() even after a long command.
    if (this.correction) this.lastTyped = performance.now();
  }

  private async compute(activate = false) {
    const input = this.tracker.input();
    const buf = this.host.term.buffer.active;
    if (this.correction && input && input.atEnd && !input.text.trim()) {
      useSuggest.getState().set(this.host.paneId, {
        items: [],
        ghost: this.correction.command,
        correction: this.correction.reason,
        selected: 0,
        active: false,
        x: buf.cursorX,
        y: buf.cursorY,
      });
      return;
    }
    if (
      !input ||
      !input.atEnd ||
      buf.viewportY !== buf.baseY ||
      (!input.text.trim() && !activate)
    ) {
      this.clear();
      return;
    }
    if (input.text === this.lastLine && !activate) return;
    this.lastLine = input.text;
    const seq = ++this.seq;
    const text = input.text;

    const isHint = text.trimStart().startsWith("#");
    const opt = this.host.options();
    const [history, paths] = await Promise.all([
      isHint || !opt.history
        ? []
        : ipc.historySearch(this.host.scope(), text, this.tracker.cwd ?? "", 20).catch(() => []),
      !isHint && opt.paths && pathKind(analyze(text, this.tracker.aliases)) !== "none"
        ? this.paths(analyze(text).current.text)
        : null,
    ]);
    if (seq !== this.seq) return;

    const result = suggest(
      text,
      {
        locale: currentLocale(),
        history,
        snippets: opt.snippets ? useSnippets.getState().snippets : [],
        paths,
        specs: opt.specs,
        aliases: this.tracker.aliases,
      },
      isHint ? Math.max(12, opt.maxItems) : opt.maxItems,
    );
    const items = result.items;
    const ghost = opt.ghostText ? result.ghost : null;
    if (!items.length && !ghost) {
      if (this.state) useSuggest.getState().set(this.host.paneId, null);
      return;
    }
    const prev = this.state;
    useSuggest.getState().set(this.host.paneId, {
      items,
      ghost,
      typed: text,
      selected: 0,
      // "#" searches always show the list; otherwise it stays passive until Tab.
      active: items.length > 0 && (activate || isHint || (prev?.active ?? false)),
      x: buf.cursorX,
      y: buf.cursorY,
    });
  }

  /** Returns true when the key was used by the suggestion UI. */
  handleKey(e: KeyboardEvent): boolean {
    const st = this.state;
    const plain = !e.ctrlKey && !e.altKey && !e.metaKey;
    const acceptKey = this.host.enabled() ? this.host.options().acceptKey : "none";
    if (acceptKey === "capslock") {
      if (e.key === "CapsLock") {
        // Each press is a keydown, except on macOS where switching it off is a keyup.
        if (e.type === "keydown" || isMac) this.pressAcceptKey();
        return true;
      }
      // The lock state still flips with every press: undo it for letters, so
      // Caps Lock only ever picks suggestions here.
      if (
        e.type === "keydown" &&
        plain &&
        !e.isComposing &&
        // Already right (some layouts ignore Caps Lock).
        e.key !== (e.shiftKey ? e.key.toUpperCase() : e.key.toLowerCase()) &&
        e.getModifierState("CapsLock") &&
        [...e.key].length === 1 &&
        e.key.toLowerCase() !== e.key.toUpperCase()
      ) {
        // Shift decides (macOS keeps capitals with Caps Lock + Shift, others invert).
        this.host.send(e.shiftKey ? e.key.toUpperCase() : e.key.toLowerCase());
        return true;
      }
    }
    if (e.type !== "keydown") return false;
    if (
      e.ctrlKey &&
      !e.altKey &&
      e.code === "Space" &&
      this.host.enabled() &&
      this.host.term.buffer.active.type === "normal"
    ) {
      void this.open();
      return true;
    }
    if (!st) return false;
    if (st.correction && e.key === "Escape") {
      this.correction = null;
      this.clear();
      return true;
    }

    if (st.active && st.items.length) {
      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        const n = st.items.length;
        const selected = (st.selected + (e.key === "ArrowDown" ? 1 : -1) + n) % n;
        useSuggest.getState().patch(this.host.paneId, { selected });
        return true;
      }
      if ((e.key === "Enter" || (e.key === "Tab" && acceptKey === "tab")) && plain) {
        void this.accept(st.items[st.selected]);
        return true;
      }
      if (e.key === "Escape") {
        this.clear();
        return true;
      }
    }
    if (e.key === "Tab" && plain && !e.shiftKey && acceptKey === "tab" && this.pressAcceptKey()) {
      return true;
    }
    if ((e.key === "ArrowRight" || e.key === "End") && plain && st.ghost) {
      const input = this.tracker.input();
      if (input?.atEnd) {
        this.host.send(st.ghost);
        this.correction = null;
        this.clear();
        return true;
      }
    }
    return false;
  }

  /**
   * The accept key: picks the selected item of an open list, opens a passive
   * one, takes a lone suggestion or the gray completion. False when there was
   * nothing to pick.
   */
  private pressAcceptKey(): boolean {
    const st = this.state;
    if (!st) return false;
    if (st.items.length === 1 || (st.active && st.items.length)) {
      void this.accept(st.items[st.active ? st.selected : 0]);
    } else if (st.items.length) {
      useSuggest.getState().patch(this.host.paneId, { active: true });
    } else if (st.ghost && this.tracker.input()?.atEnd) {
      this.host.send(st.ghost);
      this.correction = null;
      this.clear();
    } else {
      return false;
    }
    return true;
  }

  async accept(s: Suggestion | undefined) {
    if (!s) return;
    const input = this.tracker.input();
    if (!input) return;
    let line = s.line;
    this.clear();
    if (s.needsInput || placeholders(line).length) {
      const filled = await this.host.fillPlaceholders(line);
      this.host.term.focus();
      if (filled === null) return;
      line = filled;
    }
    if (s.snippetId) void ipc.snippetsMarkUsed(s.snippetId).catch(() => {});
    this.replaceInput(input.text, line);
  }

  /** Rewrites the typed line into `target` (multi-line text goes as a bracketed paste). */
  replaceInput(current: string, target: string) {
    if (target.includes("\n")) {
      const erase = "\x7f".repeat([...current].length);
      const paste = this.host.term.modes.bracketedPasteMode
        ? `\x1b[200~${target}\x1b[201~`
        : target;
      this.host.send(erase + paste);
    } else {
      this.host.send(keystrokesFor(current, target));
    }
    this.lastTyped = performance.now();
  }

  /** Inserts a command at the prompt (replacing what is typed), optionally running it. */
  async insert(command: string, run: boolean) {
    const filled = placeholders(command).length
      ? await this.host.fillPlaceholders(command, run)
      : command;
    this.host.term.focus();
    if (filled === null) return;
    // The whole line goes, also what is after the cursor: move to its end first.
    const cells = this.tracker.inputCells();
    let current = this.tracker.input()?.text ?? "";
    if (cells && cells.cursor < cells.cells.length) {
      const app = this.host.term.modes.applicationCursorKeysMode;
      this.host.send(app ? "\x1bOF" : "\x1b[F");
      current = cells.text;
    }
    this.replaceInput(current, filled);
    if (run) {
      this.lastTyped = performance.now();
      // Let the shell echo the text before recording and executing it.
      setTimeout(() => {
        this.recordHistory();
        this.host.send("\r");
      }, 60);
    }
  }
}
