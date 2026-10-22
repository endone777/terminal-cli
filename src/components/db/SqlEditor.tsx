import {
  acceptCompletion,
  closeBrackets,
  closeBracketsKeymap,
  completionKeymap,
} from "@codemirror/autocomplete";
import {
  defaultKeymap,
  history,
  historyKeymap,
  indentWithTab,
  toggleComment,
} from "@codemirror/commands";
import {
  bracketMatching,
  HighlightStyle,
  indentOnInput,
  syntaxHighlighting,
} from "@codemirror/language";
import { highlightSelectionMatches, searchKeymap } from "@codemirror/search";
import { Compartment, EditorSelection, EditorState } from "@codemirror/state";
import {
  drawSelection,
  EditorView,
  highlightActiveLine,
  highlightActiveLineGutter,
  keymap,
  lineNumbers,
  placeholder,
} from "@codemirror/view";
import { tags } from "@lezer/highlight";
import { lintGutter, linter, type Diagnostic } from "@codemirror/lint";
import { KeyRound } from "lucide-react";
import { formatDialect, postgresql } from "sql-formatter";
import { forwardRef, useEffect, useImperativeHandle, useRef, useState } from "react";

import { t as translate, useT, type Key } from "@/i18n";
import {
  addAliases,
  expandStar,
  lintSql,
  qualifyTables,
  tableAt,
  tableDoc,
  type Rewrite,
} from "@/lib/sqlAnalysis";
import { statementAt } from "@/lib/sqlSplit";
import { changesData } from "@/lib/explain";

import type { DbSchema, DbTable } from "@/lib/ipc";
import { sqlExtensions } from "@/lib/dbCompletion";
import { allTemplates } from "@/lib/sqlTemplates";
import { useSettings } from "@/stores/settings";

/** Templates as configured now (read on every keystroke, so edits apply at once). */
const templates = () => allTemplates(useSettings.getState().config.sqlTemplates ?? []);

export interface SqlEditorHandle {
  text(): string;
  /** The selected text and where it starts, or null without a selection. */
  selection(): { text: string; from: number } | null;
  cursor(): number;
  /** Moves the cursor (and scrolls) to an offset, e.g. an error position. */
  reveal(pos: number): void;
  insert(text: string): void;
  replaceAll(text: string): void;
  focus(): void;
}

const theme = EditorView.theme({
  "&": {
    height: "100%",
    fontSize: "13px",
    backgroundColor: "transparent",
    color: "var(--ui-text)",
  },
  ".cm-scroller": { fontFamily: "var(--font-mono, ui-monospace, monospace)", lineHeight: "1.55" },
  ".cm-content": { caretColor: "var(--ui-accent)", padding: "6px 0" },
  ".cm-cursor": { borderLeftColor: "var(--ui-accent)", borderLeftWidth: "2px" },
  ".cm-gutters": {
    backgroundColor: "transparent",
    color: "var(--ui-text-muted)",
    border: "none",
    opacity: "0.7",
  },
  ".cm-activeLine": { backgroundColor: "color-mix(in srgb, var(--ui-surface-2) 55%, transparent)" },
  ".cm-activeLineGutter": { backgroundColor: "transparent", color: "var(--ui-text)" },
  "&.cm-focused .cm-selectionBackground, .cm-selectionBackground, ::selection": {
    backgroundColor: "color-mix(in srgb, var(--ui-accent) 30%, transparent) !important",
  },
  ".cm-selectionMatch": {
    backgroundColor: "color-mix(in srgb, var(--ui-accent) 15%, transparent)",
  },
  ".cm-matchingBracket": { outline: "1px solid var(--ui-accent)", backgroundColor: "transparent" },
  ".cm-placeholder": { color: "var(--ui-text-muted)" },
  ".cm-tooltip": {
    backgroundColor: "var(--ui-surface)",
    border: "1px solid var(--ui-border)",
    borderRadius: "8px",
    boxShadow: "0 12px 32px rgba(0,0,0,.35)",
    overflow: "hidden",
  },
  ".cm-tooltip-autocomplete > ul": { fontFamily: "var(--font-mono, monospace)", maxHeight: "18em" },
  ".cm-tooltip-autocomplete > ul > li": { padding: "2px 8px !important" },
  ".cm-tooltip-autocomplete > ul > li[aria-selected]": {
    backgroundColor: "color-mix(in srgb, var(--ui-accent) 28%, transparent)",
    color: "var(--ui-text)",
  },
  ".cm-completionDetail": { color: "var(--ui-text-muted)", fontStyle: "normal", marginLeft: "1em" },
  ".cm-completionMatchedText": {
    textDecoration: "none",
    color: "var(--ui-accent)",
    fontWeight: "600",
  },
  ".cm-panels": { backgroundColor: "var(--ui-surface)", color: "var(--ui-text)" },
  ".cm-tooltip-lint": { padding: "4px 8px", fontSize: "12px" },
  ".cm-diagnostic": { borderLeft: "none", padding: "0" },
  ".cm-searchMatch": { backgroundColor: "color-mix(in srgb, var(--ui-warning) 35%, transparent)" },
});

const highlight = HighlightStyle.define([
  { tag: tags.keyword, color: "var(--ui-accent)", fontWeight: "600" },
  { tag: [tags.string, tags.special(tags.string)], color: "var(--ui-success)" },
  { tag: [tags.number, tags.bool, tags.null], color: "var(--ui-warning)" },
  {
    tag: [tags.lineComment, tags.blockComment],
    color: "var(--ui-text-muted)",
    fontStyle: "italic",
  },
  { tag: [tags.typeName, tags.standard(tags.name)], color: "var(--ui-accent-2)" },
  { tag: tags.operator, color: "var(--ui-text-muted)" },
  { tag: [tags.special(tags.name), tags.quote], color: "var(--ui-accent-2)" },
]);

export const SqlEditor = forwardRef<
  SqlEditorHandle,
  {
    initial: string;
    schema: DbSchema | null;
    /** Schema that unqualified table names belong to (search_path). */
    defaultSchema: string;
    placeholderText: string;
    onChange(text: string): void;
    onRun(mode: "current" | "all"): void;
    /** Ctrl+click / Ctrl+B on a table name. */
    onOpenTable(schema: string, name: string): void;
  }
>(function SqlEditor(
  { initial, schema, defaultSchema, placeholderText, onChange, onRun, onOpenTable },
  ref,
) {
  const t = useT();
  const host = useRef<HTMLDivElement>(null);
  const view = useRef<EditorView | null>(null);
  const lang = useRef(new Compartment());
  const schemaRef = useRef(schema);
  const defaultRef = useRef(defaultSchema);
  defaultRef.current = defaultSchema;
  const handlers = useRef({ onChange, onRun, onOpenTable });
  handlers.current = { onChange, onRun, onOpenTable };
  const [popup, setPopup] = useState<Popup | null>(null);
  const popupRef = useRef<Popup | null>(null);
  popupRef.current = popup;

  /** Where a document position is drawn on screen (popups are fixed, over everything). */
  const at = (pos: number) => {
    const c = view.current?.coordsAtPos(pos);
    return c ? { x: c.left, y: c.bottom + 2 } : { x: 40, y: 80 };
  };
  const apply = (rewrites: Rewrite[]) => {
    const v = view.current;
    if (!v || !rewrites.length) return;
    v.dispatch({ changes: rewrites });
    v.focus();
  };

  useEffect(() => {
    let saveTimer: ReturnType<typeof setTimeout> | undefined;
    const run = (mode: "current" | "all") => () => {
      handlers.current.onRun(mode);
      return true;
    };
    const tableHere = (v: EditorView, pos: number) => {
      const sch = schemaRef.current;
      return sch ? tableAt(v.state.doc.toString(), pos, sch, defaultRef.current) : null;
    };
    const openHere = (v: EditorView, pos: number) => {
      const tb = tableHere(v, pos);
      if (tb) handlers.current.onOpenTable(tb.schema, tb.name);
      return !!tb;
    };
    const docHere = (v: EditorView) => {
      const pos = v.state.selection.main.head;
      const tb = tableHere(v, pos);
      if (tb) setPopup({ kind: "doc", ...at(pos), table: tb });
      return true;
    };
    const actionsHere = (v: EditorView) => {
      const pos = v.state.selection.main.head;
      const sch = schemaRef.current;
      const text = v.state.doc.toString();
      const items: Action[] = [];
      if (sch) {
        const star = expandStar(text, pos, sch, defaultRef.current);
        if (star) items.push({ label: "db.act.expandStar", rewrites: [star] });
        const q = qualifyTables(text, pos, sch, defaultRef.current);
        if (q.length) items.push({ label: "db.act.qualify", rewrites: q });
      }
      const al = addAliases(text, pos);
      if (al.length) items.push({ label: "db.act.alias", rewrites: al });
      const st = statementAt(text, pos);
      if (st && !/^\s*explain\b/i.test(st.text)) {
        // A change: the plan without running it first; ANALYZE runs it (Orbit rolls it back).
        if (changesData(st.text))
          items.push({
            label: "db.act.explainPlan",
            rewrites: [{ from: st.from, to: st.from, insert: "EXPLAIN " }],
          });
        items.push({
          label: changesData(st.text) ? "db.act.explainRollback" : "db.act.explain",
          rewrites: [{ from: st.from, to: st.from, insert: "EXPLAIN (ANALYZE, BUFFERS) " }],
        });
      }
      if (st) {
        const formatted = formatSql(st.text);
        if (formatted && formatted !== st.text)
          items.push({
            label: "db.act.format",
            rewrites: [{ from: st.from, to: st.to, insert: formatted }],
          });
      }
      if (items.length) setPopup({ kind: "actions", ...at(pos), items, index: 0 });
      return true;
    };
    const formatAll = (v: EditorView) => {
      const sel = v.state.selection.main;
      const from = sel.empty ? 0 : sel.from;
      const to = sel.empty ? v.state.doc.length : sel.to;
      const out = formatSql(v.state.sliceDoc(from, to));
      if (out !== null) v.dispatch({ changes: { from, to, insert: out } });
      return true;
    };
    // Keys while a popup is open: it takes arrows, Enter and Esc.
    const popupKeys = (key: string) => () => {
      const p = popupRef.current;
      if (!p) return false;
      if (key === "Escape") setPopup(null);
      else if (p.kind === "actions") {
        if (key === "ArrowDown")
          setPopup({ ...p, index: Math.min(p.items.length - 1, p.index + 1) });
        else if (key === "ArrowUp") setPopup({ ...p, index: Math.max(0, p.index - 1) });
        else if (key === "Enter") {
          setPopup(null);
          apply(p.items[p.index].rewrites);
        }
      } else return false;
      return true;
    };
    const v = new EditorView({
      parent: host.current!,
      state: EditorState.create({
        doc: initial,
        extensions: [
          lineNumbers(),
          highlightActiveLineGutter(),
          highlightActiveLine(),
          history(),
          drawSelection(),
          indentOnInput(),
          bracketMatching(),
          closeBrackets(),
          highlightSelectionMatches(),
          placeholder(placeholderText),
          lang.current.of(sqlExtensions(() => schemaRef.current, templates, defaultSchema)),
          syntaxHighlighting(highlight),
          theme,
          EditorView.lineWrapping,
          lintGutter(),
          linter(
            (v) => {
              const sch = schemaRef.current;
              if (!sch) return [];
              return lintSql(v.state.doc.toString(), sch, defaultRef.current).map(
                (p): Diagnostic => ({
                  from: p.from,
                  to: p.to,
                  severity: p.severity,
                  message:
                    p.kind === "table"
                      ? translate("db.lint.table", { name: p.name ?? "" })
                      : p.kind === "column"
                        ? translate("db.lint.column", { name: p.name ?? "" })
                        : translate("db.lint.noWhere"),
                }),
              );
            },
            { delay: 400 },
          ),
          EditorView.domEventHandlers({
            mousedown: (e, v) => {
              if (!(e.ctrlKey || e.metaKey) || e.button !== 0) return false;
              const pos = v.posAtCoords({ x: e.clientX, y: e.clientY });
              if (pos == null || !openHere(v, pos)) return false;
              e.preventDefault();
              return true;
            },
          }),
          keymap.of([
            { key: "Escape", run: popupKeys("Escape") },
            { key: "ArrowDown", run: popupKeys("ArrowDown") },
            { key: "ArrowUp", run: popupKeys("ArrowUp") },
            { key: "Enter", run: popupKeys("Enter") },
            { key: "Mod-b", run: (v) => openHere(v, v.state.selection.main.head) },
            { key: "Mod-q", run: docHere },
            { key: "Alt-Enter", run: actionsHere },
            { key: "Mod-Alt-l", run: formatAll },
            { key: "Mod-Enter", run: run("current") },
            // Tab takes the highlighted suggestion (a template expands), as in JetBrains IDEs.
            { key: "Tab", run: acceptCompletion },
            { key: "Mod-Shift-Enter", run: run("all") },
            { key: "Mod-/", run: toggleComment },
            ...closeBracketsKeymap,
            ...completionKeymap,
            ...searchKeymap,
            ...historyKeymap,
            indentWithTab,
            ...defaultKeymap,
          ]),
          EditorView.updateListener.of((u) => {
            if (u.selectionSet || u.docChanged)
              if (popupRef.current?.kind === "doc") setPopup(null);
            if (!u.docChanged) return;
            clearTimeout(saveTimer);
            saveTimer = setTimeout(() => handlers.current.onChange(u.state.doc.toString()), 400);
          }),
        ],
      }),
    });
    view.current = v;
    return () => {
      clearTimeout(saveTimer);
      handlers.current.onChange(v.state.doc.toString());
      v.destroy();
      view.current = null;
    };
    // The editor is created once; later props go through refs.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // New schema: completion gets the new tables and columns.
  useEffect(() => {
    schemaRef.current = schema;
    view.current?.dispatch({
      effects: lang.current.reconfigure(
        sqlExtensions(() => schemaRef.current, templates, defaultSchema),
      ),
    });
  }, [schema, defaultSchema]);

  useImperativeHandle(ref, () => ({
    text: () => view.current?.state.doc.toString() ?? "",
    selection: () => {
      const s = view.current?.state.selection.main;
      if (!s || s.empty) return null;
      return { text: view.current!.state.sliceDoc(s.from, s.to), from: s.from };
    },
    cursor: () => view.current?.state.selection.main.head ?? 0,
    reveal: (pos) => {
      const v = view.current;
      if (!v) return;
      const p = Math.min(pos, v.state.doc.length);
      v.dispatch({ selection: EditorSelection.cursor(p), scrollIntoView: true });
      v.focus();
    },
    insert: (text) => {
      const v = view.current;
      if (!v) return;
      v.dispatch(v.state.replaceSelection(text));
      v.focus();
    },
    replaceAll: (text) => {
      const v = view.current;
      if (!v) return;
      v.dispatch({ changes: { from: 0, to: v.state.doc.length, insert: text } });
      v.focus();
    },
    focus: () => view.current?.focus(),
  }));

  return (
    <div className="relative h-full min-h-0">
      <div ref={host} className="h-full min-h-0 overflow-hidden" />
      {popup?.kind === "doc" && schema && (
        <TableDoc
          doc={tableDoc(popup.table, schema, defaultSchema)}
          x={popup.x}
          y={popup.y}
          onClose={() => setPopup(null)}
          onOpen={() => {
            setPopup(null);
            onOpenTable(popup.table.schema, popup.table.name);
          }}
        />
      )}
      {popup?.kind === "actions" && (
        <div
          className="fixed z-50 min-w-[240px] overflow-hidden rounded-md border border-line bg-surface py-1 text-[12px] shadow-xl"
          style={{
            left: Math.min(popup.x, window.innerWidth - 320),
            top: Math.min(popup.y, window.innerHeight - 200),
          }}
          onMouseDown={(e) => e.preventDefault()}
        >
          {popup.items.map((it, i) => (
            <button
              key={it.label}
              onMouseEnter={() => setPopup({ ...popup, index: i })}
              onClick={() => {
                setPopup(null);
                apply(it.rewrites);
              }}
              className={`block w-full px-3 py-1 text-left ${i === popup.index ? "bg-accent/25 text-fg" : "text-fg/85"}`}
            >
              {t(it.label as Key)}
            </button>
          ))}
        </div>
      )}
    </div>
  );
});

type Action = { label: string; rewrites: Rewrite[] };
type Popup =
  | { kind: "doc"; x: number; y: number; table: DbTable }
  | { kind: "actions"; x: number; y: number; items: Action[]; index: number };

/** PostgreSQL formatting; null when the text does not parse. */
export function formatSql(text: string): string | null {
  try {
    return formatDialect(text, { dialect: postgresql, keywordCase: "upper", tabWidth: 2 });
  } catch {
    return null;
  }
}

function TableDoc({
  doc,
  x,
  y,
  onClose,
  onOpen,
}: {
  doc: ReturnType<typeof tableDoc>;
  x: number;
  y: number;
  onClose(): void;
  onOpen(): void;
}) {
  const t = useT();
  return (
    <div
      className="fixed z-50 max-h-[50vh] w-[min(560px,90vw)] overflow-auto rounded-lg border border-line bg-surface p-3 text-[12px] shadow-2xl"
      style={{
        left: Math.max(
          8,
          Math.min(x, window.innerWidth - Math.min(560, window.innerWidth * 0.9) - 8),
        ),
        top: Math.min(y, window.innerHeight * 0.5 - 8),
      }}
      onMouseDown={(e) => e.preventDefault()}
    >
      <div className="mb-1 flex items-center gap-2">
        <span className="font-mono font-semibold text-fg">{doc.title}</span>
        <span className="text-[10.5px] text-muted">
          {doc.kind} · ≈{doc.rows} {t("db.doc.rows")}
        </span>
        <div className="flex-1" />
        <button className="text-[11px] text-accent hover:underline" onClick={onOpen}>
          {t("db.menu.open")}
        </button>
        <button className="text-muted hover:text-fg" onClick={onClose}>
          ✕
        </button>
      </div>
      {doc.comment && <p className="mb-1.5 text-[11.5px] text-muted italic">{doc.comment}</p>}
      <table className="w-full font-mono text-[11.5px]">
        <tbody>
          {doc.columns.map((c) => (
            <tr key={c.name} className="border-t border-line/40">
              <td className="py-0.5 pr-2 whitespace-nowrap text-fg">
                {c.primaryKey && <KeyRound size={10} className="mr-1 inline text-warn" />}
                {c.name}
              </td>
              <td className="pr-2 whitespace-nowrap text-accent-2">{c.dataType}</td>
              <td className="pr-2 whitespace-nowrap text-muted">{c.nullable ? "" : "NOT NULL"}</td>
              <td className="max-w-[200px] truncate text-muted">
                {c.fk
                  ? `→ ${c.fk.refTable}.${c.fk.refColumns[0]}`
                  : c.default
                    ? `= ${c.default}`
                    : ""}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      {doc.referencedBy.length > 0 && (
        <p className="mt-1.5 text-[11px] text-muted">
          {t("db.doc.referencedBy")}: {doc.referencedBy.join(", ")}
        </p>
      )}
    </div>
  );
}
