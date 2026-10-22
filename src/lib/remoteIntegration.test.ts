import type { Terminal } from "@xterm/xterm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/ipc", () => ({
  ipc: { sshIntegrationBootstrap: vi.fn(async () => " BOOT\r") },
}));

import type { ShellTracker } from "@/suggest/tracker";

import { indexOf, RemoteIntegration } from "./remoteIntegration";

const enc = (s: string) => new TextEncoder().encode(s);
const dec = (b: string | Uint8Array) => (typeof b === "string" ? b : new TextDecoder().decode(b));

function setup(prompt: { text: string } | null = { text: "" }) {
  const written: string[] = [];
  const sent: string[] = [];
  const term = {
    write: (d: string | Uint8Array) => written.push(dec(d)),
    buffer: { active: { type: "normal", cursorX: 10 } },
  } as unknown as Terminal;
  const tracker = { integrated: false, input: () => prompt && { ...prompt, atEnd: true } };
  const ri = new RemoteIntegration({
    term,
    tracker: tracker as unknown as ShellTracker,
    send: (d) => sent.push(d),
  });
  return { ri, written, sent, tracker };
}

describe("RemoteIntegration", () => {
  beforeEach(() => {
    vi.useFakeTimers({
      toFake: ["setTimeout", "setInterval", "clearTimeout", "clearInterval", "performance"],
    });
  });
  afterEach(() => vi.useRealTimers());

  it("types the bootstrap at a quiet prompt and hides its output until the marker", async () => {
    const { ri, written, sent } = setup();
    ri.start("s1");
    await vi.advanceTimersByTimeAsync(500);
    expect(sent).toEqual([" BOOT\r"]);

    expect(ri.filter(enc(" BOOT echo…\r\n"))).toBe(true);
    expect(ri.holdInput("ls")).toBe(true);
    expect(ri.filter(enc("\x1b]6973;rea"))).toBe(true);
    expect(ri.filter(enc("dy\x07\x1b]133;A\x07$ "))).toBe(true);
    expect(written).toEqual(["\r\x1b[2K", "\x1b]133;A\x07$ "]);
    // Input typed meanwhile reaches the shell afterwards; later output passes through.
    expect(sent).toEqual([" BOOT\r", "ls"]);
    expect(ri.filter(enc("x"))).toBe(false);
    expect(ri.holdInput("y")).toBe(false);
  });

  it("never types over the user", async () => {
    const { ri, sent } = setup();
    ri.start("s1");
    await vi.advanceTimersByTimeAsync(50);
    expect(ri.holdInput("l")).toBe(false);
    await vi.advanceTimersByTimeAsync(2000);
    expect(sent).toEqual([]);
  });

  it("waits while output keeps coming and skips integrated shells", async () => {
    const { ri, sent, tracker } = setup();
    ri.start("s1");
    for (let i = 0; i < 10; i++) {
      ri.filter(enc("motd line\r\n"));
      await vi.advanceTimersByTimeAsync(200);
    }
    expect(sent).toEqual([]);
    tracker.integrated = true;
    await vi.advanceTimersByTimeAsync(1000);
    expect(sent).toEqual([]);
  });

  it("shows the held output if the marker never comes", async () => {
    const { ri, written } = setup();
    ri.start("s1");
    await vi.advanceTimersByTimeAsync(500);
    ri.filter(enc("fish: Unknown command"));
    await vi.advanceTimersByTimeAsync(6000);
    expect(written.join("")).toBe("fish: Unknown command");
    expect(ri.filter(enc("z"))).toBe(false);
  });

  it("finds a byte sequence", () => {
    expect(indexOf(enc("abcabd"), enc("abd"))).toBe(3);
    expect(indexOf(enc("ab"), enc("abc"))).toBe(-1);
  });
});
