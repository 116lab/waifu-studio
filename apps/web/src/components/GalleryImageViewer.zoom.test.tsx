import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import GalleryImageViewer, { type GalleryViewerEntry } from "./viewer/GalleryImageViewer";
import { AppProviders } from "../theme";
import { makeJob, makeJobImage } from "../test-factories";
import { loadViewerImages, shownView, stubViewerGeometry } from "./viewerTestKit";
import { KEY_PAN_STEP } from "./viewer/viewerZoom";

let root: Root | undefined;
let container: HTMLDivElement | undefined;
let restoreGeometry: (() => void) | undefined;
Object.defineProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT", { configurable: true, value: true });

// The canvas is 800 × 608 and each image 1600 × 1216, so fit is 0.5 with the image filling the canvas
// at (0, 0), and 1:1 leaves 800 px to pan sideways and 608 px up and down.
const CANVAS = { width: 800, height: 608 };
const IMAGE = { width: 1600, height: 1216 };

const multi = makeJob({ id: "zoom-multi", images: [makeJobImage(0, { url: "/jobs/zoom-multi/images/0" }), makeJobImage(1, { url: "/jobs/zoom-multi/images/1" })] });
const single = makeJob({ id: "zoom-single", images: [makeJobImage(0, { url: "/jobs/zoom-single/images/0" })] });
const ENTRIES: GalleryViewerEntry[] = [
  { jobId: multi.id, imageIndex: 0, job: multi },
  { jobId: multi.id, imageIndex: 1, job: multi },
  { jobId: single.id, imageIndex: 0, job: single },
];

function Harness({ start }: { start: number }) {
  const [index, setIndex] = useState(start);
  return <GalleryImageViewer sessionId={1} entries={ENTRIES} index={index} sourceView="all" albums={[]}
    onIndexChange={setIndex} onClose={vi.fn()} onChanged={vi.fn()}
    onTrash={async () => undefined} onRestore={async () => undefined} onDelete={async () => undefined} />;
}

async function renderViewer(start = 0): Promise<void> {
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  await act(async () => {
    root?.render(<AppProviders><Harness start={start} /></AppProviders>);
  });
  await act(async () => { loadViewerImages(document.body); });
}

const dialog = () => document.body.querySelector<HTMLElement>('[role="dialog"]')!;
const canvas = () => dialog().querySelector<HTMLElement>(".gallery-viewer__canvas")!;
const picture = () => dialog().querySelector<HTMLImageElement>("img.gallery-viewer__picture")!;
const content = () => dialog().querySelector<HTMLElement>('[aria-label="Image viewer content"]')!;
const counter = () => /\d+ \/ \d+/.exec(dialog().textContent ?? "")?.[0];
const view = () => shownView(picture());
const zoomText = () => document.getElementById(canvas().getAttribute("aria-describedby") ?? "")?.textContent;

function headerButton(text: string): HTMLButtonElement {
  const button = Array.from(dialog().querySelectorAll<HTMLButtonElement>(".gallery-viewer__actions button")).find(candidate => candidate.textContent === text);
  if (!button) throw new Error(`Expected a ${text} button`);
  return button;
}

/** The image point under a canvas point. */
function imagePointAt(point: { x: number; y: number }) {
  const { scale, x, y } = view();
  return { x: (point.x - x) / scale, y: (point.y - y) / scale };
}

function pointer(type: string, pointerId: number, x: number, y: number, pointerType = "touch") {
  const Constructor = window.PointerEvent ?? MouseEvent;
  canvas().dispatchEvent(new Constructor(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, pointerId, pointerType, button: 0, isPrimary: pointerId === 1 } as PointerEventInit));
}

async function drag(from: { x: number; y: number }, to: { x: number; y: number }, pointerType = "touch") {
  await act(async () => {
    pointer("pointerdown", 1, from.x, from.y, pointerType);
    pointer("pointermove", 1, (from.x + to.x) / 2, (from.y + to.y) / 2, pointerType);
    pointer("pointermove", 1, to.x, to.y, pointerType);
    pointer("pointerup", 1, to.x, to.y, pointerType);
  });
  await act(async () => { loadViewerImages(document.body); });
}

async function key(name: string, target: Element = content()) {
  const event = new KeyboardEvent("keydown", { key: name, bubbles: true, cancelable: true });
  await act(async () => { target.dispatchEvent(event); });
  return event;
}

beforeEach(() => {
  restoreGeometry = stubViewerGeometry(CANVAS, IMAGE);
});

afterEach(async () => {
  if (root) await act(async () => root?.unmount());
  container?.remove();
  root = undefined;
  container = undefined;
  restoreGeometry?.();
  restoreGeometry = undefined;
  vi.unstubAllGlobals();
});

describe("GalleryImageViewer zoom, pan and swipe", () => {
  it("opens at fit with the whole image in the canvas, named as zoom 50%, and a single click does not zoom", async () => {
    await renderViewer();
    expect(view()).toEqual({ scale: 0.5, x: 0, y: 0 });
    expect(canvas().getAttribute("role")).toBe("group");
    expect(canvas().getAttribute("aria-label")).toBe("Image canvas");
    expect(zoomText()).toBe("Zoom 50%");
    // The zoom is read with the canvas, never announced on each change.
    expect(dialog().querySelector('[aria-live]:not([aria-live="off"])')?.textContent ?? "").not.toContain("Zoom");
    expect(headerButton("100%")).toBeDefined();
    await act(async () => { picture().dispatchEvent(new MouseEvent("click", { bubbles: true, clientX: 300, clientY: 200 })); });
    expect(view()).toEqual({ scale: 0.5, x: 0, y: 0 });
  });

  it("zooms with the wheel about the pointer, and the canvas takes the wheel from the page", async () => {
    await renderViewer();
    const point = { x: 300, y: 200 };
    const before = imagePointAt(point);
    const wheel = new WheelEvent("wheel", { deltaY: -100, clientX: point.x, clientY: point.y, bubbles: true, cancelable: true });
    await act(async () => { canvas().dispatchEvent(wheel); });
    expect(wheel.defaultPrevented).toBe(true);
    expect(view().scale).toBeCloseTo(0.5 * Math.exp(0.2));
    expect(imagePointAt(point).x).toBeCloseTo(before.x);
    expect(imagePointAt(point).y).toBeCloseTo(before.y);
    expect(zoomText()).toBe("Zoom 61%");
    expect(headerButton("Fit")).toBeDefined();
    // A trackpad pinch arrives as a wheel with ctrlKey, at a higher rate, about the same point.
    await act(async () => { canvas().dispatchEvent(new WheelEvent("wheel", { deltaY: -20, ctrlKey: true, clientX: point.x, clientY: point.y, bubbles: true, cancelable: true })); });
    expect(view().scale).toBeCloseTo(0.5 * Math.exp(0.2) * Math.exp(0.2));
    expect(imagePointAt(point).x).toBeCloseTo(before.x);
    // Zoom stops at 4× and, zooming out, at fit.
    for (let step = 0; step < 40; step += 1) await act(async () => { canvas().dispatchEvent(new WheelEvent("wheel", { deltaY: -100, clientX: 10, clientY: 10, bubbles: true, cancelable: true })); });
    expect(view().scale).toBe(4);
    for (let step = 0; step < 40; step += 1) await act(async () => { canvas().dispatchEvent(new WheelEvent("wheel", { deltaY: 100, clientX: 10, clientY: 10, bubbles: true, cancelable: true })); });
    expect(view()).toEqual({ scale: 0.5, x: 0, y: 0 });
    expect(headerButton("100%")).toBeDefined();
  });

  it("toggles between fit and 1:1 centred on the point with a double-click", async () => {
    await renderViewer();
    const point = { x: 300, y: 200 };
    const clicked = imagePointAt(point);
    await act(async () => { canvas().dispatchEvent(new MouseEvent("dblclick", { bubbles: true, clientX: point.x, clientY: point.y })); });
    expect(view().scale).toBe(1);
    const centre = imagePointAt({ x: CANVAS.width / 2, y: CANVAS.height / 2 });
    expect(centre.x).toBeCloseTo(clicked.x);
    expect(centre.y).toBeCloseTo(clicked.y);
    expect(zoomText()).toBe("Zoom 100%");
    await act(async () => { canvas().dispatchEvent(new MouseEvent("dblclick", { bubbles: true, clientX: 10, clientY: 10 })); });
    expect(view()).toEqual({ scale: 0.5, x: 0, y: 0 });
  });

  it("toggles between fit and 1:1 about the canvas's centre with the Fit / 100% button", async () => {
    await renderViewer();
    await act(async () => { headerButton("100%").click(); });
    expect(view()).toEqual({ scale: 1, x: -400, y: -304 });
    await act(async () => { headerButton("Fit").click(); });
    expect(view()).toEqual({ scale: 0.5, x: 0, y: 0 });
  });

  it("zooms with + and - about the centre, returns to fit with 0, and arrows pan when zoomed but change the image at fit", async () => {
    await renderViewer();
    expect((await key("+")).defaultPrevented).toBe(true);
    expect(view().scale).toBeCloseTo(0.625);
    const centre = imagePointAt({ x: 400, y: 304 });
    expect(centre.x).toBeCloseTo(800);
    expect(centre.y).toBeCloseTo(608);
    await key("-");
    expect(view()).toEqual({ scale: 0.5, x: 0, y: 0 });
    await key("=");
    await key("+");
    expect(view().scale).toBeCloseTo(0.78125);
    // Zoomed, an arrow shows more of the image on its side and keeps the image.
    const zoomedAt = view();
    await key("ArrowLeft");
    expect(view().x).toBeCloseTo(zoomedAt.x + KEY_PAN_STEP);
    await key("ArrowUp");
    expect(view().y).toBeCloseTo(zoomedAt.y + KEY_PAN_STEP);
    await key("ArrowRight");
    await key("ArrowRight");
    expect(view().x).toBeCloseTo(zoomedAt.x - KEY_PAN_STEP);
    await key("ArrowDown");
    expect(view().y).toBeCloseTo(zoomedAt.y);
    expect(counter()).toBe("1 / 3");
    await key("0");
    expect(view()).toEqual({ scale: 0.5, x: 0, y: 0 });
    // At fit the arrows change the image as before.
    await key("ArrowRight");
    expect(counter()).toBe("2 / 3");
    await key("ArrowLeft");
    expect(counter()).toBe("1 / 3");
    // In a text field none of these keys acts.
    const field = document.createElement("input");
    content().append(field);
    for (const name of ["+", "-", "0", "ArrowRight"]) {
      const event = await key(name, field);
      expect(event.defaultPrevented, name).toBe(false);
    }
    expect(view()).toEqual({ scale: 0.5, x: 0, y: 0 });
    expect(counter()).toBe("1 / 3");
    // Ctrl or ⌘ with + is the browser's own zoom.
    const browserZoom = new KeyboardEvent("keydown", { key: "+", ctrlKey: true, bubbles: true, cancelable: true });
    await act(async () => { content().dispatchEvent(browserZoom); });
    expect(browserZoom.defaultPrevented).toBe(false);
    expect(view().scale).toBe(0.5);
  });

  it("leaves the arrows to the browser with Ctrl, ⌘ or Alt held, at fit and zoomed", async () => {
    await renderViewer();
    const withModifier = async (name: string, modifier: "ctrlKey" | "metaKey" | "altKey") => {
      const event = new KeyboardEvent("keydown", { key: name, [modifier]: true, bubbles: true, cancelable: true });
      await act(async () => { content().dispatchEvent(event); });
      return event;
    };
    for (const modifier of ["ctrlKey", "metaKey", "altKey"] as const) {
      for (const name of ["ArrowRight", "ArrowLeft"]) {
        expect((await withModifier(name, modifier)).defaultPrevented, `${modifier} ${name}`).toBe(false);
      }
    }
    expect(counter()).toBe("1 / 3");
    await act(async () => { headerButton("100%").click(); });
    const zoomedAt = view();
    for (const modifier of ["ctrlKey", "metaKey", "altKey"] as const) {
      for (const name of ["ArrowRight", "ArrowLeft", "ArrowUp", "ArrowDown"]) {
        expect((await withModifier(name, modifier)).defaultPrevented, `${modifier} ${name}`).toBe(false);
      }
    }
    expect(view()).toEqual(zoomedAt);
    expect(counter()).toBe("1 / 3");
  });

  it("keeps the zoom when the canvas changes size without the window resizing, drawn inside the new bounds", async () => {
    const observed: ResizeObserverCallback[] = [];
    vi.stubGlobal("ResizeObserver", class {
      constructor(callback: ResizeObserverCallback) { observed.push(callback); }
      observe() {}
      unobserve() {}
      disconnect() {}
    });
    await renderViewer();
    await act(async () => { headerButton("100%").click(); });
    expect(view()).toEqual({ scale: 1, x: -400, y: -304 });
    // The details closing widens the canvas to 1400 px: the zoom stays, with the image's right edge
    // now at the canvas's right edge instead of past it.
    restoreGeometry?.();
    restoreGeometry = stubViewerGeometry({ width: 1400, height: 608 }, IMAGE);
    await act(async () => { for (const callback of observed) callback([], {} as ResizeObserver); });
    expect(view()).toEqual({ scale: 1, x: -200, y: -304 });
    expect(zoomText()).toBe("Zoom 100%");
    expect(headerButton("Fit")).toBeDefined();
  });

  it("never reads a gesture that a second finger joined as a swipe, even while the image is loading", async () => {
    await renderViewer();
    await key("ArrowRight");
    expect(counter()).toBe("2 / 3");
    // The new image has not loaded, so there is no view to pinch yet.
    expect(picture().style.visibility).toBe("hidden");
    await act(async () => {
      pointer("pointerdown", 1, 600, 300);
      pointer("pointerdown", 2, 300, 300);
      pointer("pointermove", 1, 450, 300);
      pointer("pointerup", 1, 450, 300);
      pointer("pointerup", 2, 300, 300);
    });
    expect(counter()).toBe("2 / 3");
    await act(async () => {
      pointer("pointerdown", 1, 600, 300);
      pointer("pointerdown", 2, 300, 300);
      pointer("pointerup", 2, 300, 300);
      pointer("pointermove", 1, 500, 300);
      pointer("pointermove", 1, 400, 300);
      pointer("pointerup", 1, 400, 300);
    });
    expect(counter()).toBe("2 / 3");
    // A lone finger's swipe still works while the image loads.
    await drag({ x: 600, y: 300 }, { x: 500, y: 300 });
    expect(counter()).toBe("3 / 3");
  });

  it("changes the image with a finger's sideways swipe at fit, but pans when zoomed, and never for a mouse", async () => {
    await renderViewer();
    await drag({ x: 600, y: 300 }, { x: 540, y: 310 });
    expect(counter()).toBe("2 / 3");
    await drag({ x: 200, y: 300 }, { x: 260, y: 300 });
    expect(counter()).toBe("1 / 3");
    // Too short, too steep or down the screen: nothing.
    await drag({ x: 600, y: 300 }, { x: 555, y: 300 });
    await drag({ x: 600, y: 300 }, { x: 500, y: 360 });
    await drag({ x: 400, y: 100 }, { x: 400, y: 500 });
    expect(counter()).toBe("1 / 3");
    // A mouse drag never changes the image.
    await drag({ x: 600, y: 300 }, { x: 300, y: 300 }, "mouse");
    expect(counter()).toBe("1 / 3");
    // Zoomed, the same swipe pans the image and keeps it.
    await act(async () => { headerButton("100%").click(); });
    expect(view()).toEqual({ scale: 1, x: -400, y: -304 });
    await drag({ x: 600, y: 300 }, { x: 500, y: 310 });
    expect(view()).toEqual({ scale: 1, x: -500, y: -294 });
    expect(counter()).toBe("1 / 3");
    // A zoomed mouse drag pans too, and stops at the image's edge.
    await drag({ x: 100, y: 100 }, { x: 900, y: 100 }, "mouse");
    expect(view()).toEqual({ scale: 1, x: 0, y: -294 });
    expect(counter()).toBe("1 / 3");
  });

  it("pinches with two fingers about their midpoint, which neither taps nor swipes", async () => {
    await renderViewer();
    const startMid = { x: 400, y: 300 };
    const under = imagePointAt(startMid);
    await act(async () => {
      pointer("pointerdown", 1, 300, 300);
      pointer("pointerdown", 2, 500, 300);
      pointer("pointermove", 2, 600, 300);
      pointer("pointermove", 1, 350, 300);
      pointer("pointermove", 2, 750, 300);
    });
    // The fingers moved twice as far apart, and their midpoint 100 px to the right.
    expect(view().scale).toBeCloseTo(1);
    const now = imagePointAt({ x: 550, y: 300 });
    expect(now.x).toBeCloseTo(under.x);
    expect(now.y).toBeCloseTo(under.y);
    // Lifting one finger and then the other leaves the zoom, the image and no double tap behind.
    await act(async () => {
      pointer("pointerup", 2, 750, 300);
      pointer("pointermove", 1, 200, 300);
      pointer("pointerup", 1, 200, 300);
    });
    expect(view().scale).toBeCloseTo(1);
    expect(counter()).toBe("1 / 3");
    await act(async () => { pointer("pointerdown", 1, 400, 300); pointer("pointerup", 1, 400, 300); });
    expect(view().scale).toBeCloseTo(1);
    // A pinch back in to fit, then the finger left on the canvas sweeping sideways: still no swipe.
    await act(async () => {
      pointer("pointerdown", 1, 200, 300);
      pointer("pointerdown", 2, 600, 300);
      pointer("pointermove", 1, 350, 300);
      pointer("pointermove", 2, 450, 300);
      pointer("pointerup", 2, 450, 300);
      pointer("pointermove", 1, 250, 300);
      pointer("pointermove", 1, 150, 300);
      pointer("pointerup", 1, 150, 300);
    });
    expect(view()).toEqual({ scale: 0.5, x: 0, y: 0 });
    expect(counter()).toBe("1 / 3");
  });

  it("toggles fit and 1:1 with a finger's double tap, and ignores the dblclick a browser may add", async () => {
    await renderViewer();
    const tap = (x: number, y: number) => { pointer("pointerdown", 1, x, y); pointer("pointerup", 1, x, y); };
    await act(async () => { tap(300, 200); });
    expect(view().scale).toBe(0.5);
    await act(async () => { tap(304, 204); });
    expect(view().scale).toBe(1);
    await act(async () => { canvas().dispatchEvent(new MouseEvent("dblclick", { bubbles: true, clientX: 304, clientY: 204 })); });
    expect(view().scale).toBe(1);
    // Two taps far apart are two single taps.
    await act(async () => { tap(100, 100); tap(400, 400); });
    expect(view().scale).toBe(1);
    await act(async () => { tap(400, 400); });
    expect(view().scale).toBe(0.5);
  });

  it("returns to fit when the image changes, by the arrows, the buttons or the strip", async () => {
    await renderViewer();
    await act(async () => { headerButton("100%").click(); });
    await act(async () => { dialog().querySelector<HTMLButtonElement>('[aria-label="Next image"]')!.click(); });
    expect(counter()).toBe("2 / 3");
    await act(async () => { loadViewerImages(document.body); });
    expect(view()).toEqual({ scale: 0.5, x: 0, y: 0 });
    expect(headerButton("100%")).toBeDefined();
    await act(async () => { headerButton("100%").click(); });
    await act(async () => { dialog().querySelector<HTMLButtonElement>('[aria-label="Image 1 of job zoom-multi"]')!.click(); });
    await act(async () => { loadViewerImages(document.body); });
    expect(picture().getAttribute("src")).toContain("/jobs/zoom-multi/images/0");
    expect(view()).toEqual({ scale: 0.5, x: 0, y: 0 });
    // A new image is hidden until its size is known, so it never shows at the old image's view.
    await act(async () => { headerButton("100%").click(); });
    await key("0");
    await key("ArrowRight");
    await key("ArrowRight");
    expect(counter()).toBe("3 / 3");
    expect(picture().style.visibility).toBe("hidden");
    await act(async () => { loadViewerImages(document.body); });
    expect(view()).toEqual({ scale: 0.5, x: 0, y: 0 });
  });

  it("returns to fit when the window resizes, and cancels a finger's moves on the canvas", async () => {
    await renderViewer();
    await act(async () => { headerButton("100%").click(); });
    restoreGeometry?.();
    restoreGeometry = stubViewerGeometry({ width: 400, height: 608 }, IMAGE);
    await act(async () => { window.dispatchEvent(new Event("resize")); });
    expect(view()).toEqual({ scale: 0.25, x: 0, y: (608 - 304) / 2 });
    // jsdom has no Touch, so the point is a plain object; the modal's scroll lock reads it.
    const touchMove = new TouchEvent("touchmove", { cancelable: true, bubbles: true });
    const point = [{ identifier: 1, target: canvas(), clientX: 200, clientY: 300 }];
    Object.defineProperties(touchMove, { touches: { value: point }, changedTouches: { value: point }, targetTouches: { value: point } });
    canvas().dispatchEvent(touchMove);
    expect(touchMove.defaultPrevented).toBe(true);
  });
});
