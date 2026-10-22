import { describe, expect, it } from "vitest";

import { parsePsqlTable } from "./psqlTable";

describe("parsePsqlTable", () => {
  it("reads psql's aligned output", () => {
    const out = ` id |     email      | note
----+----------------+------
  1 | a@x            | hi
  2 | b@x            |
(2 rows)

`;
    expect(parsePsqlTable(`postgres=# select * from t;\n${out}`)).toEqual({
      columns: ["id", "email", "note"],
      rows: [
        ["1", "a@x", "hi"],
        ["2", "b@x", null],
      ],
    });
    expect(parsePsqlTable("total 12\ndrwxr-xr-x 2 root root")).toBeNull();
  });
});
