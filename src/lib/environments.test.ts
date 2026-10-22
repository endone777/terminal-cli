import { describe, expect, it } from "vitest";

import { exportLine, parseVars } from "./environments";

describe("environment sets", () => {
  it("reads KEY=VALUE lines like a .env file", () => {
    const text = [
      "# staging",
      "API_URL=https://stage.example.com",
      "export DB_HOST = db.stage ",
      'GREETING="hello world"',
      "EMPTY=",
      "not a var",
      "2BAD=x",
      "A=b=c",
    ].join("\n");
    expect(parseVars(text)).toEqual([
      ["API_URL", "https://stage.example.com"],
      ["DB_HOST", "db.stage"],
      ["GREETING", "hello world"],
      ["EMPTY", ""],
      ["A", "b=c"],
    ]);
  });

  it("quotes values for the shell", () => {
    expect(
      exportLine([
        ["A", "it's $HOME"],
        ["B", ""],
      ]),
    ).toBe(" export A='it'\\''s $HOME' B=''");
  });
});
