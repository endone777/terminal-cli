// Rich history (Ctrl+R): every command run here or on any server, with the
// result of its last run, folder and time. Enter inserts, Shift+Enter runs.
import {
  Check,
  CircleCheck,
  Folder,
  Globe,
  History,
  Monitor,
  Server,
  Trash2,
  X,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from "react";

import { currentLocale, useT } from "@/i18n";
import { formatDuration } from "@/lib/blocks";
import { ipc, type HistoryEntry } from "@/lib/ipc";
import { maskSecrets } from "@/lib/secrets";
import { terminals } from "@/lib/terminals";
import { useHistoryBrowser } from "@/stores/history";
import { hostLabel, useHosts } from "@/stores/hosts";
import { keepVisible } from "@/lib/scroll";

export function HistoryPanel() {
  const open = useHistoryBrowser((s) => s.open);
  if (!open) return null;
  return <Browser key={open.paneId} paneId={open.paneId} initial={open.query} />;
}

function Browser({ paneId, initial }: { paneId: string; initial: string }) {
  const t = useT();
  const pane = terminals.get(paneId);
  const hosts = useHosts((s) => s.hosts);
  const scope = pane?.historyScope ?? "local";
  const cwd = pane?.suggest.tracker.cwd ?? "";
  const [text, setText] = useState(initial);
  const [everywhere, setEverywhere] = useState(false);
  const [onlyOk, setOnlyOk] = useState(false);
  const [hereOnly, setHereOnly] = useState(false);
  const [items, setItems] = useState<HistoryEntry[]>([]);
  const [index, setIndex] = useState(0);
  const [reload, setReload] = useState(0);
  const list = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);

  useEffect(() => input.current?.focus(), []);

  useEffect(() => {
    let live = true;
    const timer = setTimeout(() => {
      void ipc
        .historyBrowse({
          text,
          scopes: everywhere ? [] : [scope],
          onlyOk,
          cwd: hereOnly ? cwd : "",
          limit: 300,
        })
        .then((r) => {
          if (!live) return;
          setItems(r);
          setIndex(0);
        })
        .catch(() => live && setItems([]));
    }, 60);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [text, everywhere, onlyOk, hereOnly, scope, cwd, reload]);

  useEffect(() => {
    keepVisible(list.current, list.current?.querySelector(`[data-i="${index}"]`));
  }, [index]);

  const scopeName = useMemo(() => {
    const byId = new Map(hosts.map((h) => [h.id, hostLabel(h)]));
    return (s: string) => {
      if (s === "local") return t("history.local");
      if (s.startsWith("ssh:host:")) return byId.get(s.slice(9)) ?? t("history.deletedHost");
      return s.replace(/^ssh:/, "");
    };
  }, [hosts, t]);

  const close = () => {
    useHistoryBrowser.getState().close();
    // After this key event, so Escape never reaches the shell.
    setTimeout(() => pane?.focus(), 0);
  };

  const choose = (e: HistoryEntry | undefined, run: boolean) => {
    if (!e || !pane) return;
    useHistoryBrowser.getState().close();
    void pane.suggest.insert(e.command, run);
  };

  const remove = async (e: HistoryEntry | undefined) => {
    if (!e) return;
    await ipc.historyDelete(e.scope, e.command).catch(() => {});
    setReload((n) => n + 1);
  };

  const onKey = (e: KeyboardEvent) => {
    const step = (d: number) => {
      e.preventDefault();
      setIndex((i) => Math.max(0, Math.min(items.length - 1, i + d)));
    };
    if (e.key === "Escape") {
      e.preventDefault();
      close();
    } else if (e.key === "ArrowDown") step(1);
    else if (e.key === "ArrowUp") step(-1);
    else if (e.key === "PageDown") step(10);
    else if (e.key === "PageUp") step(-10);
    else if (e.key === "Enter") {
      e.preventDefault();
      choose(items[index], e.shiftKey);
    } else if (e.key === "Delete" && (e.shiftKey || e.ctrlKey)) {
      e.preventDefault();
      void remove(items[index]);
    } else if (e.ctrlKey && e.key.toLowerCase() === "r") {
      // Ctrl+R again widens the search to every machine, like shells cycle it.
      e.preventDefault();
      setEverywhere((v) => !v);
    }
  };

  const words = text.split(/\s+/).filter(Boolean);
  const chip = (on: boolean) =>
    `flex items-center gap-1 rounded-md px-2 py-1 text-[11px] transition ${
      on ? "bg-accent/20 text-accent" : "text-muted hover:bg-surface-2 hover:text-fg"
    }`;

  return (
    <div
      className="fixed inset-0 z-40 flex items-start justify-center dialog-backdrop pt-[10vh]"
      onMouseDown={close}
    >
      <div
        className="animate-pop flex max-h-[72vh] w-[min(820px,94vw)] flex-col overflow-hidden dialog-card bg-surface"
        onMouseDown={(e) => e.stopPropagation()}
        onKeyDown={onKey}
      >
        <div className="flex items-center gap-2 border-b border-line px-4">
          <History size={15} className="shrink-0 text-accent" />
          <input
            ref={input}
            value={text}
            onChange={(e) => setText(e.target.value)}
            placeholder={t("history.placeholder")}
            className="min-w-0 flex-1 bg-transparent py-3 font-mono text-[13px] text-fg outline-none placeholder:font-sans placeholder:text-muted"
          />
          <button
            className="rounded p-1 text-muted hover:text-fg"
            onClick={close}
            title={t("common.close")}
          >
            <X size={15} />
          </button>
        </div>
        <div className="flex flex-wrap items-center gap-1 border-b border-line px-3 py-1.5">
          <button className={chip(!everywhere)} onClick={() => setEverywhere(false)}>
            {scope === "local" ? <Monitor size={12} /> : <Server size={12} />}
            {scopeName(scope)}
          </button>
          <button className={chip(everywhere)} onClick={() => setEverywhere(true)}>
            <Globe size={12} />
            {t("history.everywhere")}
          </button>
          <span className="mx-1 h-4 w-px bg-line" />
          <button className={chip(onlyOk)} onClick={() => setOnlyOk(!onlyOk)}>
            <CircleCheck size={12} />
            {t("history.onlyOk")}
          </button>
          {cwd && (
            <button className={chip(hereOnly)} onClick={() => setHereOnly(!hereOnly)} title={cwd}>
              <Folder size={12} />
              {t("history.thisFolder")}
            </button>
          )}
          <span className="ml-auto text-[11px] text-muted tabular-nums">{items.length}</span>
        </div>
        <div ref={list} className="min-h-0 flex-1 overflow-y-auto p-1.5">
          {items.length === 0 && (
            <div className="px-3 py-8 text-center text-muted">{t("history.empty")}</div>
          )}
          {items.map((e, i) => (
            <div
              key={`${e.scope}\0${e.command}`}
              data-i={i}
              onMouseMove={() => setIndex(i)}
              onClick={(ev) => choose(e, ev.shiftKey)}
              className={`group flex cursor-pointer items-center gap-2.5 rounded-md px-2.5 py-1.5 ${
                i === index ? "bg-surface-2" : ""
              }`}
            >
              <Status e={e} />
              <span className="min-w-0 flex-1 truncate font-mono text-[12.5px] text-fg">
                {highlight(maskSecrets(e.command), words)}
              </span>
              <span className="flex shrink-0 items-center gap-2 text-[11px] text-muted tabular-nums">
                {e.cwd && (
                  <span className="max-w-[180px] truncate" title={e.cwd}>
                    {shortPath(e.cwd)}
                  </span>
                )}
                {everywhere && (
                  <span className="max-w-[120px] truncate rounded bg-surface-2 px-1.5 py-px">
                    {scopeName(e.scope)}
                  </span>
                )}
                {e.count > 1 && <span>×{e.count}</span>}
                <span className="w-16 text-right">{relativeTime(e.lastUsed)}</span>
                <button
                  className="invisible rounded p-0.5 hover:text-bad group-hover:visible"
                  title={t("history.delete")}
                  onClick={(ev) => {
                    ev.stopPropagation();
                    void remove(e);
                  }}
                >
                  <Trash2 size={12} />
                </button>
              </span>
            </div>
          ))}
        </div>
        <div className="flex flex-wrap gap-x-4 gap-y-1 border-t border-line px-4 py-1.5 text-[11px] text-muted">
          <span>
            <kbd className="text-fg">Enter</kbd> {t("history.insert")}
          </span>
          <span>
            <kbd className="text-fg">Shift+Enter</kbd> {t("history.run")}
          </span>
          <span>
            <kbd className="text-fg">Ctrl+R</kbd> {t("history.toggleScope")}
          </span>
          <span>
            <kbd className="text-fg">Shift+Del</kbd> {t("history.delete")}
          </span>
        </div>
      </div>
    </div>
  );
}

/** Result of the last run: ✓, the failing exit code, or nothing when unknown. */
function Status({ e }: { e: HistoryEntry }) {
  const t = useT();
  const time = e.lastDurationMs !== null ? ` · ${formatDuration(e.lastDurationMs / 1000)}` : "";
  if (e.lastCode === null)
    return (
      <span className="w-9 shrink-0 text-center text-muted/50" title={t("history.unknown")}>
        ·
      </span>
    );
  if (e.lastCode === 0)
    return (
      <span
        className="flex w-9 shrink-0 justify-center text-ok"
        title={t("history.ok", { ok: e.okCount, fail: e.failCount }) + time}
      >
        <Check size={13} />
      </span>
    );
  return (
    <span
      className="w-9 shrink-0 rounded bg-bad/15 text-center text-[11px] text-bad tabular-nums"
      title={t("history.failed", { code: e.lastCode, ok: e.okCount, fail: e.failCount }) + time}
    >
      {e.lastCode}
    </span>
  );
}

function highlight(text: string, words: string[]): ReactNode {
  if (!words.length) return text;
  const lower = text.toLowerCase();
  const marks: [number, number][] = [];
  for (const w of words) {
    const i = lower.indexOf(w.toLowerCase());
    if (i >= 0) marks.push([i, i + w.length]);
  }
  marks.sort((a, b) => a[0] - b[0]);
  const out: ReactNode[] = [];
  let at = 0;
  for (const [from, to] of marks) {
    if (from < at) continue;
    if (from > at) out.push(text.slice(at, from));
    out.push(
      <mark key={from} className="rounded-sm bg-accent/25 text-fg">
        {text.slice(from, to)}
      </mark>,
    );
    at = to;
  }
  out.push(text.slice(at));
  return out;
}

/** "/home/me/src/orbit" → "~/src/orbit" when it is the home folder, else the last two parts. */
function shortPath(p: string): string {
  const home = p.match(/^\/(?:home\/[^/]+|root|Users\/[^/]+)/)?.[0];
  if (home) p = "~" + p.slice(home.length);
  const parts = p.split("/").filter(Boolean);
  return parts.length > 3 ? "…/" + parts.slice(-2).join("/") : p || "/";
}

function relativeTime(seconds: number): string {
  const diff = seconds - Date.now() / 1000;
  const fmt = new Intl.RelativeTimeFormat(currentLocale(), { numeric: "auto", style: "short" });
  const abs = Math.abs(diff);
  if (abs < 60) return fmt.format(Math.round(diff), "second");
  if (abs < 3600) return fmt.format(Math.round(diff / 60), "minute");
  if (abs < 86400) return fmt.format(Math.round(diff / 3600), "hour");
  if (abs < 30 * 86400) return fmt.format(Math.round(diff / 86400), "day");
  return new Date(seconds * 1000).toLocaleDateString(currentLocale());
}
