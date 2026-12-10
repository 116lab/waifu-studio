/**
 * The place the viewer has reached in the gallery, kept across a window that crosses 64em, where what scrolls the gallery
 * changes: from 64em the gallery's column scrolls itself, below it the window does, and neither carries its offset to the
 * other. The place is the first tile whose bottom is below the sticky band of views, with the distance of its top from
 * the band's bottom, which is where the visible part of the gallery begins whatever height the band has at the moment;
 * after the change what scrolls is moved so that the same tile stands that far from the band's bottom.
 */
export interface GalleryAnchor {
  key: string;
  offset: number;
}

/** Where the visible part of the gallery begins, in the window's coordinates: the band's bottom, or the top of what scrolls where there is no band. */
function visibleTop(column: HTMLElement, scrollerTop: number): number {
  const band = column.querySelector<HTMLElement>(".gallery-views");
  return Math.max(band?.getBoundingClientRect().bottom ?? scrollerTop, scrollerTop);
}

/** The first tile in view below the band, or null when no tile is. `scrollerTop` is the top of what scrolls, in the window's coordinates. */
export function captureAnchor(column: HTMLElement, scrollerTop: number): GalleryAnchor | null {
  const floor = visibleTop(column, scrollerTop);
  for (const tile of Array.from(column.querySelectorAll<HTMLElement>("[data-tile-key]"))) {
    const found = tile.getBoundingClientRect();
    if (found.bottom > floor) return { key: tile.dataset.tileKey!, offset: found.top - floor };
  }
  return null;
}

/** Scrolls by how far the anchor's tile is from where it was, if the tile is there; the browser keeps the scroll within its range. */
export function restoreAnchor(column: HTMLElement, anchor: GalleryAnchor, scrollerTop: number, scrollBy: (delta: number) => void): void {
  const tile = Array.from(column.querySelectorAll<HTMLElement>("[data-tile-key]")).find(element => element.dataset.tileKey === anchor.key);
  if (tile === undefined) return;
  const delta = tile.getBoundingClientRect().top - visibleTop(column, scrollerTop) - anchor.offset;
  if (Math.abs(delta) >= 0.5) scrollBy(delta);
}
