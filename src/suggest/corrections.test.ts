import { describe, expect, it } from "vitest";

import { closest, correct, distance } from "./corrections";

const names = ["git", "grep", "gzip", "ls", "less", "make", "docker", "systemctl", "sudo", "_git"];
const fix = (command: string, code: number, output = "") =>
  correct({ command, code, output, names });

describe("corrections", () => {
  it("fixes a misspelled command and keeps the arguments", () => {
    expect(fix("gti status  --short", 127, "gti: command not found")).toEqual({
      command: "git status  --short",
      reason: "typo",
    });
    expect(
      fix("sudo systemclt restart nginx", 1, "sudo: systemclt: command not found")?.command,
    ).toBe("sudo systemctl restart nginx");
    expect(fix("dokcer ps", 127)?.command).toBe("docker ps");
  });

  it("does not correct a known command that failed for another reason", () => {
    expect(fix("bash missing.sh", 127, "bash: missing.sh: No such file or directory")).toBeNull();
    // Names may come as a one-shot generator.
    const gen = function* () {
      yield* ["git", "grep"];
    };
    expect(correct({ command: "gti log", code: 127, output: "", names: gen() })?.command).toBe(
      "git log",
    );
  });

  it("does not guess wildly", () => {
    expect(fix("xyz", 127)).toBeNull();
    expect(fix("l", 127)).toBeNull();
    expect(fix("./build.sh", 127)).toBeNull();
    expect(fix("git status", 0)).toBeNull();
    expect(fix("make", 2, "make: *** No rule to make target")).toBeNull();
  });

  it("fixes a misspelled subcommand", () => {
    expect(
      fix("git stauts -s", 1, "git: 'stauts' is not a git command. See 'git --help'."),
    ).toEqual({ command: "git status -s", reason: "subcommand" });
    expect(fix("systemctl restat nginx", 1, 'Unknown command verb "restat".')?.command).toBe(
      "systemctl restart nginx",
    );
  });

  it("offers sudo when root is needed", () => {
    expect(
      fix("apt install htop", 100, "E: Could not open lock file - open (13: Permission denied)"),
    ).toEqual({
      command: "sudo apt install htop",
      reason: "sudo",
    });
    expect(fix("sudo rm /x", 1, "rm: cannot remove '/x': Permission denied")).toBeNull();
  });

  it("measures edits with adjacent swaps as one", () => {
    expect(distance("gti", "git")).toBe(1);
    expect(distance("kitten", "sitting")).toBe(3);
    expect(distance("abc", "xyz", 1)).toBe(2);
    expect(closest("gerp", names)).toBe("grep");
    expect(closest("mkae", names)).toBe("make");
  });
});
