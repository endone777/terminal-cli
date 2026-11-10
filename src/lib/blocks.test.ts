import type { IMarker, Terminal } from "@xterm/xterm";
import { describe, expect, it } from "vitest";

import type { CommandRecord } from "@/suggest/tracker";

import { BlockList, formatDuration } from "./blocks";

const marker = (line: number): IMarker =>
  ({
    line,
    isDisposed: false,
    dispose() {},
    onDispose: () => ({ dispose() {} }),
  }) as unknown as IMarker;

const term = { buffer: { normal: { baseY: 0, cursorY: 0 } } } as unknown as Terminal;

/** Three finished blocks at lines 0, 10 and 20, each 10 lines tall. */
function list() {
  const blocks = new BlockList(term);
  for (const [i, cmd] of ["ls", "git status", "make"].entries()) {
    const rec: CommandRecord = {
      prompt: marker(i * 10),
      output: marker(i * 10 + 1),
      started: 0,
      startedAt: 0,
      command: cmd,
      hidden: false,
      cwd: "/tmp",
    };
    blocks.start(rec);
    blocks.finish(rec, i === 1 ? 1 : 0, marker(i * 10 + 10), 0);
  }
  return blocks;
}

const ids = (b: BlockList) => [...b.selected].sort();

describe("BlockList", () => {
  it("finds the block of a line", () => {
    const b = list();
    expect(b.at(0)?.command).toBe("ls");
    expect(b.at(15)?.command).toBe("git status");
    expect(b.at(29)?.command).toBe("make");
    expect(b.at(30)).toBeUndefined();
    expect(b.get(2)?.code).toBe(1);
  });

  it("steps through blocks from the bottom and clears past the end", () => {
    const b = list();
    expect(b.step(-1)?.command).toBe("make");
    expect(b.step(-1)?.command).toBe("git status");
    expect(b.step(-1)?.command).toBe("ls");
    expect(b.step(-1)?.command).toBe("ls");
    expect(b.step(1)?.command).toBe("git status");
    b.step(1);
    expect(b.step(1)).toBeNull();
    expect(b.selected.size).toBe(0);
  });

  it("extends and shrinks the selection from the anchor", () => {
    const b = list();
    b.step(-1); // make
    b.step(-1, true);
    expect(ids(b)).toEqual([2, 3]);
    b.step(-1, true);
    expect(ids(b)).toEqual([1, 2, 3]);
    b.step(1, true);
    expect(ids(b)).toEqual([2, 3]);
  });

  it("selects ranges with shift and toggles with ctrl", () => {
    const b = list();
    b.select(1);
    b.select(3, "extend");
    expect(ids(b)).toEqual([1, 2, 3]);
    b.select(2, "toggle");
    expect(ids(b)).toEqual([1, 3]);
    b.clearSelection();
    expect(b.targets().map((x) => x.command)).toEqual(["make"]);
  });

  it("jumps between bookmarks", () => {
    const b = list();
    b.toggleBookmark(1);
    b.toggleBookmark(3);
    expect(b.bookmark(1, 0)?.command).toBe("make");
    expect(b.bookmark(-1, 20)?.command).toBe("ls");
    expect(b.bookmark(-1, 0)).toBeUndefined();
  });

  it("forgets blocks whose lines left the scrollback", () => {
    const b = list();
    (b.get(1)!.prompt as { isDisposed: boolean }).isDisposed = true;
    expect(b.list().map((x) => x.command)).toEqual(["git status", "make"]);
  });
});

describe("formatDuration", () => {
  it("drops the blocks an erase blanked, keeping those above", () => {
    const b = list();
    b.select(3);
    b.erased(15);
    expect(b.list().map((x) => x.command)).toEqual(["ls"]);
    expect(b.selected.size).toBe(0);
    b.erased(10);
    expect(b.list()).toHaveLength(1);
  });

  it("keeps a running command that clears the screen, but not `clear` itself", () => {
    const b = list();
    const run = (command: string, line: number): CommandRecord => ({
      prompt: marker(line),
      output: marker(line + 1),
      started: 0,
      startedAt: 0,
      command,
      hidden: false,
      cwd: "/tmp",
    });
    b.start(run("npx vite", 30));
    b.erased(25);
    expect(b.list().map((x) => x.command)).toEqual(["ls", "git status", "npx vite"]);
    const clear = run("clear", 40);
    b.start(clear);
    b.erased(40);
    expect(b.list().map((x) => x.command)).toEqual(["ls", "git status", "npx vite"]);
    expect(b.finish(clear, 0, marker(41), 0)).toBeUndefined();
  });

  it("formats short and long durations", () => {
    expect(formatDuration(0.42)).toBe("0.4s");
    expect(formatDuration(12.4)).toBe("12s");
    expect(formatDuration(185)).toBe("3m 05s");
    expect(formatDuration(3720)).toBe("1h 02m");
  });
});
