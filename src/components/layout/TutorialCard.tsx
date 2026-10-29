import { Check, GraduationCap, X } from "lucide-react";
import { useEffect, useRef } from "react";

import { useT, type Key } from "@/i18n";
import { actionKeys, actions } from "@/lib/actions";
import { comboLabel } from "@/lib/keymap";
import { applyCommand } from "@/lib/snippets";
import { snapshot, STEPS, useTutorial, type Snapshot } from "@/lib/tutorial";

/** The tutorial's card in the corner; it never takes focus from the terminal. */
export function TutorialCard() {
  const t = useT();
  const { step, passed } = useTutorial();
  const current = step === null ? null : STEPS[step];
  const seen = useRef<Snapshot[]>([]);

  // Watch for the step being done.
  useEffect(() => {
    if (step === null || !current?.done) return;
    const base = snapshot();
    seen.current = [base];
    let advance: ReturnType<typeof setTimeout> | undefined;
    const timer = setInterval(() => {
      const now = snapshot();
      seen.current.push(now);
      if (seen.current.length > 300) seen.current.splice(1, 100);
      if (current.done!(now, base, seen.current)) {
        clearInterval(timer);
        useTutorial.getState().pass();
        advance = setTimeout(() => useTutorial.getState().go(step + 1), 1100);
      }
    }, 350);
    return () => {
      clearInterval(timer);
      clearTimeout(advance);
    };
  }, [step, current]);

  if (step === null || !current) return null;
  const tut = useTutorial.getState();
  const last = step === STEPS.length - 1;
  const keep = (e: React.MouseEvent) => e.preventDefault();
  const show = () => {
    if (current.type) applyCommand(current.type, false);
    if (current.demo) actions.find((a) => a.id === current.demo)?.run();
  };
  const keys = (current.keys ?? [])
    .map((id) => actions.find((a) => a.id === id))
    .filter((a) => a && actionKeys(a).length)
    .map((a) => comboLabel(actionKeys(a!)[0]));

  const btn = "rounded-lg px-3 py-1.5 text-xs transition";
  return (
    <div
      className="animate-pop ui-chrome fixed right-4 bottom-10 z-30 w-[min(360px,calc(100vw-2rem))] overflow-hidden rounded-2xl border border-line bg-surface p-4 pt-[18px] shadow-[0_16px_48px_-12px_rgb(0_0_0/0.55)]"
      onMouseDown={keep}
    >
      <div className="absolute inset-x-0 top-0 h-0.5 bg-line/60">
        <div
          className="h-full bg-accent transition-[width] duration-300"
          style={{ width: `${((step + (passed ? 1 : 0)) / STEPS.length) * 100}%` }}
        />
      </div>
      <div className="mb-2.5 flex items-center gap-2 text-[11px] text-muted">
        <span className="flex h-6 w-6 items-center justify-center rounded-lg bg-accent/15 text-accent">
          <GraduationCap size={14} />
        </span>
        <span className="font-medium">{t("tutorial.title")}</span>
        <span className="tabular-nums">
          {step + 1} / {STEPS.length}
        </span>
        <div className="flex-1" />
        <button
          title={t("common.close")}
          className="rounded-md p-1 transition hover:bg-surface-2 hover:text-fg"
          onClick={() => tut.close()}
        >
          <X size={13} />
        </button>
      </div>
      <div className="flex items-start gap-2">
        <h3 className="flex-1 text-[15px] font-semibold tracking-tight text-fg">
          {t(`tutorial.${current.id}.title` as Key)}
        </h3>
        {passed && (
          <span className="flex items-center gap-1 rounded-full bg-ok/15 px-2 py-0.5 text-[11px] text-ok">
            <Check size={12} /> {t("tutorial.done")}
          </span>
        )}
      </div>
      <p className="mt-1.5 text-[12.5px] leading-relaxed whitespace-pre-line text-fg/85">
        {t(`tutorial.${current.id}.body` as Key)}
      </p>
      {keys.length > 0 && (
        <div className="mt-2 flex flex-wrap gap-1.5">
          {keys.map((k) => (
            <kbd
              key={k}
              className="rounded-lg border border-line bg-bg px-1.5 py-0.5 text-[11px] text-fg shadow-[inset_0_-1px_0] shadow-line"
            >
              {k}
            </kbd>
          ))}
        </div>
      )}
      <div className="mt-4 flex items-center gap-1.5">
        {step > 0 && !last && (
          <button className={`${btn} text-muted hover:text-fg`} onClick={() => tut.go(step - 1)}>
            {t("tutorial.back")}
          </button>
        )}
        <div className="flex-1" />
        {(current.demo || current.type) && !passed && (
          <button className={`${btn} border border-line text-fg hover:bg-surface-2`} onClick={show}>
            {t("tutorial.show")}
          </button>
        )}
        {step === 0 ? (
          <>
            <button className={`${btn} text-muted hover:text-fg`} onClick={() => tut.close()}>
              {t("tutorial.later")}
            </button>
            <button
              className={`${btn} bg-accent font-medium text-bg hover:opacity-90`}
              onClick={() => tut.go(1)}
            >
              {t("tutorial.start")}
            </button>
          </>
        ) : (
          <button
            className={`${btn} ${current.done && !passed ? "text-muted hover:text-fg" : "bg-accent font-medium text-bg hover:opacity-90"}`}
            onClick={() => tut.go(step + 1)}
          >
            {last
              ? t("tutorial.finish")
              : current.done && !passed
                ? t("tutorial.skip")
                : t("tutorial.next")}
          </button>
        )}
      </div>
    </div>
  );
}
