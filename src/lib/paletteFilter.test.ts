import { describe, expect, it } from "vitest";

import { paletteFilter } from "./paletteFilter";

describe("paletteFilter", () => {
  it("ranks whole-word matches above scattered letters", () => {
    const theme = paletteFilter("View Change theme… view.theme", "theme");
    const purge = paletteFilter(
      "Security Remove commands with secrets from the history history.purgeSecrets",
      "theme",
    );
    expect(theme).toBeGreaterThan(purge);
    expect(paletteFilter("Panes Split right pane.splitRight", "split ri")).toBeGreaterThan(0.6);
  });
});
