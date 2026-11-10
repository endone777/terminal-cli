// F3: a read-only look at the start of a remote file, as in Midnight Commander.
import { X } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { formatError, useT } from "@/i18n";
import { formatBytes } from "@/lib/format";
import { ipc, type RemoteEntry } from "@/lib/ipc";

const MAX = 2 << 20;

type Loaded = Awaited<ReturnType<typeof ipc.sftpRead>>;

export function FileViewer({
  sessionId,
  entry,
  onClose,
  onEdit,
}: {
  sessionId: string;
  entry: RemoteEntry;
  onClose: () => void;
  onEdit: () => void;
}) {
  const t = useT();
  const [file, setFile] = useState<Loaded | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [wrap, setWrap] = useState(false);
  const box = useRef<HTMLDivElement>(null);

  useEffect(() => {
    ipc
      .sftpRead(sessionId, entry.path, MAX)
      .then(setFile)
      .catch((e) => setError(formatError(e)));
    box.current?.focus();
  }, [sessionId, entry.path]);

  const lines = file && !file.binary ? file.text.split("\n").length : 0;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-6"
      onMouseDown={(e) => e.target === e.currentTarget && onClose()}
    >
      <div
        ref={box}
        tabIndex={-1}
        onKeyDown={(e) => {
          e.stopPropagation();
          if (e.key === "Escape" || e.key === "F3" || e.key === "F10" || e.key === "q") {
            e.preventDefault();
            onClose();
          } else if (e.key === "F4") {
            e.preventDefault();
            onClose();
            onEdit();
          } else if (e.key === "F2" || e.key === "w") {
            e.preventDefault();
            setWrap((w) => !w);
          }
        }}
        className="ui-chrome flex h-full max-h-[90vh] w-full max-w-5xl flex-col overflow-hidden rounded-lg border border-line bg-surface shadow-2xl outline-none"
      >
        <div className="flex items-center gap-2 border-b border-line px-3 py-2 text-[12px]">
          <span className="truncate font-mono text-fg">{entry.path}</span>
          <span className="shrink-0 text-muted">
            {formatBytes(entry.size)}
            {lines ? ` · ${t("files.viewLines", { n: lines })}` : ""}
          </span>
          <div className="flex-1" />
          <button
            className={`rounded px-1.5 py-0.5 text-[11px] ${wrap ? "bg-surface-2 text-fg" : "text-muted hover:text-fg"}`}
            onClick={() => setWrap((w) => !w)}
            title="F2"
          >
            {t("files.viewWrap")}
          </button>
          <button className="text-muted hover:text-fg" onClick={onClose} title="Esc / F3">
            <X size={14} />
          </button>
        </div>
        {file?.truncated && (
          <div className="bg-accent/10 px-3 py-1 text-[11px] text-fg">
            {t("files.viewTruncated", { size: formatBytes(MAX) })}
          </div>
        )}
        <div className="min-h-0 flex-1 overflow-auto bg-bg">
          {error ? (
            <p className="p-4 text-xs text-bad">{error}</p>
          ) : !file ? (
            <p className="p-4 text-xs text-muted">…</p>
          ) : file.binary ? (
            <p className="p-4 text-xs text-muted">{t("files.viewBinary")}</p>
          ) : (
            <pre
              className={`p-3 font-mono text-[12px] leading-relaxed text-fg select-text ${wrap ? "break-all whitespace-pre-wrap" : "whitespace-pre"}`}
            >
              {file.text}
            </pre>
          )}
        </div>
        <div className="flex gap-3 border-t border-line px-3 py-1 text-[11px] text-muted">
          <span>
            <b className="text-fg">F2</b> {t("files.viewWrap")}
          </span>
          <span>
            <b className="text-fg">F4</b> {t("files.key.edit")}
          </span>
          <span>
            <b className="text-fg">Esc</b> {t("files.key.close")}
          </span>
        </div>
      </div>
    </div>
  );
}
