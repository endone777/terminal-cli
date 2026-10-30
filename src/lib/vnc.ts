// VNC views: a canvas showing a remote desktop, kept outside React (like
// terminals) so it survives re-parenting when the pane tree changes.
import { formatError } from "@/i18n";
import { readClipboard, writeClipboard } from "@/lib/clipboard";
import { inTauri, ipc, type VncEvent, type VncTarget } from "@/lib/ipc";
import { CTRL_ALT_DEL, keysymOf } from "@/lib/keysym";
import { isLinux } from "@/lib/platform";
import { terminals } from "@/lib/terminals";
import { parseFrame } from "@/lib/vncFrame";
import { useHosts } from "@/stores/hosts";

export interface VncOptions {
  target: VncTarget;
  /** Shown in the tab: the host's name or "host:port". */
  label: string;
  color?: string | null;
}

export type VncState =
  /** `retry`: the connection dropped and this is the n-th attempt to restore it. */
  | { kind: "connecting"; retry?: number }
  | { kind: "connected"; name: string }
  | { kind: "password"; wrong: boolean }
  | { kind: "closed"; reason: string | null };

export type VncScale = "fit" | "real";

/**
 * Passwords that worked, for this run of the app: reconnecting, a second tab
 * to the same server or a vault that auto-locked in the meantime never asks
 * again. Kept in memory only; the vault is the place for keeping them.
 */
const workedPasswords = new Map<string, string>();

export function targetKey(t: VncTarget): string {
  switch (t.type) {
    case "host":
      return `host:${t.hostId}`;
    case "direct":
      return `direct:${t.host.toLowerCase()}:${t.port}`;
    case "tunnel":
      return `tunnel:${JSON.stringify(t.ssh)}:${t.host.toLowerCase()}:${t.port}`;
  }
}

/** The view holding the keyboard grab, if any. */
let grabOwner: VncView | null = null;

/** Delays before each attempt to restore a dropped connection. */
const RETRY_MS = [1000, 2000, 4000, 8000, 15000];

export class VncView {
  readonly canvas: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D;
  private id: string | null = null;
  private disposed = false;
  private listeners = new Set<() => void>();
  state: VncState = { kind: "connecting" };
  scale: VncScale = "fit";
  viewOnly = false;
  private buttons = 0;
  private lastClipboard = "";
  /** Keys held down, released on blur so the server never sees a stuck key. */
  private held = new Set<number>();
  private pointerInside = false;

  constructor(
    readonly paneId: string,
    readonly opts: VncOptions,
  ) {
    this.canvas = document.createElement("canvas");
    this.canvas.tabIndex = 0;
    this.canvas.className = "vnc-canvas";
    this.canvas.width = 800;
    this.canvas.height = 600;
    this.ctx = this.canvas.getContext("2d", { alpha: false })!;
    this.bindInput();
  }

  subscribe(fn: () => void) {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  private changed() {
    for (const fn of this.listeners) fn();
  }

  private setState(s: VncState) {
    this.state = s;
    this.changed();
    this.updateGrab();
  }

  /** Whether system shortcuts go to the remote desktop right now. */
  get grabbing() {
    return grabOwner === this;
  }

  /**
   * System shortcuts (Alt+F4, Alt+Tab, Super) go to the remote side while
   * this view has the keys and the pointer is over it; moving the pointer
   * away gives them back, so the user is never locked in.
   */
  updateGrab = () => {
    const want =
      isLinux &&
      (terminals.config?.vnc.grabKeyboard ?? true) &&
      !this.disposed &&
      this.connected &&
      !this.viewOnly &&
      this.pointerInside &&
      document.activeElement === this.canvas &&
      document.hasFocus();
    if (want === this.grabbing) return;
    if (!want) {
      grabOwner = null;
      void ipc.keyboardGrab(false).catch(() => {});
    } else {
      grabOwner = this;
      void ipc.keyboardGrab(true).catch(() => {});
    }
    this.changed();
  };

  get connected() {
    return this.state.kind === "connected";
  }

  /** Whether the traffic goes through SSH; direct VNC is sent in the clear. */
  get encrypted(): boolean {
    const t2 = this.opts.target;
    if (t2.type === "tunnel") return true;
    if (t2.type === "host")
      return !!useHosts.getState().hosts.find((h) => h.id === t2.hostId)?.jumpHostId;
    return false;
  }

  /** Remember the password for a saved host once it has worked. */
  private pendingSecret: string | null = null;
  private retryTimer: ReturnType<typeof setTimeout> | null = null;
  /** Bumped by every attempt and by Cancel: a late answer to an older one is dropped. */
  private attempt = 0;

  setScale(s: VncScale) {
    this.scale = s;
    this.changed();
  }

  setViewOnly(v: boolean) {
    this.viewOnly = v;
    this.changed();
    this.updateGrab();
  }

  async connect(password: string | null = null, remember = false, retry = 0) {
    if (!inTauri || this.disposed) return;
    if (this.retryTimer) clearTimeout(this.retryTimer);
    this.retryTimer = null;
    const attempt = ++this.attempt;
    const key = targetKey(this.opts.target);
    const typed = password;
    password ??= workedPasswords.get(key) ?? null;
    this.pendingSecret = remember && this.opts.target.type === "host" ? typed : null;
    this.setState({ kind: "connecting", retry: retry || undefined });
    try {
      const opened = await ipc.vncConnect(
        this.opts.target,
        password,
        (buf) => this.draw(buf),
        (e) => this.onEvent(e),
      );
      if (this.disposed || attempt !== this.attempt) {
        void ipc.vncClose(opened.id);
        return;
      }
      this.id = opened.id;
      this.resize(opened.width, opened.height);
      if (password) workedPasswords.set(key, password);
      this.setState({ kind: "connected", name: opened.name });
      void this.saveSecret();
    } catch (err) {
      if (this.disposed || attempt !== this.attempt) return;
      const code = (err as { code?: string })?.code;
      if (code === "vnc.password_required" || code === "vnc.auth_failed") {
        // A remembered password that stopped working: forget it, and only
        // call it wrong when the user typed it.
        if (!typed) workedPasswords.delete(key);
        this.setState({ kind: "password", wrong: code === "vnc.auth_failed" && !!typed });
      } else if (retry && retry < RETRY_MS.length) {
        this.scheduleRetry(retry + 1);
      } else {
        this.setState({ kind: "closed", reason: formatError(err) });
      }
    }
  }

  stopRetrying() {
    this.attempt++;
    if (this.retryTimer) clearTimeout(this.retryTimer);
    this.retryTimer = null;
    this.setState({ kind: "closed", reason: null });
  }

  /** The connection dropped (network, server restart): restore it on its own. */
  private scheduleRetry(attempt: number) {
    this.setState({ kind: "connecting", retry: attempt });
    this.retryTimer = setTimeout(
      () => void this.connect(null, false, attempt),
      RETRY_MS[attempt - 1],
    );
  }

  private async saveSecret() {
    const secret = this.pendingSecret;
    this.pendingSecret = null;
    const t2 = this.opts.target;
    if (!secret || t2.type !== "host") return;
    if (!(await terminals.hooks?.ensureVault())) return;
    await ipc.hostsSetSecret(t2.hostId, "password", secret).catch(() => {});
    terminals.hooks?.onHostsChanged();
  }

  private onEvent(e: VncEvent) {
    switch (e.type) {
      case "bell":
        terminals.hooks?.onBell(this.paneId);
        break;
      case "clipboard":
        // The remote copied something: put it on our clipboard.
        this.lastClipboard = e.text;
        void writeClipboard(e.text);
        break;
      case "closed": {
        const wasConnected = this.connected;
        this.id = null;
        if (wasConnected && !this.disposed) this.scheduleRetry(1);
        else this.setState({ kind: "closed", reason: e.reason });
        break;
      }
      case "status":
        break;
      case "prompt":
        void (async () => {
          const answer = (await terminals.hooks?.prompt(this.paneId, e.request)) ?? {
            value: null,
          };
          await ipc.promptReply(e.id, answer.value);
        })();
        break;
    }
  }

  private resize(w: number, h: number) {
    if (this.canvas.width === w && this.canvas.height === h) return;
    this.canvas.width = w;
    this.canvas.height = h;
    this.changed();
  }

  private draw(buf: ArrayBuffer) {
    for (const op of parseFrame(buf)) {
      if (op.kind === "pixels") {
        this.ctx.putImageData(new ImageData(op.rgba, op.w, op.h), op.x, op.y);
      } else if (op.kind === "copy") {
        this.ctx.drawImage(this.canvas, op.srcX, op.srcY, op.w, op.h, op.x, op.y, op.w, op.h);
      } else {
        this.resize(op.w, op.h);
        if (this.id) void ipc.vncRefresh(this.id, op.w, op.h);
      }
    }
  }

  /** Canvas pixel under a mouse event, clamped to the screen. */
  private point(e: MouseEvent): [number, number] {
    const r = this.canvas.getBoundingClientRect();
    const x = ((e.clientX - r.left) / r.width) * this.canvas.width;
    const y = ((e.clientY - r.top) / r.height) * this.canvas.height;
    const clamp = (v: number, max: number) => Math.max(0, Math.min(max - 1, Math.round(v)));
    return [clamp(x, this.canvas.width), clamp(y, this.canvas.height)];
  }

  private pointer(e: MouseEvent, buttons = this.buttons) {
    if (!this.id || this.viewOnly) return;
    const [x, y] = this.point(e);
    void ipc.vncPointer(this.id, buttons, x, y);
  }

  private key(code: number, down: boolean) {
    if (!this.id || this.viewOnly) return;
    if (down) this.held.add(code);
    else this.held.delete(code);
    void ipc.vncKey(this.id, code, down);
  }

  sendCtrlAltDel() {
    for (const [code, down] of CTRL_ALT_DEL) this.key(code, down);
    this.canvas.focus();
  }

  /** Types our clipboard on the remote side's clipboard (the server's cut buffer). */
  async sendClipboard() {
    const text = await readClipboard();
    if (this.id && text && text !== this.lastClipboard) {
      this.lastClipboard = text;
      void ipc.vncClipboard(this.id, text);
    }
  }

  refresh() {
    if (this.id) void ipc.vncRefresh(this.id, this.canvas.width, this.canvas.height);
  }

  private bindInput() {
    const c = this.canvas;
    // RFB buttons: 1 left, 2 middle, 4 right, 8/16 wheel up/down, 32/64 wheel left/right.
    const bit = (b: number) => [1, 2, 4][b] ?? 0;
    let moveFrame = 0;
    let lastMove: MouseEvent | null = null;
    c.addEventListener("mousemove", (e) => {
      lastMove = e;
      if (!moveFrame)
        moveFrame = requestAnimationFrame(() => {
          moveFrame = 0;
          if (lastMove) this.pointer(lastMove);
        });
    });
    c.addEventListener("mousedown", (e) => {
      c.focus();
      e.preventDefault();
      this.buttons |= bit(e.button);
      this.pointer(e);
    });
    window.addEventListener("mouseup", (e) => {
      if (!(this.buttons & bit(e.button))) return;
      this.buttons &= ~bit(e.button);
      this.pointer(e);
    });
    c.addEventListener("contextmenu", (e) => e.preventDefault());
    c.addEventListener(
      "wheel",
      (e) => {
        e.preventDefault();
        const mask =
          Math.abs(e.deltaY) >= Math.abs(e.deltaX)
            ? e.deltaY < 0
              ? 8
              : 16
            : e.deltaX < 0
              ? 32
              : 64;
        this.pointer(e, this.buttons | mask);
        this.pointer(e, this.buttons);
      },
      { passive: false },
    );
    c.addEventListener("keydown", (e) => {
      // App shortcuts use Ctrl+Shift / Alt+Shift; everything else goes to the remote.
      if ((e.ctrlKey && e.shiftKey) || (e.altKey && e.shiftKey)) {
        if (terminals.hooks?.onKey(e, this.paneId)) return;
      }
      const code = keysymOf(e);
      if (code === null) return;
      e.preventDefault();
      this.key(code, true);
    });
    c.addEventListener("keyup", (e) => {
      const code = keysymOf(e);
      if (code === null) return;
      e.preventDefault();
      this.key(code, false);
    });
    // Our clipboard goes to the remote only on request (toolbar button):
    // sending it on every focus could hand a copied password to any server.
    c.addEventListener("focus", () => {
      terminals.hooks?.onFocus(this.paneId);
      this.updateGrab();
    });
    c.addEventListener("blur", () => {
      for (const code of [...this.held]) this.key(code, false);
      this.updateGrab();
    });
    c.addEventListener("mouseenter", () => {
      this.pointerInside = true;
      this.updateGrab();
    });
    c.addEventListener("mouseleave", () => {
      this.pointerInside = false;
      this.updateGrab();
    });
    window.addEventListener("blur", this.updateGrab);
    window.addEventListener("focus", this.updateGrab);
  }

  focus() {
    this.canvas.focus();
  }

  dispose() {
    this.disposed = true;
    this.updateGrab();
    window.removeEventListener("blur", this.updateGrab);
    window.removeEventListener("focus", this.updateGrab);
    if (this.retryTimer) clearTimeout(this.retryTimer);
    if (this.id) void ipc.vncClose(this.id);
    this.id = null;
    this.canvas.remove();
    this.listeners.clear();
  }
}

class VncRegistry {
  private map = new Map<string, VncView>();

  create(paneId: string, opts: VncOptions) {
    const v = new VncView(paneId, opts);
    this.map.set(paneId, v);
    void v.connect();
    return v;
  }

  get(paneId: string) {
    return this.map.get(paneId);
  }

  dispose(paneId: string) {
    this.map.get(paneId)?.dispose();
    this.map.delete(paneId);
  }
}

export const vncViews = new VncRegistry();

/** "vnc://host:5901", "host:1" (display 1 → port 5901), "host" → a direct target. */
export function parseVncAddress(text: string): { host: string; port: number } | null {
  const s = text
    .trim()
    .replace(/^vnc:\/\//i, "")
    .replace(/\/+$/, "");
  const m = /^(\[[^\]]+\]|[^:\s]+)(?::(\d+))?$/.exec(s);
  if (!m) return null;
  const host = m[1].replace(/^\[|\]$/g, "");
  let port = m[2] ? Number(m[2]) : 5900;
  // A small number is a display number, as in vncviewer.
  if (m[2] && port < 100) port += 5900;
  if (port < 1 || port > 65535) return null;
  return { host, port };
}

/**
 * A host on this machine or a private network (where unencrypted VNC is
 * usual); anything else is reached over the internet.
 */
export function isPrivateHost(host: string): boolean {
  const h = host.toLowerCase().replace(/^\[|\]$/g, "");
  if (h === "localhost" || h.endsWith(".local") || h.endsWith(".lan") || h.endsWith(".home.arpa"))
    return true;
  const v4 = /^(\d+)\.(\d+)\.(\d+)\.(\d+)$/.exec(h);
  if (v4) {
    const [a, b] = [Number(v4[1]), Number(v4[2])];
    return (
      a === 10 ||
      a === 127 ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      (a === 169 && b === 254) ||
      (a === 100 && b >= 64 && b <= 127) // carrier-grade NAT / Tailscale
    );
  }
  if (h.includes(":")) return h === "::1" || h.startsWith("fe80:") || /^f[cd]/.test(h);
  // A single-label name ("nas", "pc-anna") resolves on the local network.
  return !h.includes(".");
}
