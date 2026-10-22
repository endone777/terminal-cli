// What can be done with a command block, shared by the block toolbar, the
// terminal context menu and the command palette.
import { save } from "@tauri-apps/plugin-dialog";

import type { Block } from "@/lib/blocks";
import { ipc } from "@/lib/ipc";
import type { TermInstance } from "@/lib/terminals";
import { useBlockFilter } from "@/stores/blocks";
import { useSnippets } from "@/stores/snippets";

export function rerunBlock(pane: TermInstance, b: Block) {
  if (!b.command) return;
  pane.blocks.clearSelection();
  pane.term.scrollToBottom();
  void pane.suggest.insert(b.command, true);
}

export function saveBlockAsSnippet(b: Block) {
  if (b.command) useSnippets.getState().edit({ command: b.command });
}

export function filterBlock(pane: TermInstance, b: Block) {
  useBlockFilter.getState().open(pane.paneId, b.id);
}

/** Saves the selected blocks (or `b`) to a text file. */
export async function exportBlocks(pane: TermInstance, b?: Block) {
  const blocks = b ? [b] : pane.blocks.targets();
  if (!blocks.length) return;
  const name = (blocks[0].command.split(/\s+/)[0] || "output").replace(/[^\w.-]+/g, "_");
  const path = await save({
    defaultPath: `${name}.txt`,
    filters: [{ name: "Text", extensions: ["txt", "log"] }],
  });
  if (!path) return;
  await ipc.fileWriteText(path, blocks.map((x) => pane.blocks.text(x, "all")).join("\n\n") + "\n");
}

/** Starts or stops writing the pane's output to a file. */
export async function toggleSessionLog(pane: TermInstance) {
  if (pane.logPath) return pane.stopLog();
  const stamp = new Date().toISOString().slice(0, 16).replace(/[T:]/g, "-");
  const name = (pane.label ?? "session").replace(/[^\w.@-]+/g, "_");
  const path = await save({
    defaultPath: `orbit-${name}-${stamp}.log`,
    filters: [{ name: "Log", extensions: ["log", "txt"] }],
  });
  if (path) pane.startLog(path);
}

/** Scrolls `b` into view. */
export function revealBlock(pane: TermInstance, b: Block) {
  pane.reveal(b.prompt.line);
}
