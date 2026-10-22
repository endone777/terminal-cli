import { describe, expect, it } from "vitest";

import { plainText } from "./sessionLog";

describe("plainText", () => {
  it("drops colors, titles and cursor moves", () => {
    expect(plainText("\x1b]0;title\x07\x1b[1;32muser@host\x1b[0m:~$ ls\r\n")).toBe(
      "user@host:~$ ls\n",
    );
    expect(plainText("\x1b]133;A\x1b\\a\x1b[?2004hb\x1b(Bc\n")).toBe("abc\n");
  });

  it("applies backspaces and carriage returns", () => {
    expect(plainText("abx\bc\n")).toBe("abc\n");
    expect(plainText("10%\r50%\r100%\n")).toBe("100%\n");
  });
});
