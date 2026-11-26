import type { MessageKey, Notice } from "../../i18n";

export type DimensionBounds = {
  default: number;
  min: number | null;
  max: number | null;
};

export type ImageSizeBounds = {
  width: DimensionBounds;
  height: DimensionBounds;
};

export type DimensionValue = number | string;

export type ImageDimensions = {
  width: number;
  height: number;
};

export type Orientation = "portrait" | "landscape";

export type AspectOption = {
  id: string;
  label: string;
  ratio: number;
};

export type AspectChip = AspectOption & {
  size: ImageDimensions | null;
};

const MULTIPLE = 64;
const MIN_AREA_RATIO = 0.88;
const MAX_AREA_RATIO = 1.12;
const DISTANCE_TOLERANCE = 1e-12;

const PORTRAIT_ASPECTS: AspectOption[] = [
  { id: "square", label: "1:1", ratio: 1 },
  { id: "three-four", label: "3:4", ratio: 3 / 4 },
  { id: "two-three", label: "2:3", ratio: 2 / 3 },
  { id: "nine-sixteen", label: "9:16", ratio: 9 / 16 },
];

const LANDSCAPE_ASPECTS: AspectOption[] = [
  { id: "four-three", label: "4:3", ratio: 4 / 3 },
  { id: "three-two", label: "3:2", ratio: 3 / 2 },
  { id: "sixteen-nine", label: "16:9", ratio: 16 / 9 },
];

function floorMultiple(value: number): number {
  return Math.floor(value / MULTIPLE + Number.EPSILON) * MULTIPLE;
}

export function aspectSize(
  bounds: ImageSizeBounds,
  ratio: number,
): ImageDimensions | null {
  const budget = bounds.width.default * bounds.height.default;
  if (!Number.isFinite(budget) || budget <= 0 || !Number.isFinite(ratio) || ratio <= 0) {
    return null;
  }

  const maxArea = budget * MAX_AREA_RATIO;
  const minArea = budget * MIN_AREA_RATIO;
  const idealWidth = Math.sqrt(budget * ratio);
  const idealHeight = Math.sqrt(budget / ratio);
  const maxWidth = floorMultiple(maxArea / MULTIPLE);
  let best: ImageDimensions | null = null;
  let bestDistance = Number.POSITIVE_INFINITY;

  // Match the ideal ratio and pixel budget by minimizing dimension distance; ties use the smaller width, then height.
  for (let width = MULTIPLE; width <= maxWidth; width += MULTIPLE) {
    const minHeightForArea = Math.ceil(minArea / (width * MULTIPLE)) * MULTIPLE;
    const maxHeightForArea = floorMultiple(maxArea / width);
    const lowHeight = Math.max(MULTIPLE, minHeightForArea);
    const highHeight = maxHeightForArea;
    if (lowHeight > highHeight) continue;

    for (let height = lowHeight; height <= highHeight; height += MULTIPLE) {
      const area = width * height;
      if (area < minArea || area > maxArea) continue;
      const distance = (width - idealWidth) ** 2 + (height - idealHeight) ** 2;
      const distanceIsBetter = distance < bestDistance - DISTANCE_TOLERANCE;
      const distanceTies = Math.abs(distance - bestDistance) <= DISTANCE_TOLERANCE;
      const dimensionsTieBreak = best !== null
        && (width < best.width || (width === best.width && height < best.height));
      if (
        best === null
        || distanceIsBetter
        || (distanceTies && dimensionsTieBreak)
      ) {
        best = { width, height };
        bestDistance = distance;
      }
    }
  }

  if (best === null) return null;
  const withinBounds = (value: number, dimension: DimensionBounds) =>
    (dimension.min === null || value >= dimension.min)
    && (dimension.max === null || value <= dimension.max);
  return withinBounds(best.width, bounds.width) && withinBounds(best.height, bounds.height)
    ? best
    : null;
}

export function aspectChips(
  bounds: ImageSizeBounds,
  orientation: Orientation,
): AspectChip[] {
  const aspects = orientation === "portrait" ? PORTRAIT_ASPECTS : LANDSCAPE_ASPECTS;
  return aspects.map((aspect) => ({
    ...aspect,
    size: aspectSize(bounds, aspect.ratio),
  }));
}

/** Why a width or height cannot be used, as a notice that names the dimension; null when it can. */
export function dimensionError(
  value: DimensionValue,
  label: MessageKey,
  bounds: DimensionBounds,
): Notice | null {
  const params = { label: { key: label } };
  if (typeof value === "string" && value.trim() === "") {
    return { key: "generate.size.required", params };
  }
  const numeric = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(numeric) || !Number.isInteger(numeric)) {
    return { key: "generate.size.integer", params };
  }
  if (numeric % 8 !== 0) {
    return { key: "generate.size.multiple", params };
  }
  // Bounds are dimensions, passed as strings so they gain no group separators.
  if (bounds.min !== null && numeric < bounds.min) {
    return { key: "generate.size.min", params: { ...params, min: String(bounds.min) } };
  }
  if (bounds.max !== null && numeric > bounds.max) {
    return { key: "generate.size.max", params: { ...params, max: String(bounds.max) } };
  }
  return null;
}

export function imageSizeError(
  value: { width: DimensionValue; height: DimensionValue },
  bounds: ImageSizeBounds,
): { width: Notice | null; height: Notice | null } {
  return {
    width: dimensionError(value.width, "generate.size.width", bounds.width),
    height: dimensionError(value.height, "generate.size.height", bounds.height),
  };
}
