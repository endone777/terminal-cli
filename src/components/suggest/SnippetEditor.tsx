import { BookMarked } from "lucide-react";
import { useEffect, useState } from "react";

import { currentLocale, formatError, useT } from "@/i18n";
import type { Snippet, SnippetArg } from "@/lib/ipc";
import { placeholders } from "@/suggest/recipes";
import { BUILTIN_ARGS, formatChoices, parseChoices } from "@/suggest/workflowArgs";
import { useSnippets } from "@/stores/snippets";

const field =
  "w-full rounded-md border border-line bg-bg px-2.5 py-1.5 text-fg outline-none focus:border-accent";

export function SnippetEditor() {
  const editing = useSnippets((s) => s.editing);
  if (!editing) return null;
  return <Editor key={editing.id ?? "new"} initial={editing} />;
}

function Editor({ initial }: { initial: Partial<Snippet> }) {
  const t = useT();
  const [s, setS] = useState<Partial<Snippet>>({
    name: "",
    command: "",
    description: "",
    tags: [],
    ...initial,
  });
  const [tags, setTags] = useState((initial.tags ?? []).join(", "));
  // Per placeholder: description, default and the choices as typed ("a, b" or "$ cmd").
  const [args, setArgs] = useState<
    Record<string, { description: string; default: string; choices: string }>
  >(() =>
    Object.fromEntries(
      (initial.args ?? []).map((a) => [
        a.name,
        { description: a.description, default: a.default, choices: formatChoices(a) },
      ]),
    ),
  );
  const names = placeholders(s.command ?? "");
  const setArg = (name: string, key: "description" | "default" | "choices", v: string) =>
    setArgs((all) => ({
      ...all,
      [name]: { ...(all[name] ?? { description: "", default: "", choices: "" }), [key]: v },
    }));
  const [error, setError] = useState<string | null>(null);
  const close = () => useSnippets.getState().edit(null);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && close();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await useSnippets.getState().save({
        ...s,
        tags: tags
          .split(",")
          .map((x) => x.trim())
          .filter(Boolean),
        args: names.map((name): SnippetArg => ({
          name,
          description: args[name]?.description.trim() ?? "",
          default: args[name]?.default ?? "",
          ...parseChoices(args[name]?.choices ?? ""),
        })),
      });
      close();
    } catch (err) {
      setError(formatError(err));
    }
  };

  return (
    <div
      className="fixed inset-0 z-40 flex items-start justify-center bg-black/40 pt-[10vh]"
      onMouseDown={close}
    >
      <form
        onSubmit={submit}
        onMouseDown={(e) => e.stopPropagation()}
        className="animate-pop w-[min(560px,94vw)] rounded-xl border border-line bg-surface p-5 shadow-2xl"
      >
        <div className="flex items-center gap-3">
          <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-accent/15 text-accent">
            <BookMarked size={18} />
          </div>
          <h2 className="text-sm font-semibold text-fg">
            {initial.id ? t("snippets.editTitle") : t("snippets.new")}
          </h2>
        </div>
        <div className="mt-4 space-y-3">
          <Labeled label={t("snippets.field.command")}>
            <textarea
              autoFocus
              required
              rows={3}
              value={s.command}
              onChange={(e) => setS({ ...s, command: e.target.value })}
              className={`${field} resize-y font-mono text-[12px]`}
              placeholder="docker logs -f --tail 200 {{container}}"
            />
            <span className="mt-1 block text-[11px] text-muted">
              {t("snippets.placeholderHint")}
            </span>
          </Labeled>
          {names.length > 0 && (
            <div className="rounded-lg border border-line p-2.5">
              <div className="mb-1.5 text-xs text-muted">{t("snippets.args")}</div>
              <div className="grid grid-cols-[auto_1fr_1fr_1.4fr] items-center gap-1.5 text-[12px]">
                <span />
                <span className="text-[11px] text-muted">{t("snippets.arg.description")}</span>
                <span className="text-[11px] text-muted">{t("snippets.arg.default")}</span>
                <span className="text-[11px] text-muted">{t("snippets.arg.choices")}</span>
                {names.map((n) => {
                  const builtin = BUILTIN_ARGS[n];
                  return (
                    <div key={n} className="contents">
                      <span className="pr-1 font-mono text-fg">{n}</span>
                      <input
                        value={args[n]?.description ?? ""}
                        onChange={(e) => setArg(n, "description", e.target.value)}
                        placeholder={builtin?.description[currentLocale()]}
                        className={field}
                      />
                      <input
                        value={args[n]?.default ?? ""}
                        onChange={(e) => setArg(n, "default", e.target.value)}
                        className={`${field} font-mono`}
                      />
                      <input
                        value={args[n]?.choices ?? ""}
                        onChange={(e) => setArg(n, "choices", e.target.value)}
                        placeholder={builtin ? `$ ${builtin.source}` : "a, b, c  |  $ command"}
                        className={`${field} font-mono`}
                      />
                    </div>
                  );
                })}
              </div>
              <span className="mt-1.5 block text-[11px] text-muted">{t("snippets.arg.hint")}</span>
            </div>
          )}
          <Labeled label={t("snippets.field.name")}>
            <input
              value={s.name}
              onChange={(e) => setS({ ...s, name: e.target.value })}
              className={field}
            />
          </Labeled>
          <Labeled label={t("snippets.field.description")}>
            <input
              value={s.description}
              onChange={(e) => setS({ ...s, description: e.target.value })}
              className={field}
              placeholder={t("snippets.field.descriptionHint")}
            />
          </Labeled>
          <Labeled label={t("snippets.field.tags")}>
            <input
              value={tags}
              onChange={(e) => setTags(e.target.value)}
              className={field}
              placeholder="docker, логи"
            />
          </Labeled>
        </div>
        {error && <p className="mt-3 rounded-md bg-bad/15 px-3 py-2 text-xs text-bad">{error}</p>}
        <div className="mt-5 flex justify-end gap-2">
          <button
            type="button"
            className="rounded-md px-3 py-1.5 text-muted hover:bg-surface-2 hover:text-fg"
            onClick={close}
          >
            {t("common.cancel")}
          </button>
          <button
            type="submit"
            className="rounded-md bg-accent px-3 py-1.5 font-medium text-bg hover:opacity-90"
          >
            {t("common.save")}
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
