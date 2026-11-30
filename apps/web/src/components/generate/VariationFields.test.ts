import { describe, expect, it } from "vitest";
import { parseVariationStrength } from "./VariationFields";

describe("parseVariationStrength", () => {
  it("takes a number from 0 to 1, as typed or as the field's own number", () => {
    for (const [raw, value] of [["0", 0], ["0.25", 0.25], ["1", 1], ["1.0", 1], [".5", 0.5], ["0.", 0], [" 0.05 ", 0.05], [0.4, 0.4], [0, 0]] as const) {
      expect(parseVariationStrength(raw), String(raw)).toBe(value);
    }
  });

  it("refuses text that is not a number or is out of range", () => {
    for (const raw of ["", " ", ".", "1.01", "2", "-0.1", "-0", "1e", "1e-1", "0.3.1", "abc", "NaN", "Infinity", 1.5, -1, Number.NaN]) {
      expect(parseVariationStrength(raw), String(raw)).toBeNull();
    }
  });
});
