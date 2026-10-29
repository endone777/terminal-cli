// Shell history files are imported as they are, tokens and passwords included;
// with "hide secrets" on, those entries are dropped right after the import.
import { ipc } from "@/lib/ipc";
import { hasSecret } from "@/lib/secrets";

/** Deletes saved commands with a secret in them (in `scope`, or everywhere). */
export async function dropSecretHistory(scope?: string): Promise<number> {
  const all = await ipc
    .historyBrowse({ scopes: scope ? [scope] : undefined, limit: 100_000 })
    .catch(() => []);
  const bad = all.filter((e) => hasSecret(e.command));
  for (const e of bad) await ipc.historyDelete(e.scope, e.command).catch(() => {});
  return bad.length;
}
