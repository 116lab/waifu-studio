import { describe, expect, it } from "vitest";
import {
  DEFAULT_GALLERY_COLUMNS, DEFAULT_GALLERY_TILE_SIZE, GALLERY_COLUMNS_KEY, GALLERY_TILE_SIZE_KEY, galleryTileWidth, readGalleryColumns, readGalleryTileSize,
  thumbnailSizeForTile,
} from "./gallery/galleryThumbnails";

describe("gallery thumbnail sizing", () => {
  it("uses the smallest thumbnail across the DPR sizing table", () => {
    const cases = [
    [120, 1, 256],
    [190, 1, 256],
    [190, 2, 512],
    [256, 1, 256],
    [256, 2, 512],
    [257, 2, 1024],
    [320, 2, 1024],
    [800, 2, 1024],
    ] as const;
    for (const [tile, ratio, expected] of cases) {
      expect(thumbnailSizeForTile(tile, ratio)).toBe(expected);
    }
  });

  it("gives the width a stretched tile renders at, with the slider's size as its minimum", () => {
    // 1392 px holds 6 tiles of 190 px and 5 gaps (1220 px); the 172 px left over is shared.
    expect(galleryTileWidth(1392, 190)).toBeCloseTo((1392 - 5 * 16) / 6);
    // 1000 px holds 3 tiles of 250 px; each renders 322.67 px wide.
    expect(galleryTileWidth(1000, 250)).toBeCloseTo((1000 - 2 * 16) / 3);
    // Exactly n tiles and n − 1 gaps fit without stretching.
    expect(galleryTileWidth(190 * 4 + 16 * 3, 190)).toBe(190);
    // A grid narrower than the size holds one tile as wide as the grid.
    expect(galleryTileWidth(150, 190)).toBe(150);
    for (const [width, size] of [[700, 120], [912, 190], [1392, 320], [500, 240]] as const) {
      expect(galleryTileWidth(width, size)).toBeGreaterThanOrEqual(size);
      // Never wider than one more column would leave room for.
      expect(galleryTileWidth(width, size)).toBeLessThan(2 * size + 16);
    }
  });

  it("reads only an in-range stored tile size and defaults for invalid storage", () => {
    window.localStorage.removeItem(GALLERY_TILE_SIZE_KEY);
    expect(readGalleryTileSize()).toBe(DEFAULT_GALLERY_TILE_SIZE);
    window.localStorage.setItem(GALLERY_TILE_SIZE_KEY, "240");
    expect(readGalleryTileSize()).toBe(240);
    window.localStorage.setItem(GALLERY_TILE_SIZE_KEY, "400");
    expect(readGalleryTileSize()).toBe(DEFAULT_GALLERY_TILE_SIZE);
  });

  it("reads only a stored phone column count of 2, 3 or 4 and otherwise uses 3", () => {
    window.localStorage.removeItem(GALLERY_COLUMNS_KEY);
    expect(DEFAULT_GALLERY_COLUMNS).toBe(3);
    expect(readGalleryColumns()).toBe(3);
    for (const stored of ["2", "3", "4"]) {
      window.localStorage.setItem(GALLERY_COLUMNS_KEY, stored);
      expect(readGalleryColumns()).toBe(Number(stored));
    }
    for (const stored of ["1", "5", "2.5", "", "four"]) {
      window.localStorage.setItem(GALLERY_COLUMNS_KEY, stored);
      expect(readGalleryColumns()).toBe(3);
    }
  });
});
