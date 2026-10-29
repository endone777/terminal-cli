import { Search } from "lucide-react";
import { useEffect, useMemo, useState } from "react";

import { useT } from "@/i18n";
import { actionKeys, actions, actionTitle, conflicts, type Action } from "@/lib/actions";
import { comboLabel, eventCombo, normalizeCombo } from "@/lib/keymap";
import { useSettings } from "@/stores/settings";

const MODIFIERS = new Set(["Control", "Shift", "Alt", "Meta", "AltGraph", "CapsLock"]);

export function KeysPage() {
  const t = useT();
  const overrides = useSettings((s) => s.config.keybindings);
  const [query, setQuery] = useState("");
  const [recording, setRecording] = useState<string | null>(null);
  const [pending, setPending] = useState<{ id: string; combo: string; clash: Action[] } | null>(
    null,
  );

  const setKeys = (id: string, keys: string[] | undefined) => {
    const next = { ...useSettings.getState().config.keybindings };
    if (keys === undefined) delete next[id];
    else next[id] = keys;
    useSettings.getState().set("keybindings", next);
  };

  const assign = (id: string, combo: string, clash: Action[]) => {
    // Take the combo away from actions that had it.
    const next = { ...useSettings.getState().config.keybindings };
    for (const a of clash)
      next[a.id] = actionKeys(a).filter((k) => normalizeCombo(k) !== normalizeCombo(combo));
    next[id] = [combo];
    useSettings.getState().set("keybindings", next);
    setPending(null);
  };

  // While recording, the next key combination is captured before anything else sees it.
  useEffect(() => {
    if (!recording) return;
    const onKey = (e: KeyboardEvent) => {
      e.preventDefault();
      e.stopPropagation();
      if (e.key === "Escape") return setRecording(null);
      if (MODIFIERS.has(e.key)) return;
      // A bare key (Backspace, a letter) would stop reaching the terminal; F-keys are fine.
      if (!e.ctrlKey && !e.altKey && !e.metaKey && !/^F\d{1,2}$/.test(e.key)) return;
      const combo = eventCombo(e);
      const clash = conflicts(combo, recording);
      setRecording(null);
      if (clash.length) setPending({ id: recording, combo, clash });
      else setKeys(recording, [combo]);
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [recording]);

  const list = useMemo(() => {
    const q = query.trim().toLowerCase();
    return actions.filter(
      (a) =>
        !q ||
        actionTitle(a).toLowerCase().includes(q) ||
        a.id.includes(q) ||
        actionKeys(a).some((k) => comboLabel(k).toLowerCase().includes(q)),
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [query, overrides]);

  return (
    <div>
      <div className="mb-3 flex items-center gap-2 rounded-lg border border-line bg-bg px-2">
        <Search size={13} className="text-muted" />
        <input
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder={t("keys.search")}
          className="w-full bg-transparent py-1.5 text-fg outline-none placeholder:text-muted"
        />
      </div>
      {pending && (
        <div className="mb-3 rounded-lg border border-warn/40 bg-warn/10 p-3 text-[12px] text-fg">
          {t("keys.conflict", {
            combo: comboLabel(pending.combo),
            actions: pending.clash.map(actionTitle).join(", "),
          })}
          <div className="mt-2 flex gap-2">
            <button
              className="rounded-md bg-accent px-2.5 py-1 font-medium text-bg"
              onClick={() => assign(pending.id, pending.combo, pending.clash)}
            >
              {t("keys.replace")}
            </button>
            <button
              className="rounded-md px-2.5 py-1 text-muted hover:text-fg"
              onClick={() => setPending(null)}
            >
              {t("common.cancel")}
            </button>
          </div>
        </div>
      )}
      {list.map((a) => {
        const keys = actionKeys(a);
        const custom = a.id in overrides;
        return (
          <div
            key={a.id}
            className="group flex items-center gap-3 border-b border-line/50 py-2 text-[13px] last:border-b-0"
          >
            <span className="min-w-0 flex-1 truncate text-fg">{actionTitle(a)}</span>
            {recording === a.id ? (
              <span className="animate-pulse rounded border border-accent px-2 py-0.5 text-[11px] text-accent">
                {t("keys.press")}
              </span>
            ) : keys.length ? (
              keys.map((k) => (
                <kbd
                  key={k}
                  className="rounded border border-line bg-bg px-1.5 py-0.5 font-mono text-[11px] text-muted"
                >
                  {comboLabel(k)}
                </kbd>
              ))
            ) : (
              <span className="text-[11px] text-muted/60">{t("keys.none")}</span>
            )}
            <span className="flex gap-1 opacity-0 transition group-hover:opacity-100">
              <button
                className="rounded px-1.5 py-0.5 text-[11px] text-accent hover:bg-surface-2"
                onClick={() => setRecording(a.id)}
              >
                {t("keys.change")}
              </button>
              {keys.length > 0 && (
                <button
                  className="rounded px-1.5 py-0.5 text-[11px] text-muted hover:bg-surface-2 hover:text-fg"
                  onClick={() => setKeys(a.id, [])}
                >
                  {t("keys.remove")}
                </button>
              )}
              {custom && (
                <button
                  className="rounded px-1.5 py-0.5 text-[11px] text-muted hover:bg-surface-2 hover:text-fg"
                  onClick={() => setKeys(a.id, undefined)}
                >
                  {t("settings.reset")}
                </button>
              )}
            </span>
          </div>
        );
      })}
    </div>
  );
}
