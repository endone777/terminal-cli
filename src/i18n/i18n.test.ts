import { describe, expect, it } from "vitest";

import { formatError, setLocale, t } from "./index";

describe("i18n", () => {
  it("translates with params and plurals", () => {
    setLocale("ru");
    expect(t("paste.title", { n: 1 })).toBe("Вставить 1 строку?");
    expect(t("paste.title", { n: 3 })).toBe("Вставить 3 строки?");
    expect(t("paste.title", { n: 5 })).toBe("Вставить 5 строк?");
    expect(t("hosts.connectTo", { q: "x" })).toBe("Подключиться к x");
    setLocale("en");
    expect(t("paste.title", { n: 1 })).toBe("Paste 1 line?");
    expect(t("paste.title", { n: 2 })).toBe("Paste 2 lines?");
  });

  it("formats backend errors by code", () => {
    setLocale("ru");
    expect(formatError({ code: "ssh.timeout", arg: "a@b", message: "x" })).toBe(
      "Истекло время подключения к a@b",
    );
    expect(formatError({ code: null, arg: null, message: "raw" })).toBe("raw");
    expect(formatError("plain")).toBe("plain");
  });
});
