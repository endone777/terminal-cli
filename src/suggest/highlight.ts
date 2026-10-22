// Syntax of a shell command line for highlighting: command names, subcommands,
// options, strings, variables, operators, redirections and comments.
// A light lexer for bash/zsh-like syntax, forgiving of unfinished input.
import { findSpec } from "./specs";

export type TokenKind =
  | "command"
  | "subcommand"
  | "option"
  | "string"
  | "variable"
  | "operator"
  | "redirect"
  | "comment"
  | "assignment";

export interface Token {
  start: number;
  end: number;
  kind: TokenKind;
}

/** Commands that run the next word as a command (`sudo ls`, `time make`). */
const PREFIX = new Set([
  "sudo",
  "doas",
  "env",
  "time",
  "nohup",
  "exec",
  "command",
  "builtin",
  "nice",
  "xargs",
  "watch",
  "strace",
  "timeout",
  "unbuffer",
]);
/** Options of prefix commands that take a value (`sudo -u root ls`). */
const PREFIX_VALUE_OPTS = new Set(["-u", "-g", "-n", "-C", "-p", "-h", "-U", "-D"]);
/** Keywords after which a command follows. */
const KEYWORDS = new Set(["if", "then", "else", "elif", "do", "while", "until", "!", "{"]);
/** Keywords that close a construct; an operator or the end follows. */
const END_KEYWORDS = new Set(["fi", "done", "esac", "}"]);

const OPERATORS = ["||", "&&", "|&", ";;", "|", ";", "&", "(", ")"];
const REDIRECT = /^(\d*)(>>|&>>|&>|>&|>\||<<<|<<-?|<>|<&|>|<)/;
const ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*(\[[^\]]*\])?\+?=/;
const BREAK = /[\s|&;()<>]/;

export function tokenize(line: string): Token[] {
  const out: Token[] = [];
  let i = 0;
  /** The next word is a command name. */
  let commandPos = true;
  /** The current command and how many of its plain words were seen. */
  let command: string | null = null;
  let words = 0;
  /** The next word is the value of a prefix command's option (`-u root`). */
  let skipValue = false;
  /** The next word is a redirection target. */
  let target = false;

  while (i < line.length) {
    const c = line[i];
    if (c === "\n") {
      // Each line of a multi-line command starts a new command.
      i++;
      commandPos = true;
      command = null;
      words = 0;
      target = skipValue = false;
      continue;
    }
    if (/\s/.test(c)) {
      i++;
      continue;
    }
    if (c === "#" && (i === 0 || /\s/.test(line[i - 1]))) {
      out.push({ start: i, end: line.length, kind: "comment" });
      break;
    }
    const redirect = REDIRECT.exec(line.slice(i));
    if (redirect && (redirect[1] !== "" || !/[A-Za-z0-9]/.test(line[i]))) {
      out.push({ start: i, end: i + redirect[0].length, kind: "redirect" });
      i += redirect[0].length;
      target = true;
      continue;
    }
    const op = OPERATORS.find((o) => line.startsWith(o, i));
    if (op) {
      out.push({ start: i, end: i + op.length, kind: "operator" });
      i += op.length;
      commandPos = op !== ")";
      command = null;
      words = 0;
      continue;
    }

    // A word, with its quoted parts and variables as separate tokens.
    const start = i;
    const inner: Token[] = [];
    while (i < line.length && !BREAK.test(line[i])) {
      const ch = line[i];
      if (ch === "\\") {
        i += 2;
      } else if (ch === "'") {
        const end = line.indexOf("'", i + 1);
        const stop = end < 0 ? line.length : end + 1;
        inner.push({ start: i, end: stop, kind: "string" });
        i = stop;
      } else if (ch === '"') {
        const from = i;
        i++;
        while (i < line.length && line[i] !== '"') {
          if (line[i] === "\\") i++;
          i++;
        }
        i = Math.min(line.length, i + 1);
        inner.push({ start: from, end: i, kind: "string" });
        inner.push(...variables(line, from, i));
      } else if (ch === "$") {
        const v = variableAt(line, i);
        inner.push({ start: i, end: v, kind: "variable" });
        i = Math.max(v, i + 1);
      } else {
        i++;
      }
    }
    i = Math.min(i, line.length);
    const word = line.slice(start, i);

    if (target) {
      target = false;
      out.push(...inner);
      continue;
    }
    // Options of a prefix command (`sudo -u root …`) come before its command.
    if (commandPos && command && PREFIX.has(command) && word.startsWith("-")) {
      out.push({ start, end: i, kind: "option" });
      if (PREFIX_VALUE_OPTS.has(word)) {
        skipValue = true;
        commandPos = false;
      }
      continue;
    }
    if (commandPos) {
      if (ASSIGNMENT.test(word)) {
        const eq = word.indexOf("=");
        out.push({ start, end: start + eq + 1, kind: "assignment" });
        out.push(...inner.filter((t) => t.start > start + eq));
        continue;
      }
      if (KEYWORDS.has(word)) {
        out.push({ start, end: i, kind: "operator" });
        continue;
      }
      if (END_KEYWORDS.has(word)) {
        out.push({ start, end: i, kind: "operator" });
        commandPos = false;
        command = null;
        continue;
      }
      out.push({ start, end: i, kind: "command" });
      command = word;
      words = 0;
      commandPos = PREFIX.has(word);
      continue;
    }
    if (word.startsWith("-") && word.length > 1) {
      out.push({ start, end: i, kind: "option" });
      continue;
    }
    if (skipValue) {
      skipValue = false;
      commandPos = true;
      out.push(...inner);
      continue;
    }
    words++;
    if (words === 1 && command && isSubcommand(command, word)) {
      out.push({ start, end: i, kind: "subcommand" });
      continue;
    }
    out.push(...inner);
  }
  return out;
}

function isSubcommand(command: string, word: string): boolean {
  return !!findSpec(command)?.subcommands?.some((s) => s.name === word);
}

/** End of a `$name`, `${…}`, `$(…)` or `$1`/`$?` reference starting at `i`. */
function variableAt(line: string, i: number): number {
  const next = line[i + 1];
  if (next === "{" || next === "(") {
    const close = next === "{" ? "}" : ")";
    let depth = 0;
    for (let j = i + 1; j < line.length; j++) {
      if (line[j] === next) depth++;
      else if (line[j] === close && --depth === 0) return j + 1;
    }
    return line.length;
  }
  if (next && /[?$!#*@0-9-]/.test(next)) return i + 2;
  let j = i + 1;
  while (j < line.length && /[A-Za-z0-9_]/.test(line[j])) j++;
  return j;
}

function variables(line: string, from: number, to: number): Token[] {
  const out: Token[] = [];
  for (let i = from; i < to; i++) {
    if (line[i] === "\\") i++;
    else if (line[i] === "$") {
      const end = Math.min(to, variableAt(line, i));
      if (end > i + 1) out.push({ start: i, end, kind: "variable" });
      i = end - 1;
    }
  }
  return out;
}
