// Secrets in terminal output (tokens, keys, passwords) for masking on screen.

export interface SecretMatch {
  start: number;
  end: number;
  kind: string;
}

/** Whole-match patterns: the full match is the secret. */
const TOKENS: [string, RegExp][] = [
  ["aws-key", /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g],
  ["github", /\bgh[pousr]_[A-Za-z0-9]{36,255}\b/g],
  ["github", /\bgithub_pat_[A-Za-z0-9_]{60,255}\b/g],
  ["gitlab", /\bglpat-[A-Za-z0-9_-]{20,}\b/g],
  ["slack", /\bxox[abposr]-[A-Za-z0-9-]{10,}\b/g],
  ["stripe", /\b[sr]k_(?:live|test)_[A-Za-z0-9]{16,}\b/g],
  ["google", /\bAIza[0-9A-Za-z_-]{35}\b/g],
  ["openai", /\bsk-(?:proj-|ant-)?[A-Za-z0-9_-]{32,}\b/g],
  ["npm", /\bnpm_[A-Za-z0-9]{36}\b/g],
  ["jwt", /\beyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g],
  ["private-key", /-----BEGIN [A-Z ]*PRIVATE KEY-----/g],
];

/** Value patterns: group 1 is the secret after a telling name. */
const VALUES: [string, RegExp][] = [
  // password=…, "api_key": "…", SECRET: …, token=…
  [
    "assignment",
    // No letter right before the name, so DB_PASSWORD counts but "bypass=" does not.
    /(?<![A-Za-z])(?:pass(?:word|wd)?|pwd|secret|token|api[_-]?key|access[_-]?key|auth|credentials?|private[_-]?key)[A-Za-z0-9_]*["']?\s*[:=]\s*["']?([^\s"',;]{6,})/gi,
  ],
  // Env vars named after a secret: PGPASSWORD=…, MYSQL_PWD=…, GITHUB_TOKEN=… (upper case only).
  [
    "env",
    /\b[A-Z][A-Z0-9_]*(?:PASSWORD|PASSWD|PWD|SECRET|TOKEN|APIKEY|API_KEY)=["']?([^\s"';]{3,})/g,
  ],
  ["bearer", /\b(?:Bearer|Basic)\s+([A-Za-z0-9._~+/=-]{16,})/g],
  // scheme://user:password@host
  ["url-password", /\b[a-z][a-z0-9+.-]*:\/\/[^\s:/@]+:([^\s@/]{3,})@/gi],
];

/** Values that only look like secrets (placeholders, shell syntax). */
const NOT_SECRET =
  /^(?:\$\{?[A-Za-z_]+\}?|<[^>]+>|\*+|x+|\.{3}|null|none|true|false|undefined|changeme|password|secret|example|bearer|basic)$/i;

/** The line with every secret replaced by "••••". */
export function maskSecrets(line: string): string {
  const found = findSecrets(line);
  if (!found.length) return line;
  let out = "";
  let at = 0;
  for (const m of found) {
    out += line.slice(at, m.start) + "••••";
    at = m.end;
  }
  return out + line.slice(at);
}

/**
 * `tail` as shown after `head` (ghost text after the typed input): the
 * patterns need the name before the value ("PASSWORD=", "Bearer "), which
 * sits in `head`, so the tail alone never matched.
 */
export function maskTail(head: string, tail: string): string {
  const full = head + tail;
  let out = "";
  let at = head.length;
  for (const m of findSecrets(full)) {
    if (m.end <= head.length) continue;
    const start = Math.max(m.start, head.length);
    out += full.slice(at, start) + "••••";
    at = m.end;
  }
  return out + full.slice(at);
}

export const hasSecret = (line: string) => findSecrets(line).length > 0;

export function findSecrets(line: string): SecretMatch[] {
  const out: SecretMatch[] = [];
  const add = (start: number, end: number, kind: string) => {
    if (out.some((m) => start < m.end && end > m.start)) return;
    out.push({ start, end, kind });
  };
  for (const [kind, re] of TOKENS) {
    re.lastIndex = 0;
    for (const m of line.matchAll(re)) add(m.index!, m.index! + m[0].length, kind);
  }
  for (const [kind, re] of VALUES) {
    re.lastIndex = 0;
    for (const m of line.matchAll(re)) {
      const value = m[1];
      if (!value || NOT_SECRET.test(value)) continue;
      const start = m.index! + m[0].lastIndexOf(value);
      add(start, start + value.length, kind);
    }
  }
  return out.sort((a, b) => a.start - b.start);
}
