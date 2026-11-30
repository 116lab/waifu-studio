import { useRef, useState, type MouseEvent as ReactMouseEvent, type PointerEvent as ReactPointerEvent } from "react";
import {
  DOUBLE_TAP_DISTANCE, DOUBLE_TAP_TIME, TAP_SLOP, clampView, fitView, isZoomed, panBy,
  swipeDirection, toggleView, zoomAbout, zoomMoving, type Point, type Size, type View,
} from "./viewerZoom";
import { distance, midpoint, pointIn, type CanvasDrag, type CanvasPinch, type CanvasTap } from "./viewerGestures";

/**
 * The zoomed view of the image shown, the canvas it is laid out in, and the pointer handlers that pan,
 * pinch and double-tap it. It owns state and handlers only; the viewer's effects, which read it, stay in
 * the viewer. A swipe at fit changes the image through `step`.
 */
export function useViewerZoom(step: (direction: -1 | 1) => void) {
  // The zoomed view, or null at fit, which follows the canvas and the image as they are measured.
  const [zoom, setZoom] = useState<View | null>(null);
  const [canvas, setCanvas] = useState<HTMLDivElement | null>(null);
  const [canvasSize, setCanvasSize] = useState<Size>({ width: 0, height: 0 });
  const measuredCanvas = useRef<Size>({ width: 0, height: 0 });
  // The natural size of the image last loaded, with its URL, so another image's size is never used.
  const [natural, setNatural] = useState<{ url: string; size: Size } | null>(null);
  const imageRef = useRef<HTMLImageElement | null>(null);
  const pointers = useRef(new Map<number, Point>());
  const gesture = useRef<CanvasDrag | CanvasPinch | null>(null);
  const lastTap = useRef<CanvasTap | null>(null);
  const lastPointerType = useRef<string | null>(null);
  // The zoom as last set and the image and canvas sizes of the last render, which input handlers read:
  // React need not render between two pointer events, so its state may not show the last one yet.
  const zoomRef = useRef<View | null>(null);
  const geometry = useRef<{ image: Size; canvas: Size } | null>(null);

  function applyZoom(next: View | null) {
    zoomRef.current = next;
    setZoom(next);
  }

  /** The view shown now, with the sizes it is for, or null while the image or the canvas is unmeasured. */
  function liveView(): { view: View; image: Size; canvas: Size } | null {
    const sizes = geometry.current;
    if (sizes === null) return null;
    const view = zoomRef.current === null ? fitView(sizes.image, sizes.canvas) : clampView(zoomRef.current, sizes.image, sizes.canvas);
    return { view, ...sizes };
  }

  /** Shows `next`, or fit when it is no larger than fit. */
  function showView(next: View, image: Size, canvasArea: Size) {
    applyZoom(isZoomed(next, image, canvasArea) ? next : null);
  }

  /** Zooms by `factor` about the canvas's centre. */
  function zoomFromCentre(factor: number) {
    const live = liveView();
    if (live === null) return;
    const centre = { x: live.canvas.width / 2, y: live.canvas.height / 2 };
    showView(zoomAbout(live.view, live.view.scale * factor, centre, live.image, live.canvas), live.image, live.canvas);
  }

  /** The Fit / 100% button: fit when zoomed, else 1:1 about the canvas's centre. */
  function toggleFromCentre() {
    const live = liveView();
    if (live === null) return;
    const centre = { x: live.canvas.width / 2, y: live.canvas.height / 2 };
    showView(toggleView(live.view, centre, live.image, live.canvas), live.image, live.canvas);
  }

  function onCanvasPointerDown(event: ReactPointerEvent<HTMLDivElement>) {
    lastPointerType.current = event.pointerType;
    if (event.pointerType === "mouse" && event.button !== 0) return;
    const live = liveView();
    const point = pointIn(event.currentTarget, event);
    pointers.current.set(event.pointerId, point);
    event.currentTarget.setPointerCapture?.(event.pointerId);
    const current = gesture.current;
    if (pointers.current.size === 1) {
      // An image still loading has no view yet, but a swipe can already move on from it.
      gesture.current = {
        kind: "drag", pointerId: event.pointerId, pointerType: event.pointerType, start: point, startView: live?.view ?? null,
        zoomed: live !== null && isZoomed(live.view, live.image, live.canvas), moved: false, settled: false,
      };
    } else if (current?.kind === "drag") {
      // A gesture with a second finger is never a tap or a swipe, even while the image is loading and
      // there is no view to pinch yet; with a view, the two fingers pinch about their first midpoint.
      current.settled = true;
      lastTap.current = null;
      const first = pointers.current.get(current.pointerId);
      if (pointers.current.size !== 2 || event.pointerType === "mouse" || live === null || first === undefined) return;
      gesture.current = { kind: "pinch", ids: [current.pointerId, event.pointerId], startDistance: Math.max(1, distance(first, point)), startMid: midpoint(first, point), startView: live.view };
    }
  }

  function onCanvasPointerMove(event: ReactPointerEvent<HTMLDivElement>) {
    const current = gesture.current;
    if (current === null || !pointers.current.has(event.pointerId)) return;
    const point = pointIn(event.currentTarget, event);
    pointers.current.set(event.pointerId, point);
    const sizes = geometry.current;
    if (current.kind === "pinch") {
      const [a, b] = current.ids.map(id => pointers.current.get(id));
      if (a === undefined || b === undefined || sizes === null) return;
      const scale = current.startView.scale * distance(a, b) / current.startDistance;
      showView(zoomMoving(current.startView, scale, current.startMid, midpoint(a, b), sizes.image, sizes.canvas), sizes.image, sizes.canvas);
      return;
    }
    if (current.pointerId !== event.pointerId) return;
    const dx = point.x - current.start.x;
    const dy = point.y - current.start.y;
    if (!current.moved && Math.hypot(dx, dy) < TAP_SLOP) return;
    current.moved = true;
    if (current.zoomed && current.startView !== null && sizes !== null) applyZoom(panBy(current.startView, dx, dy, sizes.image, sizes.canvas));
  }

  function onCanvasPointerEnd(event: ReactPointerEvent<HTMLDivElement>) {
    if (!pointers.current.has(event.pointerId)) return;
    const point = pointIn(event.currentTarget, event);
    pointers.current.delete(event.pointerId);
    const current = gesture.current;
    if (current === null) return;
    if (current.kind === "pinch") {
      // The finger left on the canvas goes on panning from where the pinch left the image; lifting
      // it is neither a tap nor a swipe.
      const [remainingId] = [...pointers.current.keys()];
      const remaining = remainingId === undefined ? undefined : pointers.current.get(remainingId);
      const live = liveView();
      gesture.current = remainingId === undefined || remaining === undefined || live === null ? null : {
        kind: "drag", pointerId: remainingId, pointerType: "touch", start: remaining, startView: live.view,
        zoomed: isZoomed(live.view, live.image, live.canvas), moved: true, settled: true,
      };
      return;
    }
    if (current.pointerId !== event.pointerId) return;
    gesture.current = null;
    if (event.type === "pointercancel" || current.settled) return;
    if (!current.moved) {
      // A mouse's double-click arrives as its own event; a finger's or a pen's is two taps.
      const live = liveView();
      if (current.pointerType === "mouse" || live === null) return;
      const previous = lastTap.current;
      if (previous !== null && event.timeStamp - previous.time <= DOUBLE_TAP_TIME && distance(previous.point, point) <= DOUBLE_TAP_DISTANCE) {
        lastTap.current = null;
        showView(toggleView(live.view, point, live.image, live.canvas), live.image, live.canvas);
      } else {
        lastTap.current = { time: event.timeStamp, point };
      }
      return;
    }
    // Only a finger's swipe at fit changes the image; a zoomed drag has panned, and a mouse never swipes.
    if (current.pointerType !== "touch" || current.zoomed) return;
    const direction = swipeDirection(point.x - current.start.x, point.y - current.start.y);
    if (direction !== 0) step(direction);
  }

  function onCanvasDoubleClick(event: ReactMouseEvent<HTMLDivElement>) {
    // Touch double taps are handled from their pointer events; a browser may still send a dblclick.
    if (lastPointerType.current !== null && lastPointerType.current !== "mouse") return;
    const live = liveView();
    if (live === null) return;
    showView(toggleView(live.view, pointIn(event.currentTarget, event), live.image, live.canvas), live.image, live.canvas);
  }

  return {
    zoom, canvas, setCanvas, canvasSize, setCanvasSize, measuredCanvas, natural, setNatural, imageRef, geometry,
    applyZoom, liveView, showView, zoomFromCentre, toggleFromCentre,
    onCanvasPointerDown, onCanvasPointerMove, onCanvasPointerEnd, onCanvasDoubleClick,
  };
}
