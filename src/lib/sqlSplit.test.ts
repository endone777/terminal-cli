import { describe, expect, it } from "vitest";

import { dangerOf, splitSql, statementAt, verbOf } from "./sqlSplit";

describe("splitSql", () => {
  it("splits on semicolons outside quotes, comments and dollar bodies", () => {
    const sql = `SELECT 'a;b', "x;y" FROM t; -- c;d
/* e; /* nested; */ f; */ INSERT INTO t VALUES (E'it\\'s;');
CREATE FUNCTION f() RETURNS int AS $body$ SELECT 1; $body$ LANGUAGE sql;
DO $$ BEGIN PERFORM 1; END $$;
SELECT $1, a$b FROM t`;
    const texts = splitSql(sql).map((s) => s.text);
    expect(texts).toEqual([
      `SELECT 'a;b', "x;y" FROM t`,
      `-- c;d\n/* e; /* nested; */ f; */ INSERT INTO t VALUES (E'it\\'s;')`,
      "CREATE FUNCTION f() RETURNS int AS $body$ SELECT 1; $body$ LANGUAGE sql",
      "DO $$ BEGIN PERFORM 1; END $$",
      "SELECT $1, a$b FROM t",
    ]);
  });

  it("drops empty and comment-only pieces and keeps offsets", () => {
    const sql = "  SELECT 1 ;; -- only a comment\n";
    const all = splitSql(sql);
    expect(all).toHaveLength(1);
    expect(sql.slice(all[0].from, all[0].to)).toBe("SELECT 1");
  });

  it("finds the statement under the cursor", () => {
    const sql = "SELECT 1;\n\nSELECT 2;\n";
    expect(statementAt(sql, 3)?.text).toBe("SELECT 1");
    expect(statementAt(sql, sql.indexOf("2"))?.text).toBe("SELECT 2");
    // After the last one (blank line): the closest before.
    expect(statementAt(sql, sql.length)?.text).toBe("SELECT 2");
  });

  it("flags risky statements", () => {
    expect(verbOf("-- x\n  WITH a AS (SELECT 1) SELECT * FROM a")).toBe("with");
    expect(dangerOf("DELETE FROM users")).toBe("noWhere");
    expect(dangerOf("delete from users where id = 1")).toBeNull();
    expect(dangerOf("UPDATE t SET note = 'where'")).toBe("noWhere");
    expect(dangerOf("DROP TABLE t")).toBe("drop");
    expect(dangerOf("SELECT * FROM t")).toBeNull();
  });
});
