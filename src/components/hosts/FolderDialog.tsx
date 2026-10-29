// Creating a folder of hosts, or its settings: name, color and the defaults
// hosts inside inherit (user, port, key, jump host).
import { Folder as FolderIcon } from "lucide-react";

import { FOLDER_ICONS } from "@/components/hosts/folderIcons";
import { useState } from "react";

import { formatError, useT } from "@/i18n";
import { ENV_COLORS } from "@/lib/environments";
import type { Folder } from "@/lib/ipc";
import { defaultFolder, hostLabel, useHosts } from "@/stores/hosts";
import { useEscape } from "@/lib/escape";

const field =
  "w-full rounded-lg border border-line bg-bg px-2.5 py-1.5 text-fg outline-none transition focus:border-accent focus:ring-3 focus:ring-accent/20";

export function FolderDialog() {
  const editing = useHosts((s) => s.editingFolder);
  if (!editing) return null;
  return <Form key={editing.folder?.path ?? `new:${editing.parent}`} {...editing} />;
}

function Form({ folder, parent }: { folder: Folder | null; parent: string }) {
  const t = useT();
  const hosts = useHosts((s) => s.hosts);
  const [f, setF] = useState<Folder>(folder ?? defaultFolder(""));
  const [name, setName] = useState(
    folder ? folder.path.slice(folder.path.lastIndexOf("/") + 1) : "",
  );
  const [error, setError] = useState<string | null>(null);
  const close = () => useHosts.setState({ editingFolder: null });

  useEscape(close);

  const save = async () => {
    const clean = name.trim().replace(/\//g, "-");
    if (!clean) return setError(t("err.folders.name_required"));
    const path = parent ? `${parent}/${clean}` : clean;
    try {
      const store = useHosts.getState();
      if (folder && folder.path !== path) await store.moveFolder(folder.path, path);
      await store.saveFolder({ ...f, path });
      close();
    } catch (e) {
      setError(formatError(e));
    }
  };

  return (
    <div
      className="fixed inset-0 z-40 flex items-start justify-center dialog-backdrop pt-[12vh]"
      onMouseDown={close}
    >
      <form
        onMouseDown={(e) => e.stopPropagation()}
        onSubmit={(e) => {
          e.preventDefault();
          void save();
        }}
        className="animate-pop w-[min(480px,94vw)] dialog-card bg-surface p-5"
      >
        <div className="flex items-center gap-3">
          <div
            className="flex h-9 w-9 items-center justify-center rounded-lg"
            style={{
              background: `color-mix(in srgb, ${f.color ?? "var(--ui-accent)"} 18%, transparent)`,
            }}
          >
            <FolderIcon size={18} style={{ color: f.color ?? "var(--ui-accent)" }} />
          </div>
          <div className="min-w-0">
            <h2 className="text-[15px] font-semibold tracking-tight text-fg">
              {folder ? t("folders.settings") : t("folders.new")}
            </h2>
            {parent && <p className="truncate text-[11px] text-muted">{parent}/</p>}
          </div>
        </div>

        <div className="mt-4 space-y-3">
          <label className="block">
            <span className="mb-1 block text-xs text-muted">{t("folders.name")}</span>
            <input
              autoFocus
              value={name}
              onChange={(e) => setName(e.target.value)}
              className={field}
            />
          </label>
          <div>
            <span className="mb-1 block text-xs text-muted">{t("folders.color")}</span>
            <div className="flex gap-1.5">
              <button
                type="button"
                onClick={() => setF({ ...f, color: null })}
                className={`h-6 w-6 rounded-full border-2 bg-surface-2 ${f.color === null ? "border-fg" : "border-transparent"}`}
                title={t("common.none")}
              />
              {ENV_COLORS.map((c) => (
                <button
                  type="button"
                  key={c}
                  onClick={() => setF({ ...f, color: c })}
                  className={`h-6 w-6 rounded-full border-2 ${f.color === c ? "border-fg" : "border-transparent"}`}
                  style={{ background: c }}
                />
              ))}
            </div>
          </div>
          <div>
            <span className="mb-1 block text-xs text-muted">{t("folders.icon")}</span>
            <div className="flex flex-wrap gap-1">
              {[null, ...Object.keys(FOLDER_ICONS)].map((name) => {
                const Icon = name ? FOLDER_ICONS[name] : FolderIcon;
                return (
                  <button
                    type="button"
                    key={name ?? "folder"}
                    onClick={() => setF({ ...f, icon: name })}
                    className={`rounded-md p-1.5 ${f.icon === name ? "bg-accent/20 text-accent" : "text-muted hover:bg-surface-2 hover:text-fg"}`}
                  >
                    <Icon size={15} />
                  </button>
                );
              })}
            </div>
          </div>
          <div className="rounded-lg border border-line p-3">
            <div className="mb-2 text-xs text-muted">{t("folders.defaults")}</div>
            <div className="grid grid-cols-3 gap-2">
              <label className="col-span-2 block">
                <span className="mb-1 block text-[11px] text-muted">{t("hosts.field.user")}</span>
                <input
                  value={f.user}
                  onChange={(e) => setF({ ...f, user: e.target.value })}
                  className={field}
                />
              </label>
              <label className="block">
                <span className="mb-1 block text-[11px] text-muted">{t("hosts.field.port")}</span>
                <input
                  value={f.port ?? ""}
                  inputMode="numeric"
                  onChange={(e) => {
                    const n = Number(e.target.value);
                    setF({ ...f, port: e.target.value && n > 0 && n < 65536 ? n : null });
                  }}
                  placeholder="22"
                  className={field}
                />
              </label>
              <label className="col-span-3 block">
                <span className="mb-1 block text-[11px] text-muted">{t("hosts.field.key")}</span>
                <input
                  value={f.keyPath ?? ""}
                  onChange={(e) => setF({ ...f, keyPath: e.target.value || null })}
                  placeholder="~/.ssh/id_ed25519"
                  className={`${field} font-mono text-[12px]`}
                />
              </label>
              <label className="col-span-3 block">
                <span className="mb-1 block text-[11px] text-muted">{t("hosts.field.jump")}</span>
                <select
                  value={f.jumpHostId ?? ""}
                  onChange={(e) => setF({ ...f, jumpHostId: e.target.value || null })}
                  className={field}
                >
                  <option value="">{t("common.none")}</option>
                  {/* Only SSH hosts can be jumped through (as in the host editor). */}
                  {hosts
                    .filter((h) => h.kind !== "vnc" && h.kind !== "postgres")
                    .map((h) => (
                      <option key={h.id} value={h.id}>
                        {hostLabel(h)}
                      </option>
                    ))}
                </select>
              </label>
            </div>
            <p className="mt-2 text-[11px] text-muted">{t("folders.defaultsHint")}</p>
          </div>
        </div>
        {error && <p className="mt-3 rounded-md bg-bad/15 px-3 py-2 text-xs text-bad">{error}</p>}
        <div className="mt-5 flex justify-end gap-2">
          <button
            type="button"
            className="rounded-lg px-3 py-1.5 text-muted hover:bg-surface-2 hover:text-fg"
            onClick={close}
          >
            {t("common.cancel")}
          </button>
          <button
            type="submit"
            className="rounded-md bg-accent px-3 py-1.5 font-medium text-bg hover:opacity-90"
          >
            {t("common.save")}
          </button>
        </div>
      </form>
    </div>
  );
}
