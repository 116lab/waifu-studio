import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LOCALE_STORAGE_KEY } from "../../i18n";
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

async function renderEditor(initialMaskUrl: string | null = null, size = { width: 100, height: 100 }, canvasLabel = "Mask canvas") {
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
  await vi.waitFor(() => expect(document.body.querySelector<HTMLCanvasElement>(`[aria-label="${canvasLabel}"]`)?.width).toBe(expectedWidth));
  return { target: document.body as unknown as HTMLDivElement, onDone, onCancel };
}

function drawingCanvas(target: HTMLDivElement, label = "Mask canvas"): HTMLCanvasElement {
  const canvas = target.querySelector<HTMLCanvasElement>(`[aria-label="${label}"]`);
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

describe("MaskEditor leaving and keyboard history", () => {
  const press = (init: KeyboardEventInit, target: EventTarget = document.body) =>
    act(async () => { target.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...init })); });
  const named = (label: string) => [...document.body.querySelectorAll<HTMLButtonElement>("button")].find((button) => button.textContent === label);
  const discardDialog = () => [...document.body.querySelectorAll<HTMLElement>('[role="dialog"]')]
    .find((dialog) => dialog.textContent?.includes("Discard this mask?") === true && dialog.querySelector("canvas") === null) ?? null;
  async function stroke(target: HTMLDivElement, id = 1, label?: string) {
    const canvas = drawingCanvas(target, label);
    await act(async () => {
      canvas.dispatchEvent(pointer("pointerdown", { pointerId: id, clientX: 50, clientY: 50, button: 0 }));
      canvas.dispatchEvent(pointer("pointerup", { pointerId: id, clientX: 50, clientY: 50, button: 0 }));
    });
  }

  it("Escape, the close button and Cancel leave an untouched mask at once", async () => {
    const { onCancel } = await renderEditor();
    await press({ key: "Escape" });
    expect(onCancel).toHaveBeenCalledTimes(1);
    await act(async () => document.body.querySelector<HTMLButtonElement>('button[aria-label="Close"]')?.click());
    expect(onCancel).toHaveBeenCalledTimes(2);
    await act(async () => named("Cancel")?.click());
    expect(onCancel).toHaveBeenCalledTimes(3);
    expect(discardDialog()).toBeNull();
  });

  it("with strokes drawn, Escape, the close button and Cancel ask first, keeping the mask is the default and discarding closes", async () => {
    const { target, onCancel } = await renderEditor();
    await stroke(target);
    await press({ key: "Escape" });
    expect(onCancel).not.toHaveBeenCalled();
    const dialog = discardDialog();
    expect(dialog?.textContent).toContain("Discard this mask?");
    expect(dialog?.textContent).toContain("Strokes you have not saved with Done will be lost.");
    const buttons = [...dialog!.querySelectorAll<HTMLButtonElement>("button")].filter((button) => button.getAttribute("aria-label") !== "Close");
    expect(buttons.map((button) => button.textContent)).toEqual(["Keep editing", "Discard mask"]);
    expect(buttons[0]!.hasAttribute("data-autofocus")).toBe(true);
    expect(buttons[0]!.getAttribute("data-variant")).toBe("default");
    expect(buttons[1]!.style.getPropertyValue("--button-bg")).toContain("red");
    // Escape then closes the question, not the editor.
    await press({ key: "Escape" });
    expect(discardDialog()).toBeNull();
    expect(onCancel).not.toHaveBeenCalled();
    expect(drawingCanvas(target)).not.toBeNull();
    await act(async () => document.body.querySelector<HTMLButtonElement>('button[aria-label="Close"]')?.click());
    expect(discardDialog()).not.toBeNull();
    await act(async () => named("Keep editing")?.click());
    expect(discardDialog()).toBeNull();
    await act(async () => named("Cancel")?.click());
    expect(discardDialog()).not.toBeNull();
    expect(onCancel).not.toHaveBeenCalled();
    await act(async () => named("Discard mask")?.click());
    expect(onCancel).toHaveBeenCalledTimes(1);
  });

  it("asks in Traditional Chinese when the language is", async () => {
    window.localStorage.setItem(LOCALE_STORAGE_KEY, "zh-Hant");
    try {
      const { target } = await renderEditor(null, { width: 100, height: 100 }, "遮罩畫布");
      await stroke(target, 1, "遮罩畫布");
      await press({ key: "Escape" });
      const dialog = [...document.body.querySelectorAll<HTMLElement>('[role="dialog"]')].find((found) => found.textContent?.includes("要捨棄這個遮罩嗎？") === true && found.querySelector("canvas") === null);
      expect(dialog?.textContent).toContain("你畫的筆畫還沒按「完成」儲存，捨棄後就會消失。");
      expect([...dialog!.querySelectorAll("button")].map((button) => button.textContent || button.getAttribute("aria-label"))).toEqual(["關閉", "繼續編輯", "捨棄遮罩"]);
    } finally {
      window.localStorage.removeItem(LOCALE_STORAGE_KEY);
    }
  });

  it("a held Escape, whose repeats are not new presses, asks once and leaves the question open", async () => {
    const { target, onCancel } = await renderEditor();
    await stroke(target);
    await press({ key: "Escape" });
    expect(discardDialog()).not.toBeNull();
    // Key repeats toggle nothing, however many arrive.
    for (let repeat = 0; repeat < 3; repeat += 1) await press({ key: "Escape", repeat: true });
    expect(discardDialog()).not.toBeNull();
    expect(onCancel).not.toHaveBeenCalled();
    // A repeat with the question closed neither asks nor closes the editor either.
    await press({ key: "Escape" });
    expect(discardDialog()).toBeNull();
    await press({ key: "Escape", repeat: true });
    expect(discardDialog()).toBeNull();
    expect(onCancel).not.toHaveBeenCalled();
  });

  it("a mask whose strokes were all undone closes without asking", async () => {
    const { target, onCancel } = await renderEditor();
    await stroke(target);
    await act(async () => named("Undo")?.click());
    await press({ key: "Escape" });
    expect(onCancel).toHaveBeenCalledTimes(1);
    expect(discardDialog()).toBeNull();
  });

  it("Ctrl+Z and Cmd+Z undo, Ctrl+Shift+Z, Cmd+Shift+Z and Ctrl+Y redo", async () => {
    const { target } = await renderEditor();
    await stroke(target);
    expect(target.textContent).toMatch(/\d+\.\d% painted/);
    await press({ key: "z", ctrlKey: true });
    expect(target.textContent).toContain("Paint something first.");
    await press({ key: "Z", ctrlKey: true, shiftKey: true });
    expect(target.textContent).toMatch(/\d+\.\d% painted/);
    await press({ key: "z", metaKey: true });
    expect(target.textContent).toContain("Paint something first.");
    await press({ key: "Z", metaKey: true, shiftKey: true });
    expect(target.textContent).toMatch(/\d+\.\d% painted/);
    await press({ key: "z", ctrlKey: true });
    await press({ key: "y", ctrlKey: true });
    expect(target.textContent).toMatch(/\d+\.\d% painted/);
    // A plain z does nothing, and the shortcut is not taken for a stroke's own pointer.
    await press({ key: "z" });
    expect(target.textContent).toMatch(/\d+\.\d% painted/);
  });

  it("the history shortcuts leave a field's own undo alone, wait for a stroke to end and stand still under the question", async () => {
    const { target } = await renderEditor();
    await stroke(target);
    // The status after the stroke is read first, since "0.0% painted" also matches a pattern for any painted text.
    const painted = target.textContent;
    expect(painted).toMatch(/[1-9]\d*\.\d% painted|0\.[1-9]% painted/);
    const button = (label: string) => [...target.querySelectorAll<HTMLButtonElement>("button")].find((candidate) => candidate.textContent === label);
    for (const field of [document.createElement("input"), document.createElement("textarea")]) {
      document.body.append(field);
      // A stroke is there: a field's Ctrl+Z must not undo it, which would empty the mask and enable Redo.
      await press({ key: "z", ctrlKey: true }, field);
      await press({ key: "z", metaKey: true }, field);
      expect(target.textContent).toBe(painted);
      expect(button("Undo")?.disabled).toBe(false);
      expect(button("Redo")?.disabled).toBe(true);
      // The stroke is undone with the button: a field's redo keys must not bring it back.
      await act(async () => button("Undo")?.click());
      const undone = target.textContent;
      expect(undone).not.toBe(painted);
      await press({ key: "Z", ctrlKey: true, shiftKey: true }, field);
      await press({ key: "y", ctrlKey: true }, field);
      expect(target.textContent).toBe(undone);
      expect(button("Redo")?.disabled).toBe(false);
      await act(async () => button("Redo")?.click());
      expect(target.textContent).toBe(painted);
      field.remove();
    }
    const canvas = drawingCanvas(target);
    await act(async () => { canvas.dispatchEvent(pointer("pointerdown", { pointerId: 9, clientX: 20, clientY: 20, button: 0 })); });
    await press({ key: "z", ctrlKey: true });
    await act(async () => { canvas.dispatchEvent(pointer("pointerup", { pointerId: 9, clientX: 20, clientY: 20, button: 0 })); });
    expect([...target.querySelectorAll<HTMLButtonElement>("button")].find((button) => button.textContent === "Undo")?.disabled).toBe(false);
    await press({ key: "Escape" });
    expect(discardDialog()).not.toBeNull();
    const before = target.textContent;
    await press({ key: "z", ctrlKey: true });
    expect(target.textContent).toBe(before);
  });
});
