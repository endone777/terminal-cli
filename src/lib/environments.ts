// Environment sets (dev / stage / prod): named KEY=VALUE lists applied to a tab.

export interface EnvSet {
  id: string;
  name: string;
  /** A theme-independent color for the tab badge. */
  color: string;
  /** One KEY=VALUE per line; `#` comments and blank lines are ignored. */
  vars: string;
}

const NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;

/** The variables of a set, in order; lines that are not KEY=VALUE are skipped. */
export function parseVars(text: string): [string, string][] {
  const out: [string, string][] = [];
  for (const raw of text.split("\n")) {
    const line = raw.trim().replace(/^export\s+/, "");
    if (!line || line.startsWith("#")) continue;
    const eq = line.indexOf("=");
    if (eq <= 0) continue;
    const key = line.slice(0, eq).trim();
    if (!NAME.test(key)) continue;
    let value = line.slice(eq + 1).trim();
    // Quotes around the whole value belong to the file, not to the value.
    if (value.length >= 2 && /^(["']).*\1$/.test(value)) value = value.slice(1, -1);
    out.push([key, value]);
  }
  return out;
}

/** A line that sets the variables in a running POSIX shell (leading space: kept out of history). */
export function exportLine(vars: [string, string][]): string {
  const quote = (v: string) => `'${v.replace(/'/g, `'\\''`)}'`;
  return " export " + vars.map(([k, v]) => `${k}=${quote(v)}`).join(" ");
}

export const ENV_COLORS = ["#22c55e", "#eab308", "#ef4444", "#3b82f6", "#a855f7", "#14b8a6"];
