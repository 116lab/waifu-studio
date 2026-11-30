import { describe, expect, it } from "vitest";
import { formatNotice } from "../../i18n";
import { createTranslator } from "../../i18n/translate";
import {
  buildExtensionMask,
  extensionGeometry,
  extensionLimitReasons,
  type ExtensionInput,
  type ExtensionSide,
} from "./extendGeometry";

/** The limit reasons as English text, as the dialog shows them in English. */
function englishReasons(input: ExtensionInput): string[] {
  const t = createTranslator("en");
  return extensionLimitReasons(input).map((reason) => formatNotice(t, reason));
}

describe("extensionGeometry", () => {
  it("positions the original for every side and percent or pixel amount", () => {
    const sides: Array<{ side: ExtensionSide; base: number; expectedOffset: [number, number] }> = [
      { side: "left", base: 100, expectedOffset: [0, 0] },
      { side: "right", base: 100, expectedOffset: [0, 0] },
      { side: "top", base: 200, expectedOffset: [0, 0] },
      { side: "bottom", base: 200, expectedOffset: [0, 0] },
    ];
    for (const { side, base } of sides) {
      for (const percent of [25, 50, 100]) {
        const amount = Math.round(base * percent / 100);
        const result = extensionGeometry({ width: 100, height: 200, side, amount });
        expect(result.width).toBe(side === "left" || side === "right" ? 100 + amount : 100);
        expect(result.height).toBe(side === "top" || side === "bottom" ? 200 + amount : 200);
        expect([result.offsetX, result.offsetY]).toEqual(
          side === "left" ? [amount, 0]
            : side === "top" ? [0, amount]
              : [0, 0],
        );
      }
      const pixelAmount = 17;
      const pixelResult = extensionGeometry({ width: 100, height: 200, side, amount: pixelAmount });
      expect([pixelResult.width, pixelResult.height, pixelResult.offsetX, pixelResult.offsetY]).toEqual(
        side === "left" ? [117, 200, 17, 0]
          : side === "right" ? [117, 200, 0, 0]
            : side === "top" ? [100, 217, 0, 17]
              : [100, 217, 0, 0],
      );
    }
  });

  it("paints each new strip and a linear overlap band, with hard-edge and coverage results", () => {
    const cases: Array<{ side: ExtensionSide; strip: (x: number, y: number) => boolean; band: number[]; far: [number, number] }> = [
      { side: "left", strip: (x) => x < 8, band: [255, 170, 85, 0], far: [12, 0] },
      { side: "right", strip: (x) => x >= 6, band: [0, 85, 170, 255], far: [0, 0] },
      { side: "top", strip: (_x, y) => y < 8, band: [255, 170, 85, 0], far: [0, 12] },
      { side: "bottom", strip: (_x, y) => y >= 5, band: [0, 85, 170, 255], far: [0, 0] },
    ];
    for (const { side, strip, band, far } of cases) {
      const mask = buildExtensionMask({ width: 6, height: 5, side, amount: 8 }, 4);
      for (let y = 0; y < mask.height; y += 1) {
        for (let x = 0; x < mask.width; x += 1) {
          if (strip(x, y)) expect(mask.pixels[y * mask.width + x]).toBe(255);
        }
      }
      expect(mask.pixels[far[1] * mask.width + far[0]]).toBe(0);
      const bandValues = side === "left"
        ? Array.from({ length: 4 }, (_, index) => mask.pixels[index + 8]!)
        : side === "right"
          ? Array.from({ length: 4 }, (_, index) => mask.pixels[index + 2]!)
          : side === "top"
            ? Array.from({ length: 4 }, (_, index) => mask.pixels[(index + 8) * mask.width]!)
            : Array.from({ length: 4 }, (_, index) => mask.pixels[(index + 1) * mask.width]!);
      expect(bandValues).toEqual(band);
    }
    const right = buildExtensionMask({ width: 6, height: 5, side: "right", amount: 8 }, 4);
    expect(right.coverage).toBeCloseTo(71.4286, 3);
    const hard = buildExtensionMask({ width: 6, height: 5, side: "right", amount: 8 }, 0);
    expect([...hard.pixels.slice(0, 6)]).toEqual([0, 0, 0, 0, 0, 0]);
    expect([...hard.pixels.slice(6, 14)]).toEqual([255, 255, 255, 255, 255, 255, 255, 255]);
  });

  it("accepts a blend from 0 to 128 and rejects anything else", () => {
    const base = { width: 200, height: 10, side: "right" as const, amount: 8 };
    expect(() => buildExtensionMask(base, 0)).not.toThrow();
    expect(() => buildExtensionMask(base, 128)).not.toThrow();
    expect(() => buildExtensionMask(base, 129)).toThrow(RangeError);
    expect(() => buildExtensionMask(base, -1)).toThrow(RangeError);
    expect(() => buildExtensionMask(base, 1.5)).toThrow(RangeError);
  });

  it("accepts exact side and pixel boundaries and explains every overflow", () => {
    expect(englishReasons({ width: 8184, height: 1, side: "right", amount: 8 })).toEqual([]);
    expect(englishReasons({ width: 5992, height: 4000, side: "right", amount: 8 })).toEqual([]);
    expect(englishReasons({ width: 8185, height: 1, side: "right", amount: 8 })).toContain(
      "The extended image width exceeds 8192 px.",
    );
    expect(englishReasons({ width: 5993, height: 4000, side: "right", amount: 8 })).toContain(
      "The extended image exceeds 24 megapixels.",
    );
    expect(englishReasons({ width: 100, height: 100, side: "right", amount: 7 })).toContain(
      "Extension amount must be at least 8 px.",
    );
    expect(englishReasons({ width: 100, height: 100, side: "right", amount: 4097 })).toContain(
      "Extension amount must be at most 4096 px.",
    );
  });
});
