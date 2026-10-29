import { describe, expect, it } from "vitest";

import { targetKey } from "./vnc";

describe("targetKey", () => {
  it("names the same server the same way", () => {
    expect(targetKey({ type: "direct", host: "Desk.local", port: 5900 })).toBe(
      targetKey({ type: "direct", host: "desk.local", port: 5900 }),
    );
    expect(targetKey({ type: "direct", host: "desk", port: 5900 })).not.toBe(
      targetKey({ type: "direct", host: "desk", port: 5901 }),
    );
    expect(targetKey({ type: "host", hostId: "a" })).not.toBe(
      targetKey({ type: "host", hostId: "b" }),
    );
  });
});
