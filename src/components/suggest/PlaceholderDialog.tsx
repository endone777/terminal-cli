import { Braces, LoaderCircle } from "lucide-react";
import { useEffect, useMemo, useRef, useState, type Ref } from "react";

import { currentLocale, useT } from "@/i18n";
import { ipc } from "@/lib/ipc";
import { activePane } from "@/lib/snippets";
import { fillPlaceholders } from "@/suggest/recipes";
import { argsOf, type ArgInfo } from "@/suggest/workflowArgs";
import { useSnippets } from "@/stores/snippets";
import { useUi } from "@/stores/ui";

/** Asks for the values of {{placeholders}} before a snippet or recipe is used. */
export function PlaceholderDialog() {
  const req = useUi((s) => s.placeholders);
  if (!req) return null;
  return <Form key={req.command} command={req.command} run={req.run ?? false} />;
}

/** Choices of every argument: fixed ones at once, command output when it arrives. */
function useChoices(args: ArgInfo[]) {
  const [choices, setChoices] = useState<Record<string, string[] | "loading">>(() =>
    Object.fromEntries(args.map((a) => [a.name, a.source ? "loading" : a.options])),
  );
  useEffect(() => {
    const pane = activePane();
    const cwd = pane?.suggest.tracker.cwd ?? "";
    let live = true;
    for (const a of args) {
      if (!a.source) continue;
      void ipc
        .captureChoices(pane?.sshSession ?? null, cwd, a.source)
        .catch(() => [] as string[])
        .then((lines) => live && setChoices((c) => ({ ...c, [a.name]: [...a.options, ...lines] })));
    }
    return () => {
      live = false;
    };
  }, [args]);
  return choices;
}

function Form({ command, run }: { command: string; run: boolean }) {
  const t = useT();
  const snippets = useSnippets((s) => s.snippets);
  const args = useMemo(() => argsOf(command, snippets, currentLocale()), [command, snippets]);
  const choices = useChoices(args);
  const [values, setValues] = useState<Record<string, string>>(() =>
    Object.fromEntries(args.filter((a) => a.default).map((a) => [a.name, a.default])),
  );
  const first = useRef<HTMLInputElement>(null);
  const done = (v: string | null) => useUi.getState().resolvePlaceholders(v);

  useEffect(() => first.current?.focus(), []);
  useEffect(() => {
    // An open list takes Escape first (it prevents default).
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && !e.defaultPrevented && done(null);
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const preview = fillPlaceholders(
    command,
    Object.fromEntries(args.map((a) => [a.name, values[a.name] || `{{${a.name}}}`])),
  );
  const ready = args.every((a) => (values[a.name] ?? "").trim() !== "");

  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center bg-black/40 pt-[14vh]">
      <form
        className="animate-pop w-[min(560px,92vw)] rounded-xl border border-line bg-surface p-5 shadow-2xl"
        onSubmit={(e) => {
          e.preventDefault();
          if (ready) done(fillPlaceholders(command, values));
        }}
      >
        <div className="flex items-center gap-3">
          <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-accent/15 text-accent">
            <Braces size={18} />
          </div>
          <h2 className="text-sm font-semibold text-fg">{t("snippets.fillTitle")}</h2>
        </div>
        <pre className="mt-3 overflow-x-auto rounded-lg bg-bg p-3 font-mono text-xs whitespace-pre-wrap text-fg select-text">
          {preview}
        </pre>
        <div className="mt-3 space-y-3">
          {args.map((a, i) => (
            <label key={a.name} className="block">
              <span className="mb-1 flex items-baseline gap-2 text-xs">
                <span className="font-mono text-muted">{a.name}</span>
                {a.description && <span className="truncate text-muted/80">{a.description}</span>}
              </span>
              <Combo
                inputRef={i === 0 ? first : undefined}
                value={values[a.name] ?? ""}
                choices={choices[a.name]}
                onChange={(v) => setValues((s) => ({ ...s, [a.name]: v }))}
              />
            </label>
          ))}
        </div>
        <div className="mt-5 flex justify-end gap-2">
          <button
            type="button"
            className="rounded-md px-3 py-1.5 text-muted hover:bg-surface-2 hover:text-fg"
            onClick={() => done(null)}
          >
            {t("common.cancel")}
          </button>
          <button
            type="submit"
            disabled={!ready}
            className="rounded-md bg-accent px-3 py-1.5 font-medium text-bg hover:opacity-90 disabled:opacity-50"
          >
            {t(run ? "snippets.run" : "snippets.insert")}
          </button>
        </div>
      </form>
    </div>
  );
}

/** A text field with a filtered list of choices (↑↓ to pick, Enter to take, Esc to hide). */
function Combo({
  value,
  choices,
  onChange,
  inputRef,
}: {
  value: string;
  choices: string[] | "loading" | undefined;
  onChange: (v: string) => void;
  inputRef?: Ref<HTMLInputElement>;
}) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const [index, setIndex] = useState(-1);
  const list = Array.isArray(choices) ? choices : [];
  const q = value.toLowerCase();
  const shown = list.filter((c) => c.toLowerCase().includes(q) && c !== value).slice(0, 50);
  const visible = open && (shown.length > 0 || choices === "loading");

  const pick = (v: string) => {
    onChange(v);
    setOpen(false);
    setIndex(-1);
  };

  return (
    <div className="relative">
      <input
        ref={inputRef}
        value={value}
        onChange={(e) => {
          onChange(e.target.value);
          setOpen(true);
          setIndex(-1);
        }}
        onFocus={() => setOpen(true)}
        onBlur={() => setOpen(false)}
        onKeyDown={(e) => {
          if (!visible) {
            if (e.key === "ArrowDown" && shown.length) {
              e.preventDefault();
              setOpen(true);
              setIndex(0);
            }
            return;
          }
          if (e.key === "ArrowDown" || e.key === "ArrowUp") {
            e.preventDefault();
            const d = e.key === "ArrowDown" ? 1 : -1;
            setIndex((i) => Math.max(0, Math.min(shown.length - 1, i + d)));
          } else if (e.key === "Enter" && index >= 0 && shown[index]) {
            e.preventDefault();
            pick(shown[index]);
          } else if (e.key === "Escape") {
            e.preventDefault();
            setOpen(false);
          }
        }}
        className="w-full rounded-md border border-line bg-bg px-3 py-2 font-mono text-fg outline-none focus:border-accent"
      />
      {visible && (
        <ul className="absolute inset-x-0 top-full z-10 mt-1 max-h-48 overflow-y-auto rounded-md border border-line bg-surface p-1 shadow-xl">
          {choices === "loading" && (
            <li className="flex items-center gap-2 px-2 py-1 text-[12px] text-muted">
              <LoaderCircle size={12} className="animate-spin" />
              {t("snippets.loadingChoices")}
            </li>
          )}
          {shown.map((c, i) => (
            <li
              key={c}
              // Before the input's blur, so the click lands.
              onMouseDown={(e) => {
                e.preventDefault();
                pick(c);
              }}
              onMouseMove={() => setIndex(i)}
              className={`cursor-pointer truncate rounded px-2 py-1 font-mono text-[12px] text-fg ${
                i === index ? "bg-surface-2" : ""
              }`}
            >
              {c}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
