// Filter of one block's output, like grep: only matching lines, highlighted.
// A click on a line scrolls the terminal to it.
import { ArrowLeftRight, CaseSensitive, Check, Copy, ListFilter, Regex, X } from "lucide-react";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";

import { useT } from "@/i18n";
import { writeClipboard } from "@/lib/clipboard";
import { maskSecrets } from "@/lib/secrets";
import { terminals } from "@/lib/terminals";
import { useBlockFilter } from "@/stores/blocks";
import { useSettings } from "@/stores/settings";

const MAX_SHOWN = 3000;

export function BlockFilter({ paneId, blockId }: { paneId: string; blockId: number }) {
  const t = useT();
  const hide = useSettings((s) => s.config.terminal.hideSecrets);
  const input = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState("");
  const [caseSensitive, setCase] = useState(false);
  const [regex, setRegex] = useState(false);
  const [invert, setInvert] = useState(false);
  const [copied, setCopied] = useState(false);
  const pane = terminals.get(paneId);
  const block = pane?.blocks.get(blockId);

  const lines = useMemo(
    () =>
      pane && block ? pane.blocks.lines(block, "output").map((l, i) => ({ ...l, n: i + 1 })) : [],
    [pane, block],
  );

  useEffect(() => input.current?.focus(), []);

  const { matcher, bad } = useMemo(() => {
    if (!query) return { matcher: null, bad: false };
    try {
      const source = regex ? query : query.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      return { matcher: new RegExp(source, caseSensitive ? "g" : "gi"), bad: false };
    } catch {
      return { matcher: null, bad: true };
    }
  }, [query, regex, caseSensitive]);

  const shown = useMemo(() => {
    if (!matcher) return bad ? [] : lines;
    return lines.filter((l) => {
      matcher.lastIndex = 0;
      return matcher.test(l.text) !== invert;
    });
  }, [lines, matcher, bad, invert]);

  const close = () => {
    useBlockFilter.getState().close();
    // Focus after this key event, so Escape never reaches the shell.
    setTimeout(() => pane?.focus(), 0);
  };

  const copy = () => {
    void writeClipboard(shown.map((l) => l.text).join("\n"));
    setCopied(true);
    setTimeout(() => setCopied(false), 1200);
  };

  const toggle = (on: boolean) =>
    `rounded p-1 transition ${on ? "bg-accent/25 text-accent" : "text-muted hover:text-fg"}`;

  return (
    <div
      className="animate-pop absolute top-3 right-4 bottom-3 z-20 flex w-[min(760px,calc(100%-2rem))] flex-col overflow-hidden rounded-lg border border-line bg-surface/97 shadow-2xl backdrop-blur"
      onKeyDown={(e) => {
        if (e.key === "Escape") {
          e.preventDefault();
          e.stopPropagation();
          close();
        }
      }}
    >
      <div className="flex items-center gap-2 border-b border-line px-3 py-2">
        <ListFilter size={14} className="shrink-0 text-accent" />
        <span className="min-w-0 flex-1 truncate font-mono text-[12px] text-fg">
          {maskSecrets(block?.command ?? "")}
        </span>
        <button className={toggle(false)} onClick={close} title={t("common.close")}>
          <X size={15} />
        </button>
      </div>
      <div className="flex items-center gap-1 border-b border-line px-2 py-1">
        <input
          ref={input}
          value={query}
          placeholder={t("block.filter.placeholder")}
          onChange={(e) => setQuery(e.target.value)}
          className={`min-w-0 flex-1 bg-transparent px-2 py-1 text-fg outline-none placeholder:text-muted ${bad ? "text-bad" : ""}`}
        />
        <span className="px-1 text-[11px] whitespace-nowrap text-muted tabular-nums">
          {bad
            ? t("block.filter.badRegex")
            : t("block.filter.count", { n: shown.length, total: lines.length })}
        </span>
        <button
          className={toggle(caseSensitive)}
          onClick={() => setCase(!caseSensitive)}
          title={t("block.filter.case")}
        >
          <CaseSensitive size={15} />
        </button>
        <button
          className={toggle(regex)}
          onClick={() => setRegex(!regex)}
          title={t("block.filter.regex")}
        >
          <Regex size={15} />
        </button>
        <button
          className={toggle(invert)}
          onClick={() => setInvert(!invert)}
          title={t("block.filter.invert")}
        >
          <ArrowLeftRight size={15} />
        </button>
        <button className={toggle(false)} onClick={copy} title={t("block.filter.copy")}>
          {copied ? <Check size={15} className="text-ok" /> : <Copy size={15} />}
        </button>
      </div>
      <div className="min-h-0 flex-1 overflow-auto py-1 font-mono text-[12px] leading-[1.45]">
        {!block && <div className="px-3 py-2 text-muted">{t("block.filter.gone")}</div>}
        {shown.slice(0, MAX_SHOWN).map((l) => (
          <div
            key={l.y}
            className="flex cursor-pointer gap-3 px-3 hover:bg-surface-2"
            onClick={() => {
              pane?.term.scrollToLine(Math.max(0, l.y - 2));
            }}
          >
            <span className="w-10 shrink-0 text-right text-muted/70 tabular-nums select-none">
              {l.n}
            </span>
            <span className="whitespace-pre-wrap break-all text-fg">
              {invert
                ? hide
                  ? maskSecrets(l.text)
                  : l.text
                : highlight(hide ? maskSecrets(l.text) : l.text, matcher)}
            </span>
          </div>
        ))}
        {shown.length > MAX_SHOWN && (
          <div className="px-3 py-2 text-muted">… {shown.length - MAX_SHOWN}</div>
        )}
      </div>
    </div>
  );
}

function highlight(text: string, matcher: RegExp | null): ReactNode {
  if (!matcher || !text) return text || " ";
  const parts: ReactNode[] = [];
  let last = 0;
  matcher.lastIndex = 0;
  for (const m of text.matchAll(matcher)) {
    if (!m[0]) break;
    const i = m.index ?? 0;
    if (i > last) parts.push(text.slice(last, i));
    parts.push(
      <mark key={i} className="rounded-sm bg-warn/35 text-fg">
        {m[0]}
      </mark>,
    );
    last = i + m[0].length;
  }
  if (last < text.length) parts.push(text.slice(last));
  return parts;
}
