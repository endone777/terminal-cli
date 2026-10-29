import { describe, expect, it, vi } from "vitest";

vi.mock("@/stores/hosts", () => ({}));
vi.mock("@/stores/settings", () => ({}));
vi.mock("@/stores/files", () => ({}));
vi.mock("@/stores/tabs", () => ({}));

import { splitPassword } from "./ssh";

describe("splitPassword", () => {
  it("takes the password out of user:password@host", () => {
    expect(splitPassword("root:s3cr:et@10.0.0.1:2222")).toEqual({
      destination: "root@10.0.0.1:2222",
      password: "s3cr:et",
    });
    expect(splitPassword("u:p@w@[::1]:22")).toEqual({ destination: "u@[::1]:22", password: "p@w" });
  });

  it("leaves destinations without a password alone", () => {
    expect(splitPassword("root@host")).toEqual({ destination: "root@host" });
    expect(splitPassword("host:2222")).toEqual({ destination: "host:2222" });
    expect(splitPassword("[::1]:22")).toEqual({ destination: "[::1]:22" });
  });
});
