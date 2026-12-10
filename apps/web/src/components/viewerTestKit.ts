import type { Size } from "./viewer/viewerZoom";

/**
 * Gives the image viewer's canvas and image the sizes jsdom cannot lay out: the canvas's client size
 * and the image's natural size. Returns a function that puts the originals back.
 */
export function stubViewerGeometry(canvas: Size, image: Size): () => void {
  const restore: (() => void)[] = [];
  const define = (proto: object, property: string, get: (this: HTMLElement) => number) => {
    const original = Object.getOwnPropertyDescriptor(proto, property);
    Object.defineProperty(proto, property, { configurable: true, get });
    restore.push(() => {
      if (original) Object.defineProperty(proto, property, original);
      else Reflect.deleteProperty(proto, property);
    });
  };
  const isCanvas = (element: HTMLElement) => element.classList.contains("gallery-viewer__canvas");
  define(HTMLElement.prototype, "clientWidth", function () { return isCanvas(this) ? canvas.width : 0; });
  define(HTMLElement.prototype, "clientHeight", function () { return isCanvas(this) ? canvas.height : 0; });
  define(HTMLImageElement.prototype, "naturalWidth", () => image.width);
  define(HTMLImageElement.prototype, "naturalHeight", () => image.height);
  return () => { for (const undo of restore.reverse()) undo(); };
}

/** Sends the load event to each viewer image under `root`, as a browser does once it has the file. */
export function loadViewerImages(root: ParentNode): void {
  for (const image of root.querySelectorAll("img.gallery-viewer__picture")) image.dispatchEvent(new Event("load"));
}

/** The view an image's transform shows, as its scale and its top-left corner on the canvas. */
export function shownView(image: HTMLElement): { scale: number; x: number; y: number } {
  const match = /translate\((-?[\d.e-]+)px, (-?[\d.e-]+)px\) scale\(([\d.e-]+)\)/.exec(image.style.transform);
  if (match === null) throw new Error(`No view in transform ${JSON.stringify(image.style.transform)}`);
  return { x: Number(match[1]), y: Number(match[2]), scale: Number(match[3]) };
}
