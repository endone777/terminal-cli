import { useRef } from "react";

import type { PaneNode } from "@/lib/panes";
import { useTabs } from "@/stores/tabs";

import { VncPane } from "@/components/vnc/VncPane";
import { vncViews } from "@/lib/vnc";
import { dbViews } from "@/lib/db";
import { DbPane } from "@/components/db/DbPane";

import { TerminalPane } from "./TerminalPane";

export function PaneTree({
  tabId,
  node,
  multi,
}: {
  tabId: string;
  node: PaneNode;
  multi: boolean;
}) {
  if (node.kind === "leaf")
    return (
      <div className="panel-card relative h-full w-full bg-term">
        {vncViews.get(node.id) ? (
          <VncPane paneId={node.id} tabId={tabId} />
        ) : dbViews.get(node.id) ? (
          <DbPane paneId={node.id} tabId={tabId} />
        ) : (
          <TerminalPane paneId={node.id} tabId={tabId} multi={multi} />
        )}
      </div>
    );
  const row = node.dir === "row";
  return (
    <div className={`flex h-full w-full min-h-0 min-w-0 ${row ? "flex-row" : "flex-col"}`}>
      <div className="relative min-h-0 min-w-0" style={{ flex: `${node.ratio} 1 0` }}>
        <PaneTree tabId={tabId} node={node.a} multi={multi} />
      </div>
      <Divider tabId={tabId} splitId={node.id} row={row} />
      <div className="relative min-h-0 min-w-0" style={{ flex: `${1 - node.ratio} 1 0` }}>
        <PaneTree tabId={tabId} node={node.b} multi={multi} />
      </div>
    </div>
  );
}

function Divider({ tabId, splitId, row }: { tabId: string; splitId: string; row: boolean }) {
  const ref = useRef<HTMLDivElement>(null);

  const onPointerDown = (e: React.PointerEvent) => {
    const parent = ref.current?.parentElement;
    if (!parent) return;
    e.preventDefault();
    const rect = parent.getBoundingClientRect();
    const move = (ev: PointerEvent) => {
      const ratio = row
        ? (ev.clientX - rect.left) / rect.width
        : (ev.clientY - rect.top) / rect.height;
      useTabs.getState().resizeSplit(tabId, splitId, ratio);
    };
    const up = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      document.body.style.cursor = "";
    };
    document.body.style.cursor = row ? "col-resize" : "row-resize";
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
  };

  return (
    <div
      ref={ref}
      onPointerDown={onPointerDown}
      onDoubleClick={() => useTabs.getState().resizeSplit(tabId, splitId, 0.5)}
      className={`group relative flex shrink-0 items-center justify-center ${row ? "w-1.5 cursor-col-resize" : "h-1.5 cursor-row-resize"}`}
    >
      {/* The gap between cards; a grip shows on hover. */}
      <div
        className={`rounded-full transition-colors group-hover:bg-accent/70 ${row ? "h-10 w-0.5" : "h-0.5 w-10"}`}
      />
    </div>
  );
}
