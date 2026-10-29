import type { DbHostOptions, DbTarget, Host } from "@/lib/ipc";

/**
 * What "Test connection" in the host editor connects to: exactly what the form
 * shows, saved or not. A typed password wins; with none typed, the saved host's
 * stored password is used unless the user chose to forget it.
 */
export function dbTestTarget(
  h: Partial<Host>,
  password: string,
  saved: { id?: string; passwordSaved?: boolean; forgetPassword: boolean },
): { target: DbTarget; password: string | null } {
  const opt = (h.options ?? {}) as DbHostOptions;
  const useSaved = !password && !!saved.id && !!saved.passwordSaved && !saved.forgetPassword;
  return {
    target: {
      type: "direct",
      host: (h.host ?? "").trim(),
      port: h.port ?? 5432,
      user: h.user?.trim() || "postgres",
      database: opt.database ?? "",
      sslMode: opt.sslMode ?? "prefer",
      readOnly: !!opt.readOnly,
      sshHostId: h.jumpHostId ?? null,
      savedPasswordOf: useSaved ? saved.id : null,
    },
    password: password || null,
  };
}
