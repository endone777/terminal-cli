import {
  GitCompare,
  Network,
  ChevronDown,
  ChevronRight,
  Eye,
  FolderTree,
  KeyRound,
  Layers,
  RefreshCw,
  Search,
  Table2,
} from "lucide-react";
import { useMemo, useState } from "react";

import { ContextMenu, type MenuItem } from "@/components/layout/ContextMenu";
import { ErDiagram } from "./ErDiagram";
import { SchemaCompare } from "./SchemaCompare";
import { useT } from "@/i18n";
import { writeClipboard } from "@/lib/clipboard";
import { migrationFor, modelFor } from "@/lib/laravel";
import { useUi } from "@/stores/ui";
import { compactNumber, qualified, quoteIdent, type DbView } from "@/lib/db";
import type { DbSchema, DbTable } from "@/lib/ipc";

const KIND_ICON = {
  table: Table2,
  partitioned: Layers,
  view: Eye,
  materialized: Eye,
  foreign: Table2,
} as const;

/** Schemas → tables → columns; double-click opens a table's rows. */
export function Explorer({
  view,
  schema,
  onInsert,
}: {
  view: DbView;
  schema: DbSchema | null;
  onInsert(text: string): void;
}) {
  const t = useT();
  const [filter, setFilter] = useState("");
  const [open, setOpen] = useState<Set<string>>(() => new Set([`s:${view.currentSchema}`]));
  const [showEr, setShowEr] = useState(false);
  const [showCompare, setShowCompare] = useState(false);
  const [menu, setMenu] = useState<{ x: number; y: number; table: DbTable } | null>(null);
  const toggle = (key: string) =>
    setOpen((s) => {
      const n = new Set(s);
      if (n.has(key)) n.delete(key);
      else n.add(key);
      return n;
    });

  const q = filter.trim().toLowerCase();
  const bySchema = useMemo(() => {
    const m = new Map<string, DbTable[]>();
    for (const s of schema?.schemas ?? []) m.set(s, []);
    for (const tb of schema?.tables ?? []) {
      if (
        q &&
        !tb.name.toLowerCase().includes(q) &&
        !tb.columns.some((c) => c.name.toLowerCase() === q)
      )
        continue;
      m.set(tb.schema, [...(m.get(tb.schema) ?? []), tb]);
    }
    return [...m].filter(([, list]) => !q || list.length);
  }, [schema, q]);

  /** Generated code: shown, then copied. */
  const showCode = async (code: string) => {
    const ok = await useUi.getState().askConfirm({
      title: t("db.menu.codeTitle"),
      detail: code,
      confirmLabel: t("db.menu.copyCode"),
    });
    if (ok) await writeClipboard(code);
  };

  const menuItems = (tb: DbTable): (MenuItem | null)[] => {
    const name = qualified(tb.schema, tb.name, view.currentSchema);
    const cols = tb.columns.map((c) => quoteIdent(c.name));
    return [
      { label: t("db.menu.open"), run: () => void view.browse(tb.schema, tb.name) },
      {
        label: t("db.menu.select"),
        run: () => onInsert(`SELECT ${cols.join(", ")}\nFROM ${name}\nLIMIT 100;\n`),
      },
      {
        label: t("db.menu.insert"),
        run: () =>
          onInsert(
            `INSERT INTO ${name} (${cols.join(", ")})\nVALUES (${cols.map(() => "").join(", ")});\n`,
          ),
      },
      { label: t("db.menu.count"), run: () => onInsert(`SELECT count(*) FROM ${name};\n`) },
      null,
      { label: t("db.menu.copyName"), run: () => void writeClipboard(name) },
      ...(schema
        ? [
            null,
            { label: t("db.menu.migration"), run: () => void showCode(migrationFor(tb, schema)) },
            { label: t("db.menu.model"), run: () => void showCode(modelFor(tb, schema)) },
          ]
        : []),
    ];
  };

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex items-center gap-1.5 px-2 pt-2 pb-1.5">
        <div className="flex min-w-0 flex-1 items-center gap-1.5 rounded-md border border-line bg-bg px-2">
          <Search size={12} className="shrink-0 text-muted" />
          <input
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
            placeholder={t("db.explorer.filter")}
            className="min-w-0 flex-1 bg-transparent py-1 text-[12px] text-fg outline-none placeholder:text-muted"
          />
        </div>
        <button
          title={t("db.cmp.title")}
          disabled={!schema}
          onClick={() => setShowCompare(true)}
          className="rounded p-1 text-muted hover:bg-surface-2 hover:text-fg disabled:opacity-40"
        >
          <GitCompare size={13} />
        </button>
        <button
          title={t("db.er.title")}
          disabled={!schema}
          onClick={() => setShowEr(true)}
          className="rounded p-1 text-muted hover:bg-surface-2 hover:text-fg disabled:opacity-40"
        >
          <Network size={13} />
        </button>
        <button
          title={t("db.explorer.refresh")}
          onClick={() => void view.loadSchema()}
          className="rounded p-1 text-muted hover:bg-surface-2 hover:text-fg"
        >
          <RefreshCw size={13} />
        </button>
      </div>
      <div className="min-h-0 flex-1 overflow-auto px-1 pb-2 text-[12.5px]">
        {!schema && !view.schemaError && (
          <p className="px-2 py-3 text-xs text-muted">{t("db.explorer.loading")}</p>
        )}
        {view.schemaError && <p className="px-2 py-3 text-xs text-bad">{view.schemaError}</p>}
        {bySchema.map(([s, list]) => {
          const sKey = `s:${s}`;
          const sOpen = open.has(sKey) || !!q;
          return (
            <div key={s}>
              <button
                onClick={() => toggle(sKey)}
                className="flex w-full items-center gap-1 rounded px-1 py-0.5 text-left text-muted hover:bg-surface-2 hover:text-fg"
              >
                {sOpen ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
                <FolderTree size={12} />
                <span
                  className={`truncate ${s === view.currentSchema ? "font-semibold text-accent" : ""}`}
                >
                  {s}
                </span>
                {s === view.currentSchema && (
                  <span className="text-[9.5px] text-accent" title={t("db.explorer.current")}>
                    ★
                  </span>
                )}
                <span className="ml-auto text-[10.5px] tabular-nums">{list.length}</span>
              </button>
              {sOpen &&
                list.map((tb) => {
                  const tKey = `t:${tb.schema}.${tb.name}`;
                  const tOpen = open.has(tKey);
                  const Icon = KIND_ICON[tb.kind] ?? Table2;
                  return (
                    <div key={tKey} className="pl-3">
                      <div
                        role="button"
                        tabIndex={-1}
                        onClick={() => toggle(tKey)}
                        onDoubleClick={() => void view.browse(tb.schema, tb.name)}
                        onContextMenu={(e) => {
                          e.preventDefault();
                          setMenu({ x: e.clientX, y: e.clientY, table: tb });
                        }}
                        title={[tb.comment, t("db.explorer.openHint")].filter(Boolean).join("\n")}
                        className="flex cursor-default items-center gap-1 rounded px-1 py-0.5 text-fg/90 hover:bg-surface-2"
                      >
                        {tOpen ? (
                          <ChevronDown size={12} className="text-muted" />
                        ) : (
                          <ChevronRight size={12} className="text-muted" />
                        )}
                        <Icon
                          size={12}
                          className={
                            tb.kind === "table" || tb.kind === "partitioned"
                              ? "text-accent"
                              : "text-accent-2"
                          }
                        />
                        <span className="min-w-0 flex-1 truncate">{tb.name}</span>
                        {tb.kind !== "view" && (
                          <span className="shrink-0 text-[10.5px] text-muted tabular-nums">
                            {compactNumber(tb.rows)}
                          </span>
                        )}
                      </div>
                      {tOpen &&
                        tb.columns.map((c) => (
                          <div
                            key={c.name}
                            onDoubleClick={() => onInsert(quoteIdent(c.name))}
                            className="flex items-center gap-1.5 rounded py-px pr-1 pl-7 text-[12px] hover:bg-surface-2"
                          >
                            {c.primaryKey ? (
                              <KeyRound size={10} className="shrink-0 text-warn" />
                            ) : (
                              <span className="w-[10px] shrink-0" />
                            )}
                            <span className="min-w-0 truncate text-fg/85">{c.name}</span>
                            <span className="ml-auto shrink-0 truncate pl-2 font-mono text-[10.5px] text-muted">
                              {c.dataType}
                              {c.nullable ? "" : " !"}
                            </span>
                          </div>
                        ))}
                    </div>
                  );
                })}
            </div>
          );
        })}
      </div>
      {showCompare && schema && (
        <SchemaCompare
          view={view}
          schema={schema}
          onClose={() => setShowCompare(false)}
          onInsert={onInsert}
        />
      )}
      {showEr && schema && (
        <ErDiagram
          schema={schema}
          initialSchema={view.currentSchema}
          onClose={() => setShowEr(false)}
          onOpenTable={(sc, name) => void view.browse(sc, name)}
        />
      )}
      {menu && (
        <ContextMenu menu={menu} items={menuItems(menu.table)} onClose={() => setMenu(null)} />
      )}
    </div>
  );
}
