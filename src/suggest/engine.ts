// Suggestion engine: pure functions from the typed line + data sources to ranked
// suggestions. Every suggestion carries the full resulting line, so accepting it
// is just "edit the current line into that one".
import { placeholders, RECIPES } from "./recipes";
import { findSpec, SPECS } from "./specs";
import type { ArgKind, L10n, SpecCommand } from "./types";

export type SuggestionKind =
  "history" | "command" | "alias" | "subcommand" | "option" | "dir" | "file" | "snippet" | "recipe";

export interface Suggestion {
  kind: SuggestionKind;
  label: string;
  /** The whole input line after accepting. */
  line: string;
  description?: string;
  score: number;
  /** Snippets and recipes with {{placeholders}} need values before use. */
  needsInput?: boolean;
  snippetId?: string;
}

export interface SnippetLike {
  id: string;
  name: string;
  command: string;
  description: string;
  tags: string[];
}

export interface PathEntry {
  name: string;
  dir: boolean;
}

export interface Sources {
  locale: "en" | "ru";
  history: { command: string; score: number }[];
  snippets: SnippetLike[];
  /** Directory listing for the current token, if it was fetched. */
  paths: PathEntry[] | null;
  /** Use the built-in command specs (default true). */
  specs?: boolean;
  /** The shell's aliases: name → expansion. */
  aliases?: Map<string, string>;
}

export interface Token {
  text: string;
  start: number;
  end: number;
}

/** Splits the last command segment (after |, ;, &&, ||) into words, honoring quotes. */
export function tokenize(line: string): { tokens: Token[]; segmentStart: number } {
  let tokens: Token[] = [];
  let segmentStart = 0;
  let cur = "";
  let start = -1;
  let quote: string | null = null;
  const push = (end: number) => {
    if (start >= 0) tokens.push({ text: cur, start, end });
    cur = "";
    start = -1;
  };
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (quote) {
      if (ch === quote) quote = null;
      else cur += ch;
      continue;
    }
    if (ch === "\\" && i + 1 < line.length) {
      if (start < 0) start = i;
      cur += line[++i];
      continue;
    }
    if (ch === "'" || ch === '"') {
      if (start < 0) start = i;
      quote = ch;
      continue;
    }
    if (ch === "|" || ch === ";" || ch === "&") {
      push(i);
      tokens = [];
      segmentStart = i + 1;
      continue;
    }
    if (/\s/.test(ch)) {
      push(i);
      continue;
    }
    if (start < 0) start = i;
    cur += ch;
  }
  push(line.length);
  return { tokens, segmentStart };
}

export interface Analysis {
  /** The word being typed (empty when the line ends with a space). */
  current: Token;
  /** Words before it in this segment, without `sudo`/env assignments. */
  words: string[];
  spec: SpecCommand | undefined;
  /** The deepest matched subcommand (or the command itself). */
  node: SpecCommand | undefined;
  /** The previous word is an option that takes a value. */
  expectsValue: boolean;
  /** The command word is an alias; this is what it expands to. */
  alias: string | null;
}

const WRAPPERS = new Set(["sudo", "doas", "time", "nohup", "env", "watch", "exec"]);

export function analyze(line: string, aliases?: Map<string, string>): Analysis {
  const { tokens, segmentStart } = tokenize(line);
  const endsWithSpace = line.length > segmentStart && /\s$/.test(line) && !/\\\s$/.test(line);
  const current: Token =
    endsWithSpace || tokens.length === 0
      ? { text: "", start: line.length, end: line.length }
      : tokens[tokens.length - 1];
  const before = (endsWithSpace || tokens.length === 0 ? tokens : tokens.slice(0, -1)).map(
    (t) => t.text,
  );
  // Skip wrappers and VAR=value prefixes to find the real command.
  let i = 0;
  while (i < before.length && (WRAPPERS.has(before[i]) || /^\w+=/.test(before[i]))) i++;
  const words = before.slice(i);
  // An alias stands for its expansion (`g` → `git`, `gco` → `git checkout`).
  const alias = (words.length && aliases?.get(words[0])) || null;
  let specWords = words;
  if (alias && !/[|;&<>`$(]/.test(alias)) {
    const exp = tokenize(alias).tokens.map((t) => t.text);
    let j = 0;
    while (j < exp.length && (WRAPPERS.has(exp[j]) || /^\w+=/.test(exp[j]))) j++;
    if (exp.length > j) specWords = [...exp.slice(j), ...words.slice(1)];
  }
  const spec = specWords.length ? findSpec(specWords[0]) : undefined;
  let node = spec;
  for (const w of specWords.slice(1)) {
    if (w.startsWith("-")) continue;
    const sub = node?.subcommands?.find((s) => s.name === w);
    if (!sub) break;
    node = sub;
  }
  const last = specWords[specWords.length - 1];
  const expectsValue =
    !!last &&
    last.startsWith("-") &&
    !!node?.options?.some((o) => o.takesValue && o.name.includes(last));
  return { current, words, spec, node, expectsValue, alias };
}

const text = (d: L10n | undefined, locale: "en" | "ru") => (d ? d[locale] : undefined);

/** Escapes characters the shell would split on. */
export function shellEscape(name: string): string {
  return name.replace(/([\s'"\\$`!&;|<>()*?[\]{}#~])/g, "\\$1");
}

/**
 * How well a text (descriptions in both languages, tags, command) matches the
 * query words. At least half of the words must match; more matches rank higher.
 */
function matchScore(query: string[], hay: string): number {
  const h = hay.toLowerCase();
  let score = 0;
  let matched = 0;
  for (const q of query) {
    if (h.includes(q)) {
      score += q.length > 3 ? 2 : 1;
      matched++;
    } else if (q.length > 4 && h.includes(q.slice(0, Math.max(4, q.length - 2)))) {
      // Russian words change endings: match on a 4+ letter stem too.
      score += 1;
      matched++;
    }
  }
  return matched > 0 && matched >= Math.ceil(query.length / 2) ? score + matched * 2 : 0;
}

/** Results for `# describe the task`: recipes, snippets and commands by description. */
export function searchByDescription(
  query: string,
  src: Pick<Sources, "locale" | "snippets">,
): Suggestion[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return [];
  const out: Suggestion[] = [];
  for (const s of src.snippets) {
    const sc = matchScore(words, `${s.name} ${s.description} ${s.tags.join(" ")} ${s.command}`);
    if (sc)
      out.push({
        kind: "snippet",
        label: s.command,
        line: s.command,
        description: s.description || s.name,
        score: 20 + sc,
        needsInput: placeholders(s.command).length > 0,
        snippetId: s.id,
      });
  }
  for (const r of RECIPES) {
    const sc = matchScore(
      words,
      `${r.description.en} ${r.description.ru} ${r.tags.join(" ")} ${r.command}`,
    );
    if (sc)
      out.push({
        kind: "recipe",
        label: r.command,
        line: r.command,
        description: text(r.description, src.locale),
        score: 10 + sc,
        needsInput: placeholders(r.command).length > 0,
      });
  }
  for (const c of SPECS) {
    const sc = matchScore(words, `${c.name} ${c.description.en} ${c.description.ru}`);
    if (sc)
      out.push({
        kind: "command",
        label: c.name,
        line: `${c.name} `,
        description: text(c.description, src.locale),
        score: 5 + sc,
      });
    for (const sub of c.subcommands ?? []) {
      const ss = matchScore(
        words,
        `${c.name} ${sub.name} ${sub.description.en} ${sub.description.ru}`,
      );
      if (ss)
        out.push({
          kind: "subcommand",
          label: `${c.name} ${sub.name}`,
          line: `${c.name} ${sub.name} `,
          description: text(sub.description, src.locale),
          score: 4 + ss,
        });
    }
  }
  return out.sort((a, b) => b.score - a.score).slice(0, 30);
}

/** What kind of path (if any) the current word may complete to. */
export function pathKind(a: Analysis): ArgKind {
  if (a.current.text.startsWith("-")) return "none";
  if (a.words.length === 0) return /^[./~]/.test(a.current.text) ? "path" : "none";
  if (a.expectsValue) return "path";
  const node = a.node;
  // A command still waiting for a subcommand takes no paths.
  if (node?.subcommands?.length && node === a.spec && a.words.length === 1) return "none";
  return node?.args ?? "path";
}

export function suggest(
  line: string,
  src: Sources,
  limit = 8,
): { items: Suggestion[]; ghost: string | null } {
  if (line.trimStart().startsWith("#")) {
    return {
      items: searchByDescription(line.trimStart().slice(1), src).slice(0, limit),
      ghost: null,
    };
  }
  const a = analyze(line, src.aliases);
  const head = line.slice(0, a.current.start);
  const cur = a.current.text;
  const items: Suggestion[] = [];

  // History: whole lines that extend what is typed.
  const top = src.history[0]?.score || 1;
  for (const h of src.history) {
    if (h.command.startsWith(line) && h.command !== line) {
      items.push({
        kind: "history",
        label: h.command,
        line: h.command,
        score: 6 + (4 * h.score) / top,
      });
    }
  }

  // Aliases: complete their names, and expand one that is fully typed.
  if (src.aliases?.size && a.words.length === 0 && cur && !/^[./~]/.test(cur)) {
    for (const [name, expansion] of src.aliases) {
      if (!name.startsWith(cur)) continue;
      items.push(
        name === cur
          ? {
              kind: "alias",
              label: `${name} → ${expansion}`,
              line: `${head}${expansion} `,
              score: 5.8,
            }
          : {
              kind: "alias",
              label: name,
              line: `${head}${name} `,
              description: expansion,
              score: 5.2,
            },
      );
    }
  }

  const useSpecs = src.specs !== false;
  if (!useSpecs) {
    // History, paths and snippets only.
  } else if (a.words.length === 0 && cur && !/^[./~]/.test(cur)) {
    for (const c of SPECS) {
      if (c.name.startsWith(cur) && c.name !== cur) {
        items.push({
          kind: "command",
          label: c.name,
          line: `${head}${c.name} `,
          description: text(c.description, src.locale),
          score: 5,
        });
      }
    }
  } else if (a.node && !a.expectsValue) {
    if (cur.startsWith("-")) {
      const used = new Set(a.words);
      for (const o of a.node.options ?? []) {
        const name = o.name.find((n) => n.startsWith(cur));
        if (!name || name === cur || o.name.some((n) => used.has(n))) continue;
        items.push({
          kind: "option",
          label: o.name.join(", "),
          line: `${head}${name} `,
          description: text(o.description, src.locale),
          score: 5.5,
        });
      }
    } else {
      for (const s of a.node.subcommands ?? []) {
        if (s.name.startsWith(cur) && s.name !== cur) {
          items.push({
            kind: "subcommand",
            label: s.name,
            line: `${head}${s.name} `,
            description: text(s.description, src.locale),
            score: 5.5,
          });
        }
      }
    }
  }

  const kind = pathKind(a);
  if (src.paths && kind !== "none") {
    const dirPart = cur.slice(0, cur.lastIndexOf("/") + 1);
    const base = cur.slice(dirPart.length);
    for (const p of src.paths) {
      if (kind === "dir" && !p.dir) continue;
      if (!p.name.startsWith(base) || (p.name === base && !p.dir)) continue;
      const completed = shellEscape(dirPart + p.name) + (p.dir ? "/" : " ");
      items.push({
        kind: p.dir ? "dir" : "file",
        label: p.name + (p.dir ? "/" : ""),
        line: head + completed,
        score: 4.5,
      });
    }
  }

  if (line.trim().length >= 2) {
    for (const s of src.snippets) {
      if (s.command.startsWith(line) && s.command !== line) {
        items.push({
          kind: "snippet",
          label: s.command,
          line: s.command,
          description: s.description || s.name,
          score: 7,
          needsInput: placeholders(s.command).length > 0,
          snippetId: s.id,
        });
      }
    }
  }

  // Keep the best entry per resulting line.
  const best = new Map<string, Suggestion>();
  for (const it of items) {
    const prev = best.get(it.line);
    if (!prev || prev.score < it.score) best.set(it.line, it);
  }
  const ranked = [...best.values()].sort((x, y) => y.score - x.score).slice(0, limit);

  // Ghost text: the best plain extension of the line (history first).
  const ghostItem =
    ranked.find((s) => s.kind === "history" && s.line.startsWith(line)) ??
    (ranked.length === 1 && !ranked[0].needsInput && ranked[0].line.startsWith(line)
      ? ranked[0]
      : undefined);
  const ghost = line.length > 0 && ghostItem ? ghostItem.line.slice(line.length) : null;
  return { items: ranked, ghost: ghost || null };
}

/** Keystrokes turning the current input into `target`: backspaces, then the new text. */
export function keystrokesFor(current: string, target: string): string {
  const a = [...current];
  const b = [...target];
  let k = 0;
  while (k < a.length && k < b.length && a[k] === b[k]) k++;
  return "\x7f".repeat(a.length - k) + b.slice(k).join("");
}
