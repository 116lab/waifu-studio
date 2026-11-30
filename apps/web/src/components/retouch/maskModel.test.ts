import { describe, expect, it } from "vitest";
import { MASK_HISTORY_LIMIT, MASK_HISTORY_TILE_SIZE, MaskBuffer } from "./maskModel";

function pixelCoverage(pixels: Uint8ClampedArray): number {
  let sum = 0;
  for (const value of pixels) sum += value;
  return sum === 0 ? 0 : (sum / (pixels.length * 255)) * 100;
}

function expectPixelsEqual(actual: Uint8ClampedArray, expected: Uint8ClampedArray): void {
  expect(actual.length).toBe(expected.length);
  for (let index = 0; index < actual.length; index += 1) {
    if (actual[index] !== expected[index]) throw new Error(`Pixel ${index} did not match.`);
  }
}

describe("MaskBuffer", () => {
  it("applies linear, soft, and hard brush falloff", () => {
    const values: number[] = [];
    for (const hardness of [0, 50, 100]) {
      const mask = new MaskBuffer(11, 11);
      mask.stamp({ x: 5.5, y: 5.5 }, 5, hardness);
      values.push(mask.pixels[5 * 11 + 9]!);
    }
    expect(values[0]).toBe(51);
    expect(values[1]).toBe(102);
    expect(values[2]).toBe(255);
  });

  it("erases proportionally to the brush falloff", () => {
    const mask = new MaskBuffer(11, 11);
    mask.stamp({ x: 5.5, y: 5.5 }, 5, 100);
    mask.stamp({ x: 5.5, y: 5.5 }, 5, 0, true);
    expect(mask.pixels[5 * 11 + 5]).toBe(0);
    expect(mask.pixels[5 * 11 + 9]).toBe(204);
  });

  it("spaces interpolated brush stamps closely enough to leave no gaps", () => {
    const mask = new MaskBuffer(40, 11);
    mask.stroke({ x: 2.5, y: 5.5 }, { x: 37.5, y: 5.5 }, 4, 100);
    for (let x = 2; x < 38; x += 1) expect(mask.pixels[5 * 40 + x]).toBeGreaterThan(0);
  });

  it("keeps a pointer drag as one dirty-rectangle history action", () => {
    const mask = new MaskBuffer(20, 10);
    mask.beginAction();
    mask.stroke({ x: 2.5, y: 5.5 }, { x: 8.5, y: 5.5 }, 2, 100);
    mask.stroke({ x: 8.5, y: 5.5 }, { x: 15.5, y: 5.5 }, 2, 100);
    mask.endAction();
    expect(mask.historySize).toBe(1);
    expect(mask.coverage()).toBeGreaterThan(0);
    expect(mask.undo()).toBe(true);
    expect(mask.coverage()).toBe(0);
    expect(mask.redo()).toBe(true);
    expect(mask.coverage()).toBeGreaterThan(0);
  });

  it("inverts and clears while reporting painted coverage", () => {
    const mask = new MaskBuffer(2, 2);
    mask.stamp({ x: 0.5, y: 0.5 }, 0.5, 100);
    expect(mask.coverage()).toBe(25);
    mask.invert();
    expect(mask.coverage()).toBe(75);
    expect([...mask.pixels]).toEqual([0, 255, 255, 255]);
    mask.clear();
    expect(mask.coverage()).toBe(0);
    expect([...mask.pixels]).toEqual([0, 0, 0, 0]);
  });

  it("undoes and redoes edits, drops the redo branch, and caps history at thirty patches", () => {
    const mask = new MaskBuffer(80, 1);
    for (let index = 0; index < 31; index += 1) {
      mask.stamp({ x: index * 2 + 0.5, y: 0.5 }, 0.5, 100);
    }
    expect(mask.historySize).toBe(30);
    for (let index = 0; index < 30; index += 1) expect(mask.undo()).toBe(true);
    expect(mask.pixels[0]).toBe(255);
    expect(mask.canUndo).toBe(false);
    expect(mask.canRedo).toBe(true);
    expect(mask.redo()).toBe(true);
    mask.stamp({ x: 70.5, y: 0.5 }, 0.5, 100);
    expect(mask.canRedo).toBe(false);
  });

  it("reports a tight dirty rectangle for a stamp", () => {
    const mask = new MaskBuffer(2048, 1536);
    const dirty = mask.stamp({ x: 512.5, y: 400.5 }, 18, 100);

    expect(dirty).not.toBeNull();
    expect(dirty!.width).toBeLessThan(40);
    expect(dirty!.height).toBeLessThan(40);
    expect(mask.lastDirtyRect).toEqual(dirty);
  });

  it("keeps running coverage equal to a full sum through edits and history", () => {
    const mask = new MaskBuffer(47, 31);
    let state = 0x5eed1234;
    const next = (max: number) => {
      state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
      return state % max;
    };
    const checkCoverage = () => expect(mask.coverage()).toBeCloseTo(pixelCoverage(mask.pixels), 12);

    for (let index = 0; index < 240; index += 1) {
      const operation = next(10);
      const point = { x: next(mask.width) + 0.5, y: next(mask.height) + 0.5 };
      if (operation < 4) {
        mask.stroke(
          point,
          { x: next(mask.width) + 0.5, y: next(mask.height) + 0.5 },
          next(9) + 1,
          next(101),
          operation === 3,
        );
      } else if (operation === 4) {
        mask.invert();
      } else if (operation === 5) {
        mask.clear();
      } else if (operation < 8) {
        mask.undo();
      } else {
        mask.redo();
      }
      checkCoverage();
    }
  });

  it("stores largest-brush long-stroke history as touched tiles and restores exact pixels", () => {
    const width = 2048;
    const height = 1536;
    const tileSize = MASK_HISTORY_TILE_SIZE;
    const radius = 128;
    const initial = new Uint8ClampedArray(width * height);
    initial.fill(100);
    const mask = new MaskBuffer(width, height, initial);

    for (let index = 0; index < MASK_HISTORY_LIMIT; index += 1) {
      mask.stroke({ x: 128.5, y: 768.5 }, { x: 640.5, y: 768.5 }, radius, 100, index % 2 === 0);
    }

    const finalPixels = new Uint8ClampedArray(mask.pixels);
    const strokeLength = 640.5 - 128.5;
    const touchedTileColumns = Math.ceil((strokeLength + radius * 2 + 2) / tileSize) + 1;
    const touchedTileRows = Math.ceil((radius * 2 + 2) / tileSize) + 1;
    const actionBound = touchedTileColumns * touchedTileRows * tileSize * tileSize * 2;
    const historyBound = MASK_HISTORY_LIMIT * actionBound;
    expect(mask.historySize).toBe(MASK_HISTORY_LIMIT);
    expect(mask.historyBytes).toBeLessThanOrEqual(historyBound);
    expect(historyBound).toBe(31_457_280);

    for (let index = 0; index < MASK_HISTORY_LIMIT; index += 1) expect(mask.undo()).toBe(true);
    expectPixelsEqual(mask.pixels, initial);
    for (let index = 0; index < MASK_HISTORY_LIMIT; index += 1) expect(mask.redo()).toBe(true);
    expectPixelsEqual(mask.pixels, finalPixels);
  }, 20_000);
});
