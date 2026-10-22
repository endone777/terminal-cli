import { beforeEach, describe, expect, it } from "vitest";

import { NEW_NOTEBOOK, useNotebooks } from "./notebooks";

const s = () => useNotebooks.getState();

describe("notebooks sidebar state", () => {
  beforeEach(() => s().close());

  it("a new notebook opens in the editor and cancel drops it", () => {
    s().create();
    expect(s().open).toEqual({ id: null, content: NEW_NOTEBOOK });
    expect(s().editing).toBe(true);
    s().cancelEdit();
    expect(s().open).toBeNull();
    expect(s().editing).toBe(false);
  });

  it("cancelling an edit of a saved notebook shows it again", () => {
    s().show({ id: "a", content: "# A" }, true);
    s().cancelEdit();
    expect(s().open).toEqual({ id: "a", content: "# A" });
    expect(s().editing).toBe(false);
  });

  it("close goes back to the list", () => {
    s().show({ id: "a", content: "# A" }, false);
    s().close();
    expect(s().open).toBeNull();
  });
});
