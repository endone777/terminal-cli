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

  const btn = "rounded-md px-2.5 py-1 text-xs transition";
  return (
    <div
      className="animate-pop ui-chrome fixed right-4 bottom-9 z-30 w-[min(360px,calc(100vw-2rem))] rounded-xl border border-accent/40 bg-surface/97 p-4 shadow-2xl backdrop-blur"
      onMouseDown={keep}
    >
      <div className="mb-2 flex items-center gap-2 text-[11px] text-muted">
        <GraduationCap size={14} className="text-accent" />
        <span>
          {t("tutorial.title")} · {step + 1}/{STEPS.length}
        </span>
        <div className="mx-1 h-1 flex-1 overflow-hidden rounded-full bg-bg">
          <div
            className="h-full bg-accent transition-[width]"
            style={{ width: `${((step + (passed ? 1 : 0)) / STEPS.length) * 100}%` }}
          />
        </div>
        <button
          title={t("common.close")}
          className="rounded p-0.5 hover:bg-surface-2 hover:text-fg"
          onClick={() => tut.close()}
        >
          <X size={13} />
        </button>
      </div>
      <div className="flex items-start gap-2">
        <h3 className="flex-1 text-[14px] font-semibold text-fg">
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
              className="rounded border border-line bg-bg px-1.5 py-0.5 font-mono text-[11px] text-fg"
            >
              {k}
            </kbd>
          ))}
        </div>
      )}
      <div className="mt-3 flex items-center gap-1.5">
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
