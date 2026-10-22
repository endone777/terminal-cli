// Steps of the tutorial and how each notices it was done (no app imports, so
// it can be tested without the UI).

/** What the steps look at. */
export interface Snapshot {
  tabs: number;
  tabOrder: string;
  panes: number;
  activePane: string;
  broadcast: boolean;
  search: boolean;
  palette: string | null;
  history: boolean;
  sidebar: boolean;
  closed: number;
  /** Finished commands in the active pane, and how many of them span lines. */
  commands: number;
  multiline: number;
  selectedBlocks: number;
  ratios: string;
}

export interface Step {
  id: string;
  /** Actions whose shortcuts are shown. */
  keys?: string[];
  /** An action "Show me" runs for the user. */
  demo?: string;
  /** Text "Show me" types at the prompt (not run). */
  type?: string;
  /** Done when this turns true; `base` is the state when the step started. */
  done?: (now: Snapshot, base: Snapshot, seen: Snapshot[]) => boolean;
}

export const STEPS: Step[] = [
  { id: "intro" },
  { id: "run", type: "ls -la", done: (n, b) => n.commands > b.commands },
  { id: "multiline", done: (n, b) => n.multiline > b.multiline },
  {
    id: "blocks",
    keys: ["term.prevCommand", "term.nextCommand"],
    demo: "term.prevCommand",
    done: (n) => n.selectedBlocks > 0,
  },
  { id: "search", keys: ["term.find"], demo: "term.find", done: (n) => n.search },
  { id: "history", keys: ["history.open"], demo: "history.open", done: (n) => n.history },
  {
    id: "split",
    keys: ["pane.splitRight", "pane.splitDown"],
    demo: "pane.splitRight",
    done: (n, b) => n.panes > b.panes,
  },
  {
    id: "focus",
    keys: ["pane.focusLeft", "pane.focusRight", "pane.focusUp", "pane.focusDown"],
    demo: "pane.focusLeft",
    done: (n, b) => n.panes > 1 && n.activePane !== b.activePane,
  },
  { id: "resize", done: (n, b) => n.ratios !== "" && n.ratios !== b.ratios },
  {
    id: "broadcast",
    keys: ["pane.broadcast"],
    demo: "pane.broadcast",
    // On, then off again.
    done: (n, _b, seen) => !n.broadcast && seen.some((x) => x.broadcast),
  },
  { id: "newTab", keys: ["tab.new"], demo: "tab.new", done: (n, b) => n.tabs > b.tabs },
  {
    id: "moveTab",
    done: (n, b) => n.tabs > 1 && n.tabs === b.tabs && n.tabOrder !== b.tabOrder,
  },
  {
    id: "reopen",
    keys: ["pane.close", "tab.reopen"],
    // Something closed, then brought back.
    done: (_n, _b, seen) => seen.some((x, i) => i > 0 && x.closed < seen[i - 1].closed),
  },
  {
    id: "sidebar",
    keys: ["ssh.toggleHosts"],
    demo: "ssh.toggleHosts",
    done: (n, b) => n.sidebar !== b.sidebar,
  },
  {
    id: "palette",
    keys: ["app.palette"],
    demo: "app.palette",
    done: (n) => n.palette === "commands",
  },
  {
    id: "reference",
    keys: ["reference.open"],
    demo: "reference.open",
    done: (n) => n.palette === "reference",
  },
  { id: "editing" },
  { id: "finish" },
];
