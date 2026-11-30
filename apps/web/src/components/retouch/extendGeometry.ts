import type { Notice } from "../../i18n";

export type ExtensionSide = "left" | "right" | "top" | "bottom";

export type ExtensionInput = {
  width: number;
  height: number;
  side: ExtensionSide;
  amount: number;
};

export type ExtensionGeometry = {
  width: number;
  height: number;
  offsetX: number;
  offsetY: number;
};

export type ExtensionMask = {
  width: number;
  height: number;
  pixels: Uint8Array;
  coverage: number;
};

export const MIN_EXTENSION_AMOUNT = 8;
export const MAX_EXTENSION_AMOUNT = 4096;
export const MAX_EXTENSION_SIDE = 8192;
export const MAX_EXTENSION_PIXELS = 24_000_000;
export const MAX_EXTENDED_IMAGE_BYTES = 8 * 1024 * 1024;

function assertDimension(value: number, label: string): void {
  if (!Number.isInteger(value) || value < 1) {
    throw new RangeError(`${label} must be a positive integer.`);
  }
}

export function extensionGeometry({ width, height, side, amount }: ExtensionInput): ExtensionGeometry {
  assertDimension(width, "Width");
  assertDimension(height, "Height");
  if (!Number.isInteger(amount) || amount < 0) {
    throw new RangeError("Extension amount must be a non-negative integer.");
  }

  switch (side) {
    case "left":
      return { width: width + amount, height, offsetX: amount, offsetY: 0 };
    case "right":
      return { width: width + amount, height, offsetX: 0, offsetY: 0 };
    case "top":
      return { width, height: height + amount, offsetX: 0, offsetY: amount };
    case "bottom":
      return { width, height: height + amount, offsetX: 0, offsetY: 0 };
  }
}

/** Why the extension cannot be applied, as notices; limits are passed as strings so they keep their digits. */
export function extensionLimitReasons(input: ExtensionInput): Notice[] {
  const { width, height } = extensionGeometry(input);
  const reasons: Notice[] = [];
  if (input.amount < MIN_EXTENSION_AMOUNT) {
    reasons.push({ key: "retouch.extend.limit.minAmount", params: { min: String(MIN_EXTENSION_AMOUNT) } });
  }
  if (input.amount > MAX_EXTENSION_AMOUNT) {
    reasons.push({ key: "retouch.extend.limit.maxAmount", params: { max: String(MAX_EXTENSION_AMOUNT) } });
  }
  if (width > MAX_EXTENSION_SIDE) {
    reasons.push({ key: "retouch.extend.limit.width", params: { max: String(MAX_EXTENSION_SIDE) } });
  }
  if (height > MAX_EXTENSION_SIDE) {
    reasons.push({ key: "retouch.extend.limit.height", params: { max: String(MAX_EXTENSION_SIDE) } });
  }
  if (width * height > MAX_EXTENSION_PIXELS) {
    reasons.push({ key: "retouch.extend.limit.pixels", params: { megapixels: String(MAX_EXTENSION_PIXELS / 1_000_000) } });
  }
  return reasons;
}

function bandValue(depth: number, blend: number): number {
  if (blend <= 1) return 255;
  return Math.round(255 * (1 - depth / (blend - 1)));
}

export function buildExtensionMask(
  { width, height, side, amount }: ExtensionInput,
  blend: number,
): ExtensionMask {
  assertDimension(width, "Width");
  assertDimension(height, "Height");
  if (!Number.isInteger(amount) || amount < 1) {
    throw new RangeError("Extension amount must be a positive integer.");
  }
  if (!Number.isInteger(blend) || blend < 0 || blend > 128) {
    throw new RangeError("Blend must be an integer from 0 to 128.");
  }

  const geometry = extensionGeometry({ width, height, side, amount });
  const pixels = new Uint8Array(geometry.width * geometry.height);
  let sum = 0;
  const write = (x: number, y: number, value: number) => {
    const index = y * geometry.width + x;
    pixels[index] = value;
  };

  if (side === "left" || side === "right") {
    const stripStart = side === "left" ? 0 : width;
    for (let y = 0; y < height; y += 1) {
      pixels.fill(255, y * geometry.width + stripStart, y * geometry.width + stripStart + amount);
      if (blend === 0) continue;
      for (let depth = 0; depth < Math.min(blend, width); depth += 1) {
        const x = side === "left"
          ? amount + depth
          : width - Math.min(blend, width) + depth;
        const value = side === "left"
          ? bandValue(depth, blend)
          : bandValue(Math.min(blend, width) - depth - 1, blend);
        write(x, y, value);
      }
    }
  } else {
    const stripStart = side === "top" ? 0 : height;
    for (let y = 0; y < amount; y += 1) {
      const row = side === "top" ? y : height + y;
      pixels.fill(255, row * geometry.width, (row + 1) * geometry.width);
    }
    if (blend > 0) {
      for (let depth = 0; depth < Math.min(blend, height); depth += 1) {
        const y = side === "top"
          ? stripStart + amount + depth
          : height - Math.min(blend, height) + depth;
        const value = side === "top"
          ? bandValue(depth, blend)
          : bandValue(Math.min(blend, height) - depth - 1, blend);
        for (let x = 0; x < width; x += 1) write(x, y, value);
      }
    }
  }

  for (const value of pixels) sum += value;
  return {
    width: geometry.width,
    height: geometry.height,
    pixels,
    coverage: sum === 0 ? 0 : (sum / (pixels.length * 255)) * 100,
  };
}
