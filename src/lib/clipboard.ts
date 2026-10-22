import {
  readText as nativeRead,
  writeText as nativeWrite,
} from "@tauri-apps/plugin-clipboard-manager";
import { inTauri } from "@/lib/ipc";

// WebKitGTK rejects navigator.clipboard.readText() outside a native paste
// event, so the app goes through the Tauri clipboard plugin instead.

export async function readClipboard(): Promise<string> {
  try {
    if (inTauri) return (await nativeRead()) ?? "";
    return await navigator.clipboard.readText();
  } catch {
    return "";
  }
}

export async function writeClipboard(text: string): Promise<void> {
  try {
    if (inTauri) await nativeWrite(text);
    else await navigator.clipboard.writeText(text);
  } catch {
    // Clipboard unavailable (no display server, denied): nothing to do.
  }
}
