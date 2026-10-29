// Hides secrets printed to a terminal (tokens, keys, passwords) behind a
// "••••" chip; a click shows the value. The buffer keeps the real text, so
// selecting and copying still work.
import type { IDecoration, IMarker, Terminal } from "@xterm/xterm";

import { t } from "@/i18n";
import { findSecrets } from "@/lib/secrets";

interface Mask {
  marker: IMarker;
  decoration: IDecoration;
}

/** Old lines are never rescanned; this is how far back a fresh scan goes. */
const BACKLOG = 400;

export class SecretMasker {
  /**
   * First buffer line that may still change (the cursor's logical line). A
   * marker, not a line number: numbers shift once the scrollback is full and
   * after a clear or reset, which stopped all masking for good.
   */
  private next: IMarker | null = null;
  private masks = new Map<string, Mask[]>();
  private revealed = new Set<string>();
  private frame = 0;

  constructor(
    private term: Terminal,
    private enabled: () => boolean,
    private background: () => string,
  ) {}

  schedule() {
    if (this.frame) return;
    this.frame = requestAnimationFrame(() => {
      this.frame = 0;
      this.scan();
    });
  }

  private scan() {
    if (!this.enabled() || this.term.buffer.active.type === "alternate") return;
    const buf = this.term.buffer.normal;
    const cursor = buf.baseY + buf.cursorY;
    const from = this.next && !this.next.isDisposed ? this.next.line : -1;
    if (from < 0 || from > cursor) this.prune();
    let y = from >= 0 && from <= cursor ? Math.max(from, cursor - BACKLOG) : cursor - BACKLOG;
    y = Math.max(y, 0);
    while (y > 0 && buf.getLine(y)?.isWrapped) y--;
    const cols = this.term.cols;
    while (y <= cursor) {
      // One logical line: a row and the rows wrapped from it.
      let text = buf.getLine(y)?.translateToString(true) ?? "";
      let rows = 1;
      while (buf.getLine(y + rows)?.isWrapped) {
        text = text.padEnd(rows * cols) + (buf.getLine(y + rows)?.translateToString(true) ?? "");
        rows++;
      }
      // The cursor's line is still being written (or typed at the prompt): later.
      if (y + rows > cursor) {
        this.setNext(y, cursor);
        break;
      }
      for (const m of findSecrets(text)) {
        const key = `${y}:${m.start}:${text.slice(m.start, m.end)}`;
        if (this.masks.has(key) || this.revealed.has(key)) continue;
        this.mask(key, y, m.start, m.end, cursor);
      }
      y += rows;
    }
  }

  private setNext(line: number, cursor: number) {
    if (this.next && !this.next.isDisposed && this.next.line === line) return;
    this.next?.dispose();
    this.next = this.term.registerMarker(line - cursor) ?? null;
  }

  /** Forgets covers whose lines were trimmed or cleared away. */
  private prune() {
    for (const [key, parts] of this.masks)
      if (parts.every((p) => p.marker.isDisposed)) {
        for (const p of parts) p.decoration.dispose();
        this.masks.delete(key);
      }
  }

  private mask(key: string, line: number, start: number, end: number, cursor: number) {
    const cols = this.term.cols;
    const bg = hex(this.background());
    const parts: Mask[] = [];
    // A secret wrapped over rows gets one cover per row.
    for (let i = start; i < end;) {
      const row = Math.floor(i / cols);
      const x = i % cols;
      const width = Math.min(end - i, cols - x);
      const marker = this.term.registerMarker(line + row - cursor);
      if (!marker) break;
      const decoration = this.term.registerDecoration({
        marker,
        x,
        width,
        foregroundColor: bg,
        backgroundColor: bg,
        layer: "top",
      });
      if (!decoration) {
        marker.dispose();
        break;
      }
      const first = parts.length === 0;
      decoration.onRender((el) => {
        if (el.dataset.secret) return;
        el.dataset.secret = "1";
        el.classList.add("secret-mask");
        el.title = t("secrets.reveal");
        el.textContent = first ? "•••• " + t("secrets.show") : "••••";
        el.addEventListener("mousedown", (e) => {
          e.preventDefault();
          e.stopPropagation();
          this.reveal(key);
        });
      });
      parts.push({ marker, decoration });
      i += width;
    }
    if (parts.length) this.masks.set(key, parts);
  }

  private reveal(key: string) {
    this.revealed.add(key);
    for (const p of this.masks.get(key) ?? []) {
      // The decoration first: xterm finds it by its marker's line.
      p.decoration.dispose();
      p.marker.dispose();
    }
    this.masks.delete(key);
  }

  /** Shows everything (the setting was turned off). */
  clear() {
    for (const key of [...this.masks.keys()]) this.reveal(key);
    this.revealed.clear();
  }

  dispose() {
    cancelAnimationFrame(this.frame);
    this.next?.dispose();
    this.clear();
  }
}

/** Decorations take #RRGGBB only. */
function hex(c: string): string {
  if (/^#[0-9a-f]{3}$/i.test(c)) return "#" + [...c.slice(1)].map((x) => x + x).join("");
  if (/^#[0-9a-f]{6}/i.test(c)) return c.slice(0, 7);
  return "#000000";
}
