import type { IMarker, Terminal } from "@xterm/xterm";
import { describe, expect, it } from "vitest";

import { parseAliases, ShellTracker, type CommandRecord } from "./tracker";

/** A terminal with one row showing "$ <typed>" and the cursor at its end. */
function fakeTerm(typed: string, fullRow?: string) {
  const handlers = new Map<number, (data: string) => boolean>();
  const row = fullRow ?? "$ " + typed;
  const line = {
    isWrapped: false,
    translateToString: (_trim?: boolean, from = 0, to = row.length) => row.slice(from, to),
  };
  const buffer = {
    type: "normal",
    baseY: 0,
    cursorY: 0,
    cursorX: 2,
    getLine: (y: number) => (y === 0 ? line : undefined),
  };
  const term = {
    cols: 80,
    buffer: { active: buffer, normal: buffer },
    parser: {
      registerOscHandler: (id: number, fn: (d: string) => boolean) => handlers.set(id, fn),
    },
    registerMarker: () => ({ line: 0, isDisposed: false, dispose() {} }) as unknown as IMarker,
  } as unknown as Terminal;
  const osc = (data: string) => handlers.get(133)?.(data);
  return { term, buffer, osc };
}

describe("ShellTracker", () => {
  it("keeps the first command when bash repeats the start mark per line", () => {
    const { term, buffer, osc } = fakeTerm("echo one");
    const started: CommandRecord[] = [];
    const finished: [string, number][] = [];
    new ShellTracker(term, {
      onStart: (c) => started.push(c),
      onFinished: (c, code) => finished.push([c.command, code]),
    });
    osc("A");
    osc("B");
    buffer.cursorX = 10;
    osc("C");
    osc("C");
    osc("D;0");
    expect(started.map((c) => c.command)).toEqual(["echo one"]);
    expect(finished).toEqual([["echo one", 0]]);
  });

  it("reads name=value lists separated by ␟ (control characters do not survive OSC)", () => {
    expect([...parseAliases("ll=ls -alF\u241fg=git\u241fbad\u241f")]).toEqual([
      ["ll", "ls -alF"],
      ["g", "git"],
    ]);
  });

  it("has no input while readline's Ctrl+R search covers the prompt", () => {
    const { term, buffer, osc } = fakeTerm("", "(reverse-i-search)`hi': echo hi bob");
    const tracker = new ShellTracker(term, {});
    osc("A");
    osc("B");
    buffer.cursorX = 30;
    expect(tracker.input()).toBeNull();
  });
});
