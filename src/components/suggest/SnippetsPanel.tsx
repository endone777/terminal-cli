import {
  ChevronDown,
  ChevronRight,
  CornerDownLeft,
  Pencil,
  Play,
  Plus,
  Search,
  Sparkles,
  Trash2,
  X,
} from "lucide-react";
import { useMemo, useState } from "react";

import { useT } from "@/i18n";
import { applyCommand } from "@/lib/snippets";
import { RECIPES } from "@/suggest/recipes";
import { searchByDescription } from "@/suggest/engine";
import { useHosts } from "@/stores/hosts";
import { useSnippets } from "@/stores/snippets";
import { useUi } from "@/stores/ui";
import { useLocale } from "@/i18n";
import type { Snippet } from "@/lib/ipc";

export function SnippetsPanel() {
  const t = useT();
  const locale = useLocale();
  const snippets = useSnippets((s) => s.snippets);
  const [query, setQuery] = useState("");
  const [showRecipes, setShowRecipes] = useState(true);

  const q = query.trim();
  // Searching matches names, descriptions, tags and the command text, in both languages.
  const found = useMemo(
    () => (q ? searchByDescription(q, { locale, snippets }) : []),
    [q, locale, snippets],
  );
  const mySnippets = q ? snippets.filter((s) => found.some((f) => f.snippetId === s.id)) : snippets;
  const recipes = q
    ? found
        .filter((f) => f.kind === "recipe")
        .map((f) => RECIPES.find((r) => r.command === f.line)!)
        .filter(Boolean)
    : RECIPES;

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex h-9 items-center gap-1 pr-1.5 pl-3">
        <span className="text-[11px] font-semibold tracking-wider text-muted uppercase">
          {t("snippets.title")}
        </span>
        <div className="flex-1" />
        <IconBtn title={t("snippets.new")} onClick={() => useSnippets.getState().edit({})}>
          <Plus size={14} />
        </IconBtn>
        <IconBtn
          title={t("hosts.closeHint")}
          onClick={() => useHosts.getState().toggleSidebar(false)}
        >
          <X size={14} />
        </IconBtn>
      </div>
      <div className="px-2 pb-2">
        <div className="flex items-center gap-2 rounded-md border border-line bg-bg px-2">
          <Search size={13} className="text-muted" />
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={t("snippets.search")}
            className="w-full bg-transparent py-1.5 text-fg outline-none placeholder:text-muted"
          />
        </div>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto px-1 pb-2">
        {snippets.length === 0 && !q && (
          <div className="mx-2 mb-2 rounded-md bg-bg/60 p-3 text-xs text-muted">
            {t("snippets.empty")}
            <button
              className="mt-2 block text-accent hover:underline"
              onClick={() => useSnippets.getState().edit({})}
            >
              {t("snippets.add")}
            </button>
          </div>
        )}
        {mySnippets.map((s) => (
          <SnippetRow key={s.id} snippet={s} />
        ))}
        <button
          className="mt-2 flex w-full items-center gap-1 px-2 py-1 text-[11px] font-medium text-muted hover:text-fg"
          onClick={() => setShowRecipes(!showRecipes)}
        >
          {showRecipes || q ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
          <Sparkles size={12} />
          {t("snippets.recipes")}
          <span className="ml-auto opacity-60">{recipes.length}</span>
        </button>
        {(showRecipes || q) &&
          recipes.map((r) => (
            <Row
              key={r.id}
              title={r.description[locale]}
              command={r.command}
              onInsert={() => applyCommand(r.command, false)}
              onRun={() => applyCommand(r.command, true)}
              onEdit={() =>
                useSnippets.getState().edit({
                  name: r.description[locale],
                  command: r.command,
                  description: "",
                  tags: r.tags.slice(0, 3),
                })
              }
              editTitle={t("snippets.copyToMine")}
            />
          ))}
      </div>
    </div>
  );
}

function SnippetRow({ snippet: s }: { snippet: Snippet }) {
  const t = useT();
  const remove = async () => {
    const ok = await useUi.getState().askConfirm({
      title: t("snippets.deleteTitle", { name: s.name }),
      detail: s.command,
      confirmLabel: t("common.delete"),
    });
    if (ok) await useSnippets.getState().remove(s.id);
  };
  return (
    <Row
      title={s.name}
      subtitle={s.description}
      command={s.command}
      onInsert={() => applyCommand(s.command, false, s.id)}
      onRun={() => applyCommand(s.command, true, s.id)}
      onEdit={() => useSnippets.getState().edit(s)}
      editTitle={t("hosts.edit")}
      onDelete={() => void remove()}
    />
  );
}

function Row(p: {
  title: string;
  subtitle?: string;
  command: string;
  onInsert: () => void;
  onRun: () => void;
  onEdit: () => void;
  editTitle: string;
  onDelete?: () => void;
}) {
  const t = useT();
  return (
    <div
      className="group cursor-default rounded-md px-2 py-1.5 hover:bg-surface-2/70"
      onDoubleClick={p.onInsert}
      title={`${p.command}\n\n${t("snippets.dblClick")}`}
    >
      <div className="flex items-center gap-1">
        <span className="min-w-0 flex-1 truncate text-fg">{p.title}</span>
        <div className="hidden items-center group-hover:flex">
          <IconBtn title={t("snippets.insert")} onClick={p.onInsert}>
            <CornerDownLeft size={12} />
          </IconBtn>
          <IconBtn title={t("snippets.run")} onClick={p.onRun}>
            <Play size={12} />
          </IconBtn>
          <IconBtn title={p.editTitle} onClick={p.onEdit}>
            <Pencil size={12} />
          </IconBtn>
          {p.onDelete && (
            <IconBtn title={t("common.delete")} onClick={p.onDelete}>
              <Trash2 size={12} />
            </IconBtn>
          )}
        </div>
      </div>
      {p.subtitle && <div className="truncate text-[11px] text-muted">{p.subtitle}</div>}
      <div className="mt-0.5 truncate font-mono text-[11px] text-accent-2/90">{p.command}</div>
    </div>
  );
}

function IconBtn(props: React.ButtonHTMLAttributes<HTMLButtonElement>) {
  return (
    <button
      {...props}
      onDoubleClick={(e) => e.stopPropagation()}
      className="flex h-6 w-6 items-center justify-center rounded text-muted transition hover:bg-surface-2 hover:text-fg"
    />
  );
}
