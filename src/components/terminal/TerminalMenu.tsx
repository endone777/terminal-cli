import { ContextMenu } from "@/components/layout/ContextMenu";
import { useT, type Key } from "@/i18n";
import { terminals } from "@/lib/terminals";
import { useTabs } from "@/stores/tabs";
import { useTermMenu } from "@/stores/termmenu";
import { useUi } from "@/stores/ui";
import { useSnippets } from "@/stores/snippets";
import { readClipboard } from "@/lib/clipboard";
import type { MenuItem } from "@/components/layout/ContextMenu";
import {
  exportBlocks,
  filterBlock,
  rerunBlock,
  saveBlockAsSnippet,
  toggleSessionLog,
} from "@/lib/blockActions";
import type { Block } from "@/lib/blocks";
import { parsePsqlTable } from "@/lib/psqlTable";
import { maskSecrets } from "@/lib/secrets";
import { useTableOverlay } from "@/components/db/TableOverlay";
import type { TermInstance } from "@/lib/terminals";
import { useSettings } from "@/stores/settings";

/** Menu items for a command block. */
function blockItems(pane: TermInstance, b: Block, t: (k: Key) => string): (MenuItem | null)[] {
  // psql output (or any aligned table) can be opened as a sortable, copyable grid.
  const table = parsePsqlTable(pane.blocks.text(b, "output"));
  return [
    ...(table
      ? [
          {
            label: t("block.asTable"),
            run: () => useTableOverlay.setState({ title: maskSecrets(b.command), table }),
          },
        ]
      : []),
    { label: t("block.copyCommand"), run: () => pane.copyBlocks("command") },
    { label: t("block.copyOutput"), run: () => pane.copyBlocks("output") },
    { label: t("block.copyAll"), run: () => pane.copyBlocks("all") },
    { label: t("block.rerun"), run: () => rerunBlock(pane, b), disabled: !b.command },
    { label: t("block.filter"), run: () => filterBlock(pane, b) },
    {
      label: t(b.bookmarked ? "block.unbookmark" : "block.bookmark"),
      run: () => pane.blocks.toggleBookmark(b.id),
    },
    { label: t("block.saveSnippet"), run: () => saveBlockAsSnippet(b), disabled: !b.command },
    { label: t("block.export"), run: () => void exportBlocks(pane) },
    null,
  ];
}

export function TerminalMenu() {
  const t = useT();
  const menu = useTermMenu((s) => s.menu);
  if (!menu) return null;
  const pane = terminals.get(menu.paneId);
  if (!pane) return null;
  const hasSel = pane.term.hasSelection();
  const block = menuBlock(pane, menu);
  const close = () => {
    useTermMenu.setState({ menu: null });
    pane.focus();
  };
  return (
    <ContextMenu
      menu={menu}
      onClose={close}
      items={[
        ...(block ? blockItems(pane, block, t) : []),
        { label: t("action.term.copy"), run: () => pane.copySelection(), disabled: !hasSel },
        {
          label: t("action.term.paste"),
          run: () => void readClipboard().then((x) => pane.paste(x)),
        },
        { label: t("action.term.selectAll"), run: () => pane.term.selectAll() },
        null,
        { label: t("action.term.find"), run: () => useUi.getState().setSearchPane(menu.paneId) },
        {
          label: t("action.snippets.saveCurrent"),
          run: () =>
            useSnippets.getState().edit({
              command: hasSel
                ? pane.selectionText()
                : (pane.suggest.tracker.input()?.text.trim() ?? ""),
            }),
        },
        null,
        { label: t("action.pane.splitRight"), run: () => useTabs.getState().split("row") },
        { label: t("action.pane.splitDown"), run: () => useTabs.getState().split("column") },
        {
          label: t("action.pane.broadcast"),
          run: () => useTabs.getState().toggleBroadcast(),
        },
        {
          label: t(pane.logPath ? "log.stop" : "action.pane.log"),
          run: () => void toggleSessionLog(pane),
        },
        { label: t("action.term.clear"), run: () => pane.term.clear() },
        null,
        {
          label: t("action.pane.close"),
          danger: true,
          run: () => useTabs.getState().closePane(menu.paneId),
        },
      ]}
    />
  );
}

/** The block the menu was opened for or right-clicked on; it becomes selected. */
function menuBlock(pane: TermInstance, menu: { y: number; blockId?: number }): Block | undefined {
  if (!useSettings.getState().config.blocks.enabled) return undefined;
  if (pane.term.buffer.active.type === "alternate") return undefined;
  const line = menu.blockId === undefined ? pane.lineAt(menu.y) : null;
  const b =
    menu.blockId !== undefined
      ? pane.blocks.get(menu.blockId)
      : line !== null
        ? pane.blocks.at(line)
        : undefined;
  if (!b || b.end === null) return undefined;
  if (!pane.blocks.selected.has(b.id)) pane.blocks.select(b.id);
  return b;
}
