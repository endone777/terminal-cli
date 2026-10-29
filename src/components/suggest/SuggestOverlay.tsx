import {
  BookMarked,
  ChevronsRight,
  File,
  Folder,
  History,
  Link,
  Sparkles,
  SquareTerminal,
  ToggleRight,
} from "lucide-react";
import { useLayoutEffect, useState } from "react";

import { useT, type Key } from "@/i18n";
import { maskSecrets, maskTail } from "@/lib/secrets";
import { terminals } from "@/lib/terminals";
import type { SuggestionKind } from "@/suggest/engine";
import { useSettings } from "@/stores/settings";
import { useSuggest } from "@/stores/suggest";

const ICONS: Record<SuggestionKind, React.ReactNode> = {
  history: <History size={13} />,
  command: <SquareTerminal size={13} />,
  alias: <Link size={13} />,
  subcommand: <ChevronsRight size={13} />,
  option: <ToggleRight size={13} />,
  dir: <Folder size={13} />,
  file: <File size={13} />,
  snippet: <BookMarked size={13} />,
  recipe: <Sparkles size={13} />,
};

const KIND_LABEL: Record<SuggestionKind, Key> = {
  history: "suggest.kind.history",
  command: "suggest.kind.command",
  alias: "suggest.kind.alias",
  subcommand: "suggest.kind.subcommand",
  option: "suggest.kind.option",
  dir: "suggest.kind.dir",
  file: "suggest.kind.file",
  snippet: "suggest.kind.snippet",
  recipe: "suggest.kind.recipe",
};

interface Geometry {
  left: number;
  top: number;
  cellW: number;
  cellH: number;
  width: number;
  height: number;
}

/** Cell size and the grid's offset inside the pane, measured from xterm's DOM. */
function measure(paneId: string, host: HTMLElement | null): Geometry | null {
  const t = terminals.get(paneId);
  const screen = t?.el.querySelector(".xterm-screen") as HTMLElement | null;
  if (!t || !screen || !host) return null;
  const s = screen.getBoundingClientRect();
  const h = host.getBoundingClientRect();
  return {
    left: s.left - h.left,
    top: s.top - h.top,
    cellW: s.width / t.term.cols,
    cellH: s.height / t.term.rows,
    width: h.width,
    height: h.height,
  };
}

export function SuggestOverlay({
  paneId,
  hostRef,
}: {
  paneId: string;
  hostRef: React.RefObject<HTMLDivElement | null>;
}) {
  const t = useT();
  const st = useSuggest((s) => s.panes[paneId]);
  const appearance = useSettings((s) => s.config.appearance);
  const autoShow = useSettings((s) => s.config.suggest.autoShow);
  const [geo, setGeo] = useState<Geometry | null>(null);

  useLayoutEffect(() => {
    if (st) setGeo(measure(paneId, hostRef.current));
  }, [st, paneId, hostRef]);

  if (!st || !geo) return null;
  const cursorLeft = geo.left + st.x * geo.cellW;
  const cursorTop = geo.top + st.y * geo.cellH;

  const listW = Math.min(560, geo.width - 16);
  const left = Math.max(8, Math.min(cursorLeft - 28, geo.width - listW - 8));
  const rowH = 26;
  const listH = Math.min(st.items.length, 8) * rowH + 30;
  const below = cursorTop + geo.cellH + 4;
  const top = below + listH < geo.height ? below : Math.max(4, cursorTop - listH - 4);

  return (
    <>
      {st.ghost && (
        <span
          className="pointer-events-none absolute z-10 whitespace-pre text-muted/70"
          style={{
            left: cursorLeft,
            top: cursorTop,
            height: geo.cellH,
            lineHeight: `${geo.cellH}px`,
            fontFamily: appearance.fontFamily,
            fontSize: appearance.fontSize,
          }}
        >
          {maskTail(st.typed ?? "", st.ghost)}
          {st.correction && (
            <span className="ml-2 rounded bg-accent/15 px-1.5 py-px font-sans text-[11px] text-accent">
              {t(`suggest.correction.${st.correction}`)} · → {t("suggest.hint.accept")} · Esc
            </span>
          )}
        </span>
      )}
      {st.items.length > 0 && (st.active || autoShow) && (
        <div
          className={`animate-pop absolute z-20 overflow-hidden rounded-lg border border-line bg-surface/97 shadow-2xl backdrop-blur transition-opacity ${st.active ? "opacity-100" : "opacity-80"}`}
          style={{ left, top, width: listW }}
          onMouseDown={(e) => e.preventDefault()}
        >
          <ul>
            {st.items.slice(0, 8).map((it, i) => {
              const selected = st.active && i === st.selected;
              return (
                <li
                  key={`${it.kind}:${it.line}`}
                  className={`flex cursor-default items-center gap-2 px-2.5 ${selected ? "bg-accent/20" : "hover:bg-surface-2/70"}`}
                  style={{ height: rowH }}
                  onMouseEnter={() =>
                    useSuggest.getState().patch(paneId, { selected: i, active: true })
                  }
                  onClick={() => void terminals.get(paneId)?.suggest.accept(it)}
                  title={t(KIND_LABEL[it.kind])}
                >
                  <span className={selected ? "text-accent" : "text-muted"}>{ICONS[it.kind]}</span>
                  <span className="min-w-0 flex-1 truncate font-mono text-[12px] text-fg">
                    {maskSecrets(it.label)}
                  </span>
                  {it.description && (
                    <span className="max-w-[45%] shrink-0 truncate text-[11px] text-muted">
                      {it.description}
                    </span>
                  )}
                </li>
              );
            })}
          </ul>
          <div className="flex gap-3 border-t border-line px-2.5 py-1 text-[10px] text-muted">
            {st.active ? (
              <>
                <span>↑↓ {t("suggest.hint.choose")}</span>
                <span>Enter/Tab {t("suggest.hint.accept")}</span>
                <span>Esc {t("suggest.hint.close")}</span>
              </>
            ) : (
              <>
                <span>Tab {t("suggest.hint.open")}</span>
                {st.ghost && <span>→ {t("suggest.hint.ghost")}</span>}
                <span className="ml-auto"># {t("suggest.hint.search")}</span>
              </>
            )}
          </div>
        </div>
      )}
    </>
  );
}
