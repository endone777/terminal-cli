// Interactive tutorial: steps the user does in their real terminal. Each step
// notices on its own when it was done (the app state is sampled a few times a
// second) and the tutorial moves on.
import { create } from "zustand";

import { leaves } from "@/lib/panes";
import { terminals } from "@/lib/terminals";
import { useHistoryBrowser } from "@/stores/history";
import { useHosts } from "@/stores/hosts";
import { activeTabOf, useTabs } from "@/stores/tabs";
import { useUi } from "@/stores/ui";
import type { PaneNode } from "@/lib/panes";
import { STEPS, type Snapshot } from "@/lib/tutorialSteps";

export { STEPS, type Snapshot, type Step } from "@/lib/tutorialSteps";

export function snapshot(): Snapshot {
  const s = useTabs.getState();
  const tab = activeTabOf(s);
  const pane = tab ? terminals.get(tab.activePane) : undefined;
  const finished = pane?.blocks.finished() ?? [];
  const ui = useUi.getState();
  return {
    tabs: s.tabs.length,
    tabOrder: s.tabs.map((x) => x.id).join(","),
    panes: tab ? leaves(tab.root).length : 0,
    activePane: tab?.activePane ?? "",
    broadcast: tab?.broadcast ?? false,
    search: ui.searchPane !== null,
    palette: ui.palette,
    history: useHistoryBrowser.getState().open !== null,
    sidebar: useHosts.getState().sidebarOpen,
    closed: s.closed.length,
    commands: finished.length,
    multiline: finished.filter((b) => b.command.includes("\n")).length,
    selectedBlocks: pane?.blocks.selected.size ?? 0,
    ratios: tab ? ratiosOf(tab.root) : "",
  };
}

function ratiosOf(n: PaneNode): string {
  return n.kind === "split" ? `${n.ratio.toFixed(2)}(${ratiosOf(n.a)},${ratiosOf(n.b)})` : "";
}

const SEEN_KEY = "orbit.tutorial.seen";

export function tutorialSeen(): boolean {
  try {
    return localStorage.getItem(SEEN_KEY) === "1";
  } catch {
    return true;
  }
}

function markSeen() {
  try {
    localStorage.setItem(SEEN_KEY, "1");
  } catch {
    // Private mode: the offer just comes back next time.
  }
}

export const useTutorial = create<{
  /** Index into STEPS, or null when the tutorial is closed. */
  step: number | null;
  /** The current step was just done (shown briefly before moving on). */
  passed: boolean;
  start: () => void;
  go: (step: number) => void;
  pass: () => void;
  close: () => void;
}>((set) => ({
  step: null,
  passed: false,
  start: () => set({ step: 0, passed: false }),
  go: (step) =>
    step >= STEPS.length
      ? (markSeen(), set({ step: null, passed: false }))
      : set({ step, passed: false }),
  pass: () => set({ passed: true }),
  close: () => {
    markSeen();
    set({ step: null, passed: false });
  },
}));
