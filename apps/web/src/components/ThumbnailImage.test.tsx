import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";
import { AppProviders } from "../theme";
import { intersect, observing } from "./intersectionTestKit";
import ThumbnailImage from "./gallery/ThumbnailImage";

let root: Root | undefined;
let container: HTMLDivElement | undefined;
let restoreMatchMedia: (() => void) | null = null;

Object.defineProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT", { configurable: true, value: true });

function tile(src = "/thumb/a.png"): ReactNode {
  return <ThumbnailImage src={src} alt="A tile" fit="cover" radius="sm" className="gallery-tile-image" />;
}

async function render(node: ReactNode): Promise<void> {
  container ??= document.body.appendChild(document.createElement("div"));
  root ??= createRoot(container);
  await act(async () => { root!.render(<AppProviders>{node}</AppProviders>); });
}

/** A window whose `(min-width: 64em)` query matches as `wide` says; `resize` changes it and, by default, tells its listeners. */
function screen64em(wide: boolean) {
  const original = Object.getOwnPropertyDescriptor(window, "matchMedia")!;
  const listeners = new Set<(event: { matches: boolean }) => void>();
  Object.defineProperty(window, "matchMedia", {
    configurable: true,
    value: (media: string) => ({
      get matches() { return media === "(min-width: 64em)" && wide; }, media, onchange: null,
      addListener: () => undefined, removeListener: () => undefined,
      addEventListener: (_: string, listener: (event: { matches: boolean }) => void) => { if (media === "(min-width: 64em)") listeners.add(listener); },
      removeEventListener: (_: string, listener: (event: { matches: boolean }) => void) => { listeners.delete(listener); },
      dispatchEvent: () => false,
    }) as unknown as MediaQueryList,
  });
  restoreMatchMedia = () => Object.defineProperty(window, "matchMedia", original);
  // `notify` false changes the query's result without telling its listeners, as the browser does between its
  // change event and the React render that follows it.
  return async (next: boolean, notify = true) => {
    wide = next;
    if (notify) await act(async () => { for (const listener of [...listeners]) listener({ matches: next }); });
  };
}

const image = () => container!.querySelector("img")!;
const loading = () => [...container!.querySelectorAll("img")].map(img => img.getAttribute("loading"));

afterEach(async () => {
  if (root !== undefined) await act(async () => root!.unmount());
  root = undefined;
  container?.remove();
  container = undefined;
  restoreMatchMedia?.();
  restoreMatchMedia = null;
});

describe("thumbnail preload", () => {
  it("renders the real src lazy while the tile is outside the margin and eager once the observer reports it inside", async () => {
    await render(tile());
    expect(image().getAttribute("src")).toBe("/thumb/a.png");
    expect(image().getAttribute("loading")).toBe("lazy");
    expect(image().getAttribute("alt")).toBe("A tile");
    expect(image().className).toContain("gallery-tile-image");

    await act(async () => { intersect(true); });
    expect(image().getAttribute("src")).toBe("/thumb/a.png");
    expect(image().getAttribute("loading")).toBe("eager");
  });

  it("is eager from the start where there is no IntersectionObserver", async () => {
    Object.defineProperty(globalThis, "IntersectionObserver", { configurable: true, writable: true, value: undefined });
    await render(tile());
    expect(image().getAttribute("src")).toBe("/thumb/a.png");
    expect(image().getAttribute("loading")).toBe("eager");
  });

  it("stays eager when the tile leaves the margin, on a re-render, and when the thumbnail URL changes", async () => {
    await render(tile());
    await act(async () => { intersect(true); });
    expect(loading()).toEqual(["eager"]);

    await act(async () => { intersect(false); });
    expect(loading()).toEqual(["eager"]);

    await render(tile());
    expect(loading()).toEqual(["eager"]);

    await render(tile("/thumb/a.png?size=512"));
    expect(image().getAttribute("src")).toBe("/thumb/a.png?size=512");
    expect(loading()).toEqual(["eager"]);
    expect(observing()).toEqual([]);
  });

  it("observes with a margin of its root's own height above and below, against the window below 64em", async () => {
    await render(tile());
    expect(observing()).toEqual([{ root: null, rootMargin: "100% 0px", targets: [image()] }]);
  });

  it("from 64em observes the gallery column, which scrolls there, with the same margin", async () => {
    screen64em(true);
    await render(<div className="studio-gallery-column">{tile()}</div>);
    expect(observing()).toEqual([{ root: container!.querySelector(".studio-gallery-column"), rootMargin: "100% 0px", targets: [image()] }]);
  });

  it("crossing 64em while mounted observes again against the box that now scrolls, and a tile that has loaded does not", async () => {
    const resize = screen64em(false);
    await render(<div className="studio-gallery-column"><div>{tile()}</div><div>{tile("/thumb/b.png")}</div></div>);
    const column = container!.querySelector(".studio-gallery-column");
    expect(observing().map(observer => observer.root)).toEqual([null, null]);
    await resize(true);
    expect(observing().map(observer => observer.root)).toEqual([column, column]);
    await resize(false);
    expect(observing().map(observer => observer.root)).toEqual([null, null]);

    await act(async () => { intersect(true); });
    expect(loading()).toEqual(["eager", "eager"]);
    // Out of view again, so a new observer would not report these tiles near and disconnect at once.
    await act(async () => { intersect(false); });
    await resize(true);
    expect(observing()).toEqual([]);
  });

  it("stops observing when a tile that has not loaded unmounts", async () => {
    await render(tile());
    expect(observing()).toHaveLength(1);
    await render(null);
    expect(observing()).toEqual([]);
  });

  it("ignores a report from a root that no longer matches the query, between the change and the re-render", async () => {
    const resize = screen64em(false);
    await render(<div className="studio-gallery-column">{tile()}</div>);
    await resize(true, false);
    await act(async () => { intersect(true); });
    expect(loading()).toEqual(["lazy"]);

    await resize(true);
    await act(async () => { intersect(true); });
    expect(loading()).toEqual(["eager"]);
  });
});
