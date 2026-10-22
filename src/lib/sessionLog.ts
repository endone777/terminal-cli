// Writes what a terminal prints to a text file: escape sequences removed,
// whole lines appended about once a second.
import { create } from "zustand";

import { ipc } from "@/lib/ipc";
import { maskSecrets } from "@/lib/secrets";

/** Panes being recorded, and where to. */
export const useSessionLogs = create<{ paths: Record<string, string> }>(() => ({ paths: {} }));

const setPath = (paneId: string, path: string | null) =>
  useSessionLogs.setState((s) => {
    const paths = { ...s.paths };
    if (path) paths[paneId] = path;
    else delete paths[paneId];
    return { paths };
  });

/** Terminal output as plain text. `\b` and `\r` are handled roughly (overwrites become removals). */
export function plainText(s: string): string {
  s = s
    // OSC … BEL / ST, DCS / APC / PM … ST
    .replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, "")
    .replace(/\x1b[P_^][^\x1b]*\x1b\\/g, "")
    // CSI
    .replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, "")
    // charset selection and other two-byte escapes
    .replace(/\x1b[()*+][0-9A-Za-z]/g, "")
    .replace(/\x1b[ -~]/g, "")
    .replace(/\r+\n/g, "\n");
  let out = "";
  for (const ch of s) {
    if (ch === "\b") out = out.slice(0, -1);
    else if (ch === "\r") out = out.slice(0, out.lastIndexOf("\n") + 1);
    else if (ch === "\n" || ch === "\t" || ch >= " ") out += ch;
  }
  return out;
}

export class SessionLog {
  private decoder = new TextDecoder();
  /** Raw text not yet cleaned (it may end in the middle of an escape sequence). */
  private raw = "";
  private timer: ReturnType<typeof setInterval>;
  private writing = Promise.resolve();

  constructor(
    private paneId: string,
    readonly path: string,
    header: string,
    private mask: () => boolean,
  ) {
    setPath(paneId, path);
    this.append(`${header}\n`);
    this.timer = setInterval(() => this.flush(false), 1000);
  }

  push(bytes: Uint8Array) {
    this.raw += this.decoder.decode(bytes, { stream: true });
  }

  /** Writes complete lines; with `all`, the rest too. */
  private flush(all: boolean) {
    const cut = all ? this.raw.length : this.raw.lastIndexOf("\n") + 1;
    if (cut <= 0) return;
    const chunk = this.raw.slice(0, cut);
    this.raw = this.raw.slice(cut);
    let text = plainText(chunk);
    if (this.mask()) text = text.split("\n").map(maskSecrets).join("\n");
    if (text) this.append(text);
  }

  private append(text: string) {
    this.writing = this.writing.then(() =>
      ipc.fileAppendText(this.path, text).catch((e) => console.error("session log", e)),
    );
  }

  async close() {
    clearInterval(this.timer);
    this.flush(true);
    setPath(this.paneId, null);
    await this.writing;
  }
}
