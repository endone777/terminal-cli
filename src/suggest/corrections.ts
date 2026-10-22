// Corrections offered after a failed command: a misspelled command name, a
// misspelled subcommand, or a command that needs sudo.
import { findSpec } from "./specs";

export type CorrectionReason = "typo" | "subcommand" | "sudo";

export interface Correction {
  command: string;
  reason: CorrectionReason;
}

export interface CorrectionInput {
  command: string;
  code: number;
  /** The end of the command's output. */
  output: string;
  /** Command names that exist (programs, aliases, functions, builtins). */
  names: Iterable<string>;
}

const NOT_FOUND = /command not found|not found$|no such file or directory$|is not recognized as/im;
const NEEDS_ROOT =
  /permission denied|operation not permitted|are you root|must be (run as )?root|requires? (root|superuser)|need to be root|superuser privileges/i;
const BAD_SUBCOMMAND =
  /is not a \S+ command|unknown (sub)?command|invalid (sub)?command|unrecognized command|no such (sub)?command|not a valid command/i;
/** Words that run the next word as the command. */
const PREFIX = new Set(["sudo", "doas", "env", "time", "nohup", "command", "exec"]);

export function correct(input: CorrectionInput): Correction | null {
  const { command, code, output } = input;
  const words = command.trim().split(/\s+/);
  if (!words[0] || code === 0) return null;
  let at = 0;
  while (at < words.length - 1 && PREFIX.has(words[at])) at++;
  const name = words[at];

  if (code === 127 || NOT_FOUND.test(output)) {
    // A known command that failed to find its file ("bash missing.sh") is no typo.
    const known = new Set(input.names);
    if (name.includes("/") || known.has(name)) return null;
    const best = closest(name, known);
    if (!best) return null;
    return { command: replaceWord(command, at, best), reason: "typo" };
  }

  const spec = findSpec(name);
  const subIndex = words.findIndex((w, i) => i > at && !w.startsWith("-"));
  if (spec?.subcommands && subIndex > 0 && BAD_SUBCOMMAND.test(output)) {
    const sub = words[subIndex];
    if (!spec.subcommands.some((s) => s.name === sub)) {
      const best = closest(
        sub,
        spec.subcommands.map((s) => s.name),
      );
      if (best) return { command: replaceWord(command, subIndex, best), reason: "subcommand" };
    }
  }

  if (NEEDS_ROOT.test(output) && !PREFIX.has(words[0]) && words[0] !== "su") {
    return { command: `sudo ${command.trim()}`, reason: "sudo" };
  }
  return null;
}

/** Replaces the n-th whitespace-separated word, keeping the rest of the line as typed. */
function replaceWord(line: string, n: number, word: string): string {
  let i = 0;
  return line.replace(/\S+/g, (w) => (i++ === n ? word : w));
}

/** The closest name: at most 2 edits, and fewer than half of the word. */
export function closest(word: string, names: Iterable<string>): string | null {
  const limit = Math.min(2, Math.floor((word.length - 1) / 2));
  if (limit < 1) return null;
  let best: string | null = null;
  let bestScore = Infinity;
  for (const name of names) {
    if (name === word || Math.abs(name.length - word.length) > limit || name.startsWith("_"))
      continue;
    const d = distance(word, name, limit);
    if (d > limit) continue;
    // Same first letter and same length win ties; then the shorter name.
    const score = d * 10 + (name[0] === word[0] ? 0 : 3) + Math.abs(name.length - word.length);
    if (score < bestScore || (score === bestScore && best !== null && name < best)) {
      best = name;
      bestScore = score;
    }
  }
  return best;
}

/** Damerau–Levenshtein distance (adjacent swaps count as one edit), cut off above `limit`. */
export function distance(a: string, b: string, limit = Infinity): number {
  const m = a.length;
  const n = b.length;
  let prev2: number[] = [];
  let prev = Array.from({ length: n + 1 }, (_, j) => j);
  for (let i = 1; i <= m; i++) {
    const cur = [i];
    let rowMin = i;
    for (let j = 1; j <= n; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      let v = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
        v = Math.min(v, prev2[j - 2] + 1);
      }
      cur.push(v);
      rowMin = Math.min(rowMin, v);
    }
    if (rowMin > limit) return limit + 1;
    prev2 = prev;
    prev = cur;
  }
  return prev[n];
}
