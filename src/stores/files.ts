import { create } from "zustand";

import { formatError, t } from "@/i18n";
import { ipc, type RemoteEntry, type TransferEvent } from "@/lib/ipc";

export interface Transfer {
  id: string;
  kind: "upload" | "download" | "copy";
  label: string;
  done: number;
  total: number;
  file: string;
  status: "running" | "done" | "failed" | "cancelled";
  error?: string;
  started: number;
  /** Bytes per second, smoothed. */
  speed: number;
  /** Refresh this session's listing when an upload finishes. */
  sessionId: string;
}

export interface Folder {
  path: string;
  entries: RemoteEntry[];
  loading: boolean;
  error: string | null;
}

interface FilesState {
  panelOpen: boolean;
  showHidden: boolean;
  /** Current folder per SSH session. */
  folders: Record<string, Folder>;
  transfers: Transfer[];
  /** Last notice (e.g. "uploaded changes of x"). */
  notice: string | null;
  togglePanel: (open?: boolean) => void;
  setShowHidden: (v: boolean) => void;
  open: (sessionId: string, path: string) => Promise<void>;
  refresh: (sessionId: string) => Promise<void>;
  download: (sessionId: string, paths: string[], localDir: string | null) => Promise<void>;
  upload: (sessionId: string, local: string[], remoteDir: string) => Promise<void>;
  /** Copies on the server (F5). */
  copy: (sessionId: string, paths: string[], remoteDir: string) => Promise<void>;
  sort: FileSort;
  setSort: (key: FileSort["key"]) => void;
  cancel: (id: string) => void;
  clearFinished: () => void;
  notify: (text: string | null) => void;
}

let noticeTimer: ReturnType<typeof setTimeout> | undefined;

export interface FileSort {
  key: "name" | "size" | "mtime";
  desc: boolean;
}

const SORT_KEY = "orbit.files.sort";

function storedSort(): FileSort {
  try {
    const v = JSON.parse(localStorage.getItem(SORT_KEY) ?? "null") as FileSort | null;
    if (v && ["name", "size", "mtime"].includes(v.key)) return { key: v.key, desc: !!v.desc };
  } catch {
    // Default below.
  }
  return { key: "name", desc: false };
}

/** Folders first (also in reverse order, as in Midnight Commander), then by the key. */
export function sortEntries(entries: RemoteEntry[], sort: FileSort): RemoteEntry[] {
  const byName = (a: RemoteEntry, b: RemoteEntry) =>
    a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: "base" });
  const cmp = (a: RemoteEntry, b: RemoteEntry) =>
    sort.key === "size"
      ? a.size - b.size || byName(a, b)
      : sort.key === "mtime"
        ? a.mtime - b.mtime || byName(a, b)
        : byName(a, b);
  return [...entries].sort((a, b) => {
    const dirs = Number(isDirEntry(b)) - Number(isDirEntry(a));
    return dirs || (sort.desc ? -cmp(a, b) : cmp(a, b));
  });
}

export const useFiles = create<FilesState>((set, get) => {
  const patchTransfer = (id: string, p: Partial<Transfer>) =>
    set((s) => ({ transfers: s.transfers.map((x) => (x.id === id ? { ...x, ...p } : x)) }));

  const onEvent = (id: () => string, onDone?: () => void) => (e: TransferEvent) => {
    const tid = id();
    const cur = get().transfers.find((x) => x.id === tid);
    if (!cur) return;
    switch (e.type) {
      case "progress": {
        const secs = Math.max(0.001, (Date.now() - cur.started) / 1000);
        patchTransfer(tid, { done: e.done, total: e.total, file: e.file, speed: e.done / secs });
        break;
      }
      case "done":
        patchTransfer(tid, { status: "done", done: cur.total || cur.done });
        onDone?.();
        break;
      case "cancelled":
        patchTransfer(tid, { status: "cancelled" });
        break;
      case "failed":
        patchTransfer(tid, { status: "failed", error: e.message });
        break;
    }
  };

  const start = async (
    kind: Transfer["kind"],
    sessionId: string,
    label: string,
    run: (cb: (e: TransferEvent) => void) => Promise<string>,
    onDone?: () => void,
  ) => {
    // Events may arrive before the id is known; buffer them until then.
    let id = "";
    const pending: TransferEvent[] = [];
    const handler = onEvent(() => id, onDone);
    const placeholder = `pending-${Date.now()}-${Math.random()}`;
    set((s) => ({
      transfers: [
        ...s.transfers,
        {
          id: placeholder,
          kind,
          label,
          done: 0,
          total: 0,
          file: "",
          status: "running",
          started: Date.now(),
          speed: 0,
          sessionId,
        },
      ],
    }));
    try {
      id = await run((e) => (id ? handler(e) : pending.push(e)));
      set((s) => ({
        transfers: s.transfers.map((x) => (x.id === placeholder ? { ...x, id } : x)),
      }));
      pending.forEach(handler);
    } catch (err) {
      set((s) => ({
        transfers: s.transfers.map((x) =>
          x.id === placeholder ? { ...x, status: "failed", error: formatError(err) } : x,
        ),
      }));
    }
  };

  const requests: Record<string, number> = {};
  return {
    panelOpen: false,
    showHidden: false,
    folders: {},
    transfers: [],
    notice: null,

    togglePanel: (open) => set((s) => ({ panelOpen: open ?? !s.panelOpen })),
    setShowHidden: (showHidden) => set({ showHidden }),

    async open(sessionId, path) {
      // Only the latest request per session may land: a slow listing of a
      // folder the user already left must not replace the current one.
      const req = (requests[sessionId] ?? 0) + 1;
      requests[sessionId] = req;
      const prev = get().folders[sessionId];
      set((s) => ({
        folders: {
          ...s.folders,
          [sessionId]: {
            path: prev?.path ?? path,
            entries: prev?.entries ?? [],
            loading: true,
            error: null,
          },
        },
      }));
      try {
        const r = await ipc.sftpList(sessionId, path);
        if (requests[sessionId] !== req) return;
        set((s) => ({
          folders: {
            ...s.folders,
            [sessionId]: { path: r.path, entries: r.entries, loading: false, error: null },
          },
        }));
      } catch (err) {
        if (requests[sessionId] !== req) return;
        set((s) => ({
          folders: {
            ...s.folders,
            [sessionId]: {
              ...(s.folders[sessionId] ?? { path, entries: [] }),
              loading: false,
              error: formatError(err),
            },
          },
        }));
      }
    },

    async refresh(sessionId) {
      const f = get().folders[sessionId];
      await get().open(sessionId, f?.path ?? "");
    },

    async download(sessionId, paths, localDir) {
      const label =
        paths.length === 1
          ? (paths[0].split("/").pop() ?? paths[0])
          : t("files.nItems", { n: paths.length });
      await start("download", sessionId, label, (cb) =>
        ipc.sftpDownload(sessionId, paths, localDir, cb),
      );
    },

    async upload(sessionId, local, remoteDir) {
      const name = (p: string) => p.split(/[\\/]/).pop() ?? p;
      const label = local.length === 1 ? name(local[0]) : t("files.nItems", { n: local.length });
      await start(
        "upload",
        sessionId,
        label,
        (cb) => ipc.sftpUpload(sessionId, local, remoteDir, cb),
        () => {
          if (get().folders[sessionId]?.path === remoteDir) void get().refresh(sessionId);
        },
      );
    },

    async copy(sessionId, paths, remoteDir) {
      const label =
        paths.length === 1
          ? (paths[0].split("/").pop() ?? paths[0])
          : t("files.nItems", { n: paths.length });
      await start(
        "copy",
        sessionId,
        label,
        (cb) => ipc.sftpCopy(sessionId, paths, remoteDir, cb),
        // The target may be written differently from the listed path ("dir/", "~/…"): just refresh.
        () => void get().refresh(sessionId),
      );
    },

    sort: storedSort(),
    setSort(key) {
      // The same column again flips the direction; size and date start from the largest / newest.
      const cur = get().sort;
      const sort = cur.key === key ? { key, desc: !cur.desc } : { key, desc: key !== "name" };
      set({ sort });
      try {
        localStorage.setItem(SORT_KEY, JSON.stringify(sort));
      } catch {
        // Not remembered.
      }
    },

    cancel(id) {
      void ipc.transferCancel(id);
    },

    clearFinished() {
      set((s) => ({ transfers: s.transfers.filter((x) => x.status === "running") }));
    },

    notify(text) {
      clearTimeout(noticeTimer);
      set({ notice: text });
      if (text) noticeTimer = setTimeout(() => set({ notice: null }), 4000);
    },
  };
});

export const parentPath = (p: string) => {
  const trimmed = p.replace(/\/+$/, "");
  const i = trimmed.lastIndexOf("/");
  return i <= 0 ? "/" : trimmed.slice(0, i);
};

export const joinPath = (dir: string, name: string) =>
  dir.endsWith("/") ? dir + name : `${dir}/${name}`;

export const isDirEntry = (e: RemoteEntry) => e.kind === "dir" || e.linkDir;
