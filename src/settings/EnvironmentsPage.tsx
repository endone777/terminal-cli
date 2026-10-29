// Settings page: environment sets (dev / stage / prod) for tabs.
import { Plus, Trash2 } from "lucide-react";

import { useT } from "@/i18n";
import { ENV_COLORS, parseVars, type EnvSet } from "@/lib/environments";
import { newId } from "@/lib/panes";
import { useSettings } from "@/stores/settings";

const field =
  "w-full rounded-lg border border-line bg-bg px-2.5 py-1.5 text-fg outline-none transition focus:border-accent focus:ring-3 focus:ring-accent/20";

export function EnvironmentsPage() {
  const t = useT();
  const envs = useSettings((s) => s.config.environments);
  const save = (next: EnvSet[]) =>
    useSettings.getState().update((c) => ({ ...c, environments: next }));
  const patch = (id: string, p: Partial<EnvSet>) =>
    save(envs.map((e) => (e.id === id ? { ...e, ...p } : e)));

  return (
    <div className="space-y-3 py-1">
      <p className="text-xs text-muted">{t("env.hint")}</p>
      {envs.map((e) => {
        const count = parseVars(e.vars).length;
        return (
          <div key={e.id} className="rounded-lg border border-line p-3">
            <div className="flex items-center gap-2">
              <input
                value={e.name}
                onChange={(ev) => patch(e.id, { name: ev.target.value })}
                className={`${field} max-w-[200px] font-medium`}
              />
              <div className="flex gap-1">
                {ENV_COLORS.map((c) => (
                  <button
                    key={c}
                    title={c}
                    onClick={() => patch(e.id, { color: c })}
                    className={`h-5 w-5 rounded-full border-2 ${e.color === c ? "border-fg" : "border-transparent"}`}
                    style={{ background: c }}
                  />
                ))}
              </div>
              <span className="ml-auto text-[11px] text-muted">{t("env.count", { n: count })}</span>
              <button
                title={t("common.delete")}
                onClick={() => save(envs.filter((x) => x.id !== e.id))}
                className="rounded p-1 text-muted hover:bg-surface-2 hover:text-bad"
              >
                <Trash2 size={14} />
              </button>
            </div>
            <textarea
              value={e.vars}
              onChange={(ev) => patch(e.id, { vars: ev.target.value })}
              rows={Math.min(10, Math.max(3, e.vars.split("\n").length + 1))}
              spellCheck={false}
              placeholder={"API_URL=https://stage.example.com\nDB_HOST=db.stage"}
              className={`${field} mt-2 resize-y font-mono text-[12px]`}
            />
          </div>
        );
      })}
      <button
        onClick={() =>
          save([
            ...envs,
            {
              id: newId("env"),
              name: ["dev", "stage", "prod"][envs.length] ?? `env ${envs.length + 1}`,
              color: ENV_COLORS[envs.length % ENV_COLORS.length],
              vars: "",
            },
          ])
        }
        className="flex items-center gap-1.5 rounded-md border border-dashed border-line px-3 py-1.5 text-xs text-muted hover:border-accent hover:text-fg"
      >
        <Plus size={13} />
        {t("env.add")}
      </button>
    </div>
  );
}
