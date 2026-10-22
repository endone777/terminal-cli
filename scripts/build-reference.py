#!/usr/bin/env python3
"""Builds the command reference (public/reference.json) from tldr-pages.

Usage: python3 scripts/build-reference.py <unpacked tldr.zip dir>
Source: https://github.com/tldr-pages/tldr (CC BY 4.0), pages common + linux,
English with Russian where translated.

Output: {"license": ..., "commands": [[name, platform, desc_en, desc_ru,
[[example_en, example_ru, command], ...]], ...]}. Placeholders become
{{word}} names Orbit asks for before inserting the command.
"""
import json
import os
import re
import sys

src = sys.argv[1]
out = os.path.join(os.path.dirname(__file__), "..", "public", "reference.json")


def parse(path):
    """(description, [(example text, command)]) of one tldr page."""
    desc, examples, text = [], [], None
    for line in open(path, encoding="utf-8"):
        line = line.rstrip("\n")
        if line.startswith("> ") and not examples and text is None:
            d = line[2:].strip()
            if not re.match(r"(More information|Дополнительная информация|Больше информации|Подробнее)", d):
                desc.append(d)
        elif line.startswith("- "):
            text = line[2:].strip().rstrip(":")
        elif line.startswith("`") and line.endswith("`") and text is not None:
            examples.append((clean_text(text), line[1:-1]))
            text = None
    return " ".join(desc), examples


def clean_text(s):
    # "[c]reate" mnemonics and markdown code ticks.
    s = re.sub(r"\[(\w{1,3})\]", r"\1", s)
    return s.replace("`", "")


def placeholder_name(raw, used):
    s = raw.strip()
    s = re.sub(r"^(path/to/|/path/to/)", "", s)
    s = s.replace("path/to/", "")
    s = re.sub(r"\.\.\.$", "", s).strip()
    s = s.split()[0] if s.split() else s
    name = re.sub(r"\W+", "_", s.lower()).strip("_") or "value"
    if name[0].isdigit():
        name = "n" + name
    return name[:24]


def convert(cmd):
    """tldr command → Orbit command: option alternatives resolved, placeholders named."""
    # {{[-C|--directory]}}: the long spelling reads best.
    cmd = re.sub(r"\{\{\[([^\]|]*)\|([^\]]*)\]\}\}", lambda m: m.group(2), cmd)
    names = {}

    def ph(m):
        raw = m.group(1)
        if raw not in names:
            base = placeholder_name(raw, names)
            n, i = base, 2
            while n in names.values():
                n = f"{base}{i}"
                i += 1
            names[raw] = n
        return "{{" + names[raw] + "}}"

    return re.sub(r"\{\{(.+?)\}\}", ph, cmd)


commands = []
for platform in ("common", "linux"):
    en_dir = os.path.join(src, "pages", platform)
    ru_dir = os.path.join(src, "pages.ru", platform)
    for f in sorted(os.listdir(en_dir)):
        if not f.endswith(".md"):
            continue
        desc, ex = parse(os.path.join(en_dir, f))
        ru_desc, ru_ex = "", []
        rp = os.path.join(ru_dir, f)
        if os.path.exists(rp):
            ru_desc, ru_ex = parse(rp)
        # Russian examples line up with English ones only when there are as many.
        ru = [t for t, _ in ru_ex] if len(ru_ex) == len(ex) else [""] * len(ex)
        rows = [[t, r, convert(c)] for (t, c), r in zip(ex, ru)]
        commands.append([f[:-3], "linux" if platform == "linux" else "", desc, ru_desc, rows])

data = {
    "license": "tldr-pages, © the tldr-pages team and contributors, CC BY 4.0 — https://github.com/tldr-pages/tldr",
    "commands": commands,
}
with open(out, "w", encoding="utf-8") as fh:
    json.dump(data, fh, ensure_ascii=False, separators=(",", ":"))
print(len(commands), "commands,", sum(len(c[4]) for c in commands), "examples ->", os.path.relpath(out))
