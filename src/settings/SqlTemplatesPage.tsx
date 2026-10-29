// Settings page: live templates of the SQL console (own ones, and the built-in set).
import { Pencil, Plus, Trash2 } from "lucide-react";

import { useT } from "@/i18n";
import { BUILTIN_TEMPLATES, templatePreview, type SqlTemplate } from "@/lib/sqlTemplates";
import { useSettings } from "@/stores/settings";

const field =
  "w-full rounded-lg border border-line bg-bg px-2.5 py-1.5 text-fg outline-none transition focus:border-accent focus:ring-3 focus:ring-accent/20";

export function SqlTemplatesPage() {
  const t = useT();
  const own = useSettings((s) => s.config.sqlTemplates ?? []);
  const save = (next: SqlTemplate[]) =>
    useSettings.getState().update((c) => ({ ...c, sqlTemplates: next }));
  const patch = (i: number, p: Partial<SqlTemplate>) =>
    save(own.map((x, j) => (j === i ? { ...x, ...p } : x)));
  const taken = new Set(own.map((x) => x.abbr.trim().toLowerCase()));

  return (
    <div className="space-y-3 py-1">
      <p className="text-xs whitespace-pre-line text-muted">{t("sqlTpl.hint")}</p>
      {own.map((x, i) => (
        <div key={i} className="space-y-2 rounded-lg border border-line p-3">
          <div className="flex items-center gap-2">
            <input
              value={x.abbr}
              onChange={(e) => patch(i, { abbr: e.target.value.replace(/\W/g, "") })}
              placeholder="sel"
              className={`${field} w-28 font-mono font-semibold`}
            />
            <input
              value={x.description}
              onChange={(e) => patch(i, { description: e.target.value })}
              placeholder={t("sqlTpl.description")}
              className={field}
            />
            <button
              title={t("common.delete")}
              onClick={() => save(own.filter((_, j) => j !== i))}
              className="rounded p-1.5 text-muted hover:bg-surface-2 hover:text-bad"
            >
              <Trash2 size={14} />
            </button>
          </div>
          <textarea
            rows={Math.min(8, Math.max(2, x.body.split("\n").length))}
            value={x.body}
            onChange={(e) => patch(i, { body: e.target.value })}
            placeholder="SELECT * FROM ${table} WHERE ${condition}"
            spellCheck={false}
            className={`${field} resize-y font-mono text-[12px]`}
          />
        </div>
      ))}
      <button
        onClick={() => save([...own, { abbr: "", body: "", description: "" }])}
        className="flex items-center gap-1.5 rounded-md border border-dashed border-line px-3 py-1.5 text-xs text-accent hover:bg-surface-2"
      >
        <Plus size={13} /> {t("sqlTpl.add")}
      </button>

      <h3 className="pt-3 text-xs font-semibold text-muted">{t("sqlTpl.builtin")}</h3>
      <div className="overflow-hidden rounded-lg border border-line">
        {BUILTIN_TEMPLATES.map((b) => (
          <div
            key={b.abbr}
            className={`group flex items-start gap-3 border-b border-line/60 px-3 py-1.5 last:border-0 ${taken.has(b.abbr) ? "opacity-50" : ""}`}
          >
            <code className="w-12 shrink-0 font-mono text-[12px] font-semibold text-accent">
              {b.abbr}
            </code>
            <span className="min-w-0 flex-1">
              <span className="block text-[12px] text-fg">{b.description}</span>
              <span className="block truncate font-mono text-[11px] text-muted">
                {templatePreview(b.body).replace(/\n\s*/g, " ")}
              </span>
            </span>
            {taken.has(b.abbr) ? (
              <span className="text-[10.5px] text-muted">{t("sqlTpl.replaced")}</span>
            ) : (
              <button
                title={t("sqlTpl.customize")}
                onClick={() => save([...own, { ...b }])}
                className="rounded p-1 text-muted opacity-0 group-hover:opacity-100 hover:bg-surface-2 hover:text-fg"
              >
                <Pencil size={12} />
              </button>
            )}
          </div>
        ))}
      </div>
    </div>
  );
}
