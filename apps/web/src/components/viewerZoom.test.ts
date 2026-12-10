import { describe, expect, it } from "vitest";
import {
  KEY_PAN_STEP, KEY_ZOOM_STEP, MAX_SCALE, SWIPE_DISTANCE, SWIPE_RATIO, clampScale, clampView, fitScale, fitView, isZoomed,
  panBy, swipeDirection, toggleView, wheelZoomFactor, zoomAbout, zoomCentredOn, zoomMoving, zoomPercent, type Point, type View,
} from "./viewer/viewerZoom";

// A portrait image larger than the canvas both ways, and a wide one that only its width overflows.
const portrait = { width: 832, height: 1216 };
const wide = { width: 2400, height: 600 };
// An image twice the canvas's width and height at 1:1, so 1:1 leaves room to move either way.
const large = { width: 1600, height: 1216 };
const canvas = { width: 800, height: 608 };

/** The image point that lies under a canvas point. */
function imagePointAt(view: View, point: Point): Point {
  return { x: (point.x - view.x) / view.scale, y: (point.y - view.y) / view.scale };
}

describe("viewer zoom rules", () => {
  it("fits the whole image, never enlarging a small one past 1:1", () => {
    expect(fitScale(portrait, canvas)).toBe(0.5);
    expect(fitScale(wide, canvas)).toBeCloseTo(1 / 3);
    expect(fitScale({ width: 200, height: 100 }, canvas)).toBe(1);
    // Before either is measured the scale is 1:1, and nothing is divided by zero.
    expect(fitScale({ width: 0, height: 0 }, canvas)).toBe(1);
    expect(fitScale(portrait, { width: 0, height: 0 })).toBe(1);
    const fit = fitView(portrait, canvas);
    expect(fit).toEqual({ scale: 0.5, x: (800 - 416) / 2, y: 0 });
    expect(isZoomed(fit, portrait, canvas)).toBe(false);
  });

  it("clamps the scale between fit and 4× natural size", () => {
    expect(MAX_SCALE).toBe(4);
    expect(clampScale(0.1, 0.5)).toBe(0.5);
    expect(clampScale(2, 0.5)).toBe(2);
    expect(clampScale(9, 0.5)).toBe(4);
    expect(clampScale(0.9, 1)).toBe(1);
    expect(clampView({ scale: 10, x: 0, y: 0 }, portrait, canvas).scale).toBe(4);
    expect(clampView({ scale: 0.01, x: 0, y: 0 }, portrait, canvas)).toEqual(fitView(portrait, canvas));
  });

  it("keeps a zoomed image's edges at or beyond the canvas's, and centres an axis that fits", () => {
    // At 1:1 the wide image overflows sideways only: x runs from 800 − 2400 to 0, y is centred.
    expect(clampView({ scale: 1, x: 500, y: 40 }, wide, canvas)).toEqual({ scale: 1, x: 0, y: 4 });
    expect(clampView({ scale: 1, x: -5000, y: -40 }, wide, canvas)).toEqual({ scale: 1, x: -1600, y: 4 });
    // Its left edge can be reached: the left-most view puts the image's x = 0 at the canvas's.
    const left = panBy({ scale: 1, x: -800, y: 4 }, 10_000, 0, wide, canvas);
    expect(left.x).toBe(0);
    expect(imagePointAt(left, { x: 0, y: 0 }).x).toBe(0);
    const right = panBy(left, -10_000, 0, wide, canvas);
    expect(imagePointAt(right, { x: canvas.width, y: 0 }).x).toBe(wide.width);
    // A pan by the arrow step moves by exactly that much inside the bounds.
    expect(panBy({ scale: 1, x: -800, y: 4 }, KEY_PAN_STEP, 0, wide, canvas).x).toBe(-800 + KEY_PAN_STEP);
  });

  it("zooms about a point, keeping the image point under it where it was", () => {
    const fit = fitView(large, canvas);
    const pointer = { x: 300, y: 200 };
    const before = imagePointAt(fit, pointer);
    const zoomed = zoomAbout(fit, 1, pointer, large, canvas);
    expect(zoomed.scale).toBe(1);
    const after = imagePointAt(zoomed, pointer);
    expect(after.x).toBeCloseTo(before.x);
    expect(after.y).toBeCloseTo(before.y);
    expect(isZoomed(zoomed, large, canvas)).toBe(true);
    // Zooming back out past fit lands on fit, centred, whatever the point.
    expect(zoomAbout(zoomed, 0.1, { x: 10, y: 10 }, large, canvas)).toEqual(fit);
    // Near an edge the bounds win over the point.
    const corner = zoomAbout(fit, 2, { x: 0, y: 0 }, large, canvas);
    expect(corner.x).toBeLessThanOrEqual(0);
    expect(corner.y).toBe(0);
  });

  it("follows a pinch's midpoint while it zooms about where the pinch began", () => {
    const start = { scale: 1, x: -100, y: -200 };
    const from = { x: 400, y: 300 };
    const to = { x: 450, y: 320 };
    const moved = zoomMoving(start, 2, from, to, large, canvas);
    expect(moved.scale).toBe(2);
    const under = imagePointAt(moved, to);
    const was = imagePointAt(start, from);
    expect(under.x).toBeCloseTo(was.x);
    expect(under.y).toBeCloseTo(was.y);
  });

  it("toggles between fit and 1:1 centred on the point, and from any zoom back to fit", () => {
    const fit = fitView(large, canvas);
    const point = { x: 300, y: 200 };
    const actual = toggleView(fit, point, large, canvas);
    expect(actual.scale).toBe(1);
    // The image point that was under the click is now at the canvas's centre.
    const centre = imagePointAt(actual, { x: 400, y: 304 });
    const clicked = imagePointAt(fit, point);
    expect(centre.x).toBeCloseTo(clicked.x);
    expect(centre.y).toBeCloseTo(clicked.y);
    expect(toggleView(actual, point, large, canvas)).toEqual(fit);
    expect(toggleView({ scale: 3, x: -1000, y: -1000 }, point, large, canvas)).toEqual(fit);
    // Near a corner the bounds win over centring.
    const portraitFit = fitView(portrait, canvas);
    expect(zoomCentredOn(portraitFit, 1, { x: 0, y: 0 }, portrait, canvas)).toEqual({ scale: 1, x: 0, y: 0 });
  });

  it("zooms the wheel exponentially, faster for a pinch, and at most a notch per event", () => {
    expect(wheelZoomFactor(-100, 0, false)).toBeCloseTo(Math.exp(0.2));
    expect(wheelZoomFactor(100, 0, false)).toBeCloseTo(Math.exp(-0.2));
    expect(wheelZoomFactor(-100, 0, false) * wheelZoomFactor(100, 0, false)).toBeCloseTo(1);
    expect(wheelZoomFactor(-10, 0, true)).toBeCloseTo(Math.exp(0.1));
    expect(wheelZoomFactor(-3, 1, false)).toBeCloseTo(Math.exp(0.096));
    expect(wheelZoomFactor(-1000, 0, false)).toBeCloseTo(Math.exp(0.2));
    expect(wheelZoomFactor(1, 2, false)).toBeCloseTo(Math.exp(-0.2));
    expect(KEY_ZOOM_STEP).toBe(1.25);
  });

  it("changes the image on a clear, mostly sideways swipe only", () => {
    expect(SWIPE_DISTANCE).toBe(50);
    expect(SWIPE_RATIO).toBe(2);
    expect(swipeDirection(-50, 0)).toBe(1);
    expect(swipeDirection(50, 0)).toBe(-1);
    expect(swipeDirection(-49, 0)).toBe(0);
    expect(swipeDirection(120, 60)).toBe(-1);
    expect(swipeDirection(120, 61)).toBe(0);
    expect(swipeDirection(-120, -61)).toBe(0);
    expect(swipeDirection(10, 300)).toBe(0);
  });

  it("reports the zoom as a whole percentage", () => {
    expect(zoomPercent(1)).toBe(100);
    expect(zoomPercent(0.5)).toBe(50);
    expect(zoomPercent(1 / 3)).toBe(33);
  });
});
