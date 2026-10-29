import { ArrowDown, ArrowUp, CaseSensitive, Regex, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { useT } from "@/i18n";
import { terminals } from "@/lib/terminals";
import { useTheme } from "@/stores/settings";
import { useUi } from "@/stores/ui";

export function SearchBar({ paneId }: { paneId: string }) {
  const tr = useT();
  const input = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState("");
  const [caseSensitive, setCase] = useState(false);
  const [regex, setRegex] = useState(false);
  const [result, setResult] = useState<{ index: number; count: number } | null>(null);
  const theme = useTheme();
  const t = terminals.get(paneId);

  useEffect(() => {
    input.current?.focus();
    input.current?.select();
  }, []);

  useEffect(() => {
    if (!t) return;
    const sub = t.search.onDidChangeResults((r) =>
      setResult(r ? { index: r.resultIndex, count: r.resultCount } : null),
    );
    return () => sub.dispose();
  }, [t]);

  const opts = {
    caseSensitive,
    regex,
    incremental: false,
    decorations: {
      matchBackground: theme.ui.warning + "55",
      activeMatchBackground: theme.ui.accent + "aa",
      matchOverviewRuler: theme.ui.warning,
      activeMatchColorOverviewRuler: theme.ui.accent,
    },
  };

  const find = (dir: 1 | -1, q = query) => {
    if (!t || !q) {
      t?.search.clearDecorations();
      setResult(null);
      return;
    }
    try {
      if (dir === 1) t.search.findNext(q, opts);
      else t.search.findPrevious(q, opts);
    } catch {
      // A regex still being typed ("foo(") is not valid yet.
      setResult({ index: -1, count: 0 });
    }
  };

  const close = () => {
    t?.search.clearDecorations();
    useUi.getState().setSearchPane(null);
    t?.focus();
  };

  const toggle = (on: boolean) =>
    `rounded p-1 transition ${on ? "bg-accent/25 text-accent" : "text-muted hover:text-fg"}`;

  return (
    <div className="animate-pop absolute top-2 right-4 z-20 flex items-center gap-1 rounded-lg border border-line bg-surface/95 p-1 shadow-xl backdrop-blur">
      <input
        ref={input}
        value={query}
        placeholder={tr("search.placeholder")}
        onChange={(e) => {
          setQuery(e.target.value);
          find(1, e.target.value);
        }}
        onKeyDown={(e) => {
          if (e.key === "Enter") find(e.shiftKey ? -1 : 1);
          if (e.key === "Escape") close();
        }}
        className="w-48 bg-transparent px-2 py-1 text-fg outline-none placeholder:text-muted"
      />
      <span className="w-14 text-center text-[11px] text-muted tabular-nums">
        {query ? (result && result.count > 0 ? `${result.index + 1}/${result.count}` : "0/0") : ""}
      </span>
      <button
        className={toggle(caseSensitive)}
        onClick={() => setCase(!caseSensitive)}
        title={tr("search.matchCase")}
      >
        <CaseSensitive size={15} />
      </button>
      <button className={toggle(regex)} onClick={() => setRegex(!regex)} title={tr("search.regex")}>
        <Regex size={15} />
      </button>
      <button className={toggle(false)} onClick={() => find(-1)} title={tr("search.prev")}>
        <ArrowUp size={15} />
      </button>
      <button className={toggle(false)} onClick={() => find(1)} title={tr("search.next")}>
        <ArrowDown size={15} />
      </button>
      <button className={toggle(false)} onClick={close} title={tr("search.close")}>
        <X size={15} />
      </button>
    </div>
  );
}
