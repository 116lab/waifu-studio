import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Preset } from "../../api/client";
import { LOCALE_STORAGE_KEY } from "../../i18n";
import { AppProviders } from "../../theme";
import { englishWords, LocaleSwitch, namesNotStartingWithVisibleText } from "../localeTestKit";
import { ExtendDialog, type ExtendResult } from "./ExtendDialog";
import { MaskEditor } from "./MaskEditor";
import { RetouchBlock } from "./RetouchBlock";

Object.defineProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT", { configurable: true, value: true });

// A file name is the user's; units and file formats are the same in both languages.
const FILE_NAME = "summer festival.png";
const ALLOWED = [FILE_NAME, "MP", "px", "PNG", "JPEG", "WebP", "MiB"];
const INPAINT: NonNullable<Preset["inpaint"]> = {
  workflow: "inpaint-flow",
  denoise: { default: 0.65, min: 0.2, max: 0.8 },
  params: {},
};

let root: Root | undefined;
let container: HTMLDivElement | undefined;
let originalGetContext: PropertyDescriptor | undefined;
let originalToBlob: PropertyDescriptor | undefined;
let pngResponses: Blob[] = [];

const context = {
  filter: "none",
  fillStyle: "",
  clearRect: vi.fn(),
  save: vi.fn(),
  restore: vi.fn(),
  drawImage: vi.fn(),
  fillRect: vi.fn(),
  createImageData: vi.fn((width: number, height: number) => ({ width, height, data: new Uint8ClampedArray(width * height * 4) })),
  getImageData: vi.fn((_x: number, _y: number, width: number, height: number) => ({ width, height, data: new Uint8ClampedArray(width * height * 4) })),
  putImageData: vi.fn(),
};

class FakeImage {
  static size = { width: 100, height: 80 };
  static fails = false;
  naturalWidth = FakeImage.size.width;
  naturalHeight = FakeImage.size.height;
  onload: ((event: Event) => void) | null = null;
  onerror: ((event: Event) => void) | null = null;
  private value = "";

  set src(value: string) {
    this.value = value;
    queueMicrotask(() => (FakeImage.fails ? this.onerror : this.onload)?.call(this, new Event("load")));
  }

  get src(): string { return this.value; }
}

async function render(node: ReactNode): Promise<void> {
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  await act(async () => {
    root?.render(<AppProviders><LocaleSwitch />{node}</AppProviders>);
  });
  await act(async () => { for (let index = 0; index < 10; index++) await Promise.resolve(); });
}

async function unmount(): Promise<void> {
  if (root !== undefined) await act(async () => root?.unmount());
  root = undefined;
  container?.remove();
  container = undefined;
}

async function click(element: Element | null | undefined): Promise<void> {
  if (!(element instanceof HTMLElement)) throw new Error("Expected an element to click");
  await act(async () => {
    element.click();
    for (let index = 0; index < 10; index++) await Promise.resolve();
  });
}

const byTestId = (id: string) => document.body.querySelector<HTMLElement>(`[data-testid="${id}"]`);
// The number inputs' step controls are buttons without text.
const buttonTexts = (scope: Element) => Array.from(scope.querySelectorAll("button"), (button) => button.textContent?.trim()).filter(Boolean);
const labels = (scope: Element) => Array.from(scope.querySelectorAll("label"), (label) => label.textContent);

function dialog(): HTMLElement {
  const found = document.body.querySelector<HTMLElement>(".mantine-Modal-content");
  if (found === null) throw new Error("Expected a dialog");
  return found;
}

function retouchBlock(props: Partial<Parameters<typeof RetouchBlock>[0]> = {}) {
  return <RetouchBlock
    inpaint={INPAINT}
    source={null}
    sourcePreviewUrl={null}
    maskPreviewUrl={null}
    maskCoverage={null}
    denoise={0.65}
    onSourceChange={() => {}}
    onOpenEditor={() => {}}
    onDenoiseChange={() => {}}
    onExtend={() => {}}
    {...props}
  />;
}

beforeEach(() => {
  window.localStorage.setItem(LOCALE_STORAGE_KEY, "zh-Hant");
  originalGetContext = Object.getOwnPropertyDescriptor(HTMLCanvasElement.prototype, "getContext");
  originalToBlob = Object.getOwnPropertyDescriptor(HTMLCanvasElement.prototype, "toBlob");
  Object.defineProperty(HTMLCanvasElement.prototype, "getContext", { configurable: true, value: () => context });
  Object.defineProperty(HTMLCanvasElement.prototype, "toBlob", {
    configurable: true,
    value: (callback: BlobCallback) => callback(pngResponses.shift() ?? new Blob(["png"], { type: "image/png" })),
  });
  vi.stubGlobal("Image", FakeImage);
  vi.stubGlobal("requestAnimationFrame", vi.fn(() => 1));
  vi.stubGlobal("cancelAnimationFrame", vi.fn());
  FakeImage.size = { width: 100, height: 80 };
  FakeImage.fails = false;
  pngResponses = [];
});

afterEach(async () => {
  await unmount();
  document.body.replaceChildren();
  document.documentElement.lang = "";
  window.localStorage.clear();
  vi.unstubAllGlobals();
  for (const [key, descriptor] of [["getContext", originalGetContext], ["toBlob", originalToBlob]] as const) {
    if (descriptor === undefined) Reflect.deleteProperty(HTMLCanvasElement.prototype, key);
    else Object.defineProperty(HTMLCanvasElement.prototype, key, descriptor);
  }
});

describe("retouch screens in Traditional Chinese", () => {
  it("the Retouch block without a source is translated", async () => {
    await render(retouchBlock());
    const block = byTestId("retouch-block")!;
    expect(block.textContent).toContain("來源圖片");
    expect(byTestId("retouch-source-file")?.getAttribute("aria-label")).toBe("修圖來源圖片檔案");
    expect(buttonTexts(block)).toEqual(["選擇圖片", "擴圖…", "繪製遮罩", "微調 0.45", "中度重繪 0.7", "完全重繪 1.0"]);
    expect(byTestId("retouch-source-name")?.textContent).toBe("尚未選擇圖片");
    expect(byTestId("mask-status")?.textContent).toBe("尚無遮罩");
    expect(labels(block)).toContain("重繪幅度數值");
    expect(byTestId("retouch-strength")?.getAttribute("aria-label")).toBe("重繪幅度數值");
    expect(block.textContent).toContain("可用範圍：0.2 到 0.8");
    expect(englishWords(block, ALLOWED)).toEqual([]);
    expect(namesNotStartingWithVisibleText(block)).toEqual([]);
  });

  it("the Retouch block with a source and a mask is translated and keeps the file name", async () => {
    await render(retouchBlock({
      source: { kind: "upload", file: new File(["png"], FILE_NAME, { type: "image/png" }) },
      sourcePreviewUrl: "blob:source",
      maskPreviewUrl: "blob:mask",
      maskCoverage: 12.34,
    }));
    const block = byTestId("retouch-block")!;
    expect(byTestId("retouch-source-name")?.textContent).toBe(FILE_NAME);
    expect(Array.from(block.querySelectorAll("img"), (image) => image.getAttribute("alt"))).toEqual(["修圖來源圖片", "遮罩預覽"]);
    expect(byTestId("mask-status")?.textContent).toBe("遮罩：已塗 12.3%");
    expect(byTestId("mask-clear-note")?.textContent).toBe("變更或移除來源圖片會清除這個遮罩。");
    expect(buttonTexts(block)).toContain("移除來源圖片");
    expect(englishWords(block, ALLOWED)).toEqual([]);

    const input = byTestId("retouch-source-file") as HTMLInputElement;
    Object.defineProperty(input, "files", { configurable: true, value: [new File(["gif"], "sketch.gif", { type: "image/gif" })] });
    await act(async () => { input.dispatchEvent(new Event("change", { bubbles: true })); });
    expect(block.querySelector('[role="alert"]')?.textContent).toBe("來源圖片必須是 PNG、JPEG 或 WebP。");
  });

  it("the mask editor's tools, status and actions are translated", async () => {
    await render(<MaskEditor opened sourceUrl="/jobs/source-job/images/0" onDone={() => {}} onCancel={() => {}} />);
    await vi.waitFor(() => expect(document.body.querySelector('[aria-label="遮罩畫布"]')).not.toBeNull());
    const editor = dialog();
    expect(editor.querySelector(".mantine-Modal-title")?.textContent).toBe("繪製遮罩");
    expect(editor.querySelector(".mantine-Modal-close")?.getAttribute("aria-label")).toBe("關閉");
    expect(editor.querySelector('[aria-label="遮罩工具"]')?.textContent).toBe("筆刷橡皮擦平移");
    expect(editor.textContent).toContain("大小 48px");
    expect(editor.textContent).toContain("硬度 80%");
    expect(editor.querySelector('[aria-label="筆刷大小"]')).not.toBeNull();
    expect(editor.querySelector('[aria-label="筆刷硬度"]')).not.toBeNull();
    expect(buttonTexts(editor)).toEqual(expect.arrayContaining([
      "復原", "重做", "清除", "反轉", "縮小", "符合視窗", "放大", "顯示遮罩", "取消", "完成",
    ]));
    expect(editor.textContent).toContain("100 × 80px · 已塗 0.0%");
    expect(editor.querySelector('[aria-label="遮罩繪製區"]')).not.toBeNull();
    expect(editor.querySelector('[role="status"]')?.textContent).toBe("請先塗抹要修改的區域。");
    expect(englishWords(editor, ALLOWED)).toEqual([]);
    expect(namesNotStartingWithVisibleText(editor)).toEqual([]);
  });

  it("the Extend dialog's sides, amounts, size line and notes are translated", async () => {
    await render(<ExtendDialog opened sourceUrl="blob:extend-source" maskExists onApply={() => {}} onClose={() => {}} />);
    await vi.waitFor(() => expect(byTestId("extend-size")?.textContent).toContain("目前"));
    const extend = dialog();
    expect(extend.querySelector(".mantine-Modal-title")?.textContent).toBe("擴圖");
    expect(extend.querySelector(".mantine-Modal-close")?.getAttribute("aria-label")).toBe("關閉");
    expect(extend.querySelector('[aria-label="擴展方向"]')?.textContent).toBe("左側右側上方下方");
    expect(extend.querySelector('[role="group"]')?.getAttribute("aria-label")).toBe("擴展量預設值");
    expect(buttonTexts(extend)).toEqual(expect.arrayContaining(["25%", "50%", "100%", "取消", "套用"]));
    expect(labels(extend)).toEqual(expect.arrayContaining(["像素", "融合寬度"]));
    // The amount field's name starts with its visible label (WCAG 2.5.3, label in name).
    expect(extend.querySelector('input[aria-label="像素（擴展量）"]')?.id).toBe(Array.from(extend.querySelectorAll("label")).find((label) => label.textContent === "像素")?.htmlFor);
    expect(byTestId("extend-size")?.textContent).toBe("目前 100 × 80 → 125 × 80（0.0 MP）");
    expect(extend.querySelector("canvas")?.getAttribute("aria-label")).toBe("擴圖預覽");
    expect(extend.textContent).toContain("整張圖片會以約 1 MP 處理，所以擴圖後所有內容都會變小；遮罩外的原始像素會保持原樣。");
    expect(byTestId("extend-existing-mask")?.textContent).toBe("套用擴圖會取代現有的遮罩。");
    expect(englishWords(extend, ALLOWED)).toEqual([]);
    expect(namesNotStartingWithVisibleText(extend)).toEqual([]);
  });

  it("the Extend dialog's limit reasons and export error are translated and limits keep their digits", async () => {
    FakeImage.size = { width: 8190, height: 3000 };
    await render(<ExtendDialog opened sourceUrl="blob:extend-source" maskExists={false} onApply={() => {}} onClose={() => {}} />);
    await vi.waitFor(() => expect(byTestId("extend-size")?.textContent).toContain("目前"));
    expect(Array.from(dialog().querySelectorAll('[role="alert"]'), (alert) => alert.textContent)).toEqual([
      "擴圖後的寬度超過 8192 px。",
      "擴圖後的圖片超過 24 MP。",
    ]);
    await unmount();

    FakeImage.size = { width: 100, height: 80 };
    pngResponses = [new Blob([new Uint8Array(8 * 1024 * 1024 + 1)], { type: "image/png" })];
    await render(<ExtendDialog opened sourceUrl="blob:extend-source" maskExists={false} onApply={() => {}} onClose={() => {}} />);
    await vi.waitFor(() => expect(byTestId("extend-size")?.textContent).toContain("目前"));
    await click(Array.from(dialog().querySelectorAll("button")).find((button) => button.textContent === "套用"));
    expect(dialog().querySelector('[role="alert"]')?.textContent).toBe("擴圖後的圖片太大，請減少擴展量。");
  });
});

describe("retouch messages across a language switch", () => {
  it("a mask editor load error and Extend limit reasons already on screen follow a language switch", async () => {
    FakeImage.fails = true;
    await render(<MaskEditor opened sourceUrl="/missing.png" onDone={() => {}} onCancel={() => {}} />);
    await vi.waitFor(() => expect(dialog().querySelector('[role="alert"]')?.textContent).toBe("無法載入來源圖片。"));
    await click(byTestId("locale-switch"));
    expect(dialog().querySelector('[role="alert"]')?.textContent).toBe("Unable to load the source image.");
    expect(dialog().querySelector(".mantine-Modal-title")?.textContent).toBe("Paint mask");
    await click(byTestId("locale-switch"));
    expect(dialog().querySelector('[role="alert"]')?.textContent).toBe("無法載入來源圖片。");
    await unmount();

    FakeImage.fails = false;
    FakeImage.size = { width: 8190, height: 80 };
    await render(<ExtendDialog opened sourceUrl="blob:extend-source" maskExists={false} onApply={() => {}} onClose={() => {}} />);
    await vi.waitFor(() => expect(dialog().querySelector('[role="alert"]')?.textContent).toBe("擴圖後的寬度超過 8192 px。"));
    await click(byTestId("locale-switch"));
    expect(dialog().querySelector('[role="alert"]')?.textContent).toBe("The extended image width exceeds 8192 px.");
    expect(byTestId("extend-size")?.textContent).toBe("Now 8190 × 80 → 10238 × 80 (0.8 MP)");
  });
});

describe("Extend output in each language", () => {
  it("applies the same image and mask in English and in Traditional Chinese", async () => {
    const results: ExtendResult[] = [];
    for (const locale of ["en", "zh-Hant"] as const) {
      window.localStorage.setItem(LOCALE_STORAGE_KEY, locale);
      const onApply = vi.fn<(result: ExtendResult) => void>();
      await render(<ExtendDialog opened sourceUrl="blob:extend-source" maskExists={false} onApply={onApply} onClose={() => {}} />);
      await vi.waitFor(() => expect(byTestId("extend-size")?.textContent).toMatch(/125 × 80/));
      const apply = locale === "en" ? "Apply" : "套用";
      await click(Array.from(dialog().querySelectorAll("button")).find((button) => button.textContent === apply));
      await vi.waitFor(() => expect(onApply).toHaveBeenCalledTimes(1));
      results.push(onApply.mock.calls[0]![0]);
      await unmount();
    }
    const [english, chinese] = await Promise.all(results.map(async ({ file, mask, coverage }) => ({
      name: file.name,
      type: file.type,
      image: Array.from(new Uint8Array(await file.arrayBuffer())),
      mask: Array.from(new Uint8Array(await mask.arrayBuffer())),
      coverage,
    })));
    expect(chinese).toEqual(english);
    expect(english!.name).toBe("extended.png");
  });
});

describe("Extend export failures in each language", () => {
  it("an unexpected export failure shows the translated fallback, not the error's own text", async () => {
    Object.defineProperty(HTMLCanvasElement.prototype, "toBlob", {
      configurable: true,
      value: () => { throw new Error("canvas exploded"); },
    });
    const expected = { en: "Unable to export the extended image.", "zh-Hant": "無法匯出擴圖後的圖片。" };
    for (const locale of ["en", "zh-Hant"] as const) {
      window.localStorage.setItem(LOCALE_STORAGE_KEY, locale);
      await render(<ExtendDialog opened sourceUrl="blob:extend-source" maskExists={false} onApply={() => {}} onClose={() => {}} />);
      await vi.waitFor(() => expect(byTestId("extend-size")?.textContent).toMatch(/125 × 80/));
      await click(Array.from(dialog().querySelectorAll("button")).find((button) => button.textContent === (locale === "en" ? "Apply" : "套用")));
      expect(dialog().querySelector('[role="alert"]')?.textContent).toBe(expected[locale]);
      expect(dialog().textContent).not.toContain("canvas exploded");
      await unmount();
    }
  });
});
