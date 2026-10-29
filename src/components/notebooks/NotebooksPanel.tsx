// Notebooks in the sidebar: Markdown runbooks whose code blocks can be inserted
// into or run in the active tab (local or SSH).
import {
  ArrowLeft,
  Check,
  Copy,
  Eye,
  NotebookText,
  Pencil,
  Play,
  Plus,
  Search,
  SquareTerminal,
  Trash2,
  X,
} from "lucide-react";
import { openUrl } from "@tauri-apps/plugin-opener";
import { useEffect, useMemo, useState, type ReactNode } from "react";

import { formatError, useT } from "@/i18n";
import { writeClipboard } from "@/lib/clipboard";
import { inTauri, ipc, type NotebookInfo } from "@/lib/ipc";
import { commandOf, isShellBlock, parseMarkdown, type Block, type Inline } from "@/lib/markdown";
import { activePane } from "@/lib/snippets";
import { placeholders } from "@/suggest/recipes";
import { useHosts } from "@/stores/hosts";
import { useNotebooks } from "@/stores/notebooks";
import { useUi } from "@/stores/ui";

export function NotebooksPanel() {
  const open = useNotebooks((s) => s.open);
  return open ? <Notebook key={open.id ?? "new"} /> : <NotebookList />;
}

/** `onClose` defaults to hiding the sidebar; inside a notebook it goes back to the list. */
function Header({
  title,
  children,
  onClose,
  closeTitle,
}: {
  title: ReactNode;
  children?: ReactNode;
  onClose?: () => void;
  closeTitle?: string;
}) {
  const t = useT();
  return (
    <div className="flex h-9 items-center gap-1 pr-1.5 pl-3">
      <span className="min-w-0 truncate text-[11px] font-semibold tracking-wider text-muted uppercase">
        {title}
      </span>
      <div className="flex-1" />
      {children}
      <IconBtn
        title={closeTitle ?? t("hosts.closeHint")}
        onClick={onClose ?? (() => useHosts.getState().toggleSidebar(false))}
      >
        <X size={14} />
      </IconBtn>
    </div>
  );
}

function NotebookList() {
  const t = useT();
  const [items, setItems] = useState<NotebookInfo[]>([]);
  const [query, setQuery] = useState("");
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!inTauri) return;
    ipc
      .notebooksList()
      .then(setItems)
      .catch((e) => setError(formatError(e)));
  }, []);

  const q = query.trim().toLowerCase();
  const shown = q ? items.filter((n) => n.title.toLowerCase().includes(q)) : items;

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <Header title={t("notebooks.title")}>
        <IconBtn title={t("notebooks.new")} onClick={() => useNotebooks.getState().create()}>
          <Plus size={14} />
        </IconBtn>
      </Header>
      <div className="px-2 pb-2">
        <div className="flex items-center gap-2 rounded-lg border border-line bg-bg px-2">
          <Search size={13} className="text-muted" />
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={t("notebooks.search")}
            className="min-w-0 flex-1 bg-transparent py-1.5 text-[12px] text-fg outline-none placeholder:text-muted"
          />
        </div>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto px-1.5 pb-2">
        {error && <p className="px-2 text-xs text-bad">{error}</p>}
        {shown.map((n) => (
          <button
            key={n.id}
            onClick={() =>
              void ipc
                .notebookLoad(n.id)
                .then((content) => useNotebooks.getState().show({ id: n.id, content }, false))
                .catch((e) => setError(formatError(e)))
            }
            className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left hover:bg-surface-2"
          >
            <NotebookText size={14} className="shrink-0 text-accent" />
            <span className="min-w-0 flex-1 truncate text-[12.5px] text-fg">{n.title}</span>
            <span className="shrink-0 text-[10.5px] text-muted tabular-nums">
              {new Date(n.modified * 1000).toLocaleDateString()}
            </span>
          </button>
        ))}
        {!error && shown.length === 0 && (
          <p className="px-2 py-6 text-center text-xs text-muted">{t("notebooks.empty")}</p>
        )}
      </div>
    </div>
  );
}

function Notebook() {
  const t = useT();
  const { open, editing } = useNotebooks();
  const [draft, setDraft] = useState(open?.content ?? "");
  const [error, setError] = useState<string | null>(null);
  const blocks = useMemo(() => parseMarkdown(open?.content ?? ""), [open?.content]);
  if (!open) return null;

  const save = async () => {
    try {
      const id = await ipc.notebookSave(open.id, draft);
      useNotebooks.getState().show({ id, content: draft }, false);
      setError(null);
    } catch (e) {
      setError(formatError(e));
    }
  };

  /** Leaving the editor asks first when there are unsaved changes. */
  const leave = async (then: () => void) => {
    if (editing && draft !== open.content) {
      const ok = await useUi.getState().askConfirm({
        title: t("notebooks.discard"),
        confirmLabel: t("notebooks.discardYes"),
      });
      if (!ok) return;
    }
    then();
  };
  const back = () => void leave(() => useNotebooks.getState().close());
  const cancel = () => void leave(() => useNotebooks.getState().cancelEdit());

  const remove = async () => {
    if (!open.id) return useNotebooks.getState().close();
    const ok = await useUi.getState().askConfirm({
      title: t("notebooks.deleteConfirm"),
      confirmLabel: t("common.delete"),
    });
    if (!ok) return;
    await ipc.notebookDelete(open.id).catch(() => {});
    useNotebooks.getState().close();
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <Header
        onClose={back}
        closeTitle={t("notebooks.back")}
        title={
          <button
            className="flex items-center gap-1 normal-case hover:text-fg"
            onClick={back}
            title={t("notebooks.back")}
          >
            <ArrowLeft size={13} />
            {t("notebooks.title")}
          </button>
        }
      >
        {editing ? (
          <IconBtn title={t("notebooks.view")} onClick={() => void save()}>
            <Eye size={14} />
          </IconBtn>
        ) : (
          <IconBtn
            title={t("notebooks.edit")}
            onClick={() => {
              setDraft(open.content);
              useNotebooks.setState({ editing: true });
            }}
          >
            <Pencil size={14} />
          </IconBtn>
        )}
        <IconBtn title={t("common.delete")} onClick={() => void remove()}>
          <Trash2 size={14} />
        </IconBtn>
      </Header>
      {error && <p className="mx-3 mb-2 rounded bg-bad/15 px-2 py-1 text-xs text-bad">{error}</p>}
      {editing ? (
        <div className="flex min-h-0 flex-1 flex-col gap-2 px-2 pb-2">
          <textarea
            autoFocus
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s") {
                e.preventDefault();
                void save();
              } else if (e.key === "Escape") {
                e.preventDefault();
                cancel();
              }
            }}
            spellCheck={false}
            className="min-h-0 flex-1 resize-none rounded-lg border border-line bg-bg p-2.5 font-mono text-[12px] leading-relaxed text-fg outline-none transition focus:border-accent focus:ring-3 focus:ring-accent/20"
          />
          <div className="flex items-center gap-2">
            <span className="flex-1 text-[11px] text-muted">{t("notebooks.editHint")}</span>
            <button
              className="rounded-md px-2.5 py-1 text-xs text-muted hover:bg-surface-2 hover:text-fg"
              onClick={cancel}
            >
              {t("common.cancel")}
            </button>
            <button
              className="rounded-md bg-accent px-2.5 py-1 text-xs font-medium text-bg hover:opacity-90"
              onClick={() => void save()}
            >
              {t("common.save")}
            </button>
          </div>
        </div>
      ) : (
        <article className="min-h-0 flex-1 overflow-y-auto px-3 pb-6 text-[12.5px] leading-relaxed text-fg">
          {blocks.length === 0 && <p className="text-muted">{t("notebooks.emptyNote")}</p>}
          {blocks.map((b, i) => (
            <BlockView key={i} b={b} first={i === 0 && b.t === "heading"} />
          ))}
        </article>
      )}
    </div>
  );
}

function BlockView({ b, first }: { b: Block; first: boolean }) {
  switch (b.t) {
    case "heading": {
      const size = ["text-[16px]", "text-[14px]", "text-[13px]"][Math.min(2, b.level - 1)];
      return (
        <div className={`${first ? "mt-1" : "mt-4"} mb-1.5 font-semibold text-fg ${size}`}>
          <Inlines v={b.v} />
        </div>
      );
    }
    case "para":
      return (
        <p className="my-1.5 text-fg/90">
          <Inlines v={b.v} />
        </p>
      );
    case "list": {
      const Tag = b.ordered ? "ol" : "ul";
      return (
        <Tag className={`my-1.5 space-y-0.5 pl-5 ${b.ordered ? "list-decimal" : "list-disc"}`}>
          {b.items.map((it, i) => (
            <li key={i}>
              <Inlines v={it} />
            </li>
          ))}
        </Tag>
      );
    }
    case "quote":
      return (
        <blockquote className="my-2 border-l-2 border-accent/50 pl-2.5 text-muted">
          <Inlines v={b.v} />
        </blockquote>
      );
    case "rule":
      return <hr className="my-3 border-line" />;
    case "code":
      return <CodeBlock lang={b.lang} code={b.v} />;
  }
}

function Inlines({ v }: { v: Inline[] }) {
  return (
    <>
      {v.map((n, i) => {
        switch (n.t) {
          case "text":
            return <span key={i}>{n.v}</span>;
          case "code":
            return (
              <code
                key={i}
                className="rounded bg-bg px-1 py-px font-mono text-[11.5px] text-accent"
              >
                {n.v}
              </code>
            );
          case "bold":
            return (
              <strong key={i} className="font-semibold">
                <Inlines v={n.v} />
              </strong>
            );
          case "em":
            return (
              <em key={i}>
                <Inlines v={n.v} />
              </em>
            );
          case "link":
            return (
              <a
                key={i}
                href={n.href}
                onClick={(e) => {
                  e.preventDefault();
                  if (!/^https?:\/\//.test(n.href)) return;
                  if (inTauri) void openUrl(n.href);
                  else window.open(n.href, "_blank");
                }}
                className="text-accent underline underline-offset-2"
              >
                <Inlines v={n.v} />
              </a>
            );
        }
      })}
    </>
  );
}

function CodeBlock({ lang, code }: { lang: string; code: string }) {
  const t = useT();
  const [copied, setCopied] = useState(false);
  const runnable = isShellBlock(lang) && code.trim() !== "";
  const command = commandOf({ lang, v: code });
  return (
    <div className="group my-2 overflow-hidden rounded-lg border border-line bg-bg">
      <div className="flex items-center gap-0.5 border-b border-line/60 px-2 py-0.5">
        <span className="flex-1 font-mono text-[10.5px] text-muted">{lang || "sh"}</span>
        <IconBtn
          title={t("block.copyCommand")}
          onClick={() => {
            void writeClipboard(command);
            setCopied(true);
            setTimeout(() => setCopied(false), 1200);
          }}
        >
          {copied ? <Check size={12} className="text-ok" /> : <Copy size={12} />}
        </IconBtn>
        {runnable && (
          <>
            <IconBtn title={t("snippets.insert")} onClick={() => void sendToPane(command, false)}>
              <SquareTerminal size={12} />
            </IconBtn>
            <IconBtn title={t("snippets.run")} onClick={() => void sendToPane(command, true)}>
              <Play size={12} className="text-ok" />
            </IconBtn>
          </>
        )}
      </div>
      <pre className="overflow-x-auto px-2.5 py-2 font-mono text-[11.5px] leading-relaxed whitespace-pre text-fg select-text">
        {code}
      </pre>
    </div>
  );
}

/** Inserts (or runs) a block in the active tab; {{placeholders}} are asked for first. */
async function sendToPane(command: string, run: boolean) {
  const pane = activePane();
  if (!pane) return;
  if (!command.includes("\n")) {
    await pane.suggest.insert(command, run);
    return;
  }
  const filled = placeholders(command).length
    ? await useUi.getState().askPlaceholders(command, run)
    : command;
  if (filled === null) return;
  pane.focus();
  // Several lines go in as one paste; Run was an explicit choice, so no confirmation.
  if ((await pane.paste(filled, !run)) && run) setTimeout(() => pane.send("\r"), 30);
}

function IconBtn({
  title,
  onClick,
  children,
}: {
  title: string;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <button
      title={title}
      onClick={onClick}
      className="rounded p-1 text-muted transition hover:bg-surface-2 hover:text-fg"
    >
      {children}
    </button>
  );
}
