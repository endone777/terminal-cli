import { describe, expect, it } from "vitest";

import { findSecrets, maskSecrets, maskTail } from "./secrets";

const hidden = (line: string) => findSecrets(line).map((m) => line.slice(m.start, m.end));

describe("findSecrets", () => {
  it("finds well-known tokens", () => {
    expect(hidden("key AKIAIOSFODNN7EXAMPLE here")).toEqual(["AKIAIOSFODNN7EXAMPLE"]);
    expect(hidden("ghp_" + "a".repeat(36))).toEqual(["ghp_" + "a".repeat(36)]);
    expect(hidden("glpat-abcdefghij1234567890")).toEqual(["glpat-abcdefghij1234567890"]);
    const jwt =
      "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U";
    expect(hidden(`token: ${jwt}`)).toEqual([jwt]);
    expect(hidden("-----BEGIN OPENSSH PRIVATE KEY-----")).toEqual([
      "-----BEGIN OPENSSH PRIVATE KEY-----",
    ]);
  });

  it("finds values after telling names", () => {
    expect(hidden("DB_PASSWORD=hunter2secret")).toEqual(["hunter2secret"]);
    expect(hidden('{"api_key": "abc123xyz789"}')).toEqual(["abc123xyz789"]);
    expect(hidden("Authorization: Bearer abcdefghijklmnop1234")).toEqual(["abcdefghijklmnop1234"]);
    expect(hidden("postgres://app:s3cr3tpw@db:5432/app")).toEqual(["s3cr3tpw"]);
  });

  it("leaves ordinary output and placeholders alone", () => {
    expect(hidden("total 48 drwxr-xr-x 2 root root 4096 Oct 20 README.md")).toEqual([]);
    expect(hidden("password=${DB_PASS}")).toEqual([]);
    expect(hidden("password: ********")).toEqual([]);
    expect(hidden("passwd: password updated successfully")).toEqual([]);
    expect(hidden("git commit -m 'fix tokenizer'")).toEqual([]);
  });

  it("masks secrets for display", () => {
    expect(maskSecrets("mysql -u app --password=hunter2secret db")).toBe(
      "mysql -u app --password=•••• db",
    );
    expect(maskSecrets("ls -la")).toBe("ls -la");
  });

  it("finds secrets in environment variables", () => {
    expect(maskSecrets("PGPASSWORD=orbitpw psql -h db")).toBe("PGPASSWORD=•••• psql -h db");
    expect(maskSecrets("MYSQL_PWD=s3cr3t mysql")).toBe("MYSQL_PWD=•••• mysql");
    expect(maskSecrets("export GITHUB_TOKEN=abc123def")).toBe("export GITHUB_TOKEN=••••");
    expect(maskSecrets("PATH=/usr/bin ls")).toBe("PATH=/usr/bin ls");
  });
});

describe("maskTail", () => {
  it("hides the part of a secret that falls in the tail", () => {
    expect(maskTail("PGPASSWORD=", "hunter22secret psql -h db")).toBe("•••• psql -h db");
    expect(maskTail("ls ", "-la")).toBe("-la");
  });
});
