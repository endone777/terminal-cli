import { getCurrentWebview } from "@tauri-apps/api/webview";
import { open as openDialog } from "@tauri-apps/plugin-dialog";
import {
  ArrowDown,
  ArrowUp,
  Ban,
  Copy,
  ChevronRight,
  Eye,
  EyeOff,
  File,
  FileSymlink,
  Folder,
  FolderPlus,
  FolderUp,
  Home,
  RefreshCw,
  TerminalSquare,
  Upload,
  X,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";

import { currentLocale, formatError, useT } from "@/i18n";
import { formatBytes, formatRate } from "@/lib/format";
import { inTauri, ipc, type RemoteEntry } from "@/lib/ipc";
import { terminals } from "@/lib/terminals";
import { shellEscape } from "@/suggest/engine";
import {
  isDirEntry,
  joinPath,
  parentPath,
  sortEntries,
  useFiles,
  type FileSort,
  type Transfer,
} from "@/stores/files";
import { activeTabOf, useTabs } from "@/stores/tabs";
import { useUi } from "@/stores/ui";

import { ContextMenu } from "@/components/layout/ContextMenu";
import { ResizeHandle, usePanelWidth } from "@/components/layout/ResizeHandle";

import { ChmodDialog } from "./ChmodDialog";
import { FileViewer } from "./FileViewer";
import { writeClipboard } from "@/lib/clipboard";
import { keepVisible } from "@/lib/scroll";

interface Menu {
  x: number;
  y: number;
  entry: RemoteEntry | null;
}

export function FilesPanel() {
  const t = useT();
  const paneId = useTabs((s) => activeTabOf(s)?.activePane);
  const sessionId = useTabs((s) => (paneId ? s.sessions[paneId] : undefined));
  const pane = paneId ? terminals.get(paneId) : undefined;
  const isSsh = !!pane?.ssh;
  const [width, setWidth] = usePanelWidth("files", 360, { min: 280, max: 1400 });

  return (
    <aside
      style={{ width }}
      className="ui-chrome animate-slide-right panel-card relative flex h-full shrink-0 flex-col bg-surface"
    >
      <ResizeHandle
        edge="left"
        width={width}
        min={280}
        max={1400}
        initial={360}
        onChange={setWidth}
      />
      <div className="flex h-9 items-center gap-2 pr-1.5 pl-3">
        <Folder size={13} className="text-accent" />
        <span className="truncate text-[11px] font-semibold tracking-wider text-muted uppercase">
          {t("files.title")}
        </span>
        {pane?.ssh && <span className="truncate text-[11px] text-muted">· {pane.ssh.label}</span>}
        <div className="flex-1" />
        <Btn title={t("files.closeHint")} onClick={() => useFiles.getState().togglePanel(false)}>
          <X size={14} />
        </Btn>
      </div>
      {isSsh && sessionId ? (
        <Browser key={sessionId} sessionId={sessionId} paneId={paneId!} />
      ) : (
        <p className="m-3 rounded-md bg-surface-2/60 p-3 text-xs text-muted">
          {t(isSsh ? "files.connecting" : "files.onlySsh")}
        </p>
      )}
      <Transfers />
    </aside>
  );
}

function Browser({ sessionId, paneId }: { sessionId: string; paneId: string }) {
  const t = useT();
  const folder = useFiles((s) => s.folders[sessionId]);
  const showHidden = useFiles((s) => s.showHidden);
  const sort = useFiles((s) => s.sort);
  const notice = useFiles((s) => s.notice);
  /** Marked entries (Insert, Ctrl/Shift+click); actions use them, or the cursor row. */
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [cursor, setCursor] = useState(0);
  const [viewing, setViewing] = useState<RemoteEntry | null>(null);
  /** After going up, the cursor lands on the folder we came from. */
  const focusName = useRef<string | null>(null);
  const typed = useRef({ text: "", at: 0 });
  const listRef = useRef<HTMLDivElement>(null);
  const [anchor, setAnchor] = useState<number | null>(null);
  const [menu, setMenu] = useState<Menu | null>(null);
  const [chmod, setChmod] = useState<RemoteEntry | null>(null);
  const [dropping, setDropping] = useState(false);
  const [editingPath, setEditingPath] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const files = useFiles.getState;
  const pane = () => terminals.get(paneId);

  // Start in the terminal's folder when it is known (shell integration), else home.
  useEffect(() => {
    if (!files().folders[sessionId])
      void files().open(sessionId, pane()?.suggest.tracker.cwd ?? "");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sessionId]);

  const entries = useMemo(
    () =>
      sortEntries(
        (folder?.entries ?? []).filter((e) => showHidden || !e.name.startsWith(".")),
        sort,
      ),
    [folder, showHidden, sort],
  );
  const path = folder?.path ?? "";
  const go = (p: string, focus: string | null = null) => {
    setSelected(new Set());
    setAnchor(null);
    setCursor(0);
    focusName.current = focus;
    void files().open(sessionId, p);
  };
  const goUp = () => go(parentPath(path), path.slice(path.lastIndexOf("/") + 1) || null);
  useEffect(() => {
    if (focusName.current === null) return;
    const i = entries.findIndex((e) => e.name === focusName.current);
    if (i >= 0) {
      setCursor(i);
      focusName.current = null;
    }
  }, [entries]);
  const at = Math.min(cursor, Math.max(0, entries.length - 1));
  useEffect(
    () => keepVisible(listRef.current, listRef.current?.querySelector("[data-cursor]")),
    [at, entries],
  );
  const current = entries[at] as RemoteEntry | undefined;
  const selectedEntries = () => entries.filter((e) => selected.has(e.path));
  /** What F5 / F6 / F8 / the menu act on: the marked entries, else the cursor row. */
  const targets = () => {
    const marked = selectedEntries();
    return marked.length ? marked : current ? [current] : [];
  };

  // Files dropped from the system anywhere on the window go to the current
  // folder while the panel is open: nothing else takes drops, and hit-testing
  // the panel failed under Linux scaling (GTK coordinates vs CSS zoom).
  useEffect(() => {
    if (!inTauri) return;
    const un = getCurrentWebview().onDragDropEvent((e) => {
      const p = e.payload;
      if (p.type === "enter" || p.type === "over") setDropping(true);
      else if (p.type === "drop") {
        setDropping(false);
        const cur = files().folders[sessionId]?.path;
        if (cur && p.paths.length) void files().upload(sessionId, p.paths, cur);
      } else setDropping(false);
    });
    return () => void un.then((f) => f());
  }, [sessionId, files]);

  const click = (e: React.MouseEvent, entry: RemoteEntry, index: number) => {
    setCursor(index);
    if (e.shiftKey && anchor !== null) {
      const next = new Set(e.ctrlKey || e.metaKey ? selected : []);
      const [a, b] = [Math.min(anchor, index), Math.max(anchor, index)];
      entries.slice(a, b + 1).forEach((x) => next.add(x.path));
      setSelected(next);
      return;
    }
    setAnchor(index);
    if (e.ctrlKey || e.metaKey) {
      const next = new Set(selected);
      if (next.has(entry.path)) next.delete(entry.path);
      else next.add(entry.path);
      setSelected(next);
    } else if (selected.size) setSelected(new Set());
  };

  const openEntry = (entry: RemoteEntry) => {
    if (isDirEntry(entry)) go(entry.path);
    else void edit(entry);
  };

  const edit = async (entry: RemoteEntry) => {
    try {
      await ipc.sftpEdit(sessionId, { path: entry.path, name: entry.name }, (ev) => {
        if (ev.type === "uploaded") files().notify(t("files.saved", { name: entry.name }));
        if (ev.type === "failed")
          files().notify(t("files.saveFailed", { name: entry.name, error: ev.message }));
        if (ev.type === "opened") files().notify(t("files.opened", { name: entry.name }));
      });
    } catch (err) {
      files().notify(formatError(err));
    }
  };

  // Dialogs take the focus and leave it on <body>; give it back so the keys keep working.
  const refocus = () => requestAnimationFrame(() => rootRef.current?.focus());
  const askText = async (req: Parameters<ReturnType<typeof useUi.getState>["askText"]>[0]) => {
    const value = await useUi.getState().askText(req);
    refocus();
    return value;
  };
  const askConfirm = async (
    req: Parameters<ReturnType<typeof useUi.getState>["askConfirm"]>[0],
  ) => {
    const ok = await useUi.getState().askConfirm(req);
    refocus();
    return ok;
  };
  /** A typed path: absolute, "~/…" (SFTP starts in home), or relative to this folder. */
  const resolve = (p: string) =>
    p.startsWith("/") ? p : p === "~" || p.startsWith("~/") ? "." + p.slice(1) : joinPath(path, p);

  const run = async (fn: () => Promise<unknown>) => {
    try {
      await fn();
    } catch (err) {
      files().notify(formatError(err));
    }
    void files().refresh(sessionId);
  };

  const mkdir = async () => {
    const name = await askText({
      title: t("files.newFolder"),
      initial: "",
      confirmLabel: t("files.create"),
    });
    if (name) await run(() => ipc.sftpMkdir(sessionId, joinPath(path, name)));
  };

  const rename = async (entry: RemoteEntry) => {
    const name = await askText({
      title: t("files.renameTitle", { name: entry.name }),
      initial: entry.name,
      confirmLabel: t("files.rename"),
      selectStem: true,
    });
    if (name && name !== entry.name)
      await run(() =>
        ipc.sftpRename(sessionId, entry.path, joinPath(parentPath(entry.path), name)),
      );
  };

  /** F5: copy on the server into a folder (the current one gives "name (1)"). */
  const copy = async (list: RemoteEntry[]) => {
    if (!list.length) return;
    const dir = await askText({
      title:
        list.length === 1
          ? t("files.copyTitle", { name: list[0].name })
          : t("files.copyMany", { n: list.length }),
      initial: path,
      confirmLabel: t("files.key.copy"),
    });
    const to = dir?.trim();
    if (!to) return;
    setSelected(new Set());
    await files().copy(
      sessionId,
      list.map((e) => e.path),
      resolve(to),
    );
  };

  /** F6: one entry to a new path (rename or move), several into a folder. */
  const move = async (list: RemoteEntry[]) => {
    if (!list.length) return;
    const one = list.length === 1;
    const value = await askText({
      title: one
        ? t("files.moveTitle", { name: list[0].name })
        : t("files.moveMany", { n: list.length }),
      initial: one ? list[0].path : path,
      confirmLabel: t("files.key.move"),
      selectStem: one,
    });
    const typed = value?.trim();
    if (!typed) return;
    const to = resolve(typed);
    setSelected(new Set());
    await run(async () => {
      // An existing folder (with or without "/" at the end) receives the entries, as in mc.
      const stat = await ipc.sftpStat(sessionId, to);
      const into = !one || typed.endsWith("/") || stat?.[1] === true;
      const dir = stat?.[1] ? stat[0] : to.replace(/\/+$/, "") || "/";
      for (const e of list) {
        const dest = into ? joinPath(dir, e.name) : to;
        if (dest !== e.path) await ipc.sftpRename(sessionId, e.path, dest);
      }
    });
  };

  const remove = async (list: RemoteEntry[]) => {
    if (!list.length) return;
    const ok = await askConfirm({
      title:
        list.length === 1
          ? t("files.deleteOne", { name: list[0].name })
          : t("files.deleteMany", { n: list.length }),
      detail: list.map((e) => e.path).join("\n"),
      confirmLabel: t("common.delete"),
    });
    if (ok)
      await run(() =>
        ipc.sftpRemove(
          sessionId,
          list.map((e) => e.path),
        ),
      );
    setSelected(new Set());
  };

  const download = async (list: RemoteEntry[], ask: boolean) => {
    if (!list.length) return;
    let dir: string | null = null;
    if (ask) {
      const picked = await openDialog({ directory: true, title: t("files.downloadTo") });
      if (!picked || Array.isArray(picked)) return;
      dir = picked;
    }
    await files().download(
      sessionId,
      list.map((e) => e.path),
      dir,
    );
  };

  const upload = async (folders: boolean) => {
    const picked = await openDialog({
      multiple: true,
      directory: folders,
      title: t("files.uploadHere"),
    });
    if (!picked) return;
    await files().upload(sessionId, Array.isArray(picked) ? picked : [picked], path);
  };

  const cdHere = (p: string) => void pane()?.suggest.insert(`cd ${shellEscape(p)}`, true);
  const insertPath = (p: string) => {
    pane()?.send(shellEscape(p) + " ");
    pane()?.focus();
  };
  const terminalCwd = pane()?.suggest.tracker.cwd ?? null;

  const moveCursor = (to: number, extend: boolean) => {
    if (!entries.length) return;
    const next = Math.max(0, Math.min(entries.length - 1, to));
    if (extend) {
      // Shift+arrows mark the rows passed over, as in Midnight Commander.
      const marks = new Set(selected);
      const [a, b] = next > at ? [at, next - 1] : [next + 1, at];
      entries.slice(a, b + 1).forEach((x) => marks.add(x.path));
      setSelected(marks);
    }
    setCursor(next);
  };

  /** Insert / Space / Ctrl+T: mark the cursor row and go to the next one. */
  const toggleMark = () => {
    if (!current) return;
    const marks = new Set(selected);
    if (marks.has(current.path)) marks.delete(current.path);
    else marks.add(current.path);
    setSelected(marks);
    moveCursor(at + 1, false);
  };

  const onKey = (e: React.KeyboardEvent) => {
    if (editingPath || chmod || viewing) return;
    // The context menu stays in charge while it is open.
    if (menu) {
      if (e.key === "Escape") (e.preventDefault(), setMenu(null), refocus());
      return;
    }
    // A focused toolbar or column button keeps its own Enter / Space.
    if ((e.key === "Enter" || e.key === " ") && e.target !== e.currentTarget) return;
    const stop = () => {
      e.preventDefault();
      e.stopPropagation();
    };
    const ctrl = e.ctrlKey || e.metaKey;
    const page = Math.max(1, Math.floor((listRef.current?.clientHeight ?? 280) / 28) - 1);
    const fileKey: Record<string, (() => void) | undefined> = {
      ArrowDown: () => moveCursor(at + 1, e.shiftKey),
      ArrowUp: () => moveCursor(at - 1, e.shiftKey),
      PageDown: () => moveCursor(at + page, e.shiftKey),
      PageUp: () => moveCursor(at - page, e.shiftKey),
      Home: () => moveCursor(0, e.shiftKey),
      End: () => moveCursor(entries.length - 1, e.shiftKey),
      Insert: toggleMark,
      // Laptops often have no Insert key.
      " ": toggleMark,
      Enter: () => current && openEntry(current),
      Backspace: goUp,
      F2: () => current && void rename(current),
      F3: () => current && (isDirEntry(current) ? go(current.path) : setViewing(current)),
      F4: () => current && !isDirEntry(current) && void edit(current),
      F5: () => void copy(targets()),
      F6: () => void move(targets()),
      F7: () => void mkdir(),
      F8: () => void remove(targets()),
      Delete: () => void remove(targets()),
      Escape: () => (selected.size ? setSelected(new Set()) : pane()?.focus()),
    };
    if (ctrl && e.code === "KeyR") return (stop(), void files().refresh(sessionId));
    if (ctrl && e.code === "KeyT") return (stop(), toggleMark());
    if (ctrl && e.code === "KeyA")
      return (stop(), setSelected(new Set(entries.map((x) => x.path))));
    const fn = !ctrl && !e.altKey ? fileKey[e.key] : undefined;
    if (fn) return (stop(), fn());
    // Typing jumps to the first name that starts with the typed letters.
    if (!ctrl && !e.altKey && e.key.length === 1 && e.key !== " ") {
      stop();
      const now = performance.now();
      const text = (now - typed.current.at < 1000 ? typed.current.text : "") + e.key.toLowerCase();
      typed.current = { text, at: now };
      const i = entries.findIndex((x) => x.name.toLowerCase().startsWith(text));
      if (i >= 0) setCursor(i);
    }
  };

  return (
    <div
      ref={rootRef}
      tabIndex={0}
      onKeyDown={onKey}
      className={`relative flex min-h-0 flex-1 flex-col outline-none ${dropping ? "ring-2 ring-accent ring-inset" : ""}`}
    >
      <div className="flex items-center gap-0.5 px-2 pb-1">
        <Btn title={t("files.up")} onClick={goUp}>
          <ArrowUp size={14} />
        </Btn>
        <Btn title={t("files.home")} onClick={() => go(".")}>
          <Home size={14} />
        </Btn>
        <Btn title={t("files.refresh")} onClick={() => void files().refresh(sessionId)}>
          <RefreshCw size={13} className={folder?.loading ? "animate-spin" : ""} />
        </Btn>
        <Btn title={t("files.newFolder")} onClick={() => void mkdir()}>
          <FolderPlus size={14} />
        </Btn>
        <Btn title={t("files.uploadFiles")} onClick={() => void upload(false)}>
          <Upload size={14} />
        </Btn>
        <Btn title={t("files.uploadFolder")} onClick={() => void upload(true)}>
          <FolderUp size={14} />
        </Btn>
        <div className="flex-1" />
        {terminalCwd && terminalCwd !== path && (
          <Btn title={t("files.followTerminal")} onClick={() => go(terminalCwd)}>
            <TerminalSquare size={14} />
          </Btn>
        )}
        <Btn
          title={t(showHidden ? "files.hideHidden" : "files.showHidden")}
          onClick={() => files().setShowHidden(!showHidden)}
        >
          {showHidden ? <Eye size={14} /> : <EyeOff size={14} />}
        </Btn>
      </div>

      <PathBar path={path} onGo={go} editing={editingPath} setEditing={setEditingPath} />

      {notice && (
        <div className="mx-2 mb-1 rounded-md bg-accent/10 px-2 py-1 text-[11px] text-fg">
          {notice}
        </div>
      )}
      {folder?.error && (
        <div className="mx-2 mb-1 rounded-md bg-bad/15 px-2 py-1 text-[11px] text-bad">
          {folder.error}
        </div>
      )}

      <SortHeader sort={sort} />
      <div
        ref={listRef}
        className="min-h-0 flex-1 overflow-y-auto px-1 pb-2"
        onContextMenu={(e) => {
          e.preventDefault();
          setMenu({ x: e.clientX, y: e.clientY, entry: null });
        }}
        onMouseDown={(e) => {
          if (e.target === e.currentTarget) setSelected(new Set());
        }}
      >
        {entries.length === 0 && !folder?.loading && !folder?.error && (
          <p className="p-4 text-center text-xs text-muted">{t("files.empty")}</p>
        )}
        {entries.map((entry, i) => (
          <Row
            key={entry.path}
            entry={entry}
            selected={selected.has(entry.path)}
            cursor={i === at}
            onClick={(e) => click(e, entry, i)}
            onOpen={() => openEntry(entry)}
            onMenu={(e) => {
              e.preventDefault();
              e.stopPropagation();
              setCursor(i);
              if (!selected.has(entry.path)) {
                setSelected(new Set());
                setAnchor(i);
              }
              setMenu({ x: e.clientX, y: e.clientY, entry });
            }}
          />
        ))}
      </div>

      <KeyBar
        keys={[
          ["F3", t("files.key.view"), () => current && !isDirEntry(current) && setViewing(current)],
          ["F4", t("files.key.edit"), () => current && !isDirEntry(current) && void edit(current)],
          ["F5", t("files.key.copy"), () => void copy(targets())],
          ["F6", t("files.key.move"), () => void move(targets())],
          ["F7", t("files.key.mkdir"), () => void mkdir()],
          ["F8", t("files.key.delete"), () => void remove(targets())],
        ]}
        marked={selected.size}
      />

      {dropping && (
        <div className="dialog-backdrop pointer-events-none fixed inset-0 z-50 flex items-center justify-center p-8">
          <div className="flex h-full max-h-[420px] w-full max-w-[640px] flex-col items-center justify-center gap-3 rounded-3xl border-2 border-dashed border-accent bg-surface/90 text-center">
            <span className="flex h-16 w-16 items-center justify-center rounded-2xl bg-accent/15 text-accent">
              <Upload size={30} />
            </span>
            <div className="text-[16px] font-semibold text-fg">{t("files.dropHere")}</div>
            {folder?.path && (
              <div className="max-w-[90%] truncate font-mono text-[12px] text-muted">
                {folder.path}
              </div>
            )}
          </div>
        </div>
      )}

      {menu && (
        <ContextMenu
          menu={menu}
          onClose={() => {
            setMenu(null);
            rootRef.current?.focus();
          }}
          items={
            menu.entry
              ? [
                  isDirEntry(menu.entry)
                    ? { label: t("files.open"), run: () => go(menu.entry!.path) }
                    : { label: t("files.edit"), run: () => void edit(menu.entry!) },
                  ...(isDirEntry(menu.entry)
                    ? []
                    : [{ label: t("files.view"), run: () => setViewing(menu.entry), hint: "F3" }]),
                  {
                    label: t("files.download"),
                    run: () => void download(targets(), false),
                  },
                  {
                    label: t("files.downloadTo"),
                    run: () => void download(targets(), true),
                  },
                  null,
                  { label: t("files.copyTo"), run: () => void copy(targets()), hint: "F5" },
                  { label: t("files.moveTo"), run: () => void move(targets()), hint: "F6" },
                  { label: t("files.rename"), run: () => void rename(menu.entry!), hint: "F2" },
                  { label: t("files.permissions"), run: () => setChmod(menu.entry) },
                  null,
                  {
                    label: t("files.copyPath"),
                    run: () => void writeClipboard(menu.entry!.path),
                  },
                  { label: t("files.insertPath"), run: () => insertPath(menu.entry!.path) },
                  ...(isDirEntry(menu.entry)
                    ? [{ label: t("files.cdHere"), run: () => cdHere(menu.entry!.path) }]
                    : []),
                  null,
                  {
                    label: t("common.delete"),
                    danger: true,
                    run: () => void remove(targets()),
                    hint: "F8",
                  },
                ]
              : [
                  { label: t("files.newFolder"), run: () => void mkdir() },
                  { label: t("files.uploadFiles"), run: () => void upload(false) },
                  { label: t("files.uploadFolder"), run: () => void upload(true) },
                  null,
                  { label: t("files.cdHere"), run: () => cdHere(path) },
                  {
                    label: t("files.copyPath"),
                    run: () => void writeClipboard(path),
                  },
                  { label: t("files.refresh"), run: () => void files().refresh(sessionId) },
                ]
          }
        />
      )}

      {viewing && (
        <FileViewer
          sessionId={sessionId}
          entry={viewing}
          onClose={() => {
            setViewing(null);
            rootRef.current?.focus();
          }}
          onEdit={() => void edit(viewing)}
        />
      )}

      {chmod && (
        <ChmodDialog
          name={chmod.name}
          mode={chmod.mode}
          onDone={(mode) => {
            const target = chmod;
            setChmod(null);
            refocus();
            if (mode !== null) void run(() => ipc.sftpChmod(sessionId, target.path, mode));
          }}
        />
      )}
    </div>
  );
}

function PathBar({
  path,
  onGo,
  editing,
  setEditing,
}: {
  path: string;
  onGo: (p: string) => void;
  editing: boolean;
  setEditing: (v: boolean) => void;
}) {
  const parts = path.split("/").filter(Boolean);
  if (editing) {
    return (
      <form
        className="px-2 pb-1"
        onSubmit={(e) => {
          e.preventDefault();
          const v = new FormData(e.currentTarget).get("p") as string;
          setEditing(false);
          if (v.trim()) onGo(v.trim());
        }}
      >
        <input
          name="p"
          autoFocus
          defaultValue={path}
          onBlur={() => setEditing(false)}
          onKeyDown={(e) => {
            if (e.key === "Escape") setEditing(false);
            e.stopPropagation();
          }}
          className="w-full rounded-md border border-accent bg-bg px-2 py-1 font-mono text-[11px] text-fg outline-none"
        />
      </form>
    );
  }
  return (
    <div
      className="mx-2 mb-1 flex min-h-[26px] cursor-text items-center overflow-x-auto rounded-md bg-bg/60 px-1.5 font-mono text-[11px] whitespace-nowrap"
      onClick={(e) => e.target === e.currentTarget && setEditing(true)}
    >
      <button
        className="rounded px-1 text-muted hover:bg-surface-2 hover:text-fg"
        onClick={() => onGo("/")}
      >
        /
      </button>
      {parts.map((p, i) => (
        <span key={i} className="flex items-center">
          {i > 0 && <ChevronRight size={10} className="text-muted/60" />}
          <button
            className={`rounded px-1 hover:bg-surface-2 ${i === parts.length - 1 ? "text-fg" : "text-muted hover:text-fg"}`}
            onClick={() => onGo("/" + parts.slice(0, i + 1).join("/"))}
          >
            {p}
          </button>
        </span>
      ))}
      <span className="min-w-4 flex-1 self-stretch" onClick={() => setEditing(true)} />
    </div>
  );
}

function Row({
  entry,
  selected,
  cursor,
  onClick,
  onOpen,
  onMenu,
}: {
  entry: RemoteEntry;
  /** Marked (Insert). */
  selected: boolean;
  cursor: boolean;
  onClick: (e: React.MouseEvent) => void;
  onOpen: () => void;
  onMenu: (e: React.MouseEvent) => void;
}) {
  const dir = isDirEntry(entry);
  const icon =
    entry.kind === "link" ? (
      <FileSymlink size={14} className={dir ? "text-accent" : "text-muted"} />
    ) : dir ? (
      <Folder size={14} className="text-accent" />
    ) : (
      <File size={14} className="text-muted" />
    );
  const date = entry.mtime
    ? new Date(entry.mtime * 1000).toLocaleString(currentLocale(), {
        year: "2-digit",
        month: "2-digit",
        day: "2-digit",
        hour: "2-digit",
        minute: "2-digit",
        // AM/PM does not fit the column.
        hour12: false,
      })
    : "";
  return (
    <div
      data-cursor={cursor || undefined}
      onClick={onClick}
      onDoubleClick={onOpen}
      onContextMenu={onMenu}
      title={`${entry.path}\n${(entry.mode & 0o777).toString(8).padStart(3, "0")}`}
      className={`flex h-7 cursor-default items-center gap-2 rounded-md px-2 text-[12px] select-none ${
        cursor ? "bg-accent/20 ring-1 ring-accent/40 ring-inset" : "hover:bg-surface-2/60"
      } ${selected ? "font-semibold text-amber-400" : "text-fg/90"}`}
    >
      {icon}
      <span className={`min-w-0 flex-1 truncate ${entry.name.startsWith(".") ? "opacity-60" : ""}`}>
        {entry.name}
      </span>
      <span className="w-16 shrink-0 text-right text-[11px] text-muted tabular-nums">
        {dir ? "" : formatBytes(entry.size)}
      </span>
      <span className="w-24 shrink-0 truncate text-right text-[10px] whitespace-nowrap text-muted tabular-nums">
        {date}
      </span>
    </div>
  );
}

/** Column titles; a click sorts by that column, again reverses. */
function SortHeader({ sort }: { sort: FileSort }) {
  const t = useT();
  const col = (key: FileSort["key"], label: string, className: string) => (
    <button
      onClick={() => useFiles.getState().setSort(key)}
      className={`flex items-center gap-0.5 hover:text-fg ${sort.key === key ? "text-fg" : ""} ${className}`}
    >
      {label}
      {sort.key === key && (sort.desc ? <ArrowDown size={10} /> : <ArrowUp size={10} />)}
    </button>
  );
  return (
    <div className="mx-1 flex h-6 items-center gap-2 border-b border-line/60 px-2 text-[10.5px] text-muted select-none">
      <span className="w-3.5 shrink-0" />
      {col("name", t("files.col.name"), "min-w-0 flex-1")}
      {col("size", t("files.col.size"), "w-16 shrink-0 justify-end")}
      {col("mtime", t("files.col.date"), "w-24 shrink-0 justify-end")}
    </div>
  );
}

/** Function keys at the bottom, as in Midnight Commander; they can be clicked too. */
function KeyBar({ keys, marked }: { keys: [string, string, () => void][]; marked: number }) {
  const t = useT();
  return (
    <div className="flex flex-wrap items-center gap-x-1 gap-y-0.5 border-t border-line/60 px-1.5 py-1 text-[10.5px]">
      {keys.map(([key, label, run]) => (
        <button
          key={key}
          onMouseDown={(e) => e.preventDefault()}
          onClick={run}
          className="flex items-center gap-1 rounded px-1 py-0.5 text-muted hover:bg-surface-2 hover:text-fg"
        >
          <b className="font-mono text-fg/80">{key}</b>
          {label}
        </button>
      ))}
      {marked > 0 ? (
        <span className="ml-auto pr-1 text-amber-400">{t("files.marked", { n: marked })}</span>
      ) : (
        <span className="ml-auto pr-1 text-muted/70">{t("files.markHint")}</span>
      )}
    </div>
  );
}

function Transfers() {
  const t = useT();
  const transfers = useFiles((s) => s.transfers);
  if (!transfers.length) return null;
  return (
    <div className="max-h-48 shrink-0 overflow-y-auto border-t border-line px-2 py-1.5">
      <div className="mb-1 flex items-center text-[11px] font-semibold tracking-wide text-muted uppercase">
        {t("files.transfers")}
        <button
          className="ml-auto text-[10px] font-normal normal-case hover:text-fg"
          onClick={() => useFiles.getState().clearFinished()}
        >
          {t("files.clearFinished")}
        </button>
      </div>
      {transfers.map((x) => (
        <TransferRow key={x.id} x={x} />
      ))}
    </div>
  );
}

function TransferRow({ x }: { x: Transfer }) {
  const t = useT();
  const pct = x.total ? Math.min(100, (x.done / x.total) * 100) : x.status === "done" ? 100 : 0;
  const status =
    x.status === "running"
      ? `${formatBytes(x.done)} / ${formatBytes(x.total)} · ${formatRate(x.speed)}`
      : x.status === "done"
        ? t("files.done")
        : x.status === "cancelled"
          ? t("files.cancelled")
          : (x.error ?? t("files.failed"));
  return (
    <div className="py-1" title={x.file}>
      <div className="flex items-center gap-1.5 text-[11px]">
        {x.kind === "upload" ? (
          <Upload size={11} className="text-accent" />
        ) : x.kind === "copy" ? (
          <Copy size={11} className="text-accent" />
        ) : (
          <ArrowUp size={11} className="rotate-180 text-accent-2" />
        )}
        <span className="min-w-0 flex-1 truncate text-fg">{x.label}</span>
        <span
          className={`shrink-0 truncate text-[10px] tabular-nums ${x.status === "failed" ? "text-bad" : "text-muted"}`}
        >
          {status}
        </span>
        {x.status === "running" && (
          <button
            className="text-muted hover:text-bad"
            title={t("common.cancel")}
            onClick={() => useFiles.getState().cancel(x.id)}
          >
            <Ban size={11} />
          </button>
        )}
      </div>
      <div className="mt-1 h-1 overflow-hidden rounded-full bg-surface-2">
        <div
          className={`h-full rounded-full ${x.status === "failed" ? "bg-bad" : x.status === "done" ? "bg-ok" : "bg-accent"}`}
          style={{ width: `${pct}%`, transition: "width 200ms" }}
        />
      </div>
    </div>
  );
}

function Btn(props: React.ButtonHTMLAttributes<HTMLButtonElement>) {
  return (
    <button
      {...props}
      className="flex h-7 w-7 items-center justify-center rounded-md text-muted transition hover:bg-surface-2 hover:text-fg"
    />
  );
}
