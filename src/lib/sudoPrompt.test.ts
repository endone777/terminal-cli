import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/ipc", () => ({ ipc: {} }));
vi.mock("@/stores/vault", () => ({ useVault: { getState: () => ({}) } }));

import { promptUser } from "./sudoPrompt";

describe("promptUser", () => {
  it("recognizes sudo and doas password prompts", () => {
    expect(promptUser("[sudo] password for max: ")).toBe("max");
    expect(promptUser("[sudo] пароль для max: ")).toBe("max");
    expect(promptUser("doas (root@web1) password: ")).toBe("root");
    expect(promptUser("Password: ")).toBe("");
  });

  it("ignores other lines", () => {
    expect(promptUser("Enter password to continue? [y/N]")).toBeNull();
    expect(promptUser("echo password: done")).toBeNull();
    expect(promptUser("max@web1:~$ ")).toBeNull();
  });
});
