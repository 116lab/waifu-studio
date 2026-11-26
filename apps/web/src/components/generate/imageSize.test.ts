import { describe, expect, it } from "vitest";
import { formatNotice } from "../../i18n";
import { createTranslator } from "../../i18n/translate";
import {
  aspectChips,
  aspectSize,
  imageSizeError,
  type DimensionValue,
  type ImageSizeBounds,
} from "./imageSize";

/** The size errors as English text, as the form shows them in English. */
function englishSizeError(value: { width: DimensionValue; height: DimensionValue }, bounds: ImageSizeBounds) {
  const t = createTranslator("en");
  const errors = imageSizeError(value, bounds);
  return {
    width: errors.width === null ? null : formatNotice(t, errors.width),
    height: errors.height === null ? null : formatNotice(t, errors.height),
  };
}

const bounds832x1216: ImageSizeBounds = {
  width: { default: 832, min: 64, max: 2048 },
  height: { default: 1216, min: 64, max: 2048 },
};

const bounds512x768: ImageSizeBounds = {
  width: { default: 512, min: 64, max: 2048 },
  height: { default: 768, min: 64, max: 2048 },
};

describe("image size aspect chips", () => {
  it("pins every portrait chip to the 832 by 1216 pixel budget", () => {
    expect(aspectChips(bounds832x1216, "portrait").map(({ label, size }) => [label, size]))
      .toEqual([
        ["1:1", { width: 1024, height: 1024 }],
        ["3:4", { width: 896, height: 1152 }],
        ["2:3", { width: 832, height: 1216 }],
        ["9:16", { width: 768, height: 1344 }],
      ]);
  });

  it("pins the 512 by 768 pixel budget with the same ratio and area rule", () => {
    expect(aspectChips(bounds512x768, "portrait").map(({ label, size }) => [label, size]))
      .toEqual([
        ["1:1", { width: 640, height: 640 }],
        ["3:4", { width: 512, height: 704 }],
        ["2:3", { width: 512, height: 768 }],
        ["9:16", { width: 448, height: 832 }],
      ]);
  });

  it("breaks equal distance ties with the smaller width and then height", () => {
    const halfwayBudget: ImageSizeBounds = {
      width: { default: 96, min: 64, max: 2048 },
      height: { default: 96, min: 64, max: 2048 },
    };
    expect(aspectSize(halfwayBudget, 1)).toEqual({ width: 64, height: 128 });
  });

  it("keeps the square chip near both small and large native budgets", () => {
    const smallBudget: ImageSizeBounds = {
      width: { default: 512, min: 64, max: 2048 },
      height: { default: 512, min: 64, max: 2048 },
    };
    const largeBudget: ImageSizeBounds = {
      width: { default: 1024, min: 64, max: 2048 },
      height: { default: 1024, min: 64, max: 2048 },
    };
    expect(aspectSize(smallBudget, 1)).toEqual({ width: 512, height: 512 });
    expect(aspectSize(largeBudget, 1)).toEqual({ width: 1024, height: 1024 });
  });

  it("keeps the selected pair inside the upper pixel-budget tolerance", () => {
    const bounds: ImageSizeBounds = {
      width: { default: 512, min: 64, max: 2048 },
      height: { default: 512, min: 64, max: 2048 },
    };
    const budget = bounds.width.default * bounds.height.default;
    const excluded = { width: 384, height: 768 };

    expect(aspectSize(bounds, 0.474)).toEqual({ width: 320, height: 768 });
    expect(excluded.width * excluded.height).toBeGreaterThan(budget * 1.12);
    expect(excluded.width * excluded.height).toBeLessThan(budget * 1.3);
  });

  it("keeps the selected pair inside the lower pixel-budget tolerance", () => {
    const bounds: ImageSizeBounds = {
      width: { default: 100, min: 64, max: 2048 },
      height: { default: 160, min: 64, max: 2048 },
    };
    const budget = bounds.width.default * bounds.height.default;
    const excluded = { width: 64, height: 192 };

    expect(aspectSize(bounds, 0.4)).toEqual({ width: 64, height: 256 });
    expect(excluded.width * excluded.height).toBeLessThan(budget * 0.88);
    expect(excluded.width * excluded.height).toBeGreaterThan(budget * 0.7);
  });

  it("returns no size for a chip whose computed dimensions exceed the contract bounds", () => {
    const restricted: ImageSizeBounds = {
      width: { default: 832, min: 900, max: 2048 },
      height: { default: 1216, min: 64, max: 1216 },
    };
    expect(aspectChips(restricted, "portrait").find((chip) => chip.label === "2:3")?.size)
      .toBeNull();
  });

  it("swaps each portrait chip pair when the landscape ratio is selected", () => {
    expect(aspectChips(bounds832x1216, "landscape").map(({ label, size }) => [label, size]))
      .toEqual([
        ["4:3", { width: 1152, height: 896 }],
        ["3:2", { width: 1216, height: 832 }],
        ["16:9", { width: 1344, height: 768 }],
      ]);
  });
});

describe("image size validation", () => {
  it("requires dimensions to be multiples of 8", () => {
    expect(englishSizeError(
      { width: 1004, height: 1008 },
      bounds832x1216,
    )).toEqual({ width: "Width must be a multiple of 8.", height: null });
    expect(englishSizeError(
      { width: 1008, height: 1008 },
      bounds832x1216,
    )).toEqual({ width: null, height: null });
  });

  it("reports non-multiples of 8 and dimensions outside their contract bounds", () => {
    expect(englishSizeError(
      { width: 834, height: 2056 },
      bounds832x1216,
    )).toEqual({
      width: "Width must be a multiple of 8.",
      height: "Height must be at most 2048.",
    });
  });
});
