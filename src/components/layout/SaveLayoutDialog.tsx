// "Save window layout": a name and an optional startup command for every pane.
import { LayoutTemplate, Server, SquareTerminal } from "lucide-react";
import { useEffect, useState } from "react";

import { formatError, useT } from "@/i18n";
import { leaves } from "@/lib/panes";
import { terminals } from "@/lib/terminals";
import { useLayouts } from "@/stores/layouts";
import { snapshot, tabTitle, useTabs } from "@/stores/tabs";

const field =
  "w-full rounded-md border border-line bg-bg px-2.5 py-1.5 text-fg outline-none focus:border-accent";

export function SaveLayoutDialog() {
  const saving = useLayouts((s) => s.saving);
  return saving ? <Form /> : null;
}

function Form() {
  const t = useT();
  const tabs = useTabs((s) => s.tabs);
  const titles = useTabs((s) => s.paneTitles);
  const cwds = useTabs((s) => s.cwds);
  const count = useLayouts((s) => s.layouts.length);
  const [name, setName] = useState(() => t("layouts.defaultName", { n: count + 1 }));
  const [commands, setCommands] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const close = () => useLayouts.setState({ saving: false });

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && close();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const save = async () => {
    try {
      await useLayouts.getState().add({
        name: name.trim() || t("layouts.defaultName", { n: count + 1 }),
        session: snapshot(useTabs.getState()),
        commands: Object.fromEntries(Object.entries(commands).filter(([, c]) => c.trim())),
      });
      close();
    } catch (e) {
      setError(formatError(e));
    }
  };

  return (
    <div
      className="fixed inset-0 z-40 flex items-start justify-center bg-black/40 pt-[10vh]"
      onMouseDown={close}
    >
      <form
        onMouseDown={(e) => e.stopPropagation()}
        onSubmit={(e) => {
          e.preventDefault();
          void save();
        }}
        className="animate-pop flex max-h-[78vh] w-[min(620px,94vw)] flex-col rounded-xl border border-line bg-surface p-5 shadow-2xl"
      >
        <div className="flex items-center gap-3">
          <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-accent/15 text-accent">
            <LayoutTemplate size={18} />
          </div>
          <div>
            <h2 className="text-sm font-semibold text-fg">{t("layouts.saveTitle")}</h2>
            <p className="text-[11px] text-muted">{t("layouts.saveHint")}</p>
          </div>
        </div>
        <label className="mt-4 block">
          <span className="mb-1 block text-xs text-muted">{t("layouts.name")}</span>
          <input
            autoFocus
            value={name}
            onChange={(e) => setName(e.target.value)}
            className={field}
          />
        </label>
        <div className="mt-4 min-h-0 flex-1 space-y-3 overflow-y-auto">
          {tabs.map((tab, i) => (
            <div key={tab.id} className="rounded-lg border border-line p-2.5">
              <div className="mb-1.5 text-xs font-medium text-fg">
                {i + 1}. {tabTitle(tab, titles, cwds)}
              </div>
              {leaves(tab.root).map((id) => {
                const pane = terminals.get(id);
                const where = pane?.ssh ? pane.ssh.label : (cwds[id] ?? pane?.label ?? "");
                return (
                  <div key={id} className="mt-1 flex items-center gap-2">
                    <span
                      className="flex w-44 shrink-0 items-center gap-1.5 truncate text-[11px] text-muted"
                      title={where}
                    >
                      {pane?.ssh ? <Server size={12} /> : <SquareTerminal size={12} />}
                      <span className="truncate">{where}</span>
                    </span>
                    <input
                      value={commands[id] ?? ""}
                      onChange={(e) => setCommands((c) => ({ ...c, [id]: e.target.value }))}
                      placeholder={t("layouts.commandPlaceholder")}
                      className={`${field} font-mono text-[12px]`}
                    />
                  </div>
                );
              })}
            </div>
          ))}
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
