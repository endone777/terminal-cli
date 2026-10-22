import { KeyRound } from "lucide-react";
import { useRef } from "react";

import { useT } from "@/i18n";
import { typeSavedPassword, usePasswordOffers } from "@/lib/sudoPrompt";
import { terminals } from "@/lib/terminals";

/** "Type the saved password" next to a sudo prompt. */
export function PasswordOffer({ paneId }: { paneId: string }) {
  const t = useT();
  const offer = usePasswordOffers((s) => s.offers[paneId]);
  const ref = useRef<HTMLDivElement>(null);
  if (!offer) return null;
  const pane = terminals.get(paneId);
  const parent = ref.current?.parentElement ?? pane?.term.element?.closest(".relative");
  const at = parent ? pane?.cellRect(offer.row, offer.col, parent) : null;
  return (
    <div
      ref={ref}
      className="absolute z-20 flex items-center gap-1.5"
      style={at ? { left: at.x + 10, top: at.y - 2, height: at.h + 4 } : { right: 12, bottom: 8 }}
    >
      <button
        className="flex h-full items-center gap-1.5 rounded-md border border-accent/50 bg-surface/95 px-2 text-[11.5px] text-fg shadow-lg hover:bg-surface-2"
        onMouseDown={(e) => e.preventDefault()}
        onClick={() => void typeSavedPassword(paneId)}
        title={t("sudo.offerHint")}
      >
        <KeyRound size={12} className="text-accent" />
        {t("sudo.offer")}
        <kbd className="rounded border border-line bg-bg px-1 font-mono text-[10px] text-muted">
          Tab
        </kbd>
      </button>
      {offer.error && <span className="text-[11px] text-bad">{offer.error}</span>}
    </div>
  );
}
