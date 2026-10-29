import { useEffect, useRef, useState } from "react";

import { useT } from "@/i18n";
import { useUi } from "@/stores/ui";

export function TextDialog() {
  const req = useUi((s) => s.textRequest);
  if (!req) return null;
  return <Form key={req.title + req.initial} />;
}

function Form() {
  const t = useT();
  const req = useUi((s) => s.textRequest)!;
  const [value, setValue] = useState(req.initial);
  const ref = useRef<HTMLInputElement>(null);
  const done = (v: string | null) => useUi.getState().resolveText(v);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.focus();
    const dot = req.selectStem ? req.initial.lastIndexOf(".") : -1;
    el.setSelectionRange(0, dot > 0 ? dot : req.initial.length);
  }, [req]);

  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center dialog-backdrop pt-[18vh]"
      onMouseDown={() => done(null)}
    >
      <form
        onMouseDown={(e) => e.stopPropagation()}
        onSubmit={(e) => {
          e.preventDefault();
          if (value.trim()) done(value.trim());
        }}
        onKeyDown={(e) => e.key === "Escape" && done(null)}
        className="animate-pop w-[min(440px,92vw)] dialog-card bg-surface p-4"
      >
        <h2 className="text-[15px] font-semibold tracking-tight text-fg">{req.title}</h2>
        <input
          ref={ref}
          value={value}
          onChange={(e) => setValue(e.target.value)}
          className="mt-3 w-full rounded-lg border border-line bg-bg px-3 py-2 font-mono text-fg outline-none transition focus:border-accent focus:ring-3 focus:ring-accent/20"
        />
        <div className="mt-4 flex justify-end gap-2">
          <button
            type="button"
            className="rounded-lg px-3 py-1.5 text-muted hover:bg-surface-2 hover:text-fg"
            onClick={() => done(null)}
          >
            {t("common.cancel")}
          </button>
          <button
            type="submit"
            disabled={!value.trim()}
            className="rounded-md bg-accent px-3 py-1.5 font-medium text-bg hover:opacity-90 disabled:opacity-50"
          >
            {req.confirmLabel}
          </button>
        </div>
      </form>
    </div>
  );
}
