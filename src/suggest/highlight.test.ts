import { describe, expect, it } from "vitest";

import { tokenize, type TokenKind } from "./highlight";

/** "text:kind" pairs, in order. */
const show = (line: string) => tokenize(line).map((t) => `${line.slice(t.start, t.end)}:${t.kind}`);

describe("tokenize", () => {
  it("marks commands, subcommands and options", () => {
    expect(show("git commit -m 'fix it' --amend")).toEqual([
      "git:command",
      "commit:subcommand",
      "-m:option",
      "'fix it':string",
      "--amend:option",
    ]);
  });

  it("starts a new command after operators and keywords", () => {
    expect(show("ls -la | grep foo && echo ok; if true; then make; fi")).toEqual([
      "ls:command",
      "-la:option",
      "|:operator",
      "grep:command",
      "&&:operator",
      "echo:command",
      ";:operator",
      "if:operator",
      "true:command",
      ";:operator",
      "then:operator",
      "make:command",
      ";:operator",
      "fi:operator",
    ]);
  });

  it("looks through sudo, env assignments and prefix options", () => {
    expect(show("sudo -u root systemctl restart nginx")).toEqual([
      "sudo:command",
      "-u:option",
      "systemctl:command",
      "restart:subcommand",
    ]);
    expect(show("FOO=1 BAR=x make")).toEqual([
      "FOO=:assignment",
      "BAR=:assignment",
      "make:command",
    ]);
  });

  it("finds variables, also inside double quotes", () => {
    expect(show('echo "$HOME/x" ${PATH} $(pwd) $?')).toEqual([
      "echo:command",
      '"$HOME/x":string',
      "$HOME:variable",
      "${PATH}:variable",
      "$(pwd):variable",
      "$?:variable",
    ]);
  });

  it("handles redirections, comments and unfinished input", () => {
    expect(show("cat <in.txt 2>/dev/null >> out # done")).toEqual([
      "cat:command",
      "<:redirect",
      "2>:redirect",
      ">>:redirect",
      "# done:comment",
    ]);
    const kinds = (l: string): TokenKind[] => tokenize(l).map((t) => t.kind);
    expect(kinds("echo 'unterminated")).toEqual(["command", "string"]);
    expect(kinds("echo \\| x")).toEqual(["command"]);
    expect(kinds("")).toEqual([]);
  });

  it("starts a new command on each line of a multi-line command", () => {
    expect(show("echo one\necho two")).toEqual(["echo:command", "echo:command"]);
  });
});
