import { describe, expect, it } from "vitest";

import { dropPoint } from "./dropPoint";

describe("dropPoint", () => {
  it("scales screen pixels on Windows", () => {
    expect(dropPoint({ x: 1500, y: 750 }, true, 1.5)).toEqual({ x: 1000, y: 500 });
  });
  it("keeps page coordinates elsewhere, whatever the scale", () => {
    expect(dropPoint({ x: 1000, y: 500 }, false, 2)).toEqual({ x: 1000, y: 500 });
  });
});
