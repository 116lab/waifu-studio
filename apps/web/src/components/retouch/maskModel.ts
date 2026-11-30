export type MaskPoint = { x: number; y: number };
export type MaskRect = { x: number; y: number; width: number; height: number };

type TileSnapshot = MaskRect & {
  before: Uint8ClampedArray;
  after: Uint8ClampedArray;
  beforeSum: number;
  afterSum: number;
};
type PendingTile = MaskRect & { before: Uint8ClampedArray };

export const MASK_HISTORY_LIMIT = 30;
export const MASK_HISTORY_TILE_SIZE = 128;

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function union(left: MaskRect | null, right: MaskRect | null): MaskRect | null {
  if (left === null) return right;
  if (right === null) return left;
  const x = Math.min(left.x, right.x);
  const y = Math.min(left.y, right.y);
  const rightEdge = Math.max(left.x + left.width, right.x + right.width);
  const bottomEdge = Math.max(left.y + left.height, right.y + right.height);
  return { x, y, width: rightEdge - x, height: bottomEdge - y };
}

function samePixels(left: Uint8ClampedArray, right: Uint8ClampedArray): boolean {
  return left.length === right.length && left.every((value, index) => value === right[index]);
}

function actionBytes(action: TileSnapshot[]): number {
  return action.reduce((sum, tile) => sum + tile.before.byteLength + tile.after.byteLength, 0);
}

function sumPixels(pixels: Uint8ClampedArray): number {
  let sum = 0;
  for (const value of pixels) sum += value;
  return sum;
}

export class MaskBuffer {
  readonly width: number;
  readonly height: number;
  readonly pixels: Uint8ClampedArray;
  private history: TileSnapshot[][] = [];
  private cursor = 0;
  private pending: Map<string, PendingTile> | null = null;
  private pixelSum = 0;
  private savedHistoryBytes = 0;
  private recentDirtyRect: MaskRect | null = null;

  constructor(width: number, height: number, pixels?: Uint8ClampedArray) {
    if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1) {
      throw new RangeError("Mask dimensions must be positive integers.");
    }
    this.width = width;
    this.height = height;
    if (pixels !== undefined && pixels.length !== width * height) {
      throw new RangeError("Mask pixel count does not match its dimensions.");
    }
    this.pixels = pixels === undefined ? new Uint8ClampedArray(width * height) : new Uint8ClampedArray(pixels);
    for (const value of this.pixels) this.pixelSum += value;
  }

  get canUndo(): boolean { return this.cursor > 0; }
  get canRedo(): boolean { return this.cursor < this.history.length; }
  get historySize(): number { return this.history.length; }
  get historyBytes(): number { return this.savedHistoryBytes; }
  get lastDirtyRect(): MaskRect | null { return this.recentDirtyRect; }

  beginAction(): void {
    if (this.pending === null) this.pending = new Map();
  }

  endAction(): void {
    const pending = this.pending;
    this.pending = null;
    if (pending === null || pending.size === 0) return;
    const action: TileSnapshot[] = [];
    for (const tile of pending.values()) {
      const after = this.copyRect(tile);
      if (!samePixels(tile.before, after)) {
        action.push({
          ...tile,
          after,
          beforeSum: sumPixels(tile.before),
          afterSum: sumPixels(after),
        });
      }
    }
    this.pushAction(action);
  }

  coverage(): number {
    return this.pixelSum === 0 ? 0 : (this.pixelSum / (this.pixels.length * 255)) * 100;
  }

  stamp(point: MaskPoint, radius: number, hardness: number, erase = false): MaskRect | null {
    return this.stroke(point, point, radius, hardness, erase);
  }

  stroke(start: MaskPoint, end: MaskPoint, radius: number, hardness: number, erase = false): MaskRect | null {
    const safeRadius = Math.max(0.5, radius);
    const dx = end.x - start.x;
    const dy = end.y - start.y;
    const distance = Math.hypot(dx, dy);
    const spacing = safeRadius / 4;
    const count = distance === 0 ? 0 : Math.ceil(distance / spacing);
    const ownsAction = this.pending === null;
    if (ownsAction) this.beginAction();
    let dirty: MaskRect | null = null;
    for (let step = 0; step <= count; step += 1) {
      const amount = count === 0 ? 0 : step / count;
      const centerX = start.x + dx * amount;
      const centerY = start.y + dy * amount;
      const candidate = this.clippedRect(
        Math.floor(centerX - safeRadius),
        Math.floor(centerY - safeRadius),
        Math.ceil(centerX + safeRadius + 1),
        Math.ceil(centerY + safeRadius + 1),
      );
      if (candidate.width === 0 || candidate.height === 0) continue;
      this.captureTiles(candidate);
      dirty = union(dirty, this.applyStamp(centerX, centerY, safeRadius, hardness, erase, candidate));
    }
    if (ownsAction) this.endAction();
    this.recentDirtyRect = dirty;
    return dirty;
  }

  invert(): MaskRect | null {
    const rect = this.fullRect();
    this.withAction(rect, () => {
      for (let index = 0; index < this.pixels.length; index += 1) {
        this.pixels[index] = 255 - this.pixels[index]!;
      }
      this.pixelSum = this.pixels.length * 255 - this.pixelSum;
    });
    this.recentDirtyRect = rect;
    return rect;
  }

  clear(): MaskRect | null {
    if (this.pixelSum === 0) {
      this.recentDirtyRect = null;
      return null;
    }
    const rect = this.fullRect();
    this.withAction(rect, () => {
      this.pixels.fill(0);
      this.pixelSum = 0;
    });
    this.recentDirtyRect = rect;
    return rect;
  }

  undo(): boolean {
    if (this.pending !== null) this.endAction();
    if (!this.canUndo) {
      this.recentDirtyRect = null;
      return false;
    }
    this.cursor -= 1;
    let dirty: MaskRect | null = null;
    const action = this.history[this.cursor]!;
    for (let index = action.length - 1; index >= 0; index -= 1) {
      const tile = action[index]!;
      this.writeRect(tile, tile.before, tile.beforeSum - tile.afterSum);
      dirty = union(dirty, tile);
    }
    this.recentDirtyRect = dirty;
    return true;
  }

  redo(): boolean {
    if (this.pending !== null) this.endAction();
    if (!this.canRedo) {
      this.recentDirtyRect = null;
      return false;
    }
    const action = this.history[this.cursor]!;
    let dirty: MaskRect | null = null;
    for (const tile of action) {
      this.writeRect(tile, tile.after, tile.afterSum - tile.beforeSum);
      dirty = union(dirty, tile);
    }
    this.cursor += 1;
    this.recentDirtyRect = dirty;
    return true;
  }

  private applyStamp(
    centerX: number,
    centerY: number,
    radius: number,
    hardness: number,
    erase: boolean,
    rect: MaskRect,
  ): MaskRect | null {
    const hard = clamp(hardness, 0, 100) / 100;
    const core = radius * hard;
    const minX = Math.max(rect.x, Math.floor(centerX - radius));
    const maxX = Math.min(rect.x + rect.width - 1, Math.ceil(centerX + radius));
    const minY = Math.max(rect.y, Math.floor(centerY - radius));
    const maxY = Math.min(rect.y + rect.height - 1, Math.ceil(centerY + radius));
    let dirtyLeft = this.width;
    let dirtyTop = this.height;
    let dirtyRight = 0;
    let dirtyBottom = 0;
    const radiusSquared = radius * radius;
    const coreSquared = core * core;
    for (let y = minY; y <= maxY; y += 1) {
      for (let x = minX; x <= maxX; x += 1) {
        const dx = x + 0.5 - centerX;
        const dy = y + 0.5 - centerY;
        const distanceSquared = dx * dx + dy * dy;
        if (distanceSquared > radiusSquared) continue;
        const falloff = distanceSquared <= coreSquared || hard === 1
          ? 1
          : clamp((radius - Math.sqrt(distanceSquared)) / (radius - core), 0, 1);
        const index = y * this.width + x;
        const old = this.pixels[index]!;
        const next = erase
          ? Math.round(old * (1 - falloff))
          : Math.max(old, Math.round(falloff * 255));
        if (next === old) continue;
        this.pixels[index] = next;
        this.pixelSum += next - old;
        dirtyLeft = Math.min(dirtyLeft, x);
        dirtyTop = Math.min(dirtyTop, y);
        dirtyRight = Math.max(dirtyRight, x + 1);
        dirtyBottom = Math.max(dirtyBottom, y + 1);
      }
    }
    return dirtyRight === 0
      ? null
      : { x: dirtyLeft, y: dirtyTop, width: dirtyRight - dirtyLeft, height: dirtyBottom - dirtyTop };
  }

  private withAction(rect: MaskRect, mutate: () => void): void {
    const ownsAction = this.pending === null;
    if (ownsAction) this.beginAction();
    this.captureTiles(rect);
    mutate();
    if (ownsAction) this.endAction();
  }

  private captureTiles(rect: MaskRect): void {
    const pending = this.pending;
    if (pending === null) return;
    const firstTileX = Math.floor(rect.x / MASK_HISTORY_TILE_SIZE);
    const firstTileY = Math.floor(rect.y / MASK_HISTORY_TILE_SIZE);
    const lastTileX = Math.floor((rect.x + rect.width - 1) / MASK_HISTORY_TILE_SIZE);
    const lastTileY = Math.floor((rect.y + rect.height - 1) / MASK_HISTORY_TILE_SIZE);
    for (let tileY = firstTileY; tileY <= lastTileY; tileY += 1) {
      for (let tileX = firstTileX; tileX <= lastTileX; tileX += 1) {
        const x = tileX * MASK_HISTORY_TILE_SIZE;
        const y = tileY * MASK_HISTORY_TILE_SIZE;
        const tile = this.clippedRect(
          x,
          y,
          x + MASK_HISTORY_TILE_SIZE,
          y + MASK_HISTORY_TILE_SIZE,
        );
        const key = `${tileX}:${tileY}`;
        if (!pending.has(key)) pending.set(key, { ...tile, before: this.copyRect(tile) });
      }
    }
  }

  private fullRect(): MaskRect {
    return { x: 0, y: 0, width: this.width, height: this.height };
  }

  private clippedRect(left: number, top: number, right: number, bottom: number): MaskRect {
    const x = clamp(left, 0, this.width);
    const y = clamp(top, 0, this.height);
    const edgeX = clamp(right, 0, this.width);
    const edgeY = clamp(bottom, 0, this.height);
    return { x, y, width: Math.max(0, edgeX - x), height: Math.max(0, edgeY - y) };
  }

  private copyRect(rect: MaskRect): Uint8ClampedArray {
    const copy = new Uint8ClampedArray(rect.width * rect.height);
    for (let row = 0; row < rect.height; row += 1) {
      const start = (rect.y + row) * this.width + rect.x;
      copy.set(this.pixels.subarray(start, start + rect.width), row * rect.width);
    }
    return copy;
  }

  private writeRect(rect: MaskRect, values: Uint8ClampedArray, sumDelta: number): void {
    for (let row = 0; row < rect.height; row += 1) {
      const start = (rect.y + row) * this.width + rect.x;
      const from = row * rect.width;
      this.pixels.set(values.subarray(from, from + rect.width), start);
    }
    this.pixelSum += sumDelta;
  }

  private pushAction(action: TileSnapshot[]): void {
    if (action.length === 0) return;
    for (const discarded of this.history.slice(this.cursor)) {
      this.savedHistoryBytes -= actionBytes(discarded);
    }
    this.history = this.history.slice(0, this.cursor);
    this.history.push(action);
    this.savedHistoryBytes += actionBytes(action);
    if (this.history.length > MASK_HISTORY_LIMIT) {
      this.savedHistoryBytes -= actionBytes(this.history.shift()!);
    }
    this.cursor = this.history.length;
  }
}
