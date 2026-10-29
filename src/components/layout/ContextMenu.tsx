import { useEffect } from "react";

export interface MenuItem {
  label: string;
  run: () => void;
  danger?: boolean;
  disabled?: boolean;
  /** Shown on the right, e.g. "Ctrl+D". */
  hint?: string;
}

export function ContextMenu({
  menu,
  items,
  onClose,
}: {
  menu: { x: number; y: number };
  items: (MenuItem | null)[];
  onClose: () => void;
}) {
  useEffect(() => {
    const close = () => onClose();
    window.addEventListener("mousedown", close);
    window.addEventListener("blur", close);
    return () => {
      window.removeEventListener("mousedown", close);
      window.removeEventListener("blur", close);
    };
  }, [onClose]);
  // Keep the menu on screen.
  const h = items.length * 28;
  const top = Math.min(menu.y, window.innerHeight - h - 8);
  const left = Math.min(menu.x, window.innerWidth - 220);
  return (
    <div
      className="animate-pop dialog-card fixed z-50 min-w-[200px] rounded-xl bg-surface/95 p-1 backdrop-blur-xl"
      style={{ top, left }}
      onMouseDown={(e) => e.stopPropagation()}
    >
      {items.map((it, i) =>
        it ? (
          <button
            key={i}
            disabled={it.disabled}
            className={`flex w-full items-center gap-6 rounded-lg px-3 py-1.5 text-left text-[12px] hover:bg-surface-2 disabled:opacity-40 disabled:hover:bg-transparent ${it.danger ? "text-bad" : "text-fg"}`}
            onClick={() => {
              onClose();
              it.run();
            }}
          >
            <span className="flex-1">{it.label}</span>
            {it.hint && <span className="text-[11px] text-muted">{it.hint}</span>}
          </button>
        ) : (
          <div key={i} className="my-1 h-px bg-line" />
        ),
      )}
    </div>
  );
}
