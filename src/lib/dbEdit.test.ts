import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/terminals", () => ({ terminals: { hooks: null } }));

import { editCount, editStatements, noEdits } from "./dbEdit";

const columns = ["id", "email", "note"];
const rows = [
  ["1", "a@x", "it's"],
  ["2", "b@x", null],
];

describe("editStatements", () => {
  it("builds deletes, updates and inserts keyed by the primary key", () => {
    const e = noEdits();
    e.updates[0] = { 2: "o'k", 1: "new@x" };
    e.updates[1] = { 2: "gone" };
    e.deletes.push(1);
    e.inserts.push({ 1: "c@x", 2: null }, {});
    expect(editCount(e)).toBe(5);
    expect(editStatements({ schema: "shop", name: "users" }, columns, ["id"], rows, e)).toEqual([
      "DELETE FROM shop.users WHERE id = '2'",
      "UPDATE shop.users SET email = 'new@x', note = 'o''k' WHERE id = '1'",
      "INSERT INTO shop.users (email, note) VALUES ('c@x', NULL) RETURNING id",
      "INSERT INTO shop.users DEFAULT VALUES RETURNING id",
    ]);
  });

  it("quotes names that need it and matches NULL keys", () => {
    const e = noEdits();
    e.updates[0] = { 1: null };
    expect(
      editStatements(
        { schema: "public", name: "Order" },
        ["Key", "user"],
        ["Key"],
        [[null, "x"]],
        e,
      ),
    ).toEqual([`UPDATE "Order" SET "user" = NULL WHERE "Key" IS NULL`]);
  });
});

import { parseDelimited, rowsToInserts } from "./dbEdit";

describe("paste and import", () => {
  it("parses CSV with quotes and guesses the delimiter", () => {
    expect(parseDelimited('id;note\n1;"a; ""b"""\n2;\n')).toEqual([
      ["id", "note"],
      ["1", 'a; "b"'],
      ["2", ""],
    ]);
    expect(parseDelimited("x\ty\n1\t2")).toEqual([
      ["x", "y"],
      ["1", "2"],
    ]);
  });

  it("maps by header names, else by position", () => {
    expect(
      rowsToInserts(
        [
          ["email", "id"],
          ["a@x", ""],
        ],
        ["id", "email", "note"],
      ),
    ).toEqual([{ 1: "a@x" }]);
    expect(rowsToInserts([["a@x", "hi"]], ["id", "email", "note"], 1)).toEqual([
      { 1: "a@x", 2: "hi" },
    ]);
    expect(rowsToInserts([["NULL"]], ["id", "note"], 1)).toEqual([{ 1: null }]);
  });
});

import { inverseStatements } from "./dbEdit";

describe("undo", () => {
  it("reverses updates (also of the key), deletes and inserts", () => {
    const e = noEdits();
    e.updates[0] = { 0: "10", 1: "new@x" };
    e.deletes.push(1);
    e.inserts.push({ 1: "c@x" });
    expect(
      inverseStatements({ schema: "public", name: "users" }, columns, ["id"], rows, e, [["7"]]),
    ).toEqual([
      "DELETE FROM users WHERE id = '7'",
      "UPDATE users SET id = '1', email = 'a@x' WHERE id = '10'",
      "INSERT INTO users (id, email, note) VALUES ('2', 'b@x', NULL)",
    ]);
  });
});
