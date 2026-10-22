import { useEffect, useRef } from "react";

import { useT } from "@/i18n";
import { useUi } from "@/stores/ui";

export function ConfirmDialog() {
  const t = useT();
  const req = useUi((s) => s.confirm);
  const resolve = useUi((s) => s.resolveConfirm);
  const okRef = useRef<HTMLButtonElement>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!req) return;
    (req.danger ? cancelRef : okRef).current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") resolve(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [req, resolve]);

  if (!req) return null;
  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center bg-black/40 pt-[15vh]"
      onMouseDown={() => resolve(false)}
    >
      <div
        className="animate-pop w-[min(560px,90vw)] rounded-xl border border-line bg-surface p-4 shadow-2xl"
        onMouseDown={(e) => e.stopPropagation()}
      >
        <h2 className="text-sm font-semibold text-fg">{req.title}</h2>
        {req.detail && (
          <pre className="mt-3 max-h-60 overflow-auto rounded-lg bg-bg p-3 font-mono text-xs whitespace-pre-wrap text-muted select-text">
            {req.detail}
          </pre>
        )}
        <div className="mt-4 flex justify-end gap-2">
          <button
            ref={cancelRef}
            className="rounded-md px-3 py-1.5 text-muted hover:bg-surface-2 hover:text-fg focus:ring-1 focus:ring-accent focus:outline-none"
            onClick={() => resolve(false)}
          >
            {t("common.cancel")}
          </button>
          <button
            ref={okRef}
            className={`rounded-md px-3 py-1.5 font-medium text-bg hover:opacity-90 ${req.danger ? "bg-bad" : "bg-accent"}`}
            onClick={() => resolve(true)}
          >
            {req.confirmLabel ?? t("common.ok")}
          </button>
        </div>
      </div>
    </div>
  );
}
