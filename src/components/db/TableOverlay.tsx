import { X } from "lucide-react";
import { useEffect, useState } from "react";
import { create } from "zustand";

import { useT } from "@/i18n";
import { writeClipboard } from "@/lib/clipboard";
import { formatRows, type CopyFormat } from "@/lib/db";
import type { ParsedTable } from "@/lib/psqlTable";

import { ResultGrid } from "./ResultGrid";

/** A table shown over the window (psql output read back from a terminal block). */
export const useTableOverlay = create<{ title: string; table: ParsedTable | null }>(() => ({
  title: "",
  table: null,
}));

export function TableOverlay() {
  const t = useT();
  const { title, table } = useTableOverlay();
  const [copied, setCopied] = useState<string | null>(null);
  useEffect(() => {
    if (!table) return;
    const onKey = (e: KeyboardEvent) =>
      e.key === "Escape" && useTableOverlay.setState({ table: null });
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [table]);
  if (!table) return null;
  const close = () => useTableOverlay.setState({ table: null });
  const copyAs = async (f: CopyFormat) => {
    await writeClipboard(formatRows(table.columns, table.rows, f));
    setCopied(f);
    setTimeout(() => setCopied(null), 1200);
  };
  return (
    <div
      className="fixed inset-0 z-40 flex items-center justify-center bg-black/40 p-6"
      onMouseDown={close}
    >
      <div
        onMouseDown={(e) => e.stopPropagation()}
        className="animate-pop flex h-[80vh] w-[min(1100px,95vw)] flex-col overflow-hidden rounded-xl border border-line bg-term shadow-2xl"
      >
        <div className="flex items-center gap-2 border-b border-line bg-surface px-3 py-2 text-[12px]">
          <span className="min-w-0 flex-1 truncate font-mono text-fg">{title}</span>
          <span className="text-muted">{t("db.rows", { n: table.rows.length })}</span>
          <button
            onClick={close}
            className="rounded p-1 text-muted hover:bg-surface-2 hover:text-fg"
          >
            <X size={14} />
          </button>
        </div>
        <ResultGrid columns={table.columns} rows={table.rows} />
        <div className="flex items-center gap-2 border-t border-line px-2 py-1 text-[11px] text-muted">
          <span>{t("db.overlay.hint")}</span>
          <div className="flex-1" />
          {(["tsv", "csv", "json", "markdown", "insert"] as const).map((f) => (
            <button
              key={f}
              className="rounded px-1 hover:bg-surface-2 hover:text-fg"
              onClick={() => void copyAs(f)}
            >
              {copied === f ? "✓" : f.toUpperCase()}
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}
