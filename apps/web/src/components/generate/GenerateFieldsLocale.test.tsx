import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { LOCALE_STORAGE_KEY } from "../../i18n";
import { AppProviders } from "../../theme";
import { englishWords, LocaleSwitch, namesNotStartingWithVisibleText } from "../localeTestKit";
import { ImageSizeControl } from "./ImageSizeControl";
import type { ImageSizeBounds } from "./imageSize";
import { NegativePromptField } from "./NegativePromptField";
import { PromptField } from "./PromptField";
import { SeedField } from "./SeedField";
import { SourceImageField } from "./SourceImageField";
import { StepsField } from "./StepsField";

Object.defineProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT", { configurable: true, value: true });

// Prompt examples are prompt text, which stays as written; file formats and units are the same in both languages.
const USER_PROMPT = "1girl, 夕陽, {characters}";
const ALLOWED = [
  USER_PROMPT,
  "1girl, {characters}, standing, rooftop, sunset",
  "Blur, extra fingers, low detail…",
  "{characters}",
  "PNG", "JPEG", "WebP", "MiB", "MP",
];
const BOUNDS: ImageSizeBounds = {
  width: { default: 832, min: 64, max: 2048 },
  height: { default: 1216, min: 64, max: 2048 },
};
const IMG2IMG = { workflow: "anime-img2img", denoise: { default: 0.65, min: 0.2, max: 0.9 }, params: {} };

let root: Root | undefined;
let container: HTMLDivElement | undefined;

async function render(node: ReactNode): Promise<HTMLDivElement> {
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  await act(async () => {
    root?.render(<AppProviders><LocaleSwitch />{node}</AppProviders>);
  });
  return container;
}

async function chooseFile(target: HTMLElement, file: File): Promise<void> {
  const input = target.querySelector<HTMLInputElement>("#source-image")!;
  Object.defineProperty(input, "files", { configurable: true, value: [file] });
  await act(async () => { input.dispatchEvent(new Event("change", { bubbles: true })); });
}

const labels = (scope: Element) => Array.from(scope.querySelectorAll("label"), (label) => label.textContent);

beforeEach(() => {
  window.localStorage.setItem(LOCALE_STORAGE_KEY, "zh-Hant");
});

afterEach(async () => {
  if (root !== undefined) await act(async () => root?.unmount());
  root = undefined;
  container?.remove();
  container = undefined;
  document.documentElement.lang = "";
  window.localStorage.clear();
});

describe("create form fields in Traditional Chinese", () => {
  it("the prompt, negative prompt, seed and steps fields are translated and keep typed values", async () => {
    const target = await render(<>
      <PromptField value={USER_PROMPT} onChange={() => {}} />
      <NegativePromptField value="" onChange={() => {}} />
      <SeedField value="0012345" mode="random" onChange={() => {}} onModeChange={() => {}} onRandomize={() => {}} />
      <StepsField value="25" onChange={() => {}} />
    </>);
    expect(labels(target)).toEqual(expect.arrayContaining(["提示詞 *", "負面提示詞", "種子", "步數 *"]));
    expect(target.querySelector('[data-testid="prompt-marker-hint"]')?.textContent)
      .toBe("角色標籤放在 {characters} 處；沒有時放在最前面。");
    expect(target.querySelector("#prompt")?.getAttribute("placeholder")).toBe("例如：1girl, {characters}, standing, rooftop, sunset");
    expect(target.querySelector("#negative-prompt")?.getAttribute("placeholder")).toBe("例如：Blur, extra fingers, low detail…");
    expect(target.querySelector('[aria-label="種子模式"]')?.textContent).toBe("隨機固定");
    expect(target.querySelector("#seed")?.getAttribute("placeholder")).toBe("上次使用的種子");
    expect(target.textContent).toContain("「隨機」每次都會使用新的隨機種子。輸入種子會切換為「固定」。");
    expect(target.querySelector('button[aria-label="隨機產生種子"]')).not.toBeNull();
    expect(target.textContent).toContain("步數越多可能增加細節，但生成時間也越長。");
    // What the user typed stays as typed.
    expect(target.querySelector<HTMLTextAreaElement>("#prompt")?.value).toBe(USER_PROMPT);
    expect(target.querySelector<HTMLInputElement>("#seed")?.value).toBe("0012345");
    expect(englishWords(target, ALLOWED)).toEqual([]);
    expect(namesNotStartingWithVisibleText(target)).toEqual([]);
  });

  it("the Side by side prompt hint and the fixed seed placeholder are translated", async () => {
    const target = await render(<>
      <PromptField value="" onChange={() => {}} sideBySide />
      <SeedField value="" mode="fixed" onChange={() => {}} onModeChange={() => {}} onRandomize={() => {}} />
    </>);
    expect(target.querySelector('[data-testid="prompt-marker-hint"]')?.textContent)
      .toBe("左右並排時，{characters} 沒有作用。");
    expect(target.querySelector("#seed")?.getAttribute("placeholder")).toBe("輸入種子");
    expect(englishWords(target, ALLOWED)).toEqual([]);
  });

  it("the size control, its readout, warning and errors are translated and dimensions keep their digits", async () => {
    const target = await render(<>
      <div data-testid="native"><ImageSizeControl bounds={BOUNDS} value={{ width: 832, height: 1216 }} disabled={false} onChange={() => {}} /></div>
      <div data-testid="far"><ImageSizeControl bounds={BOUNDS} value={{ width: 2048, height: 2048 }} disabled onChange={() => {}} /></div>
      <div data-testid="invalid"><ImageSizeControl bounds={BOUNDS} value={{ width: 834, height: 2056 }} disabled={false} onChange={() => {}} /></div>
      <div data-testid="empty"><ImageSizeControl bounds={BOUNDS} value={{ width: "", height: 1216 }} disabled={false} onChange={() => {}} /></div>
    </>);
    const part = (id: string) => target.querySelector<HTMLElement>(`[data-testid="${id}"]`)!;
    const native = part("native");
    expect(native.querySelector('[data-testid="size-control"]')?.getAttribute("aria-label")).toBe("尺寸");
    expect(native.querySelector('[role="group"]')?.getAttribute("aria-label")).toBe("長寬比");
    expect(native.querySelector('[aria-label="方向"]')?.textContent).toBe("直向橫向");
    expect(native.querySelector('[data-testid="size-readout"]')?.textContent).toBe("832 × 1216 · 1.0 MP");
    expect(native.querySelector('[data-testid="toggle-custom-size"]')?.textContent).toBe("自訂尺寸");
    expect(labels(native)).toEqual(expect.arrayContaining(["寬度", "高度"]));
    expect(part("far").querySelector('[data-testid="size-source-note"]')?.textContent).toBe("尺寸依照來源圖片。");
    expect(part("far").querySelector('[data-testid="size-warning"]')?.textContent)
      .toBe("與模型的原生尺寸（832 × 1216）相差較大，品質可能下降。");
    expect(part("invalid").textContent).toContain("寬度必須是 8 的倍數。");
    // A bound is a dimension: it gains no group separator.
    expect(part("invalid").textContent).toContain("高度最多為 2048。");
    expect(part("empty").textContent).toContain("請輸入寬度。");
    expect(part("empty").querySelector('[data-testid="size-readout"]')?.textContent).toBe("請輸入寬度與高度。");
    expect(englishWords(target, ALLOWED)).toEqual([]);
  });

  it("the source image field, its preview, errors and denoise are translated and the file name is not", async () => {
    const target = await render(
      <SourceImageField
        img2img={IMG2IMG}
        source={{ kind: "image", job_id: "j1", index: 0 }}
        thumbnailUrl="/jobs/j1/images/0"
        onSourceChange={() => {}}
        denoise={0.65}
        onDenoiseChange={() => {}}
      />,
    );
    const field = target.querySelector<HTMLElement>('[aria-label="來源圖片"]')!;
    expect(field.textContent).toContain("來源圖片");
    expect(target.querySelector("#source-image")?.getAttribute("aria-label")).toBe("來源圖片檔案");
    expect(target.querySelector("img")?.getAttribute("alt")).toBe("來源圖片預覽");
    expect(Array.from(target.querySelectorAll("button"), (button) => button.textContent)).toContain("移除");
    expect(target.querySelector('[aria-label="重繪幅度"]')).not.toBeNull();
    expect(target.textContent).toContain("輸出尺寸依照來源圖片。");
    await chooseFile(target, new File(["gif"], "summer-sketch.gif", { type: "image/gif" }));
    expect(target.querySelector('[role="alert"]')?.textContent).toBe("來源圖片必須是 PNG、JPEG 或 WebP。");
    await chooseFile(target, new File([new Uint8Array(8 * 1024 * 1024 + 1)], "big.png", { type: "image/png" }));
    expect(target.querySelector('[role="alert"]')?.textContent).toBe("來源圖片不可超過 8 MiB。");
    expect(englishWords(target, ALLOWED)).toEqual([]);
  });
});

describe("create form field messages across a language switch", () => {
  it("a source image error and a size error already on screen follow a language switch", async () => {
    const target = await render(<>
      <SourceImageField img2img={IMG2IMG} source={null} thumbnailUrl={null} onSourceChange={() => {}} denoise={0.65} onDenoiseChange={() => {}} />
      <ImageSizeControl bounds={BOUNDS} value={{ width: 834, height: 1216 }} disabled={false} onChange={() => {}} />
    </>);
    await chooseFile(target, new File(["gif"], "sketch.gif", { type: "image/gif" }));
    expect(target.querySelector('[role="alert"]')?.textContent).toBe("來源圖片必須是 PNG、JPEG 或 WebP。");
    expect(target.textContent).toContain("寬度必須是 8 的倍數。");

    await act(async () => { target.querySelector<HTMLButtonElement>('[data-testid="locale-switch"]')!.click(); });
    expect(target.querySelector('[role="alert"]')?.textContent).toBe("Source image must be PNG, JPEG or WebP.");
    expect(target.textContent).toContain("Width must be a multiple of 8.");
    expect(target.querySelector('[data-testid="size-readout"]')?.textContent).toBe("834 × 1216 · 1.0 MP");

    await act(async () => { target.querySelector<HTMLButtonElement>('[data-testid="locale-switch"]')!.click(); });
    expect(target.querySelector('[role="alert"]')?.textContent).toBe("來源圖片必須是 PNG、JPEG 或 WebP。");
    expect(target.textContent).toContain("寬度必須是 8 的倍數。");
  });
});

