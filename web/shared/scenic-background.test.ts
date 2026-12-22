import { describe, expect, it } from "vitest";
import { SCENIC_BACKGROUNDS, isScenicBackground, normalizeScenicBackground } from "./scenic-background.js";

describe("scenic background values", () => {
  it("accepts only Off and the current styles", () => {
    // The settings API rejects anything else, retired styles included.
    for (const value of SCENIC_BACKGROUNDS) {
      expect(isScenicBackground(value)).toBe(true);
      expect(normalizeScenicBackground(value)).toBe(value);
    }
    for (const value of ["meadow", "seaside", "inkColor", "sakura", undefined, 3])
      expect(isScenicBackground(value)).toBe(false);
  });

  it("reads a retired style as the one that took its place", () => {
    expect(normalizeScenicBackground("inkColor")).toBe("ink");
    expect(normalizeScenicBackground("meadow")).toBe("starfall");
    expect(normalizeScenicBackground("seaside")).toBe("pond");
  });

  it("reads anything else unknown as Off", () => {
    // `toString` guards the lookup against names every object has.
    for (const value of [undefined, "sakura", "toString", 3]) expect(normalizeScenicBackground(value)).toBe("off");
  });
});
