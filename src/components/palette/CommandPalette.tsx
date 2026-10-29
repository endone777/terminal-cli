import { Command } from "cmdk";
import {
  BookMarked,
  BookOpen,
  Check,
  AppWindow,
  CircleOff,
  Columns2,
  Languages,
  LayoutTemplate,
  Monitor,
  Palette,
  Save,
  Server,
  Search,
  Settings2,
  ShieldCheck,
  Sparkles,
  SquareTerminal,
  Tag,
  Trash2,
  Zap,
} from "lucide-react";
import { useEffect, useMemo, useState } from "react";

import { LOCALES, t, useLocale, useT, type Key } from "@/i18n";
import {
  actionAvailable,
  actionKeys,
  actions,
  actionTitle,
  type Action,
  type ActionGroup,
} from "@/lib/actions";
import { comboLabel } from "@/lib/keymap";
import { connectHost, quickConnect } from "@/lib/ssh";
import { applyCommand } from "@/lib/snippets";
import { searchByDescription } from "@/suggest/engine";
import { RECIPES } from "@/suggest/recipes";
import { paletteFilter } from "@/lib/paletteFilter";
import { loadReference, REFERENCE_LICENSE, searchReference } from "@/lib/reference";
import { useSnippets } from "@/stores/snippets";
import { terminals } from "@/lib/terminals";
import { hostAddress, hostLabel, looksLikeDestination, useHosts } from "@/stores/hosts";
import { useSettings } from "@/stores/settings";
import { parseVars } from "@/lib/environments";
import { instantiate } from "@/lib/layouts";
import { isPrivateHost, parseVncAddress } from "@/lib/vnc";
import { KindIcon } from "@/components/hosts/HostSidebar";
import { leaves } from "@/lib/panes";
import { useLayouts } from "@/stores/layouts";
import { activeTabOf, useTabs } from "@/stores/tabs";
import { useUi, type PaletteMode } from "@/stores/ui";
import { useVault } from "@/stores/vault";

const PLACEHOLDER: Record<PaletteMode, Key> = {
  commands: "palette.commands",
  themes: "palette.themes",
  shells: "palette.shells",
  environments: "palette.environments",
  hosts: "palette.hosts",
  languages: "palette.languages",
  snippets: "palette.snippets",
  reference: "palette.reference",
};

/** Shift was held when the item was chosen: run the command instead of inserting it. */
let shiftHeld = false;

/** Actions that open another palette mode must not close the palette. */
const REOPENS = new Set([
  "view.theme",
  "view.language",
  "tab.newWithShell",
  "ssh.connect",
  "snippets.palette",
  "reference.open",
]);

const groupCls =
  "[&_[cmdk-group-heading]]:px-3 [&_[cmdk-group-heading]]:pt-2 [&_[cmdk-group-heading]]:pb-1 [&_[cmdk-group-heading]]:text-[11px] [&_[cmdk-group-heading]]:text-muted";
const itemCls = "flex cursor-default items-center gap-2.5 rounded-lg px-3 py-2 text-fg/90";
const kbdCls =
  "ml-auto rounded-lg border border-line bg-bg px-1.5 py-0.5 text-[10.5px] text-muted shadow-[inset_0_-1px_0] shadow-line";

/** An icon per action group, so a long list can be scanned by shape. */
const GROUP_ICONS: Record<ActionGroup, typeof Search> = {
  App: Settings2,
  Commands: Zap,
  Panes: Columns2,
  Security: ShieldCheck,
  SSH: Server,
  Tabs: AppWindow,
  Terminal: SquareTerminal,
  View: Monitor,
};

export function CommandPalette() {
  const t = useT();
  const mode = useUi((s) => s.palette);
  const close = useUi((s) => s.closePalette);
  const [query, setQuery] = useState("");

  useEffect(() => setQuery(""), [mode]);

  const dismiss = () => {
    useSettings.getState().previewTheme(null);
    close();
    const tab = activeTabOf(useTabs.getState());
    // Back to the terminal, unless the chosen item opened a dialog of its own.
    if (tab)
      requestAnimationFrame(() => {
        const ui = useUi.getState();
        if (ui.placeholders || ui.textRequest || ui.confirm || ui.palette) return;
        terminals.get(tab.activePane)?.focus();
      });
  };

  if (!mode) return null;
  return (
    <div
      className="fixed inset-0 z-40 flex items-start justify-center dialog-backdrop pt-[12vh]"
      onMouseDown={dismiss}
    >
      <Command
        loop
        filter={paletteFilter}
        label="Command palette"
        // Snippet search ranks by description itself; cmdk's own filter would hide results.
        shouldFilter={mode !== "snippets" && mode !== "reference" && mode !== "commands"}
        className="animate-pop w-[min(620px,92vw)] overflow-hidden rounded-2xl border border-line bg-surface/95 shadow-[0_24px_64px_-16px_rgb(0_0_0/0.6)] backdrop-blur-xl"
        onMouseDown={(e) => e.stopPropagation()}
        onKeyDown={(e) => {
          shiftHeld = e.shiftKey;
          if (e.key === "Escape") {
            e.preventDefault();
            dismiss();
          }
        }}
      >
        <div className="flex items-center gap-2.5 border-b border-line px-4">
          <Search size={16} className="shrink-0 text-muted" />
          <Command.Input
            autoFocus
            value={query}
            onValueChange={setQuery}
            placeholder={t(PLACEHOLDER[mode])}
            className="w-full bg-transparent py-3.5 text-[14px] text-fg outline-none placeholder:text-muted"
          />
        </div>
        <Command.List className="max-h-[360px] overflow-y-auto p-1.5">
          <Command.Empty className="px-3 py-6 text-center text-muted">
            {t("palette.empty")}
          </Command.Empty>
          {mode === "commands" && <Commands onDone={dismiss} query={query} />}
          {mode === "themes" && <Themes onDone={dismiss} />}
          {mode === "shells" && <Shells onDone={dismiss} />}
          {mode === "environments" && <Environments onDone={dismiss} />}
          {mode === "hosts" && <Hosts onDone={dismiss} query={query} />}
          {mode === "languages" && <LanguageList onDone={dismiss} />}
          {mode === "snippets" && <SnippetList onDone={dismiss} query={query} />}
          {mode === "reference" && <ReferenceList onDone={dismiss} query={query} />}
        </Command.List>
        <div className="flex items-center gap-3 border-t border-line px-4 py-2 text-[11px] text-muted">
          <span>
            <kbd className={kbdCls.replace("ml-auto ", "")}>↑↓</kbd> {t("palette.hint.move")}
          </span>
          <span>
            <kbd className={kbdCls.replace("ml-auto ", "")}>↵</kbd> {t("palette.hint.run")}
          </span>
          <span>
            <kbd className={kbdCls.replace("ml-auto ", "")}>esc</kbd> {t("palette.hint.close")}
          </span>
        </div>
      </Command>
    </div>
  );
}

/** Actions by group; while searching, one list best match first (cmdk keeps group order). */
function Commands({ onDone, query }: { onDone: () => void; query: string }) {
  const t = useT();
  // Recompute when the vault state changes so the right vault actions show.
  const vaultState = useVault((s) => `${s.exists}:${s.unlocked}`);

  const groups = useMemo(() => {
    const m = new Map<Action["group"], Action[]>();
    for (const a of actions) {
      if (a.id === "app.palette" || a.id.startsWith("tab.goto") || !actionAvailable(a)) continue;
      m.set(a.group, [...(m.get(a.group) ?? []), a]);
    }
    return [...m];
  }, [vaultState]);

  const item = (a: Action, group: Action["group"]) => {
    const title = actionTitle(a);
    const Icon = GROUP_ICONS[group];
    return (
      <Command.Item
        key={a.id}
        value={a.id}
        className={itemCls}
        onSelect={() => {
          if (!REOPENS.has(a.id)) onDone();
          a.run();
        }}
      >
        <Icon size={14} className="shrink-0 text-muted" />
        <span>{title}</span>
        {query.trim() && <span className="text-[11px] text-muted">{t(`group.${group}`)}</span>}
        {actionKeys(a)[0] && <kbd className={kbdCls}>{comboLabel(actionKeys(a)[0])}</kbd>}
      </Command.Item>
    );
  };

  if (query.trim()) {
    // Searchable in both languages: the English id words also match.
    const found = groups
      .flatMap(([group, items]) =>
        items.map((a) => ({
          a,
          group,
          score: paletteFilter(`${actionTitle(a)} ${t(`group.${group}`)} ${a.id}`, query),
        })),
      )
      .filter((x) => x.score > 0)
      .sort((x, y) => y.score - x.score);
    return <>{found.map((x) => item(x.a, x.group))}</>;
  }

  return groups.map(([group, items]) => (
    <Command.Group key={group} heading={t(`group.${group}`)} className={groupCls}>
      {items.map((a) => item(a, group))}
    </Command.Group>
  ));
}

function Themes({ onDone }: { onDone: () => void }) {
  const themes = useSettings((s) => s.themes);
  const current = useSettings((s) => s.config.appearance.theme);

  // Restore the saved theme if the palette unmounts without a choice.
  useEffect(() => () => useSettings.getState().previewTheme(null), []);

  return themes.map((th) => (
    <Command.Item
      key={th.id}
      value={th.name}
      className={itemCls}
      onSelect={() => {
        useSettings.getState().setTheme(th.id);
        onDone();
      }}
      onPointerMove={() => useSettings.getState().previewTheme(th.id)}
      ref={(el) => {
        // cmdk marks the highlighted item with data-selected; mirror it into the preview.
        if (!el) return;
        const obs = new MutationObserver(() => {
          if (el.dataset.selected === "true") useSettings.getState().previewTheme(th.id);
        });
        obs.observe(el, { attributes: true, attributeFilter: ["data-selected"] });
        return () => obs.disconnect();
      }}
    >
      <Palette size={14} style={{ color: th.ui.accent }} />
      <span>{th.name}</span>
      <span className="ml-auto flex gap-0.5">
        {[
          th.terminal.background,
          th.terminal.red,
          th.terminal.green,
          th.terminal.yellow,
          th.terminal.blue,
          th.terminal.magenta,
        ].map((c, i) => (
          <span
            key={i}
            className="h-3 w-3 rounded-sm border border-black/20"
            style={{ background: c }}
          />
        ))}
      </span>
      <Check size={14} className={th.id === current ? "text-accent" : "invisible"} />
    </Command.Item>
  ));
}

function Shells({ onDone }: { onDone: () => void }) {
  const t = useT();
  const shells = useSettings((s) => s.shells);
  const layouts = useLayouts((s) => s.layouts);
  const envs = useSettings((s) => s.config.environments);
  return (
    <>
      <Command.Group heading={t("palette.group.shells")} className={groupCls}>
        <ShellItems onDone={onDone} shells={shells} />
      </Command.Group>
      {envs.length > 0 && (
        <Command.Group heading={t("env.title")} className={groupCls}>
          {envs.map((e) => (
            <Command.Item
              key={e.id}
              value={`env ${e.name}`}
              className={itemCls}
              onSelect={() => {
                onDone();
                useTabs.getState().openTab({ envId: e.id });
              }}
            >
              <Tag size={14} style={{ color: e.color }} />
              <span>{t("env.newTab", { name: e.name })}</span>
            </Command.Item>
          ))}
        </Command.Group>
      )}
      <Command.Group heading={t("layouts.title")} className={groupCls}>
        {layouts.map((l) => {
          const panes = l.session.tabs.reduce((n, tab) => n + leaves(tab.root).length, 0);
          return (
            <Command.Item
              key={l.id}
              value={`layout ${l.name}`}
              className={`group ${itemCls}`}
              onSelect={() => {
                onDone();
                const { tabs, panes: opts } = instantiate(l);
                useTabs.getState().addTabs(tabs, opts);
              }}
            >
              <LayoutTemplate size={14} className="text-accent" />
              <span>{l.name}</span>
              <span className="ml-auto text-[11px] text-muted">
                {t("layouts.summary", { tabs: l.session.tabs.length, panes })}
              </span>
              <button
                title={t("common.delete")}
                className="invisible rounded p-0.5 text-muted group-hover:visible hover:text-bad"
                onMouseDown={(e) => e.preventDefault()}
                onClick={(e) => {
                  e.stopPropagation();
                  void useLayouts.getState().remove(l.id);
                }}
              >
                <Trash2 size={13} />
              </button>
            </Command.Item>
          );
        })}
        <Command.Item
          value="layout save current"
          className={itemCls}
          onSelect={() => {
            onDone();
            useLayouts.setState({ saving: true });
          }}
        >
          <Save size={14} className="text-muted" />
          <span className="text-muted">{t("action.layout.save")}</span>
        </Command.Item>
      </Command.Group>
    </>
  );
}

/** Applies an environment set to the active pane (or leaves the current one). */
function Environments({ onDone }: { onDone: () => void }) {
  const t = useT();
  const envs = useSettings((s) => s.config.environments);
  const paneId = useTabs((s) => activeTabOf(s)?.activePane);
  const current = useTabs((s) => (paneId ? s.envs[paneId] : undefined));
  const pane = paneId ? terminals.get(paneId) : undefined;
  if (!pane || !paneId) return null;
  return (
    <>
      {envs.map((e) => (
        <Command.Item
          key={e.id}
          value={e.name}
          className={itemCls}
          onSelect={() => {
            onDone();
            if (current && current !== e.id) pane.clearEnv();
            pane.applyEnv(e);
            useTabs.getState().setEnv(paneId, e.id);
          }}
        >
          <Tag size={14} style={{ color: e.color }} />
          <span>{e.name}</span>
          <span className="ml-auto truncate font-mono text-[11px] text-muted">
            {t("env.count", { n: parseVars(e.vars).length })}
          </span>
          <Check size={14} className={current === e.id ? "text-accent" : "invisible"} />
        </Command.Item>
      ))}
      {current && (
        <Command.Item
          value="none clear"
          className={itemCls}
          onSelect={() => {
            onDone();
            pane.clearEnv();
            useTabs.getState().setEnv(paneId, null);
          }}
        >
          <CircleOff size={14} className="text-muted" />
          <span>{t("env.clear")}</span>
        </Command.Item>
      )}
      <Command.Item
        value="settings edit environments"
        className={itemCls}
        onSelect={() => {
          onDone();
          useUi.getState().openSettings("environments");
        }}
      >
        <Settings2 size={14} className="text-muted" />
        <span className="text-muted">{t("env.edit")}</span>
      </Command.Item>
    </>
  );
}

function ShellItems({
  onDone,
  shells,
}: {
  onDone: () => void;
  shells: { id: string; name: string; command: string }[];
}) {
  return shells.map((sh) => (
    <Command.Item
      key={sh.id}
      value={`${sh.name} ${sh.command}`}
      className={itemCls}
      onSelect={() => {
        onDone();
        useTabs.getState().newTab(sh.id);
      }}
    >
      <SquareTerminal size={14} className="text-accent" />
      <span>{sh.name}</span>
      <span className="ml-auto truncate font-mono text-[11px] text-muted">{sh.command}</span>
    </Command.Item>
  ));
}

function LanguageList({ onDone }: { onDone: () => void }) {
  const locale = useLocale();
  const setting = useSettings((s) => s.config.appearance.language);
  const choose = (language: "auto" | "en" | "ru") => {
    useSettings.getState().update((c) => ({ ...c, appearance: { ...c.appearance, language } }));
    onDone();
  };
  return (
    <>
      {LOCALES.map((l) => (
        <Command.Item key={l.id} value={l.name} className={itemCls} onSelect={() => choose(l.id)}>
          <Languages size={14} className="text-accent" />
          <span>{l.name}</span>
          <Check
            size={14}
            className={`ml-auto ${setting !== "auto" && l.id === locale ? "text-accent" : "invisible"}`}
          />
        </Command.Item>
      ))}
      <Command.Item value="auto system" className={itemCls} onSelect={() => choose("auto")}>
        <Languages size={14} className="text-muted" />
        <span>Auto (system) / Авто (как в системе)</span>
        <Check
          size={14}
          className={`ml-auto ${setting === "auto" ? "text-accent" : "invisible"}`}
        />
      </Command.Item>
    </>
  );
}

/** A direct (unencrypted) VNC connection; over the internet only after a warning. */
async function openDirectVnc(text: string) {
  const a = parseVncAddress(text);
  if (!a) return;
  if (!isPrivateHost(a.host)) {
    const ok = await useUi.getState().askConfirm({
      title: t("vnc.publicTitle", { host: a.host }),
      detail: t("vnc.publicDetail"),
      confirmLabel: t("vnc.connectAnyway"),
    });
    if (!ok) return;
  }
  useTabs.getState().newVncTab({
    target: { type: "direct", host: a.host, port: a.port },
    label: `${a.host}:${a.port}`,
  });
}

function Hosts({ onDone, query }: { onDone: () => void; query: string }) {
  const t = useT();
  const hosts = useHosts((s) => s.hosts);
  const aliases = useHosts((s) => s.aliases);
  const q = query.trim();
  const knownNames = new Set(hosts.map((h) => h.name));
  const extraAliases = aliases.filter((a) => !knownNames.has(a));

  return (
    <>
      {/^vnc:\/\//i.test(q) && parseVncAddress(q) && (
        <Command.Item
          forceMount
          value={`__vnc ${q}`}
          className={itemCls}
          onSelect={() => {
            onDone();
            void openDirectVnc(q);
          }}
        >
          <Monitor size={14} className="text-accent-2" />
          <span>
            {t("vnc.open")} <span className="font-mono">{q}</span>
          </span>
          <span className="text-[10.5px] text-warn">{t("vnc.unencrypted")}</span>
          <kbd className={kbdCls}>Enter</kbd>
        </Command.Item>
      )}
      {q && !/^vnc:/i.test(q) && looksLikeDestination(q) && (
        <Command.Item
          forceMount
          value={`__quick ${q}`}
          className={itemCls}
          onSelect={() => {
            onDone();
            quickConnect(q);
          }}
        >
          <Zap size={14} className="text-accent-2" />
          <span>
            {t("palette.quickConnect")} <span className="font-mono">{q}</span>
          </span>
          <kbd className={kbdCls}>Enter</kbd>
        </Command.Item>
      )}
      {hosts.length > 0 && (
        <Command.Group heading={t("palette.savedHosts")} className={groupCls}>
          {hosts.map((h) => (
            <Command.Item
              key={h.id}
              value={`${h.name} ${h.host} ${h.user} ${h.group}`}
              className={itemCls}
              onSelect={() => {
                onDone();
                connectHost(h);
              }}
            >
              <KindIcon host={h} size={14} style={{ color: h.color ?? "var(--ui-accent)" }} />
              <span>{hostLabel(h)}</span>
              {h.group && <span className="text-[11px] text-muted">{h.group}</span>}
              <span className="ml-auto truncate font-mono text-[11px] text-muted">
                {hostAddress(h)}
              </span>
            </Command.Item>
          ))}
        </Command.Group>
      )}
      {extraAliases.length > 0 && (
        <Command.Group heading="~/.ssh/config" className={groupCls}>
          {extraAliases.map((a) => (
            <Command.Item
              key={a}
              value={`config ${a}`}
              className={itemCls}
              onSelect={() => {
                onDone();
                quickConnect(a);
              }}
            >
              <Server size={14} className="text-muted" />
              <span>{a}</span>
            </Command.Item>
          ))}
        </Command.Group>
      )}
    </>
  );
}

/** The command reference (tldr-pages). Enter inserts, Shift+Enter runs. */
function ReferenceList({ onDone, query }: { onDone: () => void; query: string }) {
  const t = useT();
  const locale = useLocale();
  const [all, setAll] = useState<Awaited<ReturnType<typeof loadReference>> | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    loadReference().then(setAll, () => setFailed(true));
  }, []);
  const results = useMemo(() => (all ? searchReference(all, query) : []), [all, query]);
  const choose = (line: string) => {
    const run = shiftHeld;
    onDone();
    applyCommand(line, run);
  };
  if (failed)
    return <div className="px-3 py-6 text-center text-muted">{t("reference.failed")}</div>;
  if (!all) return <div className="px-3 py-6 text-center text-muted">{t("reference.loading")}</div>;
  return (
    <>
      {!query.trim() && (
        <div className="px-3 py-4 text-center text-[12px] text-muted">
          {t("reference.hint", { n: new Set(all.map((e) => e.page)).size, m: all.length })}
        </div>
      )}
      {results.map((r, i) => (
        <Command.Item
          key={`${r.page}:${i}:${r.command}`}
          value={`ref:${i}:${r.command}`}
          className={itemCls}
          onSelect={() => choose(r.command)}
        >
          <BookOpen size={14} className="shrink-0 text-accent-2" />
          <span className="min-w-0 flex-1">
            <span className="block truncate">{(locale === "ru" && r.text.ru) || r.text.en}</span>
            <span className="block truncate font-mono text-[11px] text-muted">{r.command}</span>
          </span>
          <span
            className="shrink-0 rounded border border-line px-1.5 font-mono text-[10px] text-muted"
            title={(locale === "ru" && r.pageDescription.ru) || r.pageDescription.en}
          >
            {r.page}
          </span>
        </Command.Item>
      ))}
      <div className="flex gap-3 px-3 pt-2 pb-1 text-[10px] text-muted">
        <span>Enter {t("snippets.insert")}</span>
        <span>Shift+Enter {t("snippets.run")}</span>
        <span className="ml-auto">{REFERENCE_LICENSE}</span>
      </div>
    </>
  );
}

/** Saved snippets and recipes, searchable by description. Enter inserts, Shift+Enter runs. */
function SnippetList({ onDone, query }: { onDone: () => void; query: string }) {
  const t = useT();
  const locale = useLocale();
  const snippets = useSnippets((s) => s.snippets);
  const q = query.trim();
  const results = q
    ? searchByDescription(q, { locale, snippets }).filter(
        (r) => r.kind === "snippet" || r.kind === "recipe",
      )
    : [
        ...snippets.map((s) => ({
          kind: "snippet" as const,
          line: s.command,
          description: s.name,
          snippetId: s.id,
        })),
        ...RECIPES.map((r) => ({
          kind: "recipe" as const,
          line: r.command,
          description: r.description[locale],
          snippetId: undefined,
        })),
      ];
  const choose = (line: string, snippetId?: string) => {
    const run = shiftHeld;
    onDone();
    applyCommand(line, run, snippetId);
  };
  return (
    <>
      {results.map((r, i) => (
        <Command.Item
          key={`${r.kind}:${r.line}:${i}`}
          value={`${r.kind}:${i}:${r.line}`}
          className={itemCls}
          onSelect={() => choose(r.line, r.snippetId)}
        >
          {r.kind === "snippet" ? (
            <BookMarked size={14} className="text-accent" />
          ) : (
            <Sparkles size={14} className="text-accent-2" />
          )}
          <span className="min-w-0 flex-1">
            <span className="block truncate">{r.description}</span>
            <span className="block truncate font-mono text-[11px] text-muted">{r.line}</span>
          </span>
        </Command.Item>
      ))}
      <div className="flex gap-3 px-3 pt-2 pb-1 text-[10px] text-muted">
        <span>Enter {t("snippets.insert")}</span>
        <span>Shift+Enter {t("snippets.run")}</span>
      </div>
    </>
  );
}
