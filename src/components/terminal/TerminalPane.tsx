import { useLayoutEffect, useRef } from "react";

import { useT } from "@/i18n";
import { useSessionLogs } from "@/lib/sessionLog";
import { terminals } from "@/lib/terminals";
import { useTabs } from "@/stores/tabs";
import { useUi } from "@/stores/ui";

import { SuggestOverlay } from "@/components/suggest/SuggestOverlay";

import { useBlockFilter } from "@/stores/blocks";

import { BlockFilter } from "./BlockFilter";
import { BlockOverlay } from "./BlockOverlay";
import { PasswordOffer } from "./PasswordOffer";
import { PromptChips } from "./PromptChips";
import { SearchBar } from "./SearchBar";

export function TerminalPane({
  paneId,
  tabId,
  multi,
}: {
  paneId: string;
  tabId: string;
  multi: boolean;
}) {
  const hostRef = useRef<HTMLDivElement>(null);
  const active = useTabs((s) => s.tabs.find((t) => t.id === tabId)?.activePane === paneId);
  const searching = useUi((s) => s.searchPane === paneId);
  const broadcast = useTabs((s) => s.tabs.find((t) => t.id === tabId)?.broadcast ?? false);
  const filter = useBlockFilter((s) => (s.filter?.paneId === paneId ? s.filter : null));
  const logPath = useSessionLogs((s) => s.paths[paneId]);
  const t = useT();

  useLayoutEffect(() => {
    const t = terminals.get(paneId);
    if (!t || !hostRef.current) return;
    t.attach(hostRef.current);
    return () => t.detach();
  }, [paneId]);

  useLayoutEffect(() => {
    if (active) terminals.get(paneId)?.focus();
  }, [active, paneId]);

  return (
    <div
      className="relative h-full w-full"
      onMouseDown={() => useTabs.getState().focusPane(paneId)}
    >
      <div ref={hostRef} className="absolute inset-0" />
      <BlockOverlay paneId={paneId} />
      <PromptChips paneId={paneId} />
      <PasswordOffer paneId={paneId} />
      {multi && (
        <div
          className={`pointer-events-none absolute inset-0 rounded-xl border transition-colors ${active ? "border-accent/60" : "border-transparent"}`}
        />
      )}
      {multi && !active && <div className="pointer-events-none absolute inset-0 bg-bg/15" />}
      {broadcast && (
        <div className="pointer-events-none absolute inset-0 z-10 rounded-xl border-2 border-warn/70" />
      )}
      {logPath && (
        <button
          className="absolute right-3 bottom-2 z-10 flex items-center gap-1.5 rounded-full border border-bad/40 bg-surface/90 px-2 py-0.5 text-[10px] text-bad shadow"
          title={`${t("log.recording")}: ${logPath}\n${t("log.clickToStop")}`}
          onMouseDown={(e) => e.stopPropagation()}
          onClick={() => void terminals.get(paneId)?.stopLog()}
        >
          <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-bad" />
          REC
        </button>
      )}
      {searching && <SearchBar paneId={paneId} />}
      {filter && <BlockFilter key={filter.blockId} paneId={paneId} blockId={filter.blockId} />}
      <SuggestOverlay paneId={paneId} hostRef={hostRef} />
    </div>
  );
}
