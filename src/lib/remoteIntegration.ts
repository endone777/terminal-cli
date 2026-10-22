// Shell integration for SSH sessions: once the server's first prompt is on
// screen, types a bootstrap line that loads the same hooks local shells get
// (blocks, cwd, exit codes). Everything the shell prints until the "ready"
// marker is hidden, and the old prompt line is replaced by the new prompt.
import type { Terminal } from "@xterm/xterm";

import { ipc } from "@/lib/ipc";
import type { ShellTracker } from "@/suggest/tracker";

/** OSC 6973 "ready", printed by the bootstrap line (see integration.rs). */
const MARKER = new TextEncoder().encode("\x1b]6973;ready\x07");
/** Output must be quiet this long before the prompt counts as settled. */
const QUIET_MS = 350;
/** A cursor line that does not look like a prompt still gets this long. */
const FALLBACK_QUIET_MS = 1500;
const PROMPT_WAIT_MS = 15000;
/** Give up hiding (and show what was held back) after this long. */
const HIDE_TIMEOUT_MS = 5000;

export interface RemoteIntegrationHost {
  term: Terminal;
  tracker: ShellTracker;
  /** Sends raw input to the shell. */
  send(data: string): void;
}

type State = "waiting" | "hiding" | "done";

export class RemoteIntegration {
  private state: State = "waiting";
  private line: string | null = null;
  private lastData = performance.now();
  private started = performance.now();
  private held: Uint8Array[] = [];
  private heldLength = 0;
  private queuedInput = "";
  private poll: ReturnType<typeof setInterval> | undefined;
  private hideTimer: ReturnType<typeof setTimeout> | undefined;

  constructor(private host: RemoteIntegrationHost) {}

  /** Done: loaded, skipped or given up (startup commands wait for this). */
  get finished(): boolean {
    return this.state === "done";
  }

  start(sessionId: string) {
    void ipc
      .sshIntegrationBootstrap(sessionId)
      .then((line) => {
        if (this.state !== "waiting") return;
        if (!line) return this.finish();
        this.line = line;
        this.poll = setInterval(() => this.check(), 100);
      })
      .catch(() => this.finish());
  }

  /** Output from the shell; true if it is held back. */
  filter(bytes: Uint8Array): boolean {
    if (this.state === "waiting") {
      this.lastData = performance.now();
      return false;
    }
    if (this.state !== "hiding") return false;
    this.held.push(bytes);
    this.heldLength += bytes.length;
    const all = concat(this.held, this.heldLength);
    const at = indexOf(all, MARKER);
    if (at < 0) return true;
    // Wipe the old prompt line; the hooked shell draws a fresh prompt there.
    this.host.term.write("\r\x1b[2K");
    this.host.term.write(all.subarray(at + MARKER.length));
    this.held = [];
    this.finish();
    return true;
  }

  /** Input typed by the user; true if it is held until the bootstrap is done. */
  holdInput(data: string): boolean {
    if (this.state === "waiting") {
      // The user got to the prompt first: never type over their input.
      this.finish();
      return false;
    }
    if (this.state !== "hiding") return false;
    this.queuedInput += data;
    return true;
  }

  private check() {
    if (this.state !== "waiting" || !this.line) return;
    const now = performance.now();
    if (this.host.tracker.integrated || now - this.started > PROMPT_WAIT_MS) return this.finish();
    if (this.host.term.buffer.active.type === "alternate") return;
    const quiet = now - this.lastData;
    const input = this.host.tracker.input();
    const atPrompt = input !== null && input.text.trim() === "";
    const fallback = input === null && this.host.term.buffer.active.cursorX > 0;
    if ((atPrompt && quiet >= QUIET_MS) || (fallback && quiet >= FALLBACK_QUIET_MS)) {
      this.inject(this.line);
    }
  }

  private inject(line: string) {
    clearInterval(this.poll);
    this.state = "hiding";
    this.host.send(line);
    this.hideTimer = setTimeout(() => {
      // No marker: show everything as it came, the shell is usable as is.
      if (this.state !== "hiding") return;
      this.host.term.write(concat(this.held, this.heldLength));
      this.held = [];
      this.finish();
    }, HIDE_TIMEOUT_MS);
  }

  private finish() {
    clearInterval(this.poll);
    clearTimeout(this.hideTimer);
    const wasHiding = this.state === "hiding";
    this.state = "done";
    if (wasHiding && this.queuedInput) this.host.send(this.queuedInput);
    this.queuedInput = "";
  }

  dispose() {
    clearInterval(this.poll);
    clearTimeout(this.hideTimer);
    this.state = "done";
    this.held = [];
  }
}

function concat(parts: Uint8Array[], length: number): Uint8Array {
  if (parts.length === 1) return parts[0];
  const out = new Uint8Array(length);
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
}

export function indexOf(hay: Uint8Array, needle: Uint8Array): number {
  outer: for (let i = 0; i + needle.length <= hay.length; i++) {
    for (let j = 0; j < needle.length; j++) if (hay[i + j] !== needle[j]) continue outer;
    return i;
  }
  return -1;
}
