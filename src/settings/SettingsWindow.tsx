import {
  Activity,
  ArrowLeftRight,
  Database,
  FileCode2,
  Keyboard,
  Layers,
  MousePointer2,
  Paintbrush,
  PanelTop,
  RotateCcw,
  Search,
  Server,
  ShieldCheck,
  Sparkles,
  SquareTerminal,
  TextCursor,
  Type,
  X,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";

import { useLocale, useT } from "@/i18n";
import { defaultConfig, getPath } from "@/lib/config";
import { useSettings } from "@/stores/settings";
import { useUi } from "@/stores/ui";

import { BackupPage } from "./BackupPage";
import { EnvironmentsPage } from "./EnvironmentsPage";
import { SqlTemplatesPage } from "./SqlTemplatesPage";
import { KeysPage } from "./KeysPage";
import { SECTIONS, type Field, type SectionId } from "./schema";
import { useEscape } from "@/lib/escape";

const SECTION_ICONS: Record<SectionId, typeof Search> = {
  appearance: Paintbrush,
  font: Type,
  cursor: TextCursor,
  terminal: SquareTerminal,
  mouse: MousePointer2,
  tabs: PanelTop,
  suggest: Sparkles,
  ssh: Server,
  monitor: Activity,
  security: ShieldCheck,
  environments: Layers,
  databases: Database,
  sqlTemplates: FileCode2,
  keys: Keyboard,
  backup: ArrowLeftRight,
};

export function SettingsWindow() {
  const open = useUi((s) => s.settingsSection);
  if (!open) return null;
  // Re-mounts when asked for another section while open.
  return <Window key={open} initial={open} />;
}

function Window({ initial }: { initial: SectionId }) {
  const t = useT();
  const locale = useLocale();
  const platform = useSettings((s) => s.platform);
  const [section, setSection] = useState<SectionId>(initial);
  const [query, setQuery] = useState("");
  const searchRef = useRef<HTMLInputElement>(null);
  const close = () => useUi.getState().openSettings(null);

  useEffect(() => searchRef.current?.focus(), []);
  useEscape(close);

  const visible = (f: Field) => !f.when || f.when(platform);
  const q = query.trim().toLowerCase();
  // Search matches labels and hints in both languages, and the setting's key.
  const results = useMemo(() => {
    if (!q) return null;
    return SECTIONS.flatMap((s) =>
      s.fields
        .filter(visible)
        .filter((f) =>
          [f.label.en, f.label.ru, f.hint?.en, f.hint?.ru, f.path].some((x) =>
            x?.toLowerCase().includes(q),
          ),
        )
        .map((f) => ({ section: s, field: f })),
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [q, platform]);

  const current = SECTIONS.find((s) => s.id === section)!;

  return (
    <div
      className="fixed inset-0 z-40 flex items-center justify-center dialog-backdrop"
      onMouseDown={close}
    >
      <div
        className="animate-pop flex h-[min(720px,88vh)] w-[min(980px,95vw)] overflow-hidden dialog-card bg-surface"
        onMouseDown={(e) => e.stopPropagation()}
      >
        <nav className="flex w-60 shrink-0 flex-col gap-0.5 overflow-y-auto border-r border-line bg-bg/50 p-3">
          <div className="mb-3 flex items-center gap-2 rounded-lg border border-line bg-bg px-2.5 transition focus-within:border-accent focus-within:ring-3 focus-within:ring-accent/20">
            <Search size={13} className="text-muted" />
            <input
              ref={searchRef}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={t("settings.search")}
              className="w-full bg-transparent py-1.5 text-fg outline-none placeholder:text-muted"
            />
          </div>
          {SECTIONS.map((s) => {
            const Icon = SECTION_ICONS[s.id];
            const on = !q && s.id === section;
            return (
              <button
                key={s.id}
                onClick={() => {
                  setSection(s.id);
                  setQuery("");
                }}
                className={`flex items-center gap-2.5 rounded-lg px-2 py-1.5 text-left text-[13px] transition-colors ${on ? "bg-accent/15 text-fg" : "text-muted hover:bg-surface-2 hover:text-fg"}`}
              >
                <span
                  className={`flex h-6 w-6 shrink-0 items-center justify-center rounded-md ${on ? "bg-accent text-bg" : "bg-surface-2 text-muted"}`}
                >
                  <Icon size={13} />
                </span>
                {s.title[locale]}
              </button>
            );
          })}
        </nav>
        <div className="flex min-w-0 flex-1 flex-col">
          <div className="flex h-14 shrink-0 items-center px-6">
            <h2 className="text-[18px] font-semibold tracking-tight text-fg">
              {q ? t("settings.results") : current.title[locale]}
            </h2>
            <div className="flex-1" />
            <button
              className="rounded-lg p-1.5 text-muted transition hover:bg-surface-2 hover:text-fg"
              onClick={close}
              title={t("common.close")}
            >
              <X size={16} />
            </button>
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto px-6 pb-6">
            {results ? (
              results.length ? (
                <FieldGroup>
                  {results.map(({ section: s, field }) => (
                    <FieldRow key={field.path} field={field} context={s.title[locale]} />
                  ))}
                </FieldGroup>
              ) : (
                <p className="py-10 text-center text-muted">{t("settings.noResults")}</p>
              )
            ) : section === "keys" ? (
              <KeysPage />
            ) : section === "backup" ? (
              <BackupPage />
            ) : section === "environments" ? (
              <EnvironmentsPage />
            ) : section === "sqlTemplates" ? (
              <SqlTemplatesPage />
            ) : (
              <>
                {section === "font" && <FontPreview />}
                <FieldGroup>
                  {current.fields.filter(visible).map((f) => (
                    <FieldRow key={f.path} field={f} />
                  ))}
                </FieldGroup>
              </>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

/** Settings rows as one rounded list, like system preferences. */
function FieldGroup({ children }: { children: React.ReactNode }) {
  return (
    <div className="divide-y divide-line/60 overflow-hidden rounded-xl border border-line bg-bg/40">
      {children}
    </div>
  );
}

function FieldRow({ field, context }: { field: Field; context?: string }) {
  const t = useT();
  const locale = useLocale();
  const value = useSettings((s) => getPath(s.config, field.path));
  const def = getPath(defaultConfig, field.path);
  const set = (v: unknown) => useSettings.getState().set(field.path, v);
  const changed = JSON.stringify(value) !== JSON.stringify(def);

  return (
    <div className="flex items-center gap-4 px-4 py-3">
      <div className="min-w-0 flex-1">
        <div className="text-[13px] text-fg">
          {field.label[locale]}
          {context && <span className="ml-2 text-[11px] text-muted">· {context}</span>}
        </div>
        {field.hint && <div className="mt-0.5 text-[11px] text-muted">{field.hint[locale]}</div>}
      </div>
      <Control field={field} value={value} onChange={set} />
      <button
        className={`rounded-md p-1 text-muted transition hover:bg-surface-2 hover:text-fg ${changed ? "" : "invisible"}`}
        title={t("settings.reset")}
        onClick={() => set(def)}
      >
        <RotateCcw size={13} />
      </button>
    </div>
  );
}

const inputCls =
  "rounded-lg border border-line bg-bg px-2 py-1.5 text-[13px] text-fg outline-none transition focus:border-accent focus:ring-3 focus:ring-accent/20";

function Control({
  field,
  value,
  onChange,
}: {
  field: Field;
  value: unknown;
  onChange: (v: unknown) => void;
}) {
  const locale = useLocale();
  const themes = useSettings((s) => s.themes);
  const shells = useSettings((s) => s.shells);
  const t = useT();
  switch (field.type) {
    case "bool":
      return (
        <button
          role="switch"
          aria-checked={!!value}
          onClick={() => onChange(!value)}
          className={`relative h-5 w-9 shrink-0 rounded-full transition-colors ${value ? "bg-accent" : "bg-surface-2"}`}
        >
          <span
            className={`absolute top-0.5 h-4 w-4 rounded-full bg-white shadow transition-all ${value ? "left-[18px]" : "left-0.5"}`}
          />
        </button>
      );
    case "number":
      return (
        <span className="flex items-center gap-1.5">
          <input
            type="number"
            min={field.min}
            max={field.max}
            step={field.step}
            value={Number(value)}
            onChange={(e) => {
              const n = Number(e.target.value);
              if (Number.isFinite(n))
                onChange(Math.min(field.max ?? n, Math.max(field.min ?? n, n)));
            }}
            className={`${inputCls} w-24 text-right tabular-nums`}
          />
          {field.unit && <span className="w-6 text-[11px] text-muted">{field.unit[locale]}</span>}
        </span>
      );
    case "range":
      return (
        <span className="flex items-center gap-2">
          <input
            type="range"
            min={field.min}
            max={field.max}
            step={field.step}
            value={Number(value)}
            onChange={(e) => onChange(Number(e.target.value))}
            className="w-40 accent-[var(--ui-accent)]"
          />
          <span className="w-16 text-right text-[12px] whitespace-nowrap text-fg tabular-nums">
            {Number(value).toFixed(field.step && field.step < 1 ? 2 : 0)}
            {field.unit ? ` ${field.unit[locale]}` : ""}
          </span>
        </span>
      );
    case "select":
      return (
        <select
          value={String(value)}
          onChange={(e) => onChange(e.target.value)}
          className={`${inputCls} w-56`}
        >
          {field.options!.map((op) => (
            <option key={op.value} value={op.value}>
              {op.label[locale]}
            </option>
          ))}
        </select>
      );
    case "theme":
      return (
        <select
          value={String(value)}
          onChange={(e) => onChange(e.target.value)}
          className={`${inputCls} w-56`}
        >
          {themes.map((th) => (
            <option key={th.id} value={th.id}>
              {th.name}
            </option>
          ))}
        </select>
      );
    case "shell":
      return (
        <select
          value={String(value)}
          onChange={(e) => onChange(e.target.value)}
          className={`${inputCls} w-56`}
        >
          <option value="">{t("settings.firstShell")}</option>
          {shells.map((sh) => (
            <option key={sh.id} value={sh.id}>
              {sh.name}
            </option>
          ))}
        </select>
      );
    case "text":
      return (
        <input
          value={String(value ?? "")}
          onChange={(e) => onChange(e.target.value)}
          className={`${inputCls} w-72 ${field.path.includes("font") || field.path.includes("Separators") ? "font-mono text-[12px]" : ""}`}
        />
      );
  }
}

/** Sample text rendered with the terminal font settings. */
function FontPreview() {
  const a = useSettings((s) => s.config.appearance);
  const theme = useSettings(
    (s) => s.themes.find((x) => x.id === s.config.appearance.theme) ?? s.themes[0],
  );
  const lines = [
    ["$ ", "git status --short"],
    [" M ", "src/App.tsx   → 0 O o  1 l I |"],
    ["", 'fn main() { println!("Привет, мир! ≠ ≤ ≥ => ->"); }'],
  ];
  return (
    <div
      className="mb-4 overflow-hidden rounded-xl border border-line p-4"
      style={{
        background: theme.terminal.background,
        color: theme.terminal.foreground,
        fontFamily: a.fontFamily,
        fontSize: a.fontSize,
        lineHeight: a.lineHeight,
        letterSpacing: a.letterSpacing,
        fontWeight: a.fontWeight,
      }}
    >
      {lines.map(([p, rest], i) => (
        <div key={i} className="whitespace-pre">
          <span style={{ color: theme.terminal.green, fontWeight: a.fontWeightBold }}>{p}</span>
          {rest}
        </div>
      ))}
    </div>
  );
}
