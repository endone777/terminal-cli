// Typed wrappers around Tauri commands (see src-tauri/src/commands.rs).
import { Channel, invoke } from "@tauri-apps/api/core";

export interface ShellProfile {
  id: string;
  name: string;
  command: string;
  args: string[];
}

export type { Config } from "@/lib/config";
import type { Config } from "@/lib/config";

export type PromptRequest =
  | { kind: "masterPassword"; attempt: number }
  | { kind: "password"; user: string; host: string }
  | { kind: "passphrase"; keyPath: string }
  | {
      kind: "keyboardInteractive";
      host: string;
      name: string;
      instructions: string;
      prompts: { prompt: string; echo: boolean }[];
    }
  | { kind: "hostKeyUnknown"; host: string; port: number; algorithm: string; fingerprint: string }
  | {
      kind: "hostKeyChanged";
      host: string;
      port: number;
      algorithm: string;
      fingerprint: string;
      line: number;
    };

export type SessionEvent =
  | { type: "exit"; code: number | null; reason: string | null }
  | { type: "latency"; ms: number }
  | { type: "status"; code: string; arg: string }
  | { type: "prompt"; id: string; request: PromptRequest };

export type AuthMethod = "auto" | "password" | "key" | "agent";

export interface Host {
  id: string;
  name: string;
  group: string;
  host: string;
  port: number;
  user: string;
  auth: AuthMethod;
  keyPath: string | null;
  jumpHostId: string | null;
  color: string | null;
  notes: string;
  passwordSaved: boolean;
  passphraseSaved: boolean;
  lastUsed: number | null;
  /** Order inside its folder. */
  position: number;
  /** "vnc": a remote desktop, `jumpHostId` is the SSH host it tunnels through
   * ("postgres" too: a database, maybe behind an SSH host). */
  kind: HostKind;
  /** Settings of the kind (PostgreSQL: DbHostOptions). */
  options: Record<string, unknown>;
  /** Pinned to the top of the sidebar (changed with hostsSetFavorite, not hostsSave). */
  favorite: boolean;
}

export type HostKind = "ssh" | "sftp" | "vnc" | "postgres";

export type DbSslMode = "disable" | "prefer" | "require" | "verify-full";

/** `Host.options` of a PostgreSQL host. */
export interface DbHostOptions {
  database?: string;
  sslMode?: DbSslMode;
  readOnly?: boolean;
}

export interface DbConnectOptions {
  host: string;
  port: number;
  user: string;
  database: string;
  sslMode: DbSslMode;
  readOnly: boolean;
}

export type DbTarget =
  | { type: "host"; hostId: string; database?: string }
  | ({
      type: "direct";
      sshHostId: string | null;
      /** With no password given: use this saved host's stored password. */
      savedPasswordOf?: string | null;
    } & DbConnectOptions);

export type DbEvent =
  | { type: "status"; code: string; arg: string }
  | { type: "prompt"; id: string; request: PromptRequest };

export interface DbInfo {
  serverVersion: string;
  database: string;
  user: string;
  readOnly: boolean;
  tls: boolean;
}

export interface DbQueryResult {
  columns: string[];
  rows: (string | null)[][];
  rowsAffected: number | null;
  truncated: boolean;
  ms: number;
}

export interface DbErrorInfo {
  message: string;
  code: string | null;
  detail: string | null;
  hint: string | null;
  position: number | null;
}

export interface DbQueryOutput {
  results: DbQueryResult[];
  error: DbErrorInfo | null;
  notices: string[];
  ms: number;
}

export interface DbColumn {
  name: string;
  dataType: string;
  nullable: boolean;
  default: string | null;
  primaryKey: boolean;
}

export interface DbTable {
  schema: string;
  name: string;
  kind: "table" | "view" | "materialized" | "partitioned" | "foreign";
  rows: number;
  bytes: number;
  comment: string | null;
  columns: DbColumn[];
}

export interface DbSchema {
  databases: string[];
  schemas: string[];
  tables: DbTable[];
  functions: { schema: string; name: string; args: string; returns: string }[];
  enums: { schema: string; name: string; labels: string[] }[];
  foreignKeys: {
    schema: string;
    table: string;
    columns: string[];
    refSchema: string;
    refTable: string;
    refColumns: string[];
  }[];
}

/** A folder of hosts; a host's `group` is the path of its folder. */
export interface Folder {
  path: string;
  color: string | null;
  collapsed: boolean;
  position: number;
  /** Defaults that hosts inside inherit when they leave the field empty. */
  user: string;
  port: number | null;
  keyPath: string | null;
  jumpHostId: string | null;
  /** Named icon (see FOLDER_ICONS); null is a plain folder. */
  icon: string | null;
}

export type SshTarget =
  | { type: "host"; hostId: string }
  /** `password` comes from "user:password@host" and is never saved. */
  | { type: "quick"; destination: string; password?: string };

interface SpawnCommon {
  cols: number;
  rows: number;
  onData: (bytes: Uint8Array) => void;
  onEvent: (e: SessionEvent) => void;
}

export interface SpawnLocal extends SpawnCommon {
  shellId?: string;
  cwd?: string;
  /** Extra environment variables (an environment set). */
  env?: [string, string][];
}

function channels({ onData, onEvent }: SpawnCommon) {
  const data = new Channel<ArrayBuffer>();
  data.onmessage = (buf) => onData(new Uint8Array(buf));
  const events = new Channel<SessionEvent>();
  events.onmessage = onEvent;
  return { onData: data, onEvent: events };
}

export type VncTarget =
  | { type: "direct"; host: string; port: number }
  | { type: "tunnel"; ssh: SshTarget; host: string; port: number }
  | { type: "host"; hostId: string };

export type VncEvent =
  | { type: "bell" }
  | { type: "clipboard"; text: string }
  | { type: "closed"; reason: string | null }
  | { type: "status"; code: string; arg: string }
  | { type: "prompt"; id: string; request: PromptRequest };

export interface VncOpened {
  id: string;
  width: number;
  height: number;
  name: string;
}

export interface VaultStatus {
  exists: boolean;
  unlocked: boolean;
}

export interface DiskUsage {
  mount: string;
  fs: string;
  total: number;
  used: number;
}

export interface ProcessInfo {
  pid: number;
  name: string;
  cpu: number;
  mem: number;
}

export interface Snapshot {
  host: string;
  os: string;
  cpu: number;
  cores: number[];
  memTotal: number;
  memUsed: number;
  swapTotal: number;
  swapUsed: number;
  disks: DiskUsage[];
  rxRate: number;
  txRate: number;
  load: [number, number, number] | null;
  uptime: number;
  procs: ProcessInfo[];
}

export type MetricsEvent =
  { type: "sample"; snapshot: Snapshot } | { type: "unsupported"; reason: string };

export type MetricsSource = { type: "local" } | { type: "session"; sessionId: string };

export interface Snippet {
  id: string;
  name: string;
  command: string;
  description: string;
  tags: string[];
  uses: number;
  args: SnippetArg[];
}

/** A {{placeholder}} of a snippet: meaning, default and where its choices come from. */
export interface SnippetArg {
  name: string;
  description: string;
  default: string;
  options: string[];
  /** A command listing the choices, one per line. */
  source: string;
}

/** A history entry with the result of its last run (history browser). */
export interface NotebookInfo {
  id: string;
  title: string;
  /** Seconds since the epoch. */
  modified: number;
}

export interface HistoryEntry {
  scope: string;
  command: string;
  cwd: string;
  count: number;
  lastUsed: number;
  lastCode: number | null;
  lastDurationMs: number | null;
  okCount: number;
  failCount: number;
}

export interface HistoryQuery {
  text?: string;
  /** Empty: every scope. */
  scopes?: string[];
  onlyOk?: boolean;
  cwd?: string;
  limit?: number;
}

export interface HistoryItem {
  command: string;
  count: number;
  lastUsed: number;
  score: number;
}

export interface RemoteEntry {
  name: string;
  path: string;
  kind: "dir" | "file" | "link" | "other";
  linkDir: boolean;
  size: number;
  mtime: number;
  mode: number;
}

export type TransferEvent =
  | { type: "progress"; done: number; total: number; file: string }
  | { type: "done" }
  | { type: "cancelled" }
  | { type: "failed"; message: string };

export type EditEvent =
  { type: "opened"; local: string } | { type: "uploaded" } | { type: "failed"; message: string };

export interface PlatformInfo {
  os: string;
  wsl: boolean;
  nativeDecorations: boolean;
  maximizeViaFullscreen: boolean;
  transparent: boolean;
}

export const ipc = {
  platformInfo: () => invoke<PlatformInfo>("platform_info"),
  listShells: () => invoke<ShellProfile[]>("list_shells"),

  spawnLocal(opts: SpawnLocal): Promise<string> {
    const { shellId, cwd, env, cols, rows } = opts;
    return invoke<string>("session_spawn_local", {
      shellId,
      cwd,
      env,
      cols,
      rows,
      ...channels(opts),
    });
  },

  spawnSsh(target: SshTarget, opts: SpawnCommon): Promise<string> {
    const { cols, rows } = opts;
    return invoke<string>("session_spawn_ssh", { target, cols, rows, ...channels(opts) });
  },

  promptReply: (id: string, value: string | null) =>
    invoke<void>("ssh_prompt_reply", { id, value }),
  sshConfigAliases: () => invoke<string[]>("ssh_config_aliases"),

  hostsList: () => invoke<Host[]>("hosts_list"),
  hostsSave: (host: Partial<Host>) => invoke<Host>("hosts_save", { host }),
  hostsDelete: (id: string) => invoke<void>("hosts_delete", { id }),
  foldersList: () => invoke<Folder[]>("folders_list"),
  foldersSave: (folder: Partial<Folder> & { path: string }) =>
    invoke<Folder>("folders_save", { folder }),
  foldersMove: (from: string, to: string) => invoke<void>("folders_move", { from, to }),
  foldersDelete: (path: string) => invoke<void>("folders_delete", { path }),
  foldersArrange: (paths: string[]) => invoke<void>("folders_arrange", { paths }),
  hostsArrange: (folder: string, ids: string[]) => invoke<void>("hosts_arrange", { folder, ids }),
  hostsSetFavorite: (id: string, favorite: boolean) =>
    invoke<void>("hosts_set_favorite", { id, favorite }),
  hostsImportSshConfig: () => invoke<number>("hosts_import_ssh_config"),
  metricsSubscribe(
    source: MetricsSource,
    intervalMs: number,
    procs: boolean,
    onEvent: (e: MetricsEvent) => void,
  ): Promise<string> {
    const ch = new Channel<MetricsEvent>();
    ch.onmessage = onEvent;
    return invoke<string>("metrics_subscribe", { source, intervalMs, procs, onEvent: ch });
  },
  metricsUnsubscribe: (id: string) => invoke<void>("metrics_unsubscribe", { id }),

  historyRecord: (scope: string, command: string, cwd: string) =>
    invoke<void>("history_record", { scope, command, cwd }),
  historySearch: (scope: string, prefix: string, cwd: string, limit: number) =>
    invoke<HistoryItem[]>("history_search", { scope, prefix, cwd, limit }),
  historyResult: (scope: string, command: string, cwd: string, code: number, durationMs: number) =>
    invoke<void>("history_result", { scope, command, cwd, code, durationMs }),
  historyBrowse: (query: HistoryQuery) => invoke<HistoryEntry[]>("history_browse", { query }),
  historyDelete: (scope: string, command: string) =>
    invoke<void>("history_delete", { scope, command }),
  historyImportLocal: () => invoke<number>("history_import_local"),
  historyImportRemote: (sessionId: string, scope: string) =>
    invoke<number>("history_import_remote", { sessionId, scope }),
  completePath: (sessionId: string | null, cwd: string, prefix: string) =>
    invoke<{ name: string; dir: boolean }[]>("complete_path", { sessionId, cwd, prefix }),
  sessionCwd: (id: string) => invoke<string | null>("session_cwd", { id }),
  notebooksList: () => invoke<NotebookInfo[]>("notebooks_list"),
  notebookLoad: (id: string) => invoke<string>("notebook_load", { id }),
  notebookSave: (id: string | null, content: string) =>
    invoke<string>("notebook_save", { id, content }),
  notebookDelete: (id: string) => invoke<void>("notebook_delete", { id }),
  captureChoices: (sessionId: string | null, cwd: string, command: string) =>
    invoke<string[]>("capture_choices", { sessionId, cwd, command }),
  listExecutables: (sessionId: string | null, path: string) =>
    invoke<string[]>("list_executables", { sessionId, path }),
  sshIntegrationBootstrap: (sessionId: string) =>
    invoke<string | null>("ssh_integration_bootstrap", { sessionId }),
  snippetsList: () => invoke<Snippet[]>("snippets_list"),
  snippetsSave: (snippet: Partial<Snippet>) => invoke<Snippet>("snippets_save", { snippet }),
  snippetsDelete: (id: string) => invoke<void>("snippets_delete", { id }),
  snippetsMarkUsed: (id: string) => invoke<void>("snippets_mark_used", { id }),

  sftpList: (sessionId: string, path: string) =>
    invoke<{ path: string; entries: RemoteEntry[] }>("sftp_list", { sessionId, path }),
  sftpMkdir: (sessionId: string, path: string) => invoke<void>("sftp_mkdir", { sessionId, path }),
  sftpRename: (sessionId: string, from: string, to: string) =>
    invoke<void>("sftp_rename", { sessionId, from, to }),
  sftpRemove: (sessionId: string, paths: string[]) =>
    invoke<void>("sftp_remove", { sessionId, paths }),
  sftpChmod: (sessionId: string, path: string, mode: number) =>
    invoke<void>("sftp_chmod", { sessionId, path, mode }),
  sftpDownload(
    sessionId: string,
    remote: string[],
    localDir: string | null,
    onEvent: (e: TransferEvent) => void,
  ) {
    const ch = new Channel<TransferEvent>();
    ch.onmessage = onEvent;
    return invoke<string>("sftp_download", { sessionId, remote, localDir, onEvent: ch });
  },
  sftpUpload(
    sessionId: string,
    local: string[],
    remoteDir: string,
    onEvent: (e: TransferEvent) => void,
  ) {
    const ch = new Channel<TransferEvent>();
    ch.onmessage = onEvent;
    return invoke<string>("sftp_upload", { sessionId, local, remoteDir, onEvent: ch });
  },
  /** Copies on the server into `remoteDir`, in the background like a transfer. */
  sftpCopy(
    sessionId: string,
    paths: string[],
    remoteDir: string,
    onEvent: (e: TransferEvent) => void,
  ) {
    const ch = new Channel<TransferEvent>();
    ch.onmessage = onEvent;
    return invoke<string>("sftp_copy", { sessionId, paths, remoteDir, onEvent: ch });
  },
  sftpRead: (sessionId: string, path: string, max?: number) =>
    invoke<{ text: string; size: number; truncated: boolean; binary: boolean }>("sftp_read", {
      sessionId,
      path,
      max,
    }),
  /** [resolved path, is a folder], or null when nothing is there. */
  sftpStat: (sessionId: string, path: string) =>
    invoke<[string, boolean] | null>("sftp_stat", { sessionId, path }),
  transferCancel: (id: string) => invoke<void>("transfer_cancel", { id }),
  sftpEdit(
    sessionId: string,
    file: { path: string; name: string },
    onEvent: (e: EditEvent) => void,
  ) {
    const ch = new Channel<EditEvent>();
    ch.onmessage = onEvent;
    return invoke<string>("sftp_edit", { sessionId, file, onEvent: ch });
  },
  sftpEditStop: (id: string) => invoke<void>("sftp_edit_stop", { id }),

  vaultStatus: () => invoke<VaultStatus>("vault_status"),
  vaultCreate: (password: string) => invoke<void>("vault_create", { password }),
  vaultUnlock: (password: string) => invoke<void>("vault_unlock", { password }),
  vaultLock: () => invoke<void>("vault_lock"),
  vaultChangePassword: (old: string, next: string) =>
    invoke<void>("vault_change_password", { old, new: next }),
  vaultReset: () => invoke<void>("vault_reset"),
  vaultSetAutoLock: (minutes: number) => invoke<void>("vault_set_auto_lock", { minutes }),

  hostsSetSecret: (id: string, kind: "password" | "passphrase", value: string | null) =>
    invoke<void>("hosts_set_secret", { id, kind, value }),

  write: (id: string, data: string) => invoke<void>("session_write", { id, data }),
  resize: (id: string, cols: number, rows: number) =>
    invoke<void>("session_resize", { id, cols, rows }),
  close: (id: string) => invoke<void>("session_close", { id }),

  loadConfig: () => invoke<unknown>("config_load"),
  saveConfig: (config: Config) => invoke<void>("config_save", { config }),
  userThemes: () => invoke<unknown[]>("themes_list_user"),
  configDir: () => invoke<string>("config_dir"),
  vncConnect(
    target: VncTarget,
    password: string | null,
    onFrame: (buf: ArrayBuffer) => void,
    onEvent: (e: VncEvent) => void,
  ): Promise<VncOpened> {
    const frames = new Channel<ArrayBuffer>();
    frames.onmessage = onFrame;
    const events = new Channel<VncEvent>();
    events.onmessage = onEvent;
    return invoke<VncOpened>("vnc_connect", { target, password, onFrame: frames, onEvent: events });
  },
  vncKey: (id: string, keysym: number, down: boolean) =>
    invoke<void>("vnc_key", { id, keysym, down }),
  vncPointer: (id: string, buttons: number, x: number, y: number) =>
    invoke<void>("vnc_pointer", { id, buttons, x, y }),
  vncClipboard: (id: string, text: string) => invoke<void>("vnc_clipboard", { id, text }),
  vncRefresh: (id: string, width: number, height: number) =>
    invoke<void>("vnc_refresh", { id, width, height }),
  vncClose: (id: string) => invoke<void>("vnc_close", { id }),
  /** Takes (or gives back) the whole keyboard, system shortcuts included; Linux only. */
  keyboardGrab: (on: boolean) => invoke<void>("keyboard_grab", { on }),
  stateLoad: <T>(name: string) => invoke<T | null>("state_load", { name }),
  stateSave: (name: string, data: unknown) => invoke<void>("state_save", { name, data }),
  fileReadText: (path: string) => invoke<string>("file_read_text", { path }),
  fileWriteText: (path: string, text: string) => invoke<void>("file_write_text", { path, text }),
  dbConnect: (
    target: DbTarget,
    password: string | null,
    remember: boolean,
    onEvent: (e: DbEvent) => void,
  ) => {
    const ch = new Channel<DbEvent>();
    ch.onmessage = onEvent;
    return invoke<{ id: string } & DbInfo>("db_connect", {
      target,
      password,
      remember,
      onEvent: ch,
    });
  },
  dbQuery: (id: string, sql: string, maxRows?: number) =>
    invoke<DbQueryOutput>("db_query", { id, sql, maxRows }),
  dbCancel: (id: string) => invoke<void>("db_cancel", { id }),
  dbSchema: (id: string) => invoke<DbSchema>("db_schema", { id }),
  dbClose: (id: string) => invoke<void>("db_close", { id }),
  dbParseUrl: (url: string) =>
    invoke<{
      host: string;
      port: number;
      user: string;
      password: string | null;
      database: string;
      sslMode: DbSslMode;
    }>("db_parse_url", { url }),
  sessionTypePassword: (id: string, hostId: string) =>
    invoke<void>("session_type_password", { id, hostId }),
  fileAppendText: (path: string, text: string) => invoke<void>("file_append_text", { path, text }),
};

/** True when running inside the Tauri webview (false in a plain browser via `npm run dev`). */
export const inTauri = typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
