// Using snippets and recipes from anywhere (panel, palette, actions).
import { terminals } from "@/lib/terminals";
import { activeTabOf, useTabs } from "@/stores/tabs";

export function activePane() {
  const tab = activeTabOf(useTabs.getState());
  return tab ? terminals.get(tab.activePane) : undefined;
}

/** Puts a command at the active prompt; with `run` also executes it. Works in local and SSH tabs. */
export function applyCommand(command: string, run: boolean, snippetId?: string) {
  const pane = activePane();
  if (!pane) return;
  if (snippetId)
    void import("@/lib/ipc").then(({ ipc }) => ipc.snippetsMarkUsed(snippetId).catch(() => {}));
  void pane.suggest.insert(command, run);
}

/** The line typed at the active prompt, for "save as snippet". */
export function currentInput(): string {
  return activePane()?.suggest.tracker.input()?.text.trim() ?? "";
}
