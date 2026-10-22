import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/terminals", () => ({ terminals: { hooks: null } }));

import { bindParams, findParams } from "./sqlParams";

describe("sql params", () => {
  it("finds :name and $1 but not casts, strings or dollar bodies", () => {
    const sql = "SELECT :id::int, $1, ':nope', $$ :x $$ FROM t WHERE a = :id AND b = $2";
    expect(findParams(sql)).toEqual(["id", "$1", "$2"]);
  });

  it("binds values as literals", () => {
    expect(
      bindParams("SELECT * FROM t WHERE id = :id AND name = :name AND x = $1", {
        id: "5",
        name: "O'Neil",
        $1: "null",
      }),
    ).toBe("SELECT * FROM t WHERE id = 5 AND name = 'O''Neil' AND x = null");
  });
});
