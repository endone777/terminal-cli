// Drag handle on the edge of a side panel; the width is remembered per panel.
import { useEffect, useReducer, useState } from "react";

import { useSettings } from "@/stores/settings";

const key = (id: string) => `orbit.width.${id}`;

/** Leaves the terminal at least this much room (screen px). */
const KEEP_FREE = 320;

/** The widest a panel may get, in its own CSS px (`scale`: its zoom). */
const room = (scale: number) => (window.innerWidth - KEEP_FREE) / (scale || 1);

export const clampWidth = (w: number, min: number, max: number, limit: number) =>
  Math.round(Math.max(min, Math.min(w, max, limit)));

interface Limits {
  min: number;
  max: number;
  /** Inside `.ui-chrome`, which is zoomed by the interface scale (side panels are). */
  zoomed?: boolean;
}

/**
 * A panel's width in CSS px, saved to localStorage (when available) and kept
 * within the window: a width saved on a big monitor shrinks on a small one.
 */
export function usePanelWidth(id: string, initial: number, { min, max, zoomed = true }: Limits) {
  const scale = useSettings((s) => (zoomed ? s.config.appearance.uiScale : 1)) || 1;
  const [width, setWidth] = useState(() => {
    try {
      const v = Number(localStorage.getItem(key(id)));
      return v > 0 ? v : initial;
    } catch {
      return initial;
    }
  });
  const [, rerender] = useReducer((n: number) => n + 1, 0);
  useEffect(() => {
    window.addEventListener("resize", rerender);
    return () => window.removeEventListener("resize", rerender);
  }, []);
  useEffect(() => {
    try {
      if (width === initial) localStorage.removeItem(key(id));
      else localStorage.setItem(key(id), String(width));
    } catch {
      // Not remembered, still works.
    }
  }, [id, width, initial]);
  return [clampWidth(width, min, max, room(scale)), setWidth] as const;
}

/**
 * `edge` is the side of the panel the handle sits on: "right" for a panel on
 * the left of the window, "left" for one on the right. Double click resets.
 */
export function ResizeHandle({
  edge,
  width,
  min,
  max,
  initial,
  onChange,
  onDragging,
}: {
  edge: "left" | "right";
  width: number;
  min: number;
  max: number;
  initial: number;
  onChange: (w: number) => void;
  onDragging?: (on: boolean) => void;
}) {
  const [active, setActive] = useState(false);

  const down = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();
    const el = e.currentTarget;
    // The pointer moves in screen px, the width is in the panel's (maybe zoomed) px.
    const panel = el.parentElement;
    const scale =
      panel && panel.offsetWidth ? panel.getBoundingClientRect().width / panel.offsetWidth : 1;
    const startX = e.clientX;
    const start = width;
    // Captured: the drag ends even when the button is released outside the window.
    el.setPointerCapture(e.pointerId);
    const move = (ev: PointerEvent) => {
      const dx = (ev.clientX - startX) / (scale || 1);
      onChange(clampWidth(start + (edge === "right" ? dx : -dx), min, max, room(scale)));
    };
    const up = () => {
      el.removeEventListener("pointermove", move);
      el.removeEventListener("pointerup", up);
      el.removeEventListener("lostpointercapture", up);
      document.body.style.cursor = "";
      document.body.style.userSelect = "";
      setActive(false);
      onDragging?.(false);
    };
    document.body.style.cursor = "col-resize";
    document.body.style.userSelect = "none";
    setActive(true);
    onDragging?.(true);
    el.addEventListener("pointermove", move);
    el.addEventListener("pointerup", up);
    el.addEventListener("lostpointercapture", up);
  };

  return (
    <div
      onPointerDown={down}
      onDoubleClick={() => onChange(initial)}
      className={`absolute inset-y-0 z-20 w-1.5 cursor-col-resize transition-colors hover:bg-accent/40 ${
        active ? "bg-accent/50" : ""
      } ${edge === "right" ? "-right-0.5" : "-left-0.5"}`}
    />
  );
}
