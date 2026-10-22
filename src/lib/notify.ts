// System notifications for long commands that finish while nobody is looking.
import {
  isPermissionGranted,
  requestPermission,
  sendNotification,
} from "@tauri-apps/plugin-notification";

import { t } from "@/i18n";
import { formatDuration } from "@/lib/blocks";
import { inTauri } from "@/lib/ipc";

let allowed: boolean | null = null;

async function permission(): Promise<boolean> {
  if (allowed !== null) return allowed;
  allowed = (await isPermissionGranted()) || (await requestPermission()) === "granted";
  return allowed;
}

/** Notifies that `command` finished, with its result and duration. */
export async function notifyCommandDone(
  command: string,
  code: number,
  seconds: number,
  where: string,
) {
  if (!inTauri || !(await permission().catch(() => false))) return;
  const short = command.length > 80 ? command.slice(0, 77) + "…" : command;
  sendNotification({
    title: t(code === 0 ? "notify.done" : "notify.failed", { code }),
    body: `${short}\n${where} · ${formatDuration(seconds)}`,
  });
}
