import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AppProviders } from "../../theme";
import { MaskEditor } from "./MaskEditor";

let root: Root | undefined;
let container: HTMLDivElement | undefined;
let originalGetContext: PropertyDescriptor | undefined;
let originalToBlob: PropertyDescriptor | undefined;
let originalRect: PropertyDescriptor | undefined;
let exportCall: ReturnType<typeof vi.fn>;
let requestFrame: ReturnType<typeof vi.fn>;
const frames = new Map<number, FrameRequestCallback>();
let nextFrame = 0;

Object.defineProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT", { configurable: true, value: true });

const context = {
  createImageData: vi.fn((width: number, height: number) => ({ data: new Uint8ClampedArray(width * height * 4), width, height })),
  drawImage: vi.fn(),
  getImageData: vi.fn((_x: number, _y: number, width: number, height: number) => {
    const data = new Uint8ClampedArray(width * height * 4);
    data[0] = 255;
    data[3] = 255;
    return { data, width, height };
  }),
  putImageData: vi.fn((..._args: unknown[]) => {}),
};

class FakeImage {
  static naturalSize = { width: 100, height: 100 };
  naturalWidth = FakeImage.naturalSize.width;
  naturalHeight = FakeImage.naturalSize.height;
  onload: ((event: Event) => void) | null = null;
  onerror: ((event: Event) => void) | null = null;
  private value = "";

  set src(value: string) {
    this.value = value;
    queueMicrotask(() => this.onload?.call(this, new Event("load")));
  }

  get src() { return this.value; }
}

function pointer(type: string, values: Record<string, number | string>) {
  const event = new Event(type, { bubbles: true, cancelable: true });
  for (const [key, value] of Object.entries(values)) Object.defineProperty(event, key, { value });
  return event;
}

async function flushFrames(): Promise<void> {
  const callbacks = [...frames.values()];
  frames.clear();
  await act(async () => {
    for (const callback of callbacks) callback(0);
  });
}

async function renderEditor(initialMaskUrl: string | null = null, size = { width: 100, height: 100 }) {
  FakeImage.naturalSize = size;
  const expectedWidth = Math.min(size.width, 2048);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  const onDone = vi.fn();
  const onCancel = vi.fn();
  await act(async () => {
    root?.render(<AppProviders><MaskEditor opened sourceUrl="/jobs/source-job/images/0" initialMaskUrl={initialMaskUrl} onDone={onDone} onCancel={onCancel} /></AppProviders>);
  });
  await vi.waitFor(() => expect(document.body.querySelector<HTMLCanvasElement>('[aria-label="Mask canvas"]')?.width).toBe(expectedWidth));
  return { target: document.body as unknown as HTMLDivElement, onDone, onCancel };
}

function drawingCanvas(target: HTMLDivElement): HTMLCanvasElement {
  const canvas = target.querySelector<HTMLCanvasElement>('[aria-label="Mask canvas"]');
  if (canvas === null) throw new Error("Expected the mask drawing canvas");
  return canvas;
}

beforeEach(() => {
  originalGetContext = Object.getOwnPropertyDescriptor(HTMLCanvasElement.prototype, "getContext");
  originalToBlob = Object.getOwnPropertyDescriptor(HTMLCanvasElement.prototype, "toBlob");
  originalRect = Object.getOwnPropertyDescriptor(HTMLCanvasElement.prototype, "getBoundingClientRect");
  Object.defineProperty(HTMLCanvasElement.prototype, "getContext", {
    configurable: true,
    value: () => context,
  });
  exportCall = vi.fn((callback: BlobCallback) => callback(new Blob(["gray-mask"], { type: "image/png" })));
  Object.defineProperty(HTMLCanvasElement.prototype, "toBlob", {
    configurable: true,
    value: exportCall,
  });
  Object.defineProperty(HTMLCanvasElement.prototype, "getBoundingClientRect", {
    configurable: true,
    value: () => ({ left: 0, top: 0, right: 100, bottom: 100, width: 100, height: 100, x: 0, y: 0, toJSON: () => ({}) }),
  });
  vi.stubGlobal("Image", FakeImage);
  frames.clear();
  nextFrame = 0;
  requestFrame = vi.fn((callback: FrameRequestCallback) => {
    const id = ++nextFrame;
    frames.set(id, callback);
    return id;
  });
  vi.stubGlobal("requestAnimationFrame", requestFrame);
  vi.stubGlobal("cancelAnimationFrame", vi.fn((id: number) => { frames.delete(id); }));
});

afterEach(async () => {
  if (root) await act(async () => root?.unmount());
  container?.remove();
  root = undefined;
  container = undefined;
  FakeImage.naturalSize = { width: 100, height: 100 };
  vi.unstubAllGlobals();
  for (const [key, descriptor] of [
    ["getContext", originalGetContext],
    ["toBlob", originalToBlob],
    ["getBoundingClientRect", originalRect],
  ] as const) {
    if (descriptor === undefined) Reflect.deleteProperty(HTMLCanvasElement.prototype, key);
    else Object.defineProperty(HTMLCanvasElement.prototype, key, descriptor);
  }
  vi.clearAllMocks();
  frames.clear();
});

describe("MaskEditor canvas interaction", () => {
  it("paints through pointer events and exports a PNG blob with coverage", async () => {
    const { target, onDone } = await renderEditor();
    const canvas = drawingCanvas(target);
    await act(async () => {
      canvas.dispatchEvent(pointer("pointerdown", { pointerId: 1, clientX: 50, clientY: 50, button: 0 }));
      canvas.dispatchEvent(pointer("pointermove", { pointerId: 1, clientX: 60, clientY: 50, button: 0 }));
      canvas.dispatchEvent(pointer("pointerup", { pointerId: 1, clientX: 60, clientY: 50, button: 0 }));
    });
    const done = [...target.querySelectorAll<HTMLButtonElement>("button")].find((button) => button.textContent === "Done");
    expect(done?.disabled).toBe(false);
    await act(async () => done?.click());
    expect(exportCall).toHaveBeenCalledWith(expect.any(Function), "image/png");
    expect(onDone).toHaveBeenCalledWith(expect.objectContaining({ type: "image/png" }), expect.any(Number));
    expect(onDone.mock.calls[0]?.[1]).toBeGreaterThan(0);
    const exportedPixels = (context.putImageData.mock.calls.at(-1)?.[0] as { data: Uint8ClampedArray } | undefined)?.data;
    expect(exportedPixels).toBeDefined();
    for (let index = 0; index < (exportedPixels?.length ?? 0); index += 4) {
      expect(exportedPixels?.[index]).toBe(exportedPixels?.[index + 1]);
      expect(exportedPixels?.[index]).toBe(exportedPixels?.[index + 2]);
      expect(exportedPixels?.[index + 3]).toBe(255);
    }
  });

  it("undoes a drag and blocks export while the mask is empty", async () => {
    const { target } = await renderEditor();
    const canvas = drawingCanvas(target);
    await act(async () => {
      canvas.dispatchEvent(pointer("pointerdown", { pointerId: 4, clientX: 50, clientY: 50, button: 0 }));
      canvas.dispatchEvent(pointer("pointerup", { pointerId: 4, clientX: 50, clientY: 50, button: 0 }));
    });
    const undo = [...target.querySelectorAll<HTMLButtonElement>("button")].find((button) => button.textContent === "Undo");
    await act(async () => undo?.click());
    expect(target.textContent).toContain("Paint something first.");
    const invert = [...target.querySelectorAll<HTMLButtonElement>("button")].find((button) => button.textContent === "Invert");
    await act(async () => invert?.click());
    expect(target.textContent).toContain("100.0% painted");
    const clear = [...target.querySelectorAll<HTMLButtonElement>("button")].find((button) => button.textContent === "Clear");
    await act(async () => clear?.click());
    expect(target.textContent).toContain("Paint something first.");
    const overlay = [...target.querySelectorAll<HTMLButtonElement>("button")].find((button) => button.textContent === "Overlay");
    await act(async () => overlay?.click());
    expect(overlay?.getAttribute("aria-pressed")).toBe("false");
    const done = [...target.querySelectorAll<HTMLButtonElement>("button")].find((button) => button.textContent === "Done");
    expect(done?.disabled).toBe(true);
    expect(exportCall).not.toHaveBeenCalled();
  });

  it("loads an initial mask onto the working canvas", async () => {
    const { target } = await renderEditor("/jobs/old-job/mask");
    const done = [...target.querySelectorAll<HTMLButtonElement>("button")].find((button) => button.textContent === "Done");
    expect(done?.disabled).toBe(false);
    expect(context.getImageData).toHaveBeenCalled();
  });

  it("caps the working size at 2048 pixels and never upscales", async () => {
    const { target } = await renderEditor(null, { width: 4096, height: 2048 });
    const canvas = drawingCanvas(target);
    expect(canvas.width).toBe(2048);
    expect(canvas.height).toBe(1024);
  });

  it("updates only a stroke segment's dirty overlay and batches status until animation frame or pointer up", async () => {
    const { target } = await renderEditor(null, { width: 2048, height: 1536 });
    const canvas = drawingCanvas(target);
    context.putImageData.mockClear();
    context.createImageData.mockClear();
    const frameCount = requestFrame.mock.calls.length;

    await act(async () => {
      canvas.dispatchEvent(pointer("pointerdown", { pointerId: 8, clientX: 40, clientY: 50, button: 0, pointerType: "mouse" }));
      for (let move = 0; move < 12; move += 1) {
        canvas.dispatchEvent(pointer("pointermove", { pointerId: 8, clientX: 42 + move, clientY: 50, button: 0, pointerType: "mouse" }));
      }
    });

    expect(requestFrame).toHaveBeenCalledTimes(frameCount + 1);
    expect(target.textContent).toContain("Paint something first.");
    expect([...target.querySelectorAll<HTMLButtonElement>("button")].find((button) => button.textContent === "Undo")?.disabled).toBe(true);
    expect(context.createImageData).toHaveBeenCalledTimes(0);
    const dirtyCalls = context.putImageData.mock.calls as unknown as unknown[][];
    const partialCalls = dirtyCalls.filter((call) => call.length === 7);
    expect(partialCalls.length).toBeGreaterThan(0);
    for (const call of partialCalls) {
      expect(call[3]).toBeLessThan(2048);
      expect(call[4]).toBeLessThan(1536);
      expect(call[5]).toBeLessThan(512);
      expect(call[6]).toBeLessThan(384);
    }

    await flushFrames();
    expect(target.textContent).toMatch(/\d+\.\d% painted/);
    expect([...target.querySelectorAll<HTMLButtonElement>("button")].find((button) => button.textContent === "Undo")?.disabled).toBe(true);
    await act(async () => canvas.dispatchEvent(pointer("pointerup", { pointerId: 8, clientX: 53, clientY: 50, button: 0, pointerType: "mouse" })));
    expect([...target.querySelectorAll<HTMLButtonElement>("button")].find((button) => button.textContent === "Undo")?.disabled).toBe(false);
  });

  it("sizes the brush cursor from brush size and zoom and hides it for touch, pan, and leave", async () => {
    const { target } = await renderEditor();
    const canvas = drawingCanvas(target);
    const cursor = target.querySelector<HTMLDivElement>('[data-testid="brush-cursor"]');
    if (cursor === null) throw new Error("Expected the brush cursor");
    await act(async () => canvas.dispatchEvent(pointer("pointermove", { pointerId: 2, clientX: 50, clientY: 50, pointerType: "mouse" })));
    expect(cursor.style.width).toBe("48px");
    expect(cursor.style.height).toBe("48px");
    expect(cursor.classList.contains("retouch-editor__brush-cursor")).toBe(true);

    const zoomIn = [...target.querySelectorAll<HTMLButtonElement>("button")].find((button) => button.textContent === "Zoom in");
    await act(async () => zoomIn?.click());
    expect(cursor.style.width).toBe("60px");

    const sizeSlider = target.querySelector<HTMLElement>('[aria-label="Brush size"]');
    if (sizeSlider === null) throw new Error("Expected the brush-size slider");
    await act(async () => sizeSlider.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true })));
    expect(cursor.style.width).toBe("61.25px");

    await act(async () => canvas.dispatchEvent(pointer("pointermove", { pointerId: 3, clientX: 50, clientY: 50, pointerType: "touch" })));
    expect(cursor.style.display).toBe("none");
    await act(async () => canvas.dispatchEvent(pointer("pointermove", { pointerId: 3, clientX: 50, clientY: 50, pointerType: "mouse" })));
    expect(cursor.style.display).toBe("block");
    const panInput = target.querySelector<HTMLInputElement>('input[type="radio"][value="pan"]');
    if (panInput === null) throw new Error("Expected the Pan tool control");
    await act(async () => panInput.click());
    expect(cursor.style.display).toBe("none");
    await act(async () => canvas.dispatchEvent(pointer("pointerleave", { pointerId: 3, clientX: 101, clientY: 50, pointerType: "mouse" })));
    expect(cursor.style.display).toBe("none");
  });

  it("keeps the drawing surface free of browser touch gestures so a finger paints instead of scrolling", async () => {
    const { target } = await renderEditor();
    const canvas = drawingCanvas(target);
    expect(canvas.getAttribute("style")).toContain("touch-action: none");
    expect(target.querySelector('[aria-label="Mask drawing area"]')?.getAttribute("style") ?? "").not.toContain("touch-action: auto");
  });

  it("keeps toolbar sliders grouped and actions marked for wrapped touch targets", async () => {
    const { target } = await renderEditor();
    const toolbar = target.querySelector<HTMLElement>(".retouch-editor__toolbar");
    expect(toolbar).not.toBeNull();
    for (const name of ["Brush size", "Brush hardness"]) {
      const slider = toolbar?.querySelector<HTMLElement>(`[aria-label="${name}"]`);
      expect(slider?.closest(".retouch-editor__slider-control")?.contains(slider)).toBe(true);
    }
    for (const label of ["Undo", "Redo", "Clear", "Invert", "Zoom out", "Fit", "Zoom in", "Overlay"]) {
      const button = [...(toolbar?.querySelectorAll<HTMLButtonElement>("button") ?? [])]
        .find((candidate) => candidate.textContent === label);
      expect(button?.classList.contains("retouch-editor__toolbar-button")).toBe(true);
    }
    expect(toolbar?.querySelector(".retouch-editor__tool-switch")).not.toBeNull();
  });
});
