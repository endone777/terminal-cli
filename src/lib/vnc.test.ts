import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/terminals", () => ({ terminals: {} }));
vi.mock("@/lib/ipc", () => ({ inTauri: false, ipc: {} }));

import { parseVncAddress } from "./vnc";

describe("parseVncAddress", () => {
  it("reads ports and display numbers like vncviewer", () => {
    expect(parseVncAddress("vnc://example.com")).toEqual({ host: "example.com", port: 5900 });
    expect(parseVncAddress("vnc://10.0.0.5:5901")).toEqual({ host: "10.0.0.5", port: 5901 });
    expect(parseVncAddress("host:1")).toEqual({ host: "host", port: 5901 });
    expect(parseVncAddress("vnc://[::1]:5902/")).toEqual({ host: "::1", port: 5902 });
    expect(parseVncAddress("vnc://a b")).toBeNull();
    expect(parseVncAddress("host:70000")).toBeNull();
  });
});

import { isPrivateHost } from "./vnc";

describe("isPrivateHost", () => {
  it("tells local networks from the internet", () => {
    for (const h of [
      "127.0.0.1",
      "10.1.2.3",
      "172.20.0.5",
      "192.168.1.10",
      "localhost",
      "nas",
      "pc.local",
      "[::1]",
      "fd00::5",
      "100.100.1.1",
    ])
      expect(isPrivateHost(h), h).toBe(true);
    for (const h of ["8.8.8.8", "172.32.0.1", "example.com", "203.0.113.7", "2001:db8::1"])
      expect(isPrivateHost(h), h).toBe(false);
  });
});
