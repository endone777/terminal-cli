import { KeyRound, LockKeyhole, ShieldAlert, ShieldQuestion, Smartphone } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { useT } from "@/i18n";
import { terminals } from "@/lib/terminals";
import { useVault } from "@/stores/vault";
import { useUi, type PendingPrompt } from "@/stores/ui";

/** Shows the oldest pending connection question. */
export function PromptDialog() {
  const prompt = useUi((s) => s.prompts[0]);
  if (!prompt) return null;
  return <PromptView key={prompt.key} prompt={prompt} />;
}

const btn = "rounded-md px-3 py-1.5 transition";
const primary = `${btn} bg-accent font-medium text-bg hover:opacity-90`;
const secondary = `${btn} text-muted hover:bg-surface-2 hover:text-fg`;
const danger = `${btn} bg-bad font-medium text-white hover:opacity-90`;
const field =
  "w-full rounded-md border border-line bg-bg px-3 py-2 text-fg outline-none focus:border-accent";

function PromptView({ prompt }: { prompt: PendingPrompt }) {
  const t = useT();
  const { request: r } = prompt;
  const [values, setValues] = useState<string[]>(() =>
    r.kind === "keyboardInteractive" ? r.prompts.map(() => "") : [""],
  );
  const [remember, setRemember] = useState(false);
  const firstInput = useRef<HTMLInputElement>(null);
  const firstButton = useRef<HTMLButtonElement>(null);

  const reply = (value: string | null, rememberIt = false) => {
    useUi.getState().answer(prompt.key, { value, remember: rememberIt });
    terminals.get(prompt.paneId)?.focus();
    // The backend may have just unlocked the vault.
    if (r.kind === "masterPassword") setTimeout(() => void useVault.getState().refresh(), 1500);
  };
  const cancel = () => reply(null);

  useEffect(() => {
    (firstInput.current ?? firstButton.current)?.focus();
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        cancel();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  const secretForm = (label: string, icon: React.ReactNode, detail: string) => (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        reply(values[0], remember);
      }}
    >
      <Header icon={icon} title={label} subtitle={prompt.title} />
      <p className="mt-1 truncate font-mono text-xs text-muted" title={detail}>
        {detail}
      </p>
      <input
        ref={firstInput}
        type="password"
        autoComplete="off"
        value={values[0]}
        onChange={(e) => setValues([e.target.value])}
        className={`${field} mt-4`}
      />
      {prompt.canRemember && (
        <label className="mt-3 flex items-center gap-2 text-muted select-none">
          <input
            type="checkbox"
            checked={remember}
            onChange={(e) => setRemember(e.target.checked)}
            className="accent-[var(--ui-accent)]"
          />
          {t("prompt.remember")}
        </label>
      )}
      <Buttons>
        <button type="button" className={secondary} onClick={cancel}>
          {t("common.cancel")}
        </button>
        <button type="submit" className={primary}>
          {t("common.connect")}
        </button>
      </Buttons>
    </form>
  );

  let body: React.ReactNode;
  switch (r.kind) {
    case "masterPassword":
      body = (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            reply(values[0]);
          }}
        >
          <Header
            icon={<LockKeyhole size={18} />}
            title={t("prompt.master")}
            subtitle={prompt.title}
          />
          <p className="mt-3 text-muted">{t("prompt.masterText")}</p>
          {r.attempt > 0 && <p className="mt-2 text-xs text-bad">{t("prompt.masterWrong")}</p>}
          <input
            ref={firstInput}
            type="password"
            autoComplete="current-password"
            value={values[0]}
            onChange={(e) => setValues([e.target.value])}
            className={`${field} mt-4`}
          />
          <Buttons>
            <button type="button" className={secondary} onClick={cancel}>
              {t("prompt.skip")}
            </button>
            <button type="submit" className={primary} disabled={!values[0]}>
              {t("prompt.unlock")}
            </button>
          </Buttons>
        </form>
      );
      break;
    case "password":
      body = secretForm(t("prompt.password"), <KeyRound size={18} />, `${r.user}@${r.host}`);
      break;
    case "passphrase":
      body = secretForm(t("prompt.passphrase"), <KeyRound size={18} />, r.keyPath);
      break;
    case "keyboardInteractive":
      body = (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            reply(JSON.stringify(values));
          }}
        >
          <Header
            icon={<Smartphone size={18} />}
            title={r.name || t("prompt.verification")}
            subtitle={`${prompt.title} · ${r.host}`}
          />
          {r.instructions && (
            <p className="mt-2 whitespace-pre-wrap text-muted">{r.instructions}</p>
          )}
          <div className="mt-4 space-y-3">
            {r.prompts.map((p, i) => (
              <label key={i} className="block">
                <span className="mb-1 block text-xs text-muted">{p.prompt.trim()}</span>
                <input
                  ref={i === 0 ? firstInput : undefined}
                  type={p.echo ? "text" : "password"}
                  autoComplete="one-time-code"
                  value={values[i]}
                  onChange={(e) => setValues(values.map((v, j) => (j === i ? e.target.value : v)))}
                  className={field}
                />
              </label>
            ))}
          </div>
          <Buttons>
            <button type="button" className={secondary} onClick={cancel}>
              {t("common.cancel")}
            </button>
            <button type="submit" className={primary}>
              {t("common.continue")}
            </button>
          </Buttons>
        </form>
      );
      break;
    case "hostKeyUnknown":
      body = (
        <>
          <Header
            icon={<ShieldQuestion size={18} />}
            title={t("prompt.unknownHost")}
            subtitle={`${r.host}${r.port !== 22 ? `:${r.port}` : ""}`}
          />
          <p className="mt-3 text-muted">{t("prompt.unknownHostText")}</p>
          <Fingerprint algorithm={r.algorithm} fingerprint={r.fingerprint} />
          <Buttons>
            <button className={secondary} onClick={cancel}>
              {t("common.cancel")}
            </button>
            <button className={secondary} onClick={() => reply("once")}>
              {t("prompt.connectOnce")}
            </button>
            <button ref={firstButton} className={primary} onClick={() => reply("save")}>
              {t("prompt.trustSave")}
            </button>
          </Buttons>
        </>
      );
      break;
    case "hostKeyChanged":
      body = (
        <>
          <Header
            icon={<ShieldAlert size={18} className="text-bad" />}
            title={t("prompt.hostKeyChanged")}
            subtitle={`${r.host}${r.port !== 22 ? `:${r.port}` : ""}`}
          />
          <p className="mt-3 text-fg/90">{t("prompt.hostKeyChangedText", { line: r.line })}</p>
          <Fingerprint algorithm={r.algorithm} fingerprint={r.fingerprint} />
          <Buttons>
            <button className={danger} onClick={() => reply("once")}>
              {t("prompt.connectAnyway")}
            </button>
            <button ref={firstButton} className={primary} onClick={cancel}>
              {t("common.cancel")}
            </button>
          </Buttons>
        </>
      );
      break;
  }

  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center bg-black/40 pt-[14vh]">
      <div className="animate-pop w-[min(480px,92vw)] rounded-xl border border-line bg-surface p-5 shadow-2xl">
        {body}
      </div>
    </div>
  );
}

function Header({
  icon,
  title,
  subtitle,
}: {
  icon: React.ReactNode;
  title: string;
  subtitle: string;
}) {
  return (
    <div className="flex items-center gap-3">
      <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-accent/15 text-accent">
        {icon}
      </div>
      <div className="min-w-0">
        <h2 className="text-sm font-semibold text-fg">{title}</h2>
        <p className="truncate text-xs text-muted">{subtitle}</p>
      </div>
    </div>
  );
}

function Fingerprint({ algorithm, fingerprint }: { algorithm: string; fingerprint: string }) {
  return (
    <div className="mt-3 rounded-lg bg-bg p-3 font-mono text-xs select-text">
      <div className="text-muted">{algorithm}</div>
      <div className="mt-1 break-all text-fg">{fingerprint}</div>
    </div>
  );
}

function Buttons({ children }: { children: React.ReactNode }) {
  return <div className="mt-5 flex justify-end gap-2">{children}</div>;
}
