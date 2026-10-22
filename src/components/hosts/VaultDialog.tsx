import { KeyRound, LockKeyhole } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { formatError, useT } from "@/i18n";
import { ipc } from "@/lib/ipc";
import { useHosts } from "@/stores/hosts";
import { useUi } from "@/stores/ui";
import { useVault, type VaultDialogMode } from "@/stores/vault";

const MIN_LENGTH = 8;
const field =
  "w-full rounded-md border border-line bg-bg px-3 py-2 text-fg outline-none focus:border-accent";

export function VaultDialog() {
  const mode = useVault((s) => s.dialog);
  if (!mode) return null;
  return <VaultForm key={mode} mode={mode} />;
}

function VaultForm({ mode }: { mode: VaultDialogMode }) {
  const t = useT();
  const [current, setCurrent] = useState("");
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const first = useRef<HTMLInputElement>(null);
  const close = (ok: boolean) => useVault.getState().closeDialog(ok);

  useEffect(() => first.current?.focus(), []);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !busy) close(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  const choosing = mode === "create" || mode === "change";
  const tooShort = choosing && password.length > 0 && password.length < MIN_LENGTH;
  const mismatch = choosing && confirm.length > 0 && confirm !== password;
  const canSubmit =
    !busy &&
    (mode === "unlock"
      ? password.length > 0
      : password.length >= MIN_LENGTH &&
        confirm === password &&
        (mode === "create" || current.length > 0));

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!canSubmit) return;
    setBusy(true);
    setError(null);
    try {
      if (mode === "create") await ipc.vaultCreate(password);
      else if (mode === "unlock") await ipc.vaultUnlock(password);
      else await ipc.vaultChangePassword(current, password);
      close(true);
    } catch (err) {
      setError(formatError(err));
      setBusy(false);
      if (mode === "unlock") {
        setPassword("");
        first.current?.focus();
      }
    }
  };

  const forgot = async () => {
    const ok = await useUi.getState().askConfirm({
      title: t("vault.resetTitle"),
      detail: t("vault.resetText"),
      confirmLabel: t("vault.reset"),
    });
    if (!ok) return;
    await ipc.vaultReset();
    await useHosts.getState().load();
    // After a reset, offer to set a new master password right away.
    await useVault.getState().refresh();
    useVault.getState().closeDialog(false);
    void useVault.getState().openDialog("create");
  };

  const title = t(
    mode === "create"
      ? "vault.createTitle"
      : mode === "unlock"
        ? "vault.unlockTitle"
        : "vault.changeTitle",
  );
  const text =
    mode === "create" ? t("vault.createText") : mode === "unlock" ? t("vault.unlockText") : null;
  const submitLabel = busy
    ? t("vault.working")
    : t(mode === "create" ? "vault.create" : mode === "unlock" ? "prompt.unlock" : "vault.change");

  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center bg-black/40 pt-[14vh]">
      <form
        onSubmit={submit}
        className="animate-pop w-[min(440px,92vw)] rounded-xl border border-line bg-surface p-5 shadow-2xl"
      >
        <div className="flex items-center gap-3">
          <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-accent/15 text-accent">
            {mode === "unlock" ? <LockKeyhole size={18} /> : <KeyRound size={18} />}
          </div>
          <h2 className="text-sm font-semibold text-fg">{title}</h2>
        </div>
        {text && <p className="mt-3 text-muted">{text}</p>}

        <div className="mt-4 space-y-3">
          {mode === "change" && (
            <Labeled label={t("vault.current")}>
              <input
                ref={first}
                type="password"
                autoComplete="current-password"
                value={current}
                onChange={(e) => setCurrent(e.target.value)}
                className={field}
              />
            </Labeled>
          )}
          <Labeled label={mode === "change" ? t("vault.new") : t("vault.password")}>
            <input
              ref={mode === "change" ? undefined : first}
              type="password"
              autoComplete={mode === "unlock" ? "current-password" : "new-password"}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              className={field}
            />
          </Labeled>
          {tooShort && <p className="text-xs text-warn">{t("vault.tooShort")}</p>}
          {choosing && (
            <Labeled label={t("vault.confirm")}>
              <input
                type="password"
                autoComplete="new-password"
                value={confirm}
                onChange={(e) => setConfirm(e.target.value)}
                className={field}
              />
            </Labeled>
          )}
          {mismatch && <p className="text-xs text-bad">{t("vault.mismatch")}</p>}
          {error && <p className="rounded-md bg-bad/15 px-3 py-2 text-xs text-bad">{error}</p>}
        </div>

        <div className="mt-5 flex items-center gap-2">
          {mode === "unlock" && (
            <button
              type="button"
              className="text-xs text-muted hover:text-fg hover:underline"
              onClick={() => void forgot()}
            >
              {t("vault.forgot")}
            </button>
          )}
          <div className="flex-1" />
          <button
            type="button"
            disabled={busy}
            className="rounded-md px-3 py-1.5 text-muted hover:bg-surface-2 hover:text-fg"
            onClick={() => close(false)}
          >
            {t("common.cancel")}
          </button>
          <button
            type="submit"
            disabled={!canSubmit}
            className="rounded-md bg-accent px-3 py-1.5 font-medium text-bg hover:opacity-90 disabled:opacity-50"
          >
            {submitLabel}
          </button>
        </div>
      </form>
    </div>
  );
}

function Labeled({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <label className="block">
      <span className="mb-1 block text-xs text-muted">{label}</span>
      {children}
    </label>
  );
}
