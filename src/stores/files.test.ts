import { describe, expect, it } from "vitest";

import type { RemoteEntry } from "@/lib/ipc";

import { sortEntries } from "./files";

const e = (name: string, kind: RemoteEntry["kind"], size = 0, mtime = 0): RemoteEntry => ({
  name,
  path: `/x/${name}`,
  kind,
  linkDir: false,
  size,
  mtime,
  mode: 0o644,
});

const names = (l: RemoteEntry[]) => l.map((x) => x.name);

describe("sortEntries", () => {
  const list = [
    e("b.log", "file", 10, 3),
    e("logs", "dir", 4096, 1),
    e("a10.txt", "file", 500, 2),
    e("a9.txt", "file", 500, 5),
    e("etc", "dir", 4096, 9),
  ];

  it("keeps folders first and compares numbers in names", () => {
    expect(names(sortEntries(list, { key: "name", desc: false }))).toEqual([
      "etc",
      "logs",
      "a9.txt",
      "a10.txt",
      "b.log",
    ]);
    expect(names(sortEntries(list, { key: "name", desc: true }))).toEqual([
      "logs",
      "etc",
      "b.log",
      "a10.txt",
      "a9.txt",
    ]);
  });

  it("sorts by size and date, ties by name", () => {
    expect(names(sortEntries(list, { key: "size", desc: true }))).toEqual([
      "logs",
      "etc",
      "a10.txt",
      "a9.txt",
      "b.log",
    ]);
    expect(names(sortEntries(list, { key: "mtime", desc: true }))).toEqual([
      "etc",
      "logs",
      "a9.txt",
      "b.log",
      "a10.txt",
    ]);
  });
});
