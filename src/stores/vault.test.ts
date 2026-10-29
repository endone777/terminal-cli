import { describe, expect, it } from "vitest";

import { useVault } from "./vault";

const s = () => useVault.getState();

describe("vault dialog requests", () => {
  it("switching modes (reset, then create) keeps the request waiting and resolves it", async () => {
    let result: boolean | undefined;
    const pending = s()
      .openDialog("unlock")
      .then((ok) => (result = ok));
    s().switchDialog("create");
    expect(s().dialog).toBe("create");
    await Promise.resolve();
    expect(result).toBeUndefined();
    s().closeDialog(true);
    await pending;
    expect(result).toBe(true);
    expect(s().dialog).toBeNull();
  });

  it("a newer request cancels the older one", async () => {
    const first = s().openDialog("unlock");
    const second = s().openDialog("create");
    expect(await first).toBe(false);
    s().closeDialog(false);
    expect(await second).toBe(false);
  });
});
