// Registry of xterm instances, kept outside React so a terminal survives
// re-parenting when its pane tree is restructured (splits, tab switches).
import { FitAddon } from "@xterm/addon-fit";
import { SearchAddon } from "@xterm/addon-search";
import { Unicode11Addon } from "@xterm/addon-unicode11";
import { WebLinksAddon } from "@xterm/addon-web-links";
import { WebglAddon } from "@xterm/addon-webgl";
import { Terminal, type ITerminalOptions } from "@xterm/xterm";
import { openUrl } from "@tauri-apps/plugin-opener";

import { formatError, hasKey, t } from "@/i18n";
import { inTauri, ipc } from "@/lib/ipc";
import type { Config, PromptRequest, SessionEvent, SshTarget } from "@/lib/ipc";
import type { Theme } from "@/lib/theme";
import { SuggestController } from "@/suggest/controller";
import { readClipboard, writeClipboard } from "@/lib/clipboard";
import { BlockList, type BlockPart } from "@/lib/blocks";
import { RemoteIntegration } from "@/lib/remoteIntegration";
import { SecretMasker } from "@/lib/secretMask";
import { SessionLog } from "@/lib/sessionLog";
import { dropSecretHistory } from "@/lib/historySecrets";
import { promptUser, setOffer, typeSavedPassword, usePasswordOffers } from "@/lib/sudoPrompt";
import { controlChar, layoutHint, optionIsMeta } from "@/lib/keymap";
import { isMac } from "@/lib/platform";
import { pastePlan } from "@/lib/paste";
import { hasSecret } from "@/lib/secrets";
import type { VncOptions } from "@/lib/vnc";
import type { DbOptions } from "@/lib/db";
import { exportLine, parseVars, type EnvSet } from "@/lib/environments";

export interface PromptAnswer {
  value: string | null;
  /** Save the password/passphrase to the vault once the connection succeeds. */
  remember?: boolean;
}

export interface TerminalHooks {
  onTitle(paneId: string, title: string): void;
  onActivity(paneId: string): void;
  /** Shell exited cleanly: the pane should close. */
  onClosed(paneId: string): void;
  /** Lets the app intercept shortcuts; return true if handled. */
  onKey(e: KeyboardEvent, paneId: string): boolean;
  onFocus(paneId: string): void;
  confirmPaste(text: string): Promise<boolean>;
  /** Asks the user a connection question (password, host key, 2FA…). */
  prompt(paneId: string, request: PromptRequest): Promise<PromptAnswer>;
  /** Drops any open prompt of a pane that went away. */
  cancelPrompts(paneId: string): void;
  onLatency(paneId: string, ms: number | null): void;
  /** Saved hosts changed (e.g. a password was stored). */
  onHostsChanged(): void;
  /** Asks to create or unlock the password vault; false if the user declined. */
  ensureVault(): Promise<boolean>;
  /** The pane's backend session started (id) or ended (null). */
  onSession(paneId: string, sessionId: string | null): void;
  /** The user of a saved host that has a saved password ("" if it inherits one), else null. */
  savedPasswordUser?(hostId: string): string | null;
  /** A pane's reopen options changed (a database tab switched databases). */
  onPaneOptionsChanged?(paneId: string): void;
  onBell(paneId: string): void;
  onCwd(paneId: string, cwd: string | null): void;
  /** Right click on a terminal with rightClick = "menu". */
  onContextMenu(paneId: string, x: number, y: number): void;
  /** Asks for the values of {{placeholders}} in a command; null if cancelled. */
  fillPlaceholders(command: string, run?: boolean): Promise<string | null>;
  /** Other panes that get this pane's input (synchronized input), if any. */
  broadcastTargets(paneId: string): string[];
  /** A command finished (shell integration): for "long command done" notifications. */
  onCommandFinished(paneId: string, command: string, code: number, seconds: number): void;
}

export interface SshOptions {
  target: SshTarget;
  /** Display name: the saved host's name or the typed destination. */
  label: string;
  color?: string | null;
}

export interface CreateOptions {
  shellId?: string;
  cwd?: string;
  ssh?: SshOptions;
  /** Run once the shell shows its first prompt (launch configurations). */
  startupCommand?: string;
  /** Environment set of the tab (dev / stage / prod). */
  envId?: string;
  /** A VNC remote desktop instead of a terminal. */
  vnc?: VncOptions;
  /** A database tab (PostgreSQL console) instead of a terminal. */
  db?: DbOptions;
}

/** The active Latin layout looked non-US the last time a key told (see `layoutHint`). */
let nonUsLayout = false;

const dim = (s: string) => `\x1b[2m${s}\x1b[0m`;
const keysHint = (enter: string) =>
  `\x1b[1mEnter\x1b[0m ${enter} · \x1b[1mEsc\x1b[0m ${t("term.close")}\r\n`;

export class TermInstance {
  readonly term: Terminal;
  readonly el: HTMLDivElement;
  readonly search = new SearchAddon();
  private fitAddon = new FitAddon();
  private webgl: WebglAddon | null = null;
  private opened = false;
  private sessionId: string | null = null;
  /** Set while a spawn is in flight, so repeated attaches never start a second shell. */
  private starting = false;
  private exited = false;
  private resizeObserver: ResizeObserver | null = null;
  private fitFrame = 0;
  private disposed = false;
  /** Where the left button went down, to tell clicks from drags. */
  private pressedAt: { x: number; y: number } | null = null;
  /** The current key went down in this terminal (see the key handler). */
  private ownKeyDown = false;
  /** The right Option key is held (Option key mode "left"). */
  private rightOption = false;
  shellId?: string;
  shellName?: string;
  readonly ssh?: SshOptions;
  readonly suggest: SuggestController;
  readonly blocks: BlockList;
  private secrets: SecretMasker;
  /** Loads shell integration into the SSH session's shell (see remoteIntegration.ts). */
  private remote: RemoteIntegration | null = null;

  constructor(
    readonly paneId: string,
    private opts: CreateOptions,
    private registry: TerminalRegistry,
  ) {
    this.shellId = opts.shellId;
    this.ssh = opts.ssh;
    this.el = document.createElement("div");
    this.el.className = "term-host";
    this.term = new Terminal({
      ...registry.xtermOptions(),
      allowProposedApi: true,
      macOptionIsMeta: true,
      rescaleOverlappingGlyphs: true,
    });
    this.term.loadAddon(this.fitAddon);
    this.term.loadAddon(this.search);
    this.term.loadAddon(new Unicode11Addon());
    this.term.unicode.activeVersion = "11";
    this.term.loadAddon(
      new WebLinksAddon((e, uri) => {
        // By default Ctrl/Cmd+click opens links, like most editors.
        if (registry.config.terminal.linkModifier === "ctrl" && !(e.ctrlKey || e.metaKey)) return;
        if (inTauri) void openUrl(uri);
        else window.open(uri, "_blank");
      }),
    );

    this.blocks = new BlockList(this.term);
    this.term.parser.registerCsiHandler({ final: "J" }, (params) => {
      const buf = this.term.buffer.active;
      if (buf.type !== "normal") return false;
      const mode = params[0] || 0;
      if (mode === 2) this.blocks.erased(buf.baseY);
      else if (mode === 0) this.blocks.erased(buf.baseY + buf.cursorY + (buf.cursorX > 0 ? 1 : 0));
      // Let xterm erase as usual.
      return false;
    });
    this.secrets = new SecretMasker(
      this.term,
      () => registry.config.terminal.hideSecrets,
      () => registry.theme.terminal.background,
    );
    this.term.onWriteParsed(() => this.secrets.schedule());
    this.suggest = new SuggestController({
      paneId,
      term: this.term,
      sessionId: () => this.sessionId,
      isSsh: () => !!this.ssh,
      scope: () => this.historyScope,
      send: (d) => this.send(d),
      fillPlaceholders: (c, run) => registry.hooks?.fillPlaceholders(c, run) ?? Promise.resolve(c),
      enabled: () => registry.config.suggest.enabled,
      options: () => registry.config.suggest,
      onCwd: (cwd) => registry.hooks?.onCwd(paneId, cwd),
      theme: () => this.term.options.theme ?? registry.theme.terminal,
      keepSecretsOut: () => registry.config.terminal.hideSecrets,
      events: {
        onStart: (cmd) => this.blocks.start(cmd),
        onFinished: (cmd, code, end, endX) => {
          const block = this.blocks.finish(cmd, code, end, endX);
          if (cmd.command && !cmd.hidden)
            registry.hooks?.onCommandFinished(
              paneId,
              cmd.command,
              code,
              (performance.now() - cmd.started) / 1000,
            );
          if (block && code !== 0 && cmd.command && !cmd.hidden) {
            const output = this.blocks.lines(block, "output").slice(-40);
            this.suggest.offerCorrection(cmd.command, code, output.map((l) => l.text).join("\n"));
          }
          const secret = registry.config.terminal.hideSecrets && hasSecret(cmd.command);
          if (cmd.command && !cmd.hidden && !secret) {
            const ms = Math.round(performance.now() - cmd.started);
            void ipc
              .historyResult(this.historyScope, cmd.command, cmd.cwd ?? "", code, ms)
              .catch(() => {});
          }
        },
      },
    });

    this.term.onTitleChange((t) => registry.hooks?.onTitle(paneId, t));
    this.term.onData((d) => this.input(d));
    this.term.onSelectionChange(() => {
      if (registry.config.terminal.copyOnSelect && this.term.hasSelection()) {
        void writeClipboard(this.selectionText());
      }
    });
    this.term.attachCustomKeyEventHandler((e) => {
      // A dialog that focuses the terminal while handling a key (Escape closing
      // the search bar) leaves the keypress to the terminal; never send it.
      if (e.type === "keypress" && !this.ownKeyDown) return false;
      this.ownKeyDown = e.type === "keydown";
      // macOS sends Caps Lock going off as a keyup alone; the suggestions use it.
      if (e.type === "keyup" && e.key === "CapsLock" && this.sessionId) {
        return !this.suggest.handleKey(e);
      }
      if (e.code === "AltRight" || e.code === "AltLeft")
        this.rightOption = e.type === "keydown" && e.code === "AltRight";
      if (e.type !== "keydown") return true;
      const hint = layoutHint(e);
      if (hint !== null) nonUsLayout = hint;
      // macOS Option: Meta or the layout's character, decided per key. xterm
      // reads the option on this keydown and on the keypress that follows.
      if (isMac && e.altKey && !e.ctrlKey && !e.metaKey) {
        const meta = optionIsMeta(
          e,
          registry.config.terminal.optionKey,
          this.rightOption,
          nonUsLayout,
        );
        if (this.term.options.macOptionIsMeta !== meta) this.term.options.macOptionIsMeta = meta;
      }
      // Shift+Enter: a new line inside the command (quoted-insert of a newline in bash/zsh).
      if (
        e.key === "Enter" &&
        e.shiftKey &&
        !e.ctrlKey &&
        !e.altKey &&
        !e.metaKey &&
        this.suggest.tracker.shellNames &&
        this.atPrompt()
      ) {
        e.preventDefault();
        this.send("\x16\n");
        return false;
      }
      // A sudo prompt with a saved password: Tab types it, Esc dismisses the offer.
      if (usePasswordOffers.getState().offers[paneId] && !e.ctrlKey && !e.altKey && !e.metaKey) {
        if (e.key === "Tab") {
          e.preventDefault();
          void typeSavedPassword(paneId);
          return false;
        }
        if (e.key === "Escape") {
          setOffer(paneId, null);
          return false;
        }
      }
      // Ctrl+Backspace: delete the word before the cursor (Ctrl+W of readline,
      // zsh, fish). PowerShell and cmd handle Ctrl+Backspace themselves.
      if (
        e.key === "Backspace" &&
        e.ctrlKey &&
        !e.shiftKey &&
        !e.altKey &&
        !e.metaKey &&
        this.atPrompt() &&
        !/pwsh|powershell|\bcmd\b|command prompt/.test(
          (this.ssh ? "" : (this.shellName ?? this.shellId ?? "")).toLowerCase(),
        )
      ) {
        e.preventDefault();
        this.input("\x17");
        return false;
      }
      if (this.blocks.selected.size && this.blockKey(e)) {
        e.preventDefault();
        return false;
      }
      // The suggestion list gets the first look at keys (Tab, arrows, Esc…).
      if (this.sessionId && this.suggest.handleKey(e)) {
        e.preventDefault();
        return false;
      }
      if (registry.hooks?.onKey(e, paneId)) return false;
      // Ctrl+letter with a non-Latin layout active: some systems give no Latin
      // key for it, so the control character comes from the physical key.
      const ctrlChar = controlChar(e);
      if (ctrlChar) {
        e.preventDefault();
        this.input(ctrlChar);
        return false;
      }
      return true;
    });
    this.el.addEventListener("mousedown", (e) => {
      this.pressedAt = e.button === 0 ? { x: e.clientX, y: e.clientY } : null;
    });
    this.el.addEventListener("mouseup", (e) => {
      const p = this.pressedAt;
      this.pressedAt = null;
      if (p && e.button === 0 && Math.hypot(e.clientX - p.x, e.clientY - p.y) < 4) {
        this.moveCursorTo(e.clientX, e.clientY);
      }
    });
    this.el.addEventListener("focusin", () => registry.hooks?.onFocus(paneId));
    // Keys released elsewhere (in a dialog that took focus) never reach us.
    this.el.addEventListener("focusout", () => {
      this.ownKeyDown = false;
      this.rightOption = false;
    });
    this.term.onBell(() => registry.hooks?.onBell(paneId));
    // Right click: context menu, paste, or the browser default ("none").
    this.el.addEventListener("contextmenu", (e) => {
      const mode = registry.config.terminal.rightClick;
      if (mode === "none") return;
      e.preventDefault();
      if (mode === "paste") void readClipboard().then((t) => this.paste(t));
      else registry.hooks?.onContextMenu(paneId, e.clientX, e.clientY);
    });
    // Intercept paste to confirm multi-line input before it reaches the shell.
    this.el.addEventListener(
      "paste",
      (e) => {
        const text = e.clipboardData?.getData("text/plain") ?? "";
        e.preventDefault();
        e.stopImmediatePropagation();
        void this.paste(text);
      },
      true,
    );
  }

  /** Moves the terminal's DOM into `container` and starts the shell on first attach. */
  attach(container: HTMLElement) {
    if (this.disposed) return;
    if (this.el.parentElement !== container) container.appendChild(this.el);
    if (!this.opened) {
      this.term.open(this.el);
      this.opened = true;
      this.loadWebgl();
    }
    this.resizeObserver?.disconnect();
    this.resizeObserver = new ResizeObserver(() => this.scheduleFit());
    this.resizeObserver.observe(container);
    this.fit();
    if (!this.sessionId && !this.starting && !this.exited) void this.start();
  }

  detach() {
    this.resizeObserver?.disconnect();
    this.resizeObserver = null;
  }

  private loadWebgl() {
    try {
      const webgl = new WebglAddon();
      webgl.onContextLoss(() => {
        webgl.dispose();
        this.webgl = null;
      });
      this.term.loadAddon(webgl);
      this.webgl = webgl;
    } catch {
      // WebGL unavailable (e.g. some WebKitGTK setups): xterm keeps its DOM renderer.
      this.webgl = null;
    }
  }

  private scheduleFit() {
    cancelAnimationFrame(this.fitFrame);
    this.fitFrame = requestAnimationFrame(() => this.fit());
  }

  fit() {
    if (!this.opened || !this.el.isConnected || this.el.clientWidth === 0) return;
    const before = `${this.term.cols}x${this.term.rows}`;
    this.fitAddon.fit();
    if (this.sessionId && before !== `${this.term.cols}x${this.term.rows}`) {
      void ipc.resize(this.sessionId, this.term.cols, this.term.rows);
    }
  }

  private async start() {
    if (this.starting) return;
    this.starting = true;
    this.exited = false;
    this.suggest.tracker.resetSession();
    try {
      await this.spawn();
    } finally {
      this.starting = false;
    }
  }

  /** The backend session of an SSH pane (where remote commands run), else null. */
  get sshSession(): string | null {
    return this.ssh ? this.sessionId : null;
  }

  /** A backend session (shell or SSH connection) is running. */
  get hasSession(): boolean {
    return this.sessionId !== null;
  }

  /** Where this pane's command history is kept: locally or per server. */
  get historyScope(): string {
    const t = this.ssh?.target;
    if (!t) return "local";
    return t.type === "host" ? `ssh:host:${t.hostId}` : `ssh:${t.destination}`;
  }

  /** Name shown in tabs and the status bar. */
  get label(): string | undefined {
    return this.ssh?.label ?? this.shellName;
  }

  /** When the session last printed something (to wait for a settled prompt). */
  private lastOutput = 0;

  /** Offers the saved password when a command (sudo) asks for one. */
  private checkPasswordPrompt = () => {
    const target = this.ssh?.target;
    const user =
      target?.type === "host" && this.sessionId
        ? (this.registry.hooks?.savedPasswordUser?.(target.hostId) ?? null)
        : null;
    const buf = this.term.buffer.active;
    let offer = null;
    if (target?.type === "host" && user !== null && buf.type === "normal" && !this.atPrompt()) {
      const line =
        buf.getLine(buf.baseY + buf.cursorY)?.translateToString(true, 0, buf.cursorX) ?? "";
      const asked = promptUser(line);
      if (asked !== null && (!asked || !user || asked === user))
        offer = {
          hostId: target.hostId,
          sessionId: this.sessionId!,
          row: buf.cursorY,
          col: buf.cursorX,
        };
    }
    setOffer(this.paneId, offer);
  };

  /** Where a cell is drawn, relative to `relativeTo` (for hints next to the cursor). */
  cellRect(
    row: number,
    col: number,
    relativeTo: Element,
  ): { x: number; y: number; h: number } | null {
    const screen = this.term.element?.querySelector(".xterm-screen");
    if (!screen) return null;
    const r = screen.getBoundingClientRect();
    const base = relativeTo.getBoundingClientRect();
    const w = r.width / this.term.cols;
    const h = r.height / this.term.rows;
    return { x: r.left - base.left + col * w, y: r.top - base.top + row * h, h };
  }

  /** Recording of the output to a file, when on. */
  private log: SessionLog | null = null;

  get logPath(): string | null {
    return this.log?.path ?? null;
  }

  /** Starts writing the output to `path` (appends if it exists). */
  startLog(path: string) {
    void this.log?.close();
    const header = `# Orbit session log · ${this.label ?? "terminal"} · ${new Date().toLocaleString()}`;
    this.log = new SessionLog(
      this.paneId,
      path,
      header,
      () => this.registry.config.terminal.hideSecrets,
    );
  }

  stopLog(): Promise<void> {
    const log = this.log;
    this.log = null;
    return log?.close() ?? Promise.resolve();
  }

  private onData = (bytes: Uint8Array) => {
    this.lastOutput = performance.now();
    this.log?.push(bytes);
    if (!this.remote?.filter(bytes)) this.term.write(bytes, this.checkPasswordPrompt);
    this.registry.hooks?.onActivity(this.paneId);
  };

  private onEvent = (e: SessionEvent) => {
    const hooks = this.registry.hooks;
    switch (e.type) {
      case "exit":
        this.handleExit(e.code, e.reason);
        break;
      case "latency":
        hooks?.onLatency(this.paneId, e.ms);
        break;
      case "status":
        {
          const key = `sshstatus.${e.code}`;
          this.term.writeln(dim(hasKey(key) ? t(key, { arg: e.arg }) : `${e.code} ${e.arg}`));
        }
        break;
      case "prompt":
        void this.answerPrompt(e.id, e.request);
        break;
    }
  };

  /** Secrets typed during this connection attempt, saved once it succeeds. */
  private pendingSecrets: { kind: "password" | "passphrase"; value: string }[] = [];

  private async answerPrompt(id: string, request: PromptRequest) {
    const answer = (await this.registry.hooks?.prompt(this.paneId, request)) ?? { value: null };
    const kind =
      request.kind === "password"
        ? "password"
        : request.kind === "passphrase"
          ? "passphrase"
          : null;
    if (kind && answer.value !== null) {
      // A retry replaces the earlier (wrong) value of the same kind.
      this.pendingSecrets = this.pendingSecrets.filter((s) => s.kind !== kind);
      if (answer.remember) this.pendingSecrets.push({ kind, value: answer.value });
    }
    if (request.kind === "hostKeyChanged" && answer.value !== null) {
      this.term.writeln(`\x1b[33m${t("term.hostKeyOverride")}\x1b[0m`);
    }
    await ipc.promptReply(id, answer.value);
  }

  private async saveSecrets() {
    const target = this.ssh?.target;
    if (target?.type !== "host" || this.pendingSecrets.length === 0) return;
    const secrets = this.pendingSecrets;
    this.pendingSecrets = [];
    const vaultReady = (await this.registry.hooks?.ensureVault()) ?? false;
    for (const { kind, value } of secrets) {
      const what = t(`term.kind.${kind}`);
      if (!vaultReady) {
        this.term.writeln(`\x1b[33m${t("term.secretNotSaved", { kind: what })}\x1b[0m`);
        continue;
      }
      try {
        await ipc.hostsSetSecret(target.hostId, kind, value);
        this.term.writeln(dim(t("term.secretSaved", { kind: what })));
      } catch (err) {
        this.term.writeln(`\x1b[33m${formatError(err)}\x1b[0m`);
      }
    }
    this.pendingSecrets = [];
    this.registry.hooks?.onHostsChanged();
  }

  private async spawn() {
    if (this.ssh) return this.spawnSsh(this.ssh);
    if (!inTauri) {
      this.term.writeln(`\x1b[33mOrbit\x1b[0m: ${t("term.notInTauri")}`);
      return;
    }
    const shells = this.registry.shells;
    const profile =
      shells.find((s) => s.id === this.shellId) ??
      shells.find((s) => s.id === this.registry.config.terminal.defaultShell) ??
      shells[0];
    this.shellId = profile?.id;
    this.shellName = profile?.name;
    const { cols, rows } = this.term;
    try {
      this.sessionId = await ipc.spawnLocal({
        shellId: this.shellId,
        cwd: this.opts.cwd,
        env: this.envSet() ? parseVars(this.envSet()!.vars) : undefined,
        cols,
        rows,
        onData: this.onData,
        onEvent: this.onEvent,
      });
      this.afterSpawn(cols, rows);
      this.runStartupCommand();
    } catch (err) {
      this.term.writeln(`\r\n\x1b[31m${t("term.failedStart", { error: formatError(err) })}\x1b[0m`);
      this.exited = true;
    }
  }

  private async spawnSsh(ssh: SshOptions) {
    if (!inTauri) {
      this.term.writeln(t("term.sshNotInTauri"));
      return;
    }
    const { cols, rows } = this.term;
    this.pendingSecrets = [];
    try {
      this.sessionId = await ipc.spawnSsh(ssh.target, {
        cols,
        rows,
        onData: this.onData,
        onEvent: this.onEvent,
      });
      this.afterSpawn(cols, rows);
      this.startRemoteIntegration();
      this.runStartupCommand();
      void this.saveSecrets();
      this.registry.importRemoteHistory(this.sessionId, this.historyScope);
    } catch (err) {
      this.pendingSecrets = [];
      this.registry.hooks?.cancelPrompts(this.paneId);
      this.term.write(`\x1b[31m${formatError(err)}\x1b[0m\r\n` + keysHint(t("term.retry")));
      this.exited = true;
    }
  }

  private startRemoteIntegration() {
    this.remote?.dispose();
    this.remote = null;
    if (!this.sessionId || !this.registry.config.terminal.sshIntegration) return;
    this.remote = new RemoteIntegration({
      term: this.term,
      tracker: this.suggest.tracker,
      send: (d) => this.send(d),
    });
    this.remote.start(this.sessionId);
  }

  /** The environment set of this pane, if it still exists in the settings. */
  envSet(): EnvSet | undefined {
    const id = this.opts.envId;
    return id ? this.registry.config.environments.find((e) => e.id === id) : undefined;
  }

  /** The line setting `vars` in this pane's shell (POSIX, PowerShell or cmd). */
  envLine(vars: [string, string][]): string {
    const shell = (this.ssh ? "" : (this.shellName ?? this.shellId ?? "")).toLowerCase();
    if (/pwsh|powershell/.test(shell))
      return vars.map(([k, v]) => `$env:${k}='${v.replace(/'/g, "''")}'`).join("; ");
    if (/\bcmd\b|command prompt/.test(shell))
      return vars.map(([k, v]) => `set "${k}=${v}"`).join(" & ");
    return exportLine(vars);
  }

  /** Switches the pane to an environment set: sets its variables in the running shell. */
  applyEnv(set: EnvSet) {
    this.opts = { ...this.opts, envId: set.id };
    const vars = parseVars(set.vars);
    if (vars.length) this.queueInput(this.envLine(vars));
  }

  /** Leaves the environment set: unsets its variables in the running shell. */
  clearEnv() {
    const set = this.envSet();
    this.opts = { ...this.opts, envId: undefined };
    const keys = set ? parseVars(set.vars).map(([k]) => k) : [];
    if (!keys.length) return;
    const shell = (this.ssh ? "" : (this.shellName ?? this.shellId ?? "")).toLowerCase();
    if (/pwsh|powershell/.test(shell))
      this.queueInput(
        `Remove-Item ${keys.map((k) => `Env:${k}`).join(",")} -ErrorAction SilentlyContinue`,
      );
    else if (/\bcmd\b|command prompt/.test(shell))
      this.queueInput(keys.map((k) => `set "${k}="`).join(" & "));
    else this.queueInput(` unset ${keys.join(" ")}`);
  }

  /** Input waiting for a settled prompt: one item per prompt, in order. */
  private pendingInput: string[] = [];
  private pendingTimer: ReturnType<typeof setInterval> | undefined;

  private queueInput(line: string) {
    this.pendingInput.push(line);
    if (this.pendingTimer) return;
    const started = performance.now();
    let sentAt = 0;
    this.pendingTimer = setInterval(() => {
      const now = performance.now();
      const stop = () => {
        clearInterval(this.pendingTimer);
        this.pendingTimer = undefined;
        this.pendingInput = [];
      };
      if (this.disposed || !this.sessionId || now - started > 30000) return stop();
      if (this.remote && !this.remote.finished) return;
      // Let the previous line run and the next prompt settle.
      if (now - sentAt < 300 || now - this.lastOutput < 400 || !this.atPrompt()) return;
      const next = this.pendingInput.shift();
      if (next === undefined) return stop();
      sentAt = now;
      void this.suggest.insert(next, true);
    }, 150);
  }

  /** Startup input: the environment over SSH, then the layout's startup command. */
  private runStartupCommand() {
    const set = this.ssh ? this.envSet() : undefined;
    const vars = set ? parseVars(set.vars) : [];
    if (vars.length) this.queueInput(this.envLine(vars));
    const command = this.opts.startupCommand?.trim();
    this.opts = { ...this.opts, startupCommand: undefined };
    if (command) this.queueInput(command);
  }

  private afterSpawn(cols: number, rows: number) {
    if (!this.sessionId) return;
    if (!this.disposed) this.registry.hooks?.onSession(this.paneId, this.sessionId);
    if (this.disposed) {
      void ipc.close(this.sessionId);
    } else if (cols !== this.term.cols || rows !== this.term.rows) {
      // The pane was resized while the session was starting.
      void ipc.resize(this.sessionId, this.term.cols, this.term.rows);
    }
  }

  private handleExit(code: number | null, reason: string | null) {
    this.sessionId = null;
    this.remote?.dispose();
    this.remote = null;
    this.registry.hooks?.onSession(this.paneId, null);
    this.exited = true;
    this.registry.hooks?.onLatency(this.paneId, null);
    if (this.disposed) return;
    if (code === 0) {
      this.registry.hooks?.onClosed(this.paneId);
      return;
    }
    const c = code ?? "?";
    let what: string;
    if (!this.ssh) what = t("term.processExited", { code: c });
    else if (reason) {
      const key = `reason.${reason}`;
      what = t("term.disconnected", { reason: hasKey(key) ? t(key) : reason });
    } else what = t("term.remoteExited", { code: c });
    this.term.write(
      `\r\n${dim(what)}  ` + keysHint(t(this.ssh ? "term.reconnect" : "term.restart")),
    );
  }

  private input(data: string) {
    if (this.sessionId && this.remote?.holdInput(data)) return;
    if (this.sessionId) {
      this.suggest.noteInput(data);
      void ipc.write(this.sessionId, data);
      for (const id of this.registry.hooks?.broadcastTargets(this.paneId) ?? []) {
        this.registry.get(id)?.send(data);
      }
    } else if (this.exited) {
      if (data === "\r") {
        this.term.reset();
        void this.start();
      } else if (data === "\x1b") {
        this.registry.hooks?.onClosed(this.paneId);
      }
    }
  }

  /** Sends text to the shell as typed input. */
  send(text: string) {
    if (this.sessionId) void ipc.write(this.sessionId, text);
  }

  /** Pastes text as typed input; false if the user declined the multi-line paste. */
  async paste(text: string, confirm = true): Promise<boolean> {
    if (!text) return false;
    const plan = pastePlan(text, {
      bracketed: this.term.modes.bracketedPasteMode,
      atPrompt: this.atPrompt(),
      confirm: confirm && this.registry.config.terminal.confirmMultilinePaste,
    });
    if (plan.confirm) {
      const ok = (await this.registry.hooks?.confirmPaste(plan.text)) ?? true;
      this.focus();
      if (!ok) return false;
    }
    // xterm.paste applies bracketed-paste mode and newline normalization.
    this.term.paste(plan.text);
    return true;
  }

  /** The selection, with trailing spaces of each line removed if configured. */
  selectionText(): string {
    const text = this.term.getSelection();
    return this.registry.config.terminal.trimOnCopy ? text.replace(/[ \t]+$/gm, "") : text;
  }

  /** Keys while blocks are selected; true if consumed. */
  private blockKey(e: KeyboardEvent): boolean {
    const mod = e.ctrlKey || e.metaKey;
    if (e.key === "Escape") {
      this.blocks.clearSelection();
      return true;
    }
    if (mod && !e.altKey && e.key.toLowerCase() === "c" && !this.term.hasSelection()) {
      // A running command: Ctrl+C interrupts it (Cmd+C still copies on macOS).
      if (e.ctrlKey && this.suggest.tracker.state === "running") {
        this.blocks.clearSelection();
        return false;
      }
      this.copyBlocks("all");
      return true;
    }
    // Typing goes back to the prompt.
    if ((e.key.length === 1 && !mod && !e.altKey) || e.key === "Enter" || e.key === "Backspace") {
      this.blocks.clearSelection();
    }
    return false;
  }

  /** Copies a part of the selected blocks (or of the last one). */
  copyBlocks(part: BlockPart): boolean {
    const blocks = this.blocks.targets();
    if (!blocks.length) return false;
    void writeClipboard(blocks.map((b) => this.blocks.text(b, part)).join("\n\n"));
    return true;
  }

  /** The shell waits at its prompt (not inside vim, less, a running command…). */
  atPrompt(): boolean {
    if (!this.sessionId || this.term.buffer.active.type === "alternate") return false;
    const tracker = this.suggest.tracker;
    if (tracker.integrated) return tracker.state === "input" || tracker.state === "prompt";
    return tracker.input() !== null;
  }

  /** A click inside the typed command moves the shell's cursor there (with arrow keys). */
  private moveCursorTo(clientX: number, clientY: number) {
    if (!this.registry.config.terminal.clickMovesCursor) return;
    if (this.term.modes.mouseTrackingMode !== "none" || this.term.hasSelection()) return;
    if (!this.atPrompt()) return;
    const input = this.suggest.tracker.inputCells();
    const line = this.lineAt(clientY);
    const screen = this.el.querySelector(".xterm-screen")?.getBoundingClientRect();
    if (!input || line === null || !screen || !input.cells.length) return;
    const col = Math.floor(((clientX - screen.left) / screen.width) * this.term.cols);
    const cells = input.cells;
    if (line < cells[0].y || line > cells[cells.length - 1].y) return;
    // The character under the click, else the end of that row.
    let target = cells.findIndex((c) => c.y === line && col >= c.x && col < c.x + c.width);
    if (target < 0) {
      const after = cells.findIndex((c) => c.y > line || (c.y === line && c.x > col));
      if (after < 0) target = cells.length;
      else if (cells[after].y > line || after === 0) target = after;
      else return; // left of the input on its first row (the prompt)
    }
    const diff = target - input.cursor;
    if (!diff) return;
    const app = this.term.modes.applicationCursorKeysMode;
    const key = diff > 0 ? (app ? "\x1bOC" : "\x1b[C") : app ? "\x1bOD" : "\x1b[D";
    this.send(key.repeat(Math.abs(diff)));
  }

  /** Buffer line under a viewport client Y coordinate, or null outside the text. */
  lineAt(clientY: number): number | null {
    const screen = this.el.querySelector(".xterm-screen");
    if (!screen) return null;
    const r = screen.getBoundingClientRect();
    if (clientY < r.top || clientY >= r.bottom) return null;
    const row = Math.floor(((clientY - r.top) / r.height) * this.term.rows);
    return this.term.buffer.active.viewportY + row;
  }

  /** Scrolls so a buffer line is near the top, with a little context above. */
  reveal(line: number) {
    const buf = this.term.buffer.active;
    const top = buf.viewportY;
    if (line >= top && line < top + this.term.rows - 2) return;
    this.term.scrollToLine(Math.max(0, line - 1));
  }

  copySelection(): boolean {
    if (!this.term.hasSelection()) return false;
    void writeClipboard(this.selectionText());
    return true;
  }

  focus() {
    this.term.focus();
  }

  applyOptions(options: ITerminalOptions) {
    if (!this.registry.config.terminal.hideSecrets) this.secrets.clear();
    Object.assign(this.term.options, options);
    // Font metrics changed: the WebGL atlas must be rebuilt.
    this.webgl?.clearTextureAtlas();
    this.scheduleFit();
  }

  dispose() {
    this.disposed = true;
    void this.stopLog();
    setOffer(this.paneId, null);
    this.registry.hooks?.cancelPrompts(this.paneId);
    this.registry.hooks?.onLatency(this.paneId, null);
    this.registry.hooks?.onSession(this.paneId, null);
    this.suggest.dispose();
    this.secrets.dispose();
    this.remote?.dispose();
    this.detach();
    if (this.sessionId) void ipc.close(this.sessionId);
    this.sessionId = null;
    this.term.dispose();
    this.el.remove();
  }
}

export class TerminalRegistry {
  private map = new Map<string, TermInstance>();
  private importedScopes = new Set<string>();

  /** Pulls a server's shell history once per app run, to seed suggestions. */
  importRemoteHistory(sessionId: string | null, scope: string) {
    if (!sessionId || this.importedScopes.has(scope)) return;
    this.importedScopes.add(scope);
    void ipc
      .historyImportRemote(sessionId, scope)
      .then(async () => {
        if (this.config.terminal.hideSecrets) await dropSecretHistory(scope);
      })
      .catch(() => this.importedScopes.delete(scope));
  }
  hooks: TerminalHooks | null = null;
  config!: Config;
  theme!: Theme;
  shells: { id: string; name: string }[] = [];
  /** Extra font-size steps from zoom shortcuts. */
  zoom = 0;

  configure(config: Config, theme: Theme, shells: { id: string; name: string }[]) {
    const changed = config !== this.config || theme !== this.theme;
    this.config = config;
    this.theme = theme;
    this.shells = shells;
    if (changed) this.refresh();
  }

  xtermOptions(): ITerminalOptions {
    const a = this.config.appearance;
    const translucent = a.opacity < 1;
    return {
      fontFamily: a.fontFamily,
      fontSize: Math.max(6, a.fontSize + this.zoom),
      fontWeight: a.fontWeight,
      fontWeightBold: a.fontWeightBold,
      lineHeight: Math.max(1, a.lineHeight),
      letterSpacing: a.letterSpacing,
      cursorStyle: a.cursorStyle,
      cursorBlink: a.cursorBlink,
      cursorWidth: a.cursorWidth,
      cursorInactiveStyle: a.cursorInactiveStyle,
      scrollback: this.config.terminal.scrollback,
      wordSeparator: this.config.terminal.wordSeparators,
      allowTransparency: translucent,
      theme: translucent
        ? {
            ...this.theme.terminal,
            background: withAlpha(this.theme.terminal.background, a.opacity),
          }
        : this.theme.terminal,
      drawBoldTextInBrightColors: a.boldIsBright,
      minimumContrastRatio: a.minimumContrastRatio,
    };
  }

  refresh() {
    const opts = this.xtermOptions();
    for (const t of this.map.values()) t.applyOptions(opts);
  }

  setZoom(zoom: number) {
    this.zoom = zoom;
    this.refresh();
  }

  create(paneId: string, opts: CreateOptions = {}) {
    const t = new TermInstance(paneId, opts, this);
    this.map.set(paneId, t);
    return t;
  }

  get(paneId: string) {
    return this.map.get(paneId);
  }

  dispose(paneId: string) {
    this.map.get(paneId)?.dispose();
    this.map.delete(paneId);
  }
}

/** "#1e1e2e" + 0.8 → "rgba(30, 30, 46, 0.8)". */
export function withAlpha(hex: string, alpha: number): string {
  const h = hex.replace("#", "");
  const full = h.length === 3 ? [...h].map((c) => c + c).join("") : h.slice(0, 6);
  const n = parseInt(full, 16);
  return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${alpha})`;
}

export const terminals = new TerminalRegistry();
