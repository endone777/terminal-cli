import {
  CheckCircle2,
  Database,
  FolderOpen,
  Loader2,
  Monitor,
  Server,
  ShieldAlert,
} from "lucide-react";
import { useState } from "react";

import { formatError, useT, type Key } from "@/i18n";
import {
  ipc,
  type AuthMethod,
  type DbHostOptions,
  type DbSslMode,
  type Host,
  type HostKind,
} from "@/lib/ipc";
import { useVault } from "@/stores/vault";
import { useTheme } from "@/stores/settings";
import { hostLabel, useHosts } from "@/stores/hosts";
import { useEscape } from "@/lib/escape";
import { dbTestTarget } from "./dbTestTarget";

const AUTH: { value: AuthMethod; label: Key }[] = [
  { value: "auto", label: "hosts.auth.auto" },
  { value: "password", label: "hosts.auth.password" },
  { value: "key", label: "hosts.auth.key" },
  { value: "agent", label: "hosts.auth.agent" },
];

const KINDS: { value: HostKind; label: Key; icon: typeof Server; port: number }[] = [
  { value: "ssh", label: "hosts.kind.ssh", icon: Server, port: 22 },
  { value: "sftp", label: "hosts.kind.sftp", icon: FolderOpen, port: 22 },
  { value: "vnc", label: "hosts.kind.vnc", icon: Monitor, port: 5900 },
  { value: "postgres", label: "hosts.kind.postgres", icon: Database, port: 5432 },
];

const SSL_MODES: { value: DbSslMode; label: Key }[] = [
  { value: "prefer", label: "db.ssl.prefer" },
  { value: "require", label: "db.ssl.require" },
  { value: "verify-full", label: "db.ssl.verifyFull" },
  { value: "disable", label: "db.ssl.disable" },
];

const field =
  "w-full rounded-lg border border-line bg-bg px-2.5 py-1.5 text-fg outline-none transition focus:border-accent focus:ring-3 focus:ring-accent/20";

export function HostEditor() {
  const editing = useHosts((s) => s.editing);
  if (!editing) return null;
  return <Editor key={editing.id ?? "new"} initial={editing} />;
}

function Editor({ initial }: { initial: Partial<Host> }) {
  const t = useT();
  const hosts = useHosts((s) => s.hosts);
  const theme = useTheme();
  const [h, setH] = useState<Partial<Host>>({
    port: 22,
    kind: "ssh",
    auth: "auto",
    group: "",
    user: "",
    notes: "",
    ...initial,
  });
  const [password, setPassword] = useState("");
  const [forgetPassword, setForgetPassword] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const isNew = !initial.id;
  // Live from the store: a vault reset meanwhile drops the saved password.
  const stored = initial.id ? hosts.find((x) => x.id === initial.id) : undefined;
  const passwordSaved = stored ? stored.passwordSaved : !!initial.passwordSaved;

  const set = <K extends keyof Host>(k: K, v: Host[K] | undefined) =>
    setH((p) => ({ ...p, [k]: v }));
  const kind = KINDS.find((k) => k.value === (h.kind ?? "ssh")) ?? KINDS[0];
  const vnc = kind.value === "vnc";
  const pg = kind.value === "postgres";
  const opt = (h.options ?? {}) as DbHostOptions;
  const setOpt = (patch: DbHostOptions) =>
    setH((p) => ({ ...p, options: { ...(p.options ?? {}), ...patch } }));
  const [test, setTest] = useState<{ busy: boolean; ok?: string; error?: string }>({
    busy: false,
  });

  /** A pasted postgres:// URL fills the form. */
  const fromUrl = async (text: string) => {
    if (!/^postgres(ql)?:\/\//i.test(text.trim())) return false;
    try {
      const u = await ipc.dbParseUrl(text);
      setH((p) => ({
        ...p,
        kind: "postgres",
        host: u.host,
        port: u.port,
        user: u.user || p.user,
        name: p.name || (u.database ? `${u.database}@${u.host}` : u.host),
        options: { ...(p.options ?? {}), database: u.database, sslMode: u.sslMode },
      }));
      if (u.password) setPassword(u.password);
      return true;
    } catch {
      return false;
    }
  };

  const testConnection = async () => {
    if (test.busy) return;
    setTest({ busy: true });
    try {
      // Tests what the form shows now, unsaved edits included.
      const { target, password: typed } = dbTestTarget(h, password, {
        id: initial.id,
        passwordSaved,
        forgetPassword,
      });
      // The saved password sits in the vault: unlock it here, the backend can't ask.
      if (target.type === "direct" && target.savedPasswordOf) {
        await useVault.getState().ensureUnlocked();
      }
      const r = await ipc.dbConnect(target, typed, false, (e) => {
        // Nothing here answers questions (a jump host's prompts): decline instead of hanging.
        if (e.type === "prompt") void ipc.promptReply(e.id, null);
      });
      void ipc.dbClose(r.id);
      setTest({
        busy: false,
        ok: t("db.testOk", {
          version: r.serverVersion.split(" ")[0],
          tls: r.tls ? "TLS" : t("db.noTls"),
        }),
      });
    } catch (e) {
      setTest({ busy: false, error: formatError(e) });
    }
  };
  // Switching the kind moves a default port along (22 ↔ 5900).
  const setKind = (next: HostKind) =>
    setH((p) => {
      const port = KINDS.some((k) => k.port === p.port)
        ? KINDS.find((k) => k.value === next)!.port
        : p.port;
      return { ...p, kind: next, port };
    });
  const close = () => useHosts.getState().edit(null);

  useEscape(close);

  const folders = useHosts((s) => s.folders);
  const groups = [...new Set([...folders.map((f) => f.path), ...hosts.map((x) => x.group)])]
    .filter(Boolean)
    .sort();
  // A VNC host tunnels through an SSH host; an SSH host jumps through one too.
  const jumpCandidates = hosts.filter(
    (x) => x.id !== initial.id && x.kind !== "vnc" && x.kind !== "postgres",
  );
  const colors = [
    null,
    theme.ui.accent,
    theme.ui.accent2,
    theme.ui.success,
    theme.ui.warning,
    theme.ui.danger,
  ];

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    // Enter in a field submits again while the first save is still running.
    if (saving) return;
    setSaving(true);
    setError(null);
    try {
      const saved = await useHosts
        .getState()
        .save({ ...h, name: h.name?.trim() || h.host?.trim() });
      // A retry after an error below updates this host instead of adding another.
      setH((p) => ({ ...p, id: saved.id }));
      // Saving a password needs the vault: set it up or unlock it first.
      if (password) {
        // A "forgot master password" reset in this dialog goes on to create a new
        // vault and still resolves this request, so the typed password is kept.
        if (!(await useVault.getState().ensureUnlocked())) {
          await useHosts.getState().load();
          setError(t("hosts.passwordNotSaved"));
          return;
        }
        await ipc.hostsSetSecret(saved.id, "password", password);
      } else if (forgetPassword) await ipc.hostsSetSecret(saved.id, "password", null);
      await useHosts.getState().load();
      close();
    } catch (err) {
      setError(formatError(err));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-40 flex items-start justify-center overflow-y-auto dialog-backdrop py-[8vh]"
      onMouseDown={close}
    >
      <form
        onSubmit={submit}
        onMouseDown={(e) => e.stopPropagation()}
        className="animate-pop w-[min(520px,94vw)] dialog-card bg-surface p-5"
      >
        <div className="flex items-center gap-3">
          <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-accent/15 text-accent">
            <kind.icon size={18} />
          </div>
          <h2 className="text-[15px] font-semibold tracking-tight text-fg">
            {isNew ? t("hosts.new") : t("hosts.editTitle", { name: hostLabel(initial as Host) })}
          </h2>
        </div>

        <div className="mt-4 flex gap-1 rounded-lg bg-bg p-1">
          {KINDS.map((k) => (
            <button
              type="button"
              key={k.value}
              onClick={() => setKind(k.value)}
              className={`flex flex-1 items-center justify-center gap-1.5 rounded-md py-1.5 text-xs transition ${
                kind.value === k.value ? "bg-surface-2 text-fg shadow" : "text-muted hover:text-fg"
              }`}
            >
              <k.icon size={13} />
              {t(k.label)}
            </button>
          ))}
        </div>
        {kind.value === "sftp" && (
          <p className="mt-2 text-[11px] text-muted">{t("hosts.kind.sftpHint")}</p>
        )}
        {pg && (
          <p className="mt-2 flex items-center gap-1.5 text-[11px] text-muted">
            <CheckCircle2 size={12} className="text-ok" />
            {t("db.driverBuiltIn")}
          </p>
        )}

        <div className="mt-4 grid grid-cols-6 gap-3">
          <Field label={t("hosts.field.host")} className="col-span-4">
            <input
              autoFocus
              required
              value={h.host ?? ""}
              onChange={(e) => set("host", e.target.value)}
              // A typed postgres://… URL is read when leaving the field (pasted: at once).
              onBlur={(e) => void fromUrl(e.target.value)}
              onPaste={(e) => {
                const text = e.clipboardData.getData("text");
                if (/^postgres(ql)?:\/\//i.test(text.trim())) {
                  e.preventDefault();
                  void fromUrl(text);
                }
              }}
              className={field}
              placeholder={pg ? t("db.hostPlaceholder") : "example.com"}
            />
          </Field>
          <Field label={t("hosts.field.port")} className="col-span-2">
            <input
              type="number"
              min={1}
              max={65535}
              value={h.port ?? kind.port}
              onChange={(e) => set("port", Number(e.target.value) || kind.port)}
              className={field}
            />
          </Field>
          <Field label={t("hosts.field.name")} className="col-span-3">
            <input
              value={h.name ?? ""}
              onChange={(e) => set("name", e.target.value)}
              className={field}
              placeholder={h.host || "my-server"}
            />
          </Field>
          {!vnc && (
            <Field label={t("hosts.field.user")} className="col-span-3">
              <input
                value={h.user ?? ""}
                onChange={(e) => set("user", e.target.value)}
                className={field}
                placeholder={pg ? "postgres" : t("hosts.field.userPlaceholder")}
              />
            </Field>
          )}
          {pg && (
            <>
              <Field label={t("db.field.database")} className="col-span-3">
                <input
                  value={opt.database ?? ""}
                  onChange={(e) => setOpt({ database: e.target.value })}
                  className={field}
                  placeholder="postgres"
                />
              </Field>
              <Field label={t("db.field.ssl")} className="col-span-3">
                <select
                  value={opt.sslMode ?? "prefer"}
                  onChange={(e) => setOpt({ sslMode: e.target.value as DbSslMode })}
                  className={field}
                >
                  {SSL_MODES.map((m) => (
                    <option key={m.value} value={m.value}>
                      {t(m.label)}
                    </option>
                  ))}
                </select>
              </Field>
              <label className="col-span-6 -mt-1 flex items-center gap-2 text-xs text-fg">
                <input
                  type="checkbox"
                  checked={!!opt.readOnly}
                  onChange={(e) => setOpt({ readOnly: e.target.checked })}
                />
                {t("db.field.readOnly")}
                <span className="text-muted">{t("db.field.readOnlyHint")}</span>
              </label>
            </>
          )}
          <Field label={t("hosts.field.group")} className="col-span-3">
            <input
              list="host-groups"
              value={h.group ?? ""}
              onChange={(e) => set("group", e.target.value)}
              className={field}
              placeholder={t("hosts.field.groupPlaceholder")}
            />
            <datalist id="host-groups">
              {groups.map((g) => (
                <option key={g} value={g} />
              ))}
            </datalist>
          </Field>
          <Field
            label={t(vnc ? "hosts.field.vncVia" : pg ? "db.field.via" : "hosts.field.jump")}
            className="col-span-3"
          >
            <select
              value={h.jumpHostId ?? ""}
              onChange={(e) => set("jumpHostId", e.target.value || null)}
              className={field}
            >
              <option value="">{t("common.none")}</option>
              {jumpCandidates.map((j) => (
                <option key={j.id} value={j.id}>
                  {hostLabel(j)}
                </option>
              ))}
            </select>
          </Field>
          {vnc && !h.jumpHostId && (
            <p className="col-span-6 -mt-1 flex items-start gap-1.5 rounded-md bg-warn/10 px-2 py-1.5 text-[11px] text-warn">
              <ShieldAlert size={13} className="mt-px shrink-0" />
              {t("hosts.field.vncDirect")}
            </p>
          )}
          {!vnc && !pg && (
            <Field label={t("hosts.field.auth")} className="col-span-6">
              <select
                value={h.auth}
                onChange={(e) => set("auth", e.target.value as AuthMethod)}
                className={field}
              >
                {AUTH.map((a) => (
                  <option key={a.value} value={a.value}>
                    {t(a.label)}
                  </option>
                ))}
              </select>
            </Field>
          )}
          {!vnc && !pg && (h.auth === "key" || h.auth === "auto") && (
            <Field
              label={t(h.auth === "key" ? "hosts.field.key" : "hosts.field.keyOptional")}
              className="col-span-6"
            >
              <input
                required={h.auth === "key"}
                value={h.keyPath ?? ""}
                onChange={(e) => set("keyPath", e.target.value || null)}
                className={`${field} font-mono`}
                placeholder="~/.ssh/id_ed25519"
              />
            </Field>
          )}
          {(vnc || pg || h.auth === "password" || h.auth === "auto") && (
            <Field
              label={t(vnc ? "hosts.field.vncPassword" : "hosts.field.password")}
              className="col-span-6"
            >
              {passwordSaved && !forgetPassword && !password ? (
                <div className="flex items-center gap-2">
                  <span className="flex-1 text-muted">{t("hosts.field.passwordSaved")}</span>
                  <button
                    type="button"
                    className="text-xs text-accent hover:underline"
                    onClick={() => setForgetPassword(true)}
                  >
                    {t("hosts.field.forget")}
                  </button>
                </div>
              ) : (
                <input
                  type="password"
                  autoComplete="new-password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  className={field}
                  placeholder={t("hosts.field.passwordPlaceholder")}
                />
              )}
            </Field>
          )}
          <Field label={t("hosts.field.color")} className="col-span-6">
            <div className="flex gap-2">
              {colors.map((c) => (
                <button
                  type="button"
                  key={c ?? "none"}
                  onClick={() => set("color", c)}
                  className={`h-6 w-6 rounded-full border-2 ${h.color === c || (!h.color && !c) ? "border-fg" : "border-transparent"}`}
                  style={{ background: c ?? "var(--ui-surface-2)" }}
                  title={c ?? t("hosts.field.colorDefault")}
                />
              ))}
            </div>
          </Field>
          <Field label={t("hosts.field.notes")} className="col-span-6">
            <textarea
              rows={2}
              value={h.notes ?? ""}
              onChange={(e) => set("notes", e.target.value)}
              className={`${field} resize-none`}
            />
          </Field>
        </div>

        {error && <p className="mt-3 rounded-md bg-bad/15 px-3 py-2 text-xs text-bad">{error}</p>}
        {test.ok && <p className="mt-3 rounded-md bg-ok/15 px-3 py-2 text-xs text-ok">{test.ok}</p>}
        {test.error && (
          <p className="mt-3 rounded-md bg-bad/15 px-3 py-2 text-xs text-bad">{test.error}</p>
        )}

        <div className="mt-5 flex justify-end gap-2">
          {pg && (
            <button
              type="button"
              disabled={test.busy || !h.host}
              className="mr-auto flex items-center gap-1.5 rounded-md border border-line px-3 py-1.5 text-fg hover:bg-surface-2 disabled:opacity-50"
              onClick={() => void testConnection()}
            >
              {test.busy && <Loader2 size={13} className="animate-spin" />}
              {t("db.test")}
            </button>
          )}
          <button
            type="button"
            className="rounded-lg px-3 py-1.5 text-muted hover:bg-surface-2 hover:text-fg"
            onClick={close}
          >
            {t("common.cancel")}
          </button>
          <button
            type="submit"
            disabled={saving}
            className="rounded-md bg-accent px-3 py-1.5 font-medium text-bg hover:opacity-90 disabled:opacity-50"
          >
            {isNew ? t("hosts.add") : t("common.save")}
          </button>
        </div>
      </form>
    </div>
  );
}

function Field({
  label,
  className,
  children,
}: {
  label: string;
  className?: string;
  children: React.ReactNode;
}) {
  return (
    <label className={`block ${className ?? ""}`}>
      <span className="mb-1 block text-xs text-muted">{label}</span>
      {children}
    </label>
  );
}
