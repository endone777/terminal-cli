import { open, save } from "@tauri-apps/plugin-dialog";
import { useState } from "react";

import { formatError, useT } from "@/i18n";
import { defaultConfig } from "@/lib/config";
import { ipc, type Folder, type Host, type Snippet } from "@/lib/ipc";
import { useHosts } from "@/stores/hosts";
import { fromFile, useSettings } from "@/stores/settings";
import { useSnippets } from "@/stores/snippets";
import { useUi } from "@/stores/ui";

interface Bundle {
  app: "orbit";
  version: 1;
  exportedAt: string;
  config: unknown;
  snippets: Snippet[];
  /** Hosts without secrets: passwords stay in the vault of this machine. */
  hosts: Host[];
  /** Folder settings (colors, defaults); folders that only hold hosts come from their paths. */
  folders?: Folder[];
}

export function BackupPage() {
  const t = useT();
  const [status, setStatus] = useState<string | null>(null);

  const doExport = async () => {
    const path = await save({
      defaultPath: "orbit-settings.json",
      filters: [{ name: "JSON", extensions: ["json"] }],
    });
    if (!path) return;
    const bundle: Bundle = {
      app: "orbit",
      version: 1,
      exportedAt: new Date().toISOString(),
      config: useSettings.getState().config,
      snippets: useSnippets.getState().snippets,
      hosts: useHosts
        .getState()
        .hosts.map((h) => ({ ...h, passwordSaved: false, passphraseSaved: false })),
      folders: useHosts.getState().folders,
    };
    try {
      await ipc.fileWriteText(path, JSON.stringify(bundle, null, 2));
      setStatus(t("backup.exported", { path }));
    } catch (err) {
      setStatus(formatError(err));
    }
  };

  const doImport = async () => {
    const path = await open({ multiple: false, filters: [{ name: "JSON", extensions: ["json"] }] });
    if (!path || Array.isArray(path)) return;
    try {
      const bundle = JSON.parse(await ipc.fileReadText(path)) as Partial<Bundle>;
      if (bundle.app !== "orbit") throw new Error(t("backup.notOrbit"));
      const snippets = bundle.snippets ?? [];
      const hosts = bundle.hosts ?? [];
      const ok = await useUi.getState().askConfirm({
        title: t("backup.importTitle"),
        detail: t("backup.importDetail", { snippets: snippets.length, hosts: hosts.length }),
        confirmLabel: t("backup.import"),
      });
      if (!ok) return;
      if (bundle.config)
        // Through the same migrations as the settings file (an old backup is an old file).
        useSettings.getState().update(() => fromFile(bundle.config));
      for (const s of snippets) await ipc.snippetsSave(s);
      // Hosts keep their ids so jump-host links survive. A host saves only once
      // its jump host exists, so chains (app → bastion2 → bastion1) take passes.
      let pending = hosts;
      let lastError: unknown = null;
      while (pending.length) {
        const failed: typeof hosts = [];
        for (const h of pending)
          await ipc.hostsSave({ ...h, passwordSaved: false, passphraseSaved: false }).catch((e) => {
            lastError = e;
            failed.push(h);
          });
        if (failed.length === pending.length) break;
        pending = failed;
      }
      // A save never changes the favorite flag; set it on the hosts that made it in.
      for (const h of hosts)
        if (h.favorite && !pending.includes(h))
          await ipc.hostsSetFavorite(h.id, true).catch(() => {});
      for (const f of bundle.folders ?? []) await ipc.foldersSave(f).catch(() => {});
      await Promise.all([useSnippets.getState().load(), useHosts.getState().load()]);
      setStatus(
        pending.length
          ? t("backup.hostsSkipped", {
              names: pending.map((h) => h.name || h.host).join(", "),
              error: formatError(lastError),
            })
          : t("backup.imported"),
      );
    } catch (err) {
      setStatus(formatError(err));
    }
  };

  const doReset = async () => {
    const ok = await useUi.getState().askConfirm({
      title: t("backup.resetTitle"),
      detail: t("backup.resetDetail"),
      confirmLabel: t("settings.reset"),
    });
    if (ok)
      useSettings.getState().update(() => ({
        ...defaultConfig,
        appearance: {
          ...defaultConfig.appearance,
          language: useSettings.getState().config.appearance.language,
        },
      }));
  };

  const btn = "rounded-md border border-line px-3 py-1.5 text-[13px] text-fg hover:bg-surface-2";
  return (
    <div className="space-y-5 py-2">
      <section>
        <h3 className="text-[13px] font-medium text-fg">{t("backup.exportTitle")}</h3>
        <p className="mt-1 text-[12px] text-muted">{t("backup.exportText")}</p>
        <button className={`${btn} mt-2`} onClick={() => void doExport()}>
          {t("backup.export")}
        </button>
      </section>
      <section>
        <h3 className="text-[13px] font-medium text-fg">{t("backup.importTitle")}</h3>
        <p className="mt-1 text-[12px] text-muted">{t("backup.importText")}</p>
        <button className={`${btn} mt-2`} onClick={() => void doImport()}>
          {t("backup.import")}
        </button>
      </section>
      <section>
        <h3 className="text-[13px] font-medium text-fg">{t("backup.resetTitle")}</h3>
        <p className="mt-1 text-[12px] text-muted">{t("backup.resetDetail")}</p>
        <button className={`${btn} mt-2 text-bad`} onClick={() => void doReset()}>
          {t("settings.reset")}
        </button>
      </section>
      {status && <p className="rounded-md bg-accent/10 px-3 py-2 text-[12px] text-fg">{status}</p>}
    </div>
  );
}
