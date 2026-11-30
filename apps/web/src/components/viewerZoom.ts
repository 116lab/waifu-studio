// The image viewer's zoom, pan and swipe rules. A view places the image's natural pixels on the
// canvas: `scale` is CSS pixels per image pixel, so 1 is 1:1, and `x`, `y` are where the image's
// top-left corner lies from the canvas's, in CSS pixels.

export type Size = { width: number; height: number };
export type Point = { x: number; y: number };
export type View = { scale: number; x: number; y: number };

/** Zoom goes up to 4× the image's natural size. */
export const MAX_SCALE = 4;
/** `+` and `-` zoom in and out by this factor. */
export const KEY_ZOOM_STEP = 1.25;
/** An arrow key pans a zoomed image by this many CSS pixels. */
export const KEY_PAN_STEP = 64;
/** A swipe must move at least this far sideways. */
export const SWIPE_DISTANCE = 50;
/** A swipe must move at least this many times as far sideways as up or down. */
export const SWIPE_RATIO = 2;
/** A pointer that moves less than this is a tap, not a drag. */
export const TAP_SLOP = 10;
/** Two taps this close in time, in milliseconds, and in CSS pixels make a double tap. */
export const DOUBLE_TAP_TIME = 300;
export const DOUBLE_TAP_DISTANCE = 24;

// Wheel zoom is exponential in the wheel's travel, so steps in and out cancel. A trackpad pinch
// (`ctrlKey`) sends small deltas, so it is read at a higher rate than a mouse wheel's notches of
// about 100 px, and one event never zooms by more than its delta clamped to a notch.
const WHEEL_RATE = 0.002;
const PINCH_WHEEL_RATE = 0.01;
const WHEEL_DELTA_LIMIT = 100;
const LINE_HEIGHT = 16;
const PAGE_HEIGHT = 800;

const EPSILON = 1e-6;

/** The scale that shows the whole image in the canvas; a small image is not enlarged past 1:1. */
export function fitScale(image: Size, canvas: Size): number {
  if (image.width <= 0 || image.height <= 0 || canvas.width <= 0 || canvas.height <= 0) return 1;
  return Math.min(1, canvas.width / image.width, canvas.height / image.height);
}

/** A scale kept between fit, which is never above 1:1, and 4× natural size. */
export function clampScale(scale: number, fit: number): number {
  return Math.min(MAX_SCALE, Math.max(fit, scale));
}

function clampAxis(offset: number, extent: number, room: number): number {
  // An image narrower than the canvas is centred; a wider one may move only until an edge meets
  // the canvas's edge, so every part of it can be reached and none of the canvas is left empty.
  if (extent <= room) return (room - extent) / 2;
  return Math.min(0, Math.max(room - extent, offset));
}

/** The view with its scale clamped and its offset kept inside the image's bounds. */
export function clampView(view: View, image: Size, canvas: Size): View {
  const scale = clampScale(view.scale, fitScale(image, canvas));
  return {
    scale,
    x: clampAxis(view.x, image.width * scale, canvas.width),
    y: clampAxis(view.y, image.height * scale, canvas.height),
  };
}

/** The whole image, centred. */
export function fitView(image: Size, canvas: Size): View {
  return clampView({ scale: fitScale(image, canvas), x: 0, y: 0 }, image, canvas);
}

/** Whether a view is larger than fit. */
export function isZoomed(view: View, image: Size, canvas: Size): boolean {
  return view.scale > fitScale(image, canvas) + EPSILON;
}

/**
 * Zooms to `scale` and moves the image point that lay under `from` to `to` (canvas coordinates),
 * as far as the bounds allow. A pinch zooms about its starting midpoint and follows the midpoint.
 */
export function zoomMoving(view: View, scale: number, from: Point, to: Point, image: Size, canvas: Size): View {
  const next = clampScale(scale, fitScale(image, canvas));
  const imageX = (from.x - view.x) / view.scale;
  const imageY = (from.y - view.y) / view.scale;
  return clampView({ scale: next, x: to.x - imageX * next, y: to.y - imageY * next }, image, canvas);
}

/** Zooms to `scale` keeping the image point under `point` where it is. */
export function zoomAbout(view: View, scale: number, point: Point, image: Size, canvas: Size): View {
  return zoomMoving(view, scale, point, point, image, canvas);
}

/** Zooms to `scale` with the image point under `point` moved to the canvas's centre. */
export function zoomCentredOn(view: View, scale: number, point: Point, image: Size, canvas: Size): View {
  return zoomMoving(view, scale, point, { x: canvas.width / 2, y: canvas.height / 2 }, image, canvas);
}

/** Moves the image by `dx`, `dy`, within its bounds. */
export function panBy(view: View, dx: number, dy: number, image: Size, canvas: Size): View {
  return clampView({ scale: view.scale, x: view.x + dx, y: view.y + dy }, image, canvas);
}

/** Double-click, double-tap and the Fit / 100% button: a zoomed view goes to fit, else to 1:1 centred on `point`. */
export function toggleView(view: View, point: Point, image: Size, canvas: Size): View {
  if (isZoomed(view, image, canvas)) return fitView(image, canvas);
  return zoomCentredOn(view, 1, point, image, canvas);
}

/** The factor one wheel event zooms by: above 1 zooms in (wheel up), below 1 zooms out. */
export function wheelZoomFactor(deltaY: number, deltaMode: number, ctrlKey: boolean): number {
  const pixels = deltaMode === 1 ? deltaY * LINE_HEIGHT : deltaMode === 2 ? deltaY * PAGE_HEIGHT : deltaY;
  const travel = Math.max(-WHEEL_DELTA_LIMIT, Math.min(WHEEL_DELTA_LIMIT, pixels));
  return Math.exp(-travel * (ctrlKey ? PINCH_WHEEL_RATE : WHEEL_RATE));
}

/**
 * What a one-finger swipe that moved `dx`, `dy` does: -1 for the previous image (a swipe to the
 * right), 1 for the next (to the left), 0 for nothing.
 */
export function swipeDirection(dx: number, dy: number): -1 | 0 | 1 {
  if (Math.abs(dx) < SWIPE_DISTANCE || Math.abs(dx) < SWIPE_RATIO * Math.abs(dy)) return 0;
  return dx < 0 ? 1 : -1;
}

/** The zoom shown to assistive technology, as a whole percentage of natural size. */
export function zoomPercent(scale: number): number {
  return Math.round(scale * 100);
}
