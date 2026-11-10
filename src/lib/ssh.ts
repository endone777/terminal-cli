import type { Host } from "@/lib/ipc";
import { hostLabel, useHosts } from "@/stores/hosts";
import { useSettings } from "@/stores/settings";
import { useFiles } from "@/stores/files";
import { useTabs } from "@/stores/tabs";

/** Opens a saved host the way its kind says: terminal, files, or remote desktop. */
export function connectHost(host: Host) {
  useHosts.getState().markUsed(host.id);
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

/**
 * Splits "user:password@host" into the destination and the password, so the
 * password logs in once but never shows in the tab, an error or a saved session.
 */
export function splitPassword(destination: string): { destination: string; password?: string } {
  const at = destination.lastIndexOf("@");
  const colon = destination.slice(0, Math.max(at, 0)).indexOf(":");
  if (at <= 0 || colon < 0) return { destination };
  return {
    destination: destination.slice(0, colon) + destination.slice(at),
    password: destination.slice(colon + 1, at),
  };
}

export function quickConnect(input: string) {
  const { destination, password } = splitPassword(input.trim());
  let d = destination;
  // Without "user@", use the default user — unless it is an ssh config alias with its own.
  const user = useSettings.getState().config.ssh.defaultUser.trim();
  if (d && user && !d.includes("@") && !useHosts.getState().aliases.includes(d)) d = `${user}@${d}`;
  if (d)
    useTabs.getState().newSshTab({ target: { type: "quick", destination: d, password }, label: d });
}
