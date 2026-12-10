import { afterEach, describe, expect, it } from "vitest";
import { captureAnchor, restoreAnchor } from "./shell/galleryAnchor";

let column: HTMLElement | undefined;

afterEach(() => {
  column?.remove();
  column = undefined;
});

/** A column with a band and tiles whose boxes are the given ones, as jsdom has no layout: `top` and `bottom` per tile. */
function build(band: { bottom: number } | null, tiles: Array<{ key: string; top: number; bottom: number }>): HTMLElement {
  column = document.createElement("div");
  if (band !== null) {
    const element = document.createElement("div");
    element.className = "gallery-views";
    element.getBoundingClientRect = () => ({ top: 0, bottom: band.bottom, left: 0, right: 0, width: 0, height: band.bottom, x: 0, y: 0, toJSON: () => ({}) });
    column.append(element);
  }
  for (const tile of tiles) {
    const element = document.createElement("div");
    element.dataset.tileKey = tile.key;
    element.getBoundingClientRect = () => ({ top: tile.top, bottom: tile.bottom, left: 0, right: 0, width: 0, height: tile.bottom - tile.top, x: 0, y: tile.top, toJSON: () => ({}) });
    column.append(element);
  }
  document.body.append(column);
  return column;
}

describe("gallery anchor", () => {
  it("is the first tile whose bottom is below the band, with its top's distance from the band's bottom", () => {
    const found = build({ bottom: 160 }, [
      { key: "job:a", top: -300, bottom: -20 },
      { key: "job:b", top: 100, bottom: 150 },
      { key: "job:c", top: 130, bottom: 390 },
      { key: "job:d", top: 400, bottom: 660 },
    ]);
    expect(captureAnchor(found, 68)).toEqual({ key: "job:c", offset: -30 });
    expect(captureAnchor(found, 0)).toEqual({ key: "job:c", offset: -30 });
  });

  it("is the first tile in view without a band, and null where no tile is", () => {
    expect(captureAnchor(build(null, [{ key: "job:a", top: -50, bottom: 10 }]), 0)).toEqual({ key: "job:a", offset: -50 });
    column?.remove();
    expect(captureAnchor(build({ bottom: 100 }, []), 0)).toBeNull();
  });

  it("scrolls by how far the tile is from its place below the band, and not at all where it is there or is gone", () => {
    const moves: number[] = [];
    const found = build(null, [{ key: "job:c", top: 700, bottom: 960 }]);
    restoreAnchor(found, { key: "job:c", offset: 62 }, 68, delta => moves.push(delta));
    expect(moves).toEqual([570]);
    restoreAnchor(found, { key: "job:c", offset: 632 }, 68, delta => moves.push(delta));
    expect(moves).toEqual([570]);
    restoreAnchor(found, { key: "job:gone", offset: 0 }, 68, delta => moves.push(delta));
    expect(moves).toEqual([570]);
  });
});
