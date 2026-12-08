import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AppProviders } from "../../theme";
import { ExtendDialog } from "./ExtendDialog";

let root: Root | undefined;
let container: HTMLDivElement | undefined;
let originalGetContext: PropertyDescriptor | undefined;
let originalToBlob: PropertyDescriptor | undefined;
let pngResponses: Blob[] = [];

const drawCalls: unknown[][] = [];
const drawFilters: string[] = [];
const writtenPixels: Array<{ data: Uint8ClampedArray }> = [];
const filterStack: string[] = [];
let currentFilter = "none";
const context = {
  get filter() { return currentFilter; },
  set filter(value: string) { currentFilter = value; },
  fillStyle: "",
  clearRect: vi.fn(),
  save: vi.fn(() => filterStack.push(currentFilter)),
  restore: vi.fn(() => { currentFilter = filterStack.pop() ?? "none"; }),
  drawImage: vi.fn((...args: unknown[]) => {
    drawCalls.push(args);
    drawFilters.push(currentFilter);
  }),
  fillRect: vi.fn(),
  createImageData: vi.fn((width: number, height: number) => ({
    width,
    height,
    data: new Uint8ClampedArray(width * height * 4),
  })),
  putImageData: vi.fn((pixels: { data: Uint8ClampedArray }) => writtenPixels.push(pixels)),
};

class FakeImage {
  static size = { width: 100, height: 80 };
  /** While set, the image never finishes loading. */
  static held = false;
  naturalWidth = FakeImage.size.width;
  naturalHeight = FakeImage.size.height;
  onload: ((event: Event) => void) | null = null;
  onerror: ((event: Event) => void) | null = null;
  private currentSrc = "";

  set src(value: string) {
    this.currentSrc = value;
    if (!FakeImage.held) queueMicrotask(() => this.onload?.(new Event("load")));
  }

  get src(): string { return this.currentSrc; }
}

Object.defineProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT", { configurable: true, value: true });

async function renderDialog(maskExists = false, sourceUrl = "blob:extend-source", waitForSize = true) {
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  const onApply = vi.fn();
  const onClose = vi.fn();
  await act(async () => {
    root?.render(
      <AppProviders>
        <ExtendDialog
          opened
          sourceUrl={sourceUrl}
          maskExists={maskExists}
          onApply={onApply}
          onClose={onClose}
        />
      </AppProviders>,
    );
  });
  if (waitForSize) {
    await vi.waitFor(() => expect(document.body.querySelector('[data-testid="extend-size"]')?.textContent)
      .not.toContain("Loading image dimensions"));
  }
  return { onApply, onClose };
}

async function clearRender(): Promise<void> {
  if (root !== undefined) await act(async () => root?.unmount());
  root = undefined;
  container?.remove();
  container = undefined;
  document.body.replaceChildren();
}

function button(label: string): HTMLButtonElement {
  const result = [...document.body.querySelectorAll<HTMLButtonElement>("button")]
    .find((candidate) => candidate.textContent?.trim() === label);
  if (result === undefined) throw new Error(`Missing button ${label}`);
  return result;
}

async function clickButton(label: string): Promise<void> {
  await act(async () => button(label).click());
}

async function setNumberInput(label: string, value: string): Promise<void> {
  const input = document.body.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`);
  if (input === null) throw new Error(`Missing input ${label}`);
  await act(async () => {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
    setter?.call(input, value);
    input.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText", data: value }));
    input.dispatchEvent(new Event("change", { bubbles: true }));
  });
}

async function chooseSide(side: "left" | "right" | "top" | "bottom"): Promise<void> {
  const input = document.body.querySelector<HTMLInputElement>(`[aria-label="Extension side"] input[value="${side}"]`);
  if (input === null) throw new Error(`Missing side ${side}`);
  await act(async () => input.click());
}

beforeEach(() => {
  originalGetContext = Object.getOwnPropertyDescriptor(HTMLCanvasElement.prototype, "getContext");
  originalToBlob = Object.getOwnPropertyDescriptor(HTMLCanvasElement.prototype, "toBlob");
  Object.defineProperty(HTMLCanvasElement.prototype, "getContext", {
    configurable: true,
    value: () => context,
  });
  Object.defineProperty(HTMLCanvasElement.prototype, "toBlob", {
    configurable: true,
    value: (callback: BlobCallback) => callback(pngResponses.shift() ?? new Blob(["png"], { type: "image/png" })),
  });
  vi.stubGlobal("Image", FakeImage);
  FakeImage.size = { width: 100, height: 80 };
  pngResponses = [];
  drawCalls.length = 0;
  drawFilters.length = 0;
  writtenPixels.length = 0;
  filterStack.length = 0;
  currentFilter = "none";
  vi.clearAllMocks();
});

afterEach(async () => {
  await clearRender();
  vi.unstubAllGlobals();
  for (const [key, descriptor] of [
    ["getContext", originalGetContext],
    ["toBlob", originalToBlob],
  ] as const) {
    if (descriptor === undefined) Reflect.deleteProperty(HTMLCanvasElement.prototype, key);
    else Object.defineProperty(HTMLCanvasElement.prototype, key, descriptor);
  }
});

describe("ExtendDialog", () => {
  it("says it is loading the image's dimensions in a polite status until they are known", async () => {
    FakeImage.held = true;
    try {
      await renderDialog(false, "blob:extend-source", false);
      const size = () => document.body.querySelector<HTMLElement>('[data-testid="extend-size"]');
      expect(size()?.getAttribute("role")).toBe("status");
      expect(size()?.textContent).toBe("Loading image dimensions…");
    } finally {
      FakeImage.held = false;
    }
  });

  it("shows defaults and keeps side, percentage buttons, pixels, blend, and size in sync", async () => {
    await renderDialog();
    expect(document.body.querySelector('[role="group"][aria-label="Extension amount presets"]')).not.toBeNull();
    expect(document.body.querySelector<HTMLInputElement>('input[aria-label="Pixels to extend"]')?.value).toBe("25");
    expect(document.body.querySelector<HTMLInputElement>('input[aria-label="Blend"]')?.value).toBe("32");
    expect(document.body.querySelector('[data-testid="extend-size"]')?.textContent)
      .toBe("Now 100 × 80 → 125 × 80 (0.0 MP)");
    expect(document.body.textContent).toContain(
      "The whole picture is processed at about 1 MP, so extending makes everything smaller; the original pixels outside the mask are kept as they are.",
    );

    await clickButton("50 %");
    expect(document.body.querySelector<HTMLInputElement>('input[aria-label="Pixels to extend"]')?.value).toBe("50");
    await chooseSide("top");
    expect(document.body.querySelector<HTMLInputElement>('input[aria-label="Pixels to extend"]')?.value).toBe("40");
    await setNumberInput("Pixels to extend", "33");
    expect(document.body.querySelector('[data-testid="extend-size"]')?.textContent)
      .toBe("Now 100 × 80 → 100 × 113 (0.0 MP)");
  });

  it("disables Apply with a visible reason for side and megapixel limits", async () => {
    FakeImage.size = { width: 8192, height: 1 };
    await renderDialog(false, "blob:wide-source");
    expect(document.body.textContent).toContain("The extended image width exceeds 8192 px.");
    expect(button("Apply").disabled).toBe(true);

    await clearRender();
    FakeImage.size = { width: 1, height: 8192 };
    await renderDialog(false, "blob:tall-source");
    await chooseSide("top");
    await vi.waitFor(() => expect(document.body.textContent).toContain("The extended image height exceeds 8192 px."));
    expect(button("Apply").disabled).toBe(true);

    await clearRender();
    FakeImage.size = { width: 6000, height: 4000 };
    await renderDialog(false, "blob:large-source");
    expect(document.body.textContent).toContain("The extended image exceeds 24 megapixels.");
    expect(button("Apply").disabled).toBe(true);
  });

  it("exports the original last, an extended PNG File, and a grayscale mask with coverage", async () => {
    const { onApply, onClose } = await renderDialog(true);
    expect(document.body.querySelector('[data-testid="extend-existing-mask"]')?.textContent)
      .toBe("Applying Extend replaces the existing mask.");
    pngResponses = [new Blob(["extended-png"], { type: "image/png" }), new Blob(["gray-png"], { type: "image/png" })];
    await clickButton("Apply");
    await vi.waitFor(() => expect(onApply).toHaveBeenCalledTimes(1));

    const result = onApply.mock.calls[0]?.[0] as { file: File; mask: Blob; coverage: number };
    expect(result.file).toBeInstanceOf(File);
    expect(result.file.name).toBe("extended.png");
    expect(result.file.type).toBe("image/png");
    expect(result.mask).toBeInstanceOf(Blob);
    expect(result.mask.type).toBe("image/png");
    expect(result.coverage).toBeGreaterThan(0);
    expect(result.coverage).toBeLessThan(100);

    const rgba = writtenPixels.at(-1)?.data;
    expect(rgba).toBeDefined();
    for (let offset = 0; offset < (rgba?.length ?? 0); offset += 4) {
      expect(rgba?.[offset]).toBe(rgba?.[offset + 1]);
      expect(rgba?.[offset]).toBe(rgba?.[offset + 2]);
      expect(rgba?.[offset + 3]).toBe(255);
    }
    expect(drawCalls.slice(-3).map((call) => call.slice(1))).toEqual([
      [99, 0, 1, 80, 100, 0, 25, 80],
      [99, 0, 1, 80, 100, 0, 25, 80],
      [0, 0, 100, 80, 0, 0, 100, 80],
    ]);
    expect(drawFilters.slice(-3)).toEqual(["none", "blur(24px)", "none"]);
    expect(context.filter).toBe("none");
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("draws the stretched edge and original without filter support", async () => {
    const { onApply } = await renderDialog();
    const noFilterDrawCalls: unknown[][] = [];
    const noFilterContext = {
      clearRect: vi.fn(),
      save: vi.fn(),
      restore: vi.fn(),
      drawImage: vi.fn((...args: unknown[]) => noFilterDrawCalls.push(args)),
      fillRect: vi.fn(),
      createImageData: vi.fn((width: number, height: number) => ({
        width,
        height,
        data: new Uint8ClampedArray(width * height * 4),
      })),
      putImageData: vi.fn(),
    };
    Object.defineProperty(HTMLCanvasElement.prototype, "getContext", {
      configurable: true,
      value: () => noFilterContext,
    });

    pngResponses = [new Blob(["extended-png"], { type: "image/png" }), new Blob(["gray-png"], { type: "image/png" })];
    await clickButton("Apply");
    await vi.waitFor(() => expect(onApply).toHaveBeenCalledTimes(1));

    expect(noFilterDrawCalls.slice(0, 2).map((call) => call.slice(1))).toEqual([
      [99, 0, 1, 80, 100, 0, 25, 80],
      [0, 0, 100, 80, 0, 0, 100, 80],
    ]);
  });

  it("draws the original at the new offset for Left and Top", async () => {
    const { onApply } = await renderDialog();
    await chooseSide("left");
    await clickButton("Apply");
    await vi.waitFor(() => expect(onApply).toHaveBeenCalledTimes(1));
    expect(drawCalls.slice(-3).map((call) => call.slice(1))).toEqual([
      [0, 0, 1, 80, 0, 0, 25, 80],
      [0, 0, 1, 80, 0, 0, 25, 80],
      [0, 0, 100, 80, 25, 0, 100, 80],
    ]);

    await chooseSide("top");
    await clickButton("Apply");
    await vi.waitFor(() => expect(onApply).toHaveBeenCalledTimes(2));
    expect(drawCalls.slice(-3).map((call) => call.slice(1))).toEqual([
      [0, 0, 100, 1, 0, 0, 100, 20],
      [0, 0, 100, 1, 0, 0, 100, 20],
      [0, 0, 100, 80, 0, 20, 100, 80],
    ]);
  });

  it("reports an oversized PNG and lets Cancel or Escape close without applying", async () => {
    const { onApply, onClose } = await renderDialog();
    pngResponses = [new Blob([new Uint8Array(8 * 1024 * 1024 + 1)], { type: "image/png" })];
    await clickButton("Apply");
    await vi.waitFor(() => expect(document.body.textContent)
      .toContain("The extended image is too large; use a smaller amount."));
    expect(onApply).not.toHaveBeenCalled();

    await clickButton("25 %");
    await act(async () => document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })));
    expect(onClose).toHaveBeenCalledTimes(1);
    await clickButton("Cancel");
    expect(onClose).toHaveBeenCalledTimes(2);
    expect(onApply).not.toHaveBeenCalled();
  });
});
