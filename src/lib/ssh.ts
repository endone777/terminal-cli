import type { Host } from "@/lib/ipc";
import { hostLabel, useHosts } from "@/stores/hosts";
import { useSettings } from "@/stores/settings";
import { useFiles } from "@/stores/files";
import { useTabs } from "@/stores/tabs";

/** Opens a saved host the way its kind says: terminal, files, or remote desktop. */
export function connectHost(host: Host) {
  if (host.kind === "postgres") {
    useTabs.getState().openTab({
      db: { target: { type: "host", hostId: host.id }, label: hostLabel(host), color: host.color },
    });
    return;
  }
  if (host.kind === "vnc") {
    useTabs.getState().newVncTab({
      target: { type: "host", hostId: host.id },
      label: hostLabel(host),
      color: host.color,
    });
    return;
  }
  useTabs.getState().newSshTab({
    target: { type: "host", hostId: host.id },
    label: hostLabel(host),
    color: host.color,
  });
  // SFTP hosts open with the file panel (it follows the new tab's connection).
  if (host.kind === "sftp") useFiles.getState().togglePanel(true);
}

export function quickConnect(destination: string) {
  let d = destination.trim();
  // Without "user@", use the default user — unless it is an ssh config alias with its own.
  const user = useSettings.getState().config.ssh.defaultUser.trim();
  if (d && user && !d.includes("@") && !useHosts.getState().aliases.includes(d)) d = `${user}@${d}`;
  if (d) useTabs.getState().newSshTab({ target: { type: "quick", destination: d }, label: d });
}
