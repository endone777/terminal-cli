import { describe, expect, it } from "vitest";

import { dbTestTarget } from "./dbTestTarget";

const form = {
  id: "h1",
  host: " db.new ",
  port: 6543,
  user: "app",
  jumpHostId: "jump",
  options: { database: "shop", sslMode: "require" as const, readOnly: true },
};

describe("host editor test connection target", () => {
  it("tests the form as shown, not the stored host", () => {
    const { target, password } = dbTestTarget(form, "typed", {
      id: "h1",
      passwordSaved: true,
      forgetPassword: false,
    });
    expect(target).toEqual({
      type: "direct",
      host: "db.new",
      port: 6543,
      user: "app",
      database: "shop",
      sslMode: "require",
      readOnly: true,
      sshHostId: "jump",
      savedPasswordOf: null,
    });
    expect(password).toBe("typed");
  });

  it("falls back to the saved password when none is typed", () => {
    const r = dbTestTarget(form, "", { id: "h1", passwordSaved: true, forgetPassword: false });
    expect(r.password).toBeNull();
    expect(r.target).toMatchObject({ type: "direct", savedPasswordOf: "h1" });
  });

  it("does not use a saved password the user chose to forget, or that does not exist", () => {
    for (const saved of [
      { id: "h1", passwordSaved: true, forgetPassword: true },
      { id: "h1", passwordSaved: false, forgetPassword: false },
      { passwordSaved: true, forgetPassword: false },
    ]) {
      expect(dbTestTarget(form, "", saved).target).toMatchObject({ savedPasswordOf: null });
    }
  });

  it("fills defaults for a new host", () => {
    const { target } = dbTestTarget({ host: "localhost" }, "", { forgetPassword: false });
    expect(target).toMatchObject({
      host: "localhost",
      port: 5432,
      user: "postgres",
      database: "",
      sslMode: "prefer",
      readOnly: false,
      sshHostId: null,
    });
  });
});
