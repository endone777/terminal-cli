// A small Markdown parser for notebooks: headings, paragraphs, lists, quotes,
// rules and fenced code; inline code, bold, italic and links. It produces
// plain data, rendered as React elements (never as HTML strings).

export type Inline =
  | { t: "text"; v: string }
  | { t: "code"; v: string }
  | { t: "bold"; v: Inline[] }
  | { t: "em"; v: Inline[] }
  | { t: "link"; v: Inline[]; href: string };

export type Block =
  | { t: "heading"; level: number; v: Inline[] }
  | { t: "para"; v: Inline[] }
  | { t: "list"; ordered: boolean; items: Inline[][] }
  | { t: "quote"; v: Inline[] }
  | { t: "rule" }
  /** `line` is the 0-based line of the opening fence. */
  | { t: "code"; lang: string; v: string; line: number };

const FENCE = /^\s*(```+|~~~+)\s*([\w+-]*)/;

export function parseMarkdown(src: string): Block[] {
  const lines = src.replace(/\r\n?/g, "\n").split("\n");
  const out: Block[] = [];
  let para: string[] = [];
  const flush = () => {
    if (para.length) out.push({ t: "para", v: parseInline(para.join(" ")) });
    para = [];
  };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const fence = FENCE.exec(line);
    if (fence) {
      flush();
      const start = i;
      const body: string[] = [];
      for (i++; i < lines.length && !lines[i].trim().startsWith(fence[1]); i++) body.push(lines[i]);
      out.push({ t: "code", lang: fence[2].toLowerCase(), v: body.join("\n"), line: start });
      continue;
    }
    if (!line.trim()) {
      flush();
      continue;
    }
    const h = /^(#{1,6})\s+(.*)$/.exec(line);
    if (h) {
      flush();
      out.push({ t: "heading", level: h[1].length, v: parseInline(h[2].replace(/\s+#+\s*$/, "")) });
      continue;
    }
    if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(line)) {
      flush();
      out.push({ t: "rule" });
      continue;
    }
    if (/^\s*>/.test(line)) {
      flush();
      const body: string[] = [];
      for (; i < lines.length && /^\s*>/.test(lines[i]); i++)
        body.push(lines[i].replace(/^\s*>\s?/, ""));
      i--;
      out.push({ t: "quote", v: parseInline(body.join(" ")) });
      continue;
    }
    const item = /^\s*([-*+]|\d+[.)])\s+(.*)$/.exec(line);
    if (item) {
      flush();
      const ordered = /\d/.test(item[1]);
      const items: Inline[][] = [];
      for (; i < lines.length; i++) {
        const m = /^\s*([-*+]|\d+[.)])\s+(.*)$/.exec(lines[i]);
        if (m && /\d/.test(m[1]) === ordered) items.push(parseInline(m[2]));
        else if (lines[i].trim() && /^\s{2,}/.test(lines[i]) && items.length)
          items[items.length - 1].push({ t: "text", v: " " }, ...parseInline(lines[i].trim()));
        else break;
      }
      i--;
      out.push({ t: "list", ordered, items });
      continue;
    }
    para.push(line.trim());
  }
  flush();
  return out;
}

export function parseInline(s: string): Inline[] {
  const out: Inline[] = [];
  let text = "";
  const push = (node: Inline) => {
    if (text) out.push({ t: "text", v: text });
    text = "";
    out.push(node);
  };
  for (let i = 0; i < s.length;) {
    const c = s[i];
    if (c === "\\" && i + 1 < s.length) {
      text += s[i + 1];
      i += 2;
      continue;
    }
    if (c === "`") {
      const ticks = /^`+/.exec(s.slice(i))![0];
      const end = s.indexOf(ticks, i + ticks.length);
      if (end > 0) {
        push({ t: "code", v: s.slice(i + ticks.length, end).trim() });
        i = end + ticks.length;
        continue;
      }
    }
    if ((c === "*" || c === "_") && s[i + 1] === c) {
      const end = s.indexOf(c + c, i + 2);
      if (end > i + 2) {
        push({ t: "bold", v: parseInline(s.slice(i + 2, end)) });
        i = end + 2;
        continue;
      }
    }
    if (c === "*" || (c === "_" && !/\w/.test(s[i - 1] ?? ""))) {
      const end = s.indexOf(c, i + 1);
      if (end > i + 1 && s[i + 1] !== " ") {
        push({ t: "em", v: parseInline(s.slice(i + 1, end)) });
        i = end + 1;
        continue;
      }
    }
    if (c === "[") {
      const m = /^\[([^\]]+)\]\(([^)\s]+)\)/.exec(s.slice(i));
      if (m) {
        push({ t: "link", v: parseInline(m[1]), href: m[2] });
        i += m[0].length;
        continue;
      }
    }
    text += c;
    i++;
  }
  if (text) out.push({ t: "text", v: text });
  return out;
}

/** Code blocks a shell can run: shell languages or no language at all. */
export function isShellBlock(lang: string): boolean {
  return [
    "",
    "sh",
    "bash",
    "zsh",
    "shell",
    "console",
    "fish",
    "powershell",
    "ps1",
    "pwsh",
  ].includes(lang);
}

/** The command text of a block: `$ ` prompts of console transcripts dropped, output lines too. */
export function commandOf(block: { lang: string; v: string }): string {
  if (block.lang !== "console") return block.v.trim();
  return block.v
    .split("\n")
    .filter((l) => /^\s*[$#] /.test(l))
    .map((l) => l.replace(/^\s*[$#] /, ""))
    .join("\n");
}
