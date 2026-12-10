export const GALLERY_TILE_SIZE_KEY = "waifu.gallery.tileSize";
export const DEFAULT_GALLERY_TILE_SIZE = 190;

export type ThumbnailSize = 256 | 512 | 1024;

export function thumbnailSizeForTile(cssTileSize: number, devicePixelRatio: number): ThumbnailSize {
  const required = cssTileSize * devicePixelRatio;
  if (required <= 256) return 256;
  if (required <= 512) return 512;
  return 1024;
}

/** The slider's grid gap, in CSS px. */
export const GALLERY_GRID_GAP = 16;

/**
 * The width each tile renders at in the slider's grid, whose columns are at least the slider's
 * size and stretch to share the row: `repeat(auto-fill, minmax(min(100%, size), 1fr))`.
 */
export function galleryTileWidth(gridWidth: number, minTileSize: number, gap = GALLERY_GRID_GAP): number {
  if (gridWidth <= minTileSize) return gridWidth;
  const columns = Math.max(1, Math.floor((gridWidth + gap) / (minTileSize + gap)));
  return (gridWidth - (columns - 1) * gap) / columns;
}

export function readGalleryTileSize(): number {
  try {
    const raw = window.localStorage.getItem(GALLERY_TILE_SIZE_KEY);
    if (raw === null) return DEFAULT_GALLERY_TILE_SIZE;
    const value = Number(raw);
    return Number.isInteger(value) && value >= 120 && value <= 320
      ? value
      : DEFAULT_GALLERY_TILE_SIZE;
  } catch {
    return DEFAULT_GALLERY_TILE_SIZE;
  }
}

// Phones choose a column count instead of a tile size, as photo apps do.
export const GALLERY_COLUMNS_KEY = "waifu.gallery.columns";
export const GALLERY_COLUMN_CHOICES = [2, 3, 4] as const;
export type GalleryColumns = (typeof GALLERY_COLUMN_CHOICES)[number];
export const DEFAULT_GALLERY_COLUMNS: GalleryColumns = 3;

export function isGalleryColumns(value: number): value is GalleryColumns {
  return (GALLERY_COLUMN_CHOICES as readonly number[]).includes(value);
}

export function readGalleryColumns(): GalleryColumns {
  try {
    const raw = window.localStorage.getItem(GALLERY_COLUMNS_KEY);
    if (raw === null) return DEFAULT_GALLERY_COLUMNS;
    const value = Number(raw);
    return isGalleryColumns(value) ? value : DEFAULT_GALLERY_COLUMNS;
  } catch {
    return DEFAULT_GALLERY_COLUMNS;
  }
}
