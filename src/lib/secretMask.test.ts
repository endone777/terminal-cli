import { describe, expect, it, vi } from "vitest";

vi.mock("@/i18n", () => ({ t: (k: string) => k }));

import { SecretMasker } from "./secretMask";

/** Just enough of xterm's buffer, with markers that move as old lines are trimmed. */
function fakeTerm(scrollback: number) {
  const lines: string[] = [""];
  const markers: { line: number; isDisposed: boolean; dispose(): void }[] = [];
  const decorations: number[] = [];
  const cursor = () => lines.length - 1;
  const term = {
    cols: 80,
    buffer: {
      get active() {
        return term.buffer.normal;
      },
      normal: {
        type: "normal",
        get baseY() {
          return cursor();
        },
        cursorY: 0,
        getLine: (y: number) =>
          y < lines.length ? { isWrapped: false, translateToString: () => lines[y] } : undefined,
      },
    },
    registerMarker(offset: number) {
      const m = {
        line: cursor() + offset,
        isDisposed: false,
        dispose() {
          m.isDisposed = true;
        },
      };
      markers.push(m);
      return m;
    },
    registerDecoration({ marker }: { marker: { line: number } }) {
      decorations.push(marker.line);
      return { onRender: () => {}, dispose: () => {} };
    },
  };
  const print = (text: string) => {
    lines[cursor()] = text;
    lines.push("");
    if (lines.length > scrollback) {
      lines.shift();
      for (const m of markers) if (!m.isDisposed && --m.line < 0) m.dispose();
    }
  };
  return { term, print, decorations };
}

describe("SecretMasker", () => {
  it("keeps masking once the scrollback is full", () => {
    const { term, print, decorations } = fakeTerm(20);
    const masker = new SecretMasker(
      term as never,
      () => true,
      () => "#000000",
    );
    const scan = () => (masker as unknown as { scan(): void }).scan();
    for (let i = 0; i < 60; i++) {
      print(`line ${i}`);
      scan();
    }
    print("export GITHUB_TOKEN=ghp_" + "a".repeat(36));
    scan();
    expect(decorations.length).toBe(1);
  });
});
