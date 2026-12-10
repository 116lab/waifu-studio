import type { Point, View } from "./viewerZoom";

export function editableTarget(target: EventTarget | null): boolean {
  return target instanceof HTMLElement && (
    target.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName)
  );
}

export type SheetDrag = { pointerId: number; startY: number; startHeight: number; minHeight: number; maxHeight: number; moved: boolean };

// One finger, or the mouse, on the canvas: it pans a zoomed image, and on touch a swipe at fit
// changes the image. `settled` marks a drag that another finger joined, or one left over from a
// pinch: neither taps nor swipes.
export type CanvasDrag = { kind: "drag"; pointerId: number; pointerType: string; start: Point; startView: View | null; zoomed: boolean; moved: boolean; settled: boolean };
// Two fingers: the image zooms about their first midpoint and follows the midpoint as it moves.
export type CanvasPinch = { kind: "pinch"; ids: [number, number]; startDistance: number; startMid: Point; startView: View };
export type CanvasTap = { time: number; point: Point };

export function distance(a: Point, b: Point): number {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

export function midpoint(a: Point, b: Point): Point {
  return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
}

/** An event's position in `element`'s coordinates. */
export function pointIn(element: Element, event: { clientX: number; clientY: number }): Point {
  const rect = element.getBoundingClientRect();
  return { x: event.clientX - rect.left, y: event.clientY - rect.top };
}
