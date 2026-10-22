import { describe, expect, it } from "vitest";

import { parseFrame } from "./vncFrame";

describe("parseFrame", () => {
  it("reads pixels, copies and resizes", () => {
    // Same bytes as the Rust session test produces.
    const bytes = new Uint8Array([
      0, 1, 0, 2, 0, 2, 0, 1, 0, 255, 128, 0, 255, 0, 64, 255, 255, 1, 10, 0, 10, 0, 5, 0, 5, 0, 3,
      0, 4, 0, 2, 0, 0, 0, 0, 0, 4, 0, 3,
    ]);
    const ops = parseFrame(bytes.buffer);
    expect(ops.map((o) => o.kind)).toEqual(["pixels", "copy", "resize"]);
    expect(ops[0]).toMatchObject({ x: 1, y: 2, w: 2, h: 1 });
    expect([...(ops[0] as { rgba: Uint8ClampedArray }).rgba]).toEqual([
      255, 128, 0, 255, 0, 64, 255, 255,
    ]);
    expect(ops[1]).toEqual({ kind: "copy", x: 10, y: 10, w: 5, h: 5, srcX: 3, srcY: 4 });
    expect(ops[2]).toEqual({ kind: "resize", w: 1024, h: 768 });
    // A truncated frame stops cleanly.
    expect(parseFrame(bytes.slice(0, 12).buffer)).toEqual([]);
  });
});
