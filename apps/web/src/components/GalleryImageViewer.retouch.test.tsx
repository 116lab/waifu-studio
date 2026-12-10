import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import GalleryImageViewer, { type GalleryViewerEntry } from "./viewer/GalleryImageViewer";
import { AppProviders } from "../theme";
import { RetouchOfferedContext } from "./CreateDrawerContext";
import { makeJob, makeJobImage } from "../test-factories";

let root: Root | undefined;
let container: HTMLDivElement | undefined;
Object.defineProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT", { configurable: true, value: true });

async function renderViewer(entry: GalleryViewerEntry, onRetouch: (source: { kind: "image"; job_id: string; index: number }) => void, onUseSource = vi.fn(), retouchOffered = true, onClose = vi.fn()) {
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  await act(async () => {
    root?.render(<AppProviders><RetouchOfferedContext.Provider value={retouchOffered}><GalleryImageViewer
      sessionId={1}
      entries={[entry]}
      index={0}
      sourceView="all"
      albums={[]}
      onIndexChange={vi.fn()}
      onClose={onClose}
      onChanged={vi.fn()}
      onRetouch={onRetouch}
      onUseSource={onUseSource}
      onTrash={async () => undefined}
      onRestore={async () => undefined}
      onDelete={async () => undefined}
    /></RetouchOfferedContext.Provider></AppProviders>);
  });
  return container;
}

afterEach(async () => {
  if (root) await act(async () => root?.unmount());
  container?.remove();
  root = undefined;
  container = undefined;
});

describe("GalleryImageViewer Retouch action", () => {
  it("hands the selected generated image to the Retouch action", async () => {
    const source = makeJob({ id: "gallery-job", images: [makeJobImage(2, { url: "/jobs/gallery-job/images/2" })] });
    const entry: GalleryViewerEntry = { jobId: source.id, imageIndex: 2, job: source };
    const onRetouch = vi.fn();
    const target = await renderViewer(entry, onRetouch);
    await act(async () => {
      document.body.querySelector<HTMLButtonElement>('[aria-label="Retouch image 3"]')?.click();
    });
    expect(onRetouch).toHaveBeenCalledWith({ kind: "image", job_id: "gallery-job", index: 2 });
  });

  it("keeps Use as source alongside Retouch and does not call either until selected", async () => {
    const source = makeJob({ id: "gallery-job", images: [makeJobImage(0)] });
    const onRetouch = vi.fn();
    const onUseSource = vi.fn();
    const target = await renderViewer({ jobId: source.id, imageIndex: 0, job: source }, onRetouch, onUseSource);
    expect(document.body.querySelector('[aria-label="Retouch image 1"]')).not.toBeNull();
    expect(document.body.querySelector('[aria-label="Use as source image (image 1)"]')).not.toBeNull();
    expect(onRetouch).not.toHaveBeenCalled();
    expect(onUseSource).not.toHaveBeenCalled();
  });
});

describe("GalleryImageViewer Retouch when the selected preset cannot retouch", () => {
  afterEach(() => vi.unstubAllGlobals());

  function stubWidth(phone: boolean): void {
    vi.stubGlobal("matchMedia", ((media: string) => ({
      matches: phone && media.includes("max-width: 47.999em"),
      media, onchange: null, addListener: () => undefined, removeListener: () => undefined,
      addEventListener: () => undefined, removeEventListener: () => undefined, dispatchEvent: () => false,
    })) as typeof window.matchMedia);
  }
  const reason = "Retouch needs a preset with a retouch workflow; the one chosen in Create has none.";

  it("leaves the button unavailable with its reason visible, titled and described, and a press neither retouches nor closes", async () => {
    stubWidth(false);
    const source = makeJob({ id: "gallery-job", images: [makeJobImage(0)] });
    const onRetouch = vi.fn();
    const onClose = vi.fn();
    await renderViewer({ jobId: source.id, imageIndex: 0, job: source }, onRetouch, vi.fn(), false, onClose);
    const retouch = document.body.querySelector<HTMLButtonElement>('[aria-label="Retouch image 1"]')!;
    // Unavailable but focusable, so its reason can be reached and announced.
    expect(retouch.getAttribute("aria-disabled")).toBe("true");
    expect(retouch.disabled).toBe(false);
    expect(retouch.getAttribute("title")).toBe(reason);
    const note = document.body.querySelector<HTMLElement>('[data-testid="retouch-unavailable"]')!;
    expect(note.textContent).toBe(reason);
    expect(retouch.getAttribute("aria-describedby")).toBe(note.id);
    await act(async () => { retouch.click(); });
    expect(onRetouch).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
  });

  it("on a phone describes the reason without a line in the collapsed strip, and shows it in the expanded sheet", async () => {
    stubWidth(true);
    const source = makeJob({ id: "phone-job", images: [makeJobImage(0)] });
    const onRetouch = vi.fn();
    await renderViewer({ jobId: source.id, imageIndex: 0, job: source }, onRetouch, vi.fn(), false);
    const retouch = document.body.querySelector<HTMLButtonElement>('[aria-label="Retouch image 1"]')!;
    const strip = document.body.querySelector<HTMLElement>(".gallery-viewer__strip")!;
    // Collapsed: nothing visible is added; a visually hidden element in the strip is what the button is described by.
    expect(document.body.querySelector('[data-testid="retouch-unavailable"]')).toBeNull();
    const described = document.getElementById(retouch.getAttribute("aria-describedby") ?? "")!;
    expect(described.textContent).toBe(reason);
    expect(strip.contains(described)).toBe(true);
    expect(described.className).toContain("mantine-VisuallyHidden-root");
    // The handle row's three icon actions (owner D7) come after them, and add no visible line.
    expect(Array.from(strip.children)).toEqual([strip.querySelector(".gallery-viewer__handle"), retouch, described, strip.querySelector(".gallery-viewer__strip-actions")]);
    expect(retouch.getAttribute("title")).toBe(reason);
    expect(retouch.getAttribute("aria-disabled")).toBe("true");
    await act(async () => { retouch.click(); });
    expect(onRetouch).not.toHaveBeenCalled();
    // Expanded: the reason shows as text in the sheet, hidden from assistive technology so it is not read twice.
    await act(async () => { document.body.querySelector<HTMLButtonElement>(".gallery-viewer__handle")!.click(); });
    const visible = document.body.querySelector<HTMLElement>('[data-testid="retouch-unavailable"]')!;
    expect(visible.textContent).toBe(reason);
    expect(visible.getAttribute("aria-hidden")).toBe("true");
    expect(document.body.querySelector(".gallery-viewer__sheet-body")?.contains(visible)).toBe(true);
  });

  it("offers it as before when the preset can, and shows no reason", async () => {
    stubWidth(false);
    const source = makeJob({ id: "gallery-job", images: [makeJobImage(0)] });
    await renderViewer({ jobId: source.id, imageIndex: 0, job: source }, vi.fn());
    const retouch = document.body.querySelector<HTMLButtonElement>('[aria-label="Retouch image 1"]')!;
    expect(retouch.hasAttribute("aria-disabled")).toBe(false);
    expect(retouch.hasAttribute("title")).toBe(false);
    expect(retouch.hasAttribute("aria-describedby")).toBe(false);
    expect(document.body.querySelector('[data-testid="retouch-unavailable"]')).toBeNull();
  });
});

describe("GalleryImageViewer Retouch on a phone", () => {
  afterEach(() => vi.unstubAllGlobals());

  function stubWidth(phone: boolean): void {
    vi.stubGlobal("matchMedia", ((media: string) => ({
      matches: phone && media.includes("max-width: 47.999em"),
      media,
      onchange: null,
      addListener: () => undefined,
      removeListener: () => undefined,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
      dispatchEvent: () => false,
    })) as typeof window.matchMedia);
  }

  it("stands beside the collapsed sheet's handle, does what the details' Retouch did, and the expanded details hold no second one", async () => {
    stubWidth(true);
    const source = makeJob({ id: "phone-job", images: [makeJobImage(0), makeJobImage(1)] });
    const onRetouch = vi.fn();
    await renderViewer({ jobId: source.id, imageIndex: 1, job: source }, onRetouch);
    const handle = document.body.querySelector<HTMLButtonElement>(".gallery-viewer__handle")!;
    expect(handle.getAttribute("aria-expanded")).toBe("false");
    const retouch = () => Array.from(document.body.querySelectorAll<HTMLButtonElement>('[aria-label="Retouch image 2"]'));
    expect(retouch()).toHaveLength(1);
    expect(retouch()[0]!.parentElement?.classList.contains("gallery-viewer__strip")).toBe(true);
    await act(async () => { handle.click(); });
    expect(handle.getAttribute("aria-expanded")).toBe("true");
    expect(document.body.querySelector(".gallery-viewer__sheet-body")?.textContent).toContain("Use as source image");
    expect(retouch()).toHaveLength(1);
    expect(document.body.querySelector(".gallery-viewer__sheet-body")?.contains(retouch()[0]!)).toBe(false);
    await act(async () => { retouch()[0]!.click(); });
    expect(onRetouch).toHaveBeenCalledWith({ kind: "image", job_id: "phone-job", index: 1 });
  });

  it("is not offered for a job that did not succeed, on a phone as in the details", async () => {
    stubWidth(true);
    const failed = makeJob({ id: "failed-job", state: "failed", images: [] });
    await renderViewer({ jobId: failed.id, imageIndex: null, job: failed }, vi.fn());
    expect(document.body.querySelector(".gallery-viewer__strip")).not.toBeNull();
    expect(document.body.querySelector('[aria-label^="Retouch image"]')).toBeNull();
  });

  it("stays in the details beside the image from 48em, with no strip", async () => {
    stubWidth(false);
    const source = makeJob({ id: "wide-job", images: [makeJobImage(0)] });
    await renderViewer({ jobId: source.id, imageIndex: 0, job: source }, vi.fn());
    expect(document.body.querySelector(".gallery-viewer__strip")).toBeNull();
    const retouch = document.body.querySelector<HTMLButtonElement>('[aria-label="Retouch image 1"]')!;
    expect(retouch.closest('[aria-label="Details"]')).not.toBeNull();
  });
});
