import { act, type ComponentProps } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getPresets, listCharacters, listJobs, listTagGroups, type CharacterCard, type Preset } from "../api/client";
import { LOCALE_STORAGE_KEY } from "../i18n";
import { AppProviders } from "../theme";
import { makeJob } from "../test-factories";
import GeneratePanel from "./GeneratePanel";
import { withQueue } from "./generatePanelTestKit";
import { englishWords, LocaleSwitch, namesNotStartingWithVisibleText } from "./localeTestKit";

const PanelWithQueue = withQueue(GeneratePanel);
type PanelWithQueueProps = ComponentProps<typeof PanelWithQueue>;

vi.mock("../api/client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../api/client")>()),
  getPresets: vi.fn(async () => []),
  listJobs: vi.fn(async () => []),
  addAlbumItem: vi.fn(async () => ({})),
  listCharacters: vi.fn(async () => []),
  listPromptModules: vi.fn(async () => ({ modules: [], errors: [], error_count: 0 })),
  listTagGroups: vi.fn(async () => []),
}));
vi.mock("../seed", () => ({ randomSeed: vi.fn(() => 17) }));

Object.defineProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT", { configurable: true, value: true });

type FetchMock = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;

// What the user, the presets and the model registry supply: it stays as written in every language.
const PRESET: Preset = {
  name: "summer-festival-xl",
  model: "summer-festival-xl.safetensors",
  workflow: "anime",
  license: "Festival Open Licence",
  source_url: "https://example.test/festival",
  style_tags: ["masterpiece", "best quality"],
  negative_tags: ["low quality"],
  rating: {
    safe: { style: ["general rating"], negative: ["nsfw"] },
    sensitive: { style: ["sensitive rating"], negative: ["explicit"] },
  },
  loras: [{ name: "soft-light.safetensors", license: "Lantern Licence", source_url: "https://example.test/lora", strength_model: 0.8, strength_clip: 0.6 }],
  params: { steps: 28, cfg: 5, width: 832, height: 1216 },
  size: { width: { default: 832, min: 64, max: 2048 }, height: { default: 1216, min: 64, max: 2048 } },
  img2img: { workflow: "anime-img2img", denoise: { default: 0.65, min: 0.2, max: 0.9 }, params: { steps: 28, cfg: 5 } },
  inpaint: { workflow: "anime-inpaint", denoise: { default: 0.65, min: 0.2, max: 0.8 }, params: { steps: 28, cfg: 5 } },
  default: true,
};
const CARD: CharacterCard = {
  id: "card-megumin",
  name: "Megumin Arch",
  prompt_tags: "arch mage, crimson eyes",
  seed: null,
  preset: null,
  album_id: null,
  created_at: "2026-01-01T00:00:00Z",
  updated_at: "2026-01-01T00:00:00Z",
};
const GROUP = {
  id: "tg-lantern", name: "Lantern Glow", kind: "style" as const, category: "lighting", group: "", description: "",
  tags: ["lantern light", "warm glow"], created_at: "2026-01-01T00:00:00Z", updated_at: "2026-01-01T00:00:00Z",
};
const USER_DATA = [
  PRESET.name, PRESET.model, PRESET.license, PRESET.loras![0]!.name, PRESET.loras![0]!.license,
  ...PRESET.style_tags, ...PRESET.negative_tags, "general rating", "nsfw", CARD.name, CARD.prompt_tags,
  "1girl, {characters}",
];
// Prompt syntax and the product and unit names the catalogs keep: the marker, count tags, LoRA, CLIP and MP.
// The prompt placeholders are example prompt text, which is written in prompt tags in every language.
const ALLOWED = [
  // `key` names a prompt-pack key in the tag group search and stays in English; Ctrl and Enter are keycaps, printed in Latin letters on Taiwanese keyboards.
  ...USER_DATA, "{characters}", "1girl", "2girls", "LoRA", "CLIP", "MP", "key", "Ctrl", "Enter",
  "1girl, {characters}, standing, rooftop, sunset", "Blur, extra fingers, low detail…",
];

let root: Root | undefined;
let container: HTMLDivElement | undefined;
let fetchMock: ReturnType<typeof vi.fn<FetchMock>>;

function jsonResponse(body: unknown, status = 200): Response {
  return { ok: status >= 200 && status < 300, status, json: async () => body } as Response;
}

async function flush(): Promise<void> {
  for (let index = 0; index < 20; index++) await Promise.resolve();
}

async function renderPanel(props: PanelWithQueueProps = {}): Promise<HTMLDivElement> {
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  await act(async () => {
    root?.render(<AppProviders><LocaleSwitch /><PanelWithQueue {...props} /></AppProviders>);
    await flush();
  });
  return container;
}

async function unmount(): Promise<void> {
  if (root !== undefined) await act(async () => root?.unmount());
  root = undefined;
  container?.remove();
  container = undefined;
  document.body.replaceChildren();
}

async function click(element: Element | null | undefined): Promise<void> {
  if (!(element instanceof HTMLElement)) throw new Error("Expected an element to click");
  await act(async () => {
    element.click();
    await flush();
  });
  await vi.waitFor(() => expect(document.querySelector("[data-lazy-surface-pending]")).toBeNull());
}

function setValue(element: HTMLInputElement | HTMLTextAreaElement, value: string): void {
  Object.getOwnPropertyDescriptor(Object.getPrototypeOf(element), "value")?.set?.call(element, value);
  element.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText", data: value }));
}

async function submit(target: HTMLElement): Promise<void> {
  await act(async () => {
    target.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    await flush();
  });
}

const byTestId = (id: string) => document.body.querySelector<HTMLElement>(`[data-testid="${id}"]`);
const posts = () => fetchMock.mock.calls.filter(([input, init]) => String(input).endsWith("/jobs") && init?.method === "POST");
const labels = (scope: Element) => Array.from(scope.querySelectorAll("label"), (label) => label.textContent);

/** The card in slot A and a nameless unsaved character in slot B. */
async function fillBothSlots(target: HTMLElement): Promise<void> {
  await click(byTestId("btn-open-character-drawer"));
  await vi.waitFor(() => expect(byTestId(`character-toggle-${CARD.id}`)).not.toBeNull());
  await click(byTestId(`character-toggle-${CARD.id}`));
  await click(target.querySelector('[data-testid="character-add-draft-B"]'));
  await click(byTestId("btn-apply-draft"));
}

function setup(presets: Preset[] = [PRESET]): void {
  vi.mocked(getPresets).mockResolvedValue(presets);
  vi.mocked(listJobs).mockResolvedValue([]);
  vi.mocked(listCharacters).mockResolvedValue([CARD]);
  vi.mocked(listTagGroups).mockResolvedValue([GROUP]);
  vi.stubGlobal("crypto", { randomUUID: () => "fixed-key" });
  fetchMock = vi.fn<FetchMock>().mockResolvedValue(jsonResponse(makeJob({ id: "posted", state: "queued" }), 201));
  vi.stubGlobal("fetch", fetchMock);
}

beforeEach(() => {
  window.localStorage.setItem(LOCALE_STORAGE_KEY, "zh-Hant");
  setup();
});

afterEach(async () => {
  await unmount();
  document.documentElement.lang = "";
  window.localStorage.clear();
  vi.unstubAllGlobals();
});

describe("create form in Traditional Chinese", () => {
  it("the form, its character slots, tag tools, output, content and settings are translated and user data stays as written", async () => {
    const target = await renderPanel();
    await vi.waitFor(() => expect(target.querySelector<HTMLInputElement>("#preset")?.value).toBe(PRESET.name));
    await fillBothSlots(target);

    expect(byTestId("mode-switch")?.textContent).toBe("建立修圖");
    expect(byTestId("character-selection-row")?.textContent).toContain("角色 （選填）");
    expect(byTestId("btn-open-character-drawer")?.textContent).toBe("加入");
    const slotA = byTestId("character-slot-A")!;
    expect(slotA.textContent).toContain(CARD.name);
    expect(slotA.textContent).toContain("權重");
    expect(slotA.querySelector('[data-testid="character-weight-A"]')?.getAttribute("aria-label")).toBe(`「${CARD.name}」的權重`);
    expect(slotA.querySelector('[data-testid="character-chip-remove"]')?.getAttribute("aria-label")).toBe(`移除「${CARD.name}」`);
    expect(slotA.querySelector("textarea")?.getAttribute("placeholder")).toBe("A 的額外標籤：服裝、表情、姿勢");
    expect(slotA.querySelector("textarea")?.getAttribute("aria-label")).toBe(`「${CARD.name}」的額外標籤`);
    const draftEdit = byTestId("character-draft-edit-B")!;
    expect(draftEdit.textContent).toBe("未儲存的角色");
    expect(draftEdit.getAttribute("aria-label")).toBe("未儲存的角色，編輯");
    expect(byTestId("character-draft-tags-B")?.textContent).toBe("沒有外觀標籤");
    expect(byTestId("character-layout")?.textContent).toBe("混合左右並排");
    expect(byTestId("character-layout")?.getAttribute("aria-label")).toBe("角色配置");
    expect(byTestId("character-swap")?.textContent).toBe("交換 A 與 B");
    expect(byTestId("character-layout-hint")?.textContent).toBe(
      "兩個角色共用一個提示詞，特徵仍可能混在一起；左右並排可以把它們分開。權重會整組調高或調低一個欄位的標籤。請在提示詞中修改人數標籤（例如把 1girl 改成 2girls），並把 {characters} 放在這些標籤要出現的位置。",
    );
    expect(byTestId("tag-toolbar")?.getAttribute("aria-label")).toBe("標籤工具");
    expect(byTestId("btn-toggle-tag-groups")?.textContent).toBe("標籤組");
    expect(byTestId("tag-group-selected-count")?.textContent).toBe("已選取 0 個");
    expect(byTestId("toggle-style-tags")?.textContent).toBe("風格標籤masterpiece, best quality");
    expect(byTestId("toggle-negative-block")?.textContent).toBe("負面low quality");
    expect(labels(target)).toEqual(expect.arrayContaining(["提示詞 *", "風格標籤", "負面提示詞", "負面標籤", "預設集", "種子", "步數 *"]));
    expect(byTestId("output-block")?.getAttribute("aria-label")).toBe("輸出");
    expect(byTestId("output-model")?.getAttribute("aria-label")).toBe("模型");
    expect(byTestId("preset-info-button")?.getAttribute("aria-label")).toBe("預設集資訊");
    expect(target.querySelector('[aria-label="內容分級"]')?.textContent).toBe("安全敏感不限");
    expect(byTestId("rating-caption")?.textContent).toBe("正面：general rating；負面：nsfw；只會加入標籤，不會過濾內容");
    expect(byTestId("toggle-image-input")?.textContent).toBe("圖片輸入（選填）");
    expect(byTestId("toggle-settings")?.textContent).toBe("設定種子：隨機 · 28 步");
    expect(target.querySelector('button[type="submit"]')?.textContent).toBe("生成");
    expect(target.querySelector<HTMLButtonElement>('button[type="submit"]')?.title).toBe("在提示詞欄位按 Ctrl+Enter 或 ⌘+Enter");
    // Each (?) is named after its field's label with the catalog's 「關於」.
    const hintNames = Array.from(target.querySelectorAll(".generate-panel__hint"), (button) => button.getAttribute("aria-label"));
    expect(hintNames).toEqual(expect.arrayContaining(["關於角色配置", "關於內容", "關於種子", "關於張數", "關於步數"]));
    expect(hintNames.every((name) => name?.startsWith("關於"))).toBe(true);
    expect(englishWords(target, ALLOWED)).toEqual([]);
    expect(namesNotStartingWithVisibleText(target)).toEqual([]);

    await click(target.querySelector('[data-testid="character-layout"] input[value="side_by_side"]'));
    expect(byTestId("character-layout-hint")?.textContent).toBe(
      "左右並排會把 A 放在左側、B 放在右側，各自使用自己的標籤，特徵不會混在一起。提示詞套用到整張圖片：請修改人數標籤，例如把 1girl 改成 2girls。寬幅或正方形尺寸效果最好。",
    );
    expect(byTestId("prompt-marker-hint")?.textContent).toBe("左右並排時，{characters} 沒有作用。");
    await click(byTestId("character-chip-remove"));
    expect(byTestId("character-slot-B")?.textContent).toBe("B · 未選擇");
    expect(byTestId("character-second-hint")?.textContent).toBe(
      "權重會整組調高或調低一個欄位的標籤；角色卡下方的欄位只放這個角色的標籤。選兩個角色時可以混合，或左右並排分開。",
    );
    expect(englishWords(target, ALLOWED)).toEqual([]);
  });

  it("names the (?) beside Swap A and B in Retouch 關於角色, as Retouch has no layout control", async () => {
    const target = await renderPanel();
    await vi.waitFor(() => expect(target.querySelector<HTMLInputElement>("#preset")?.value).toBe(PRESET.name));
    await fillBothSlots(target);
    await click(target.querySelector('[data-testid="mode-switch"] input[value="retouch"]'));
    expect(byTestId("character-layout")).toBeNull();
    const hintNames = Array.from(target.querySelectorAll('[data-testid="character-selection-row"] .generate-panel__hint'), (button) => button.getAttribute("aria-label"));
    expect(hintNames).toEqual(["關於角色"]);
    expect(byTestId("character-swap")?.nextElementSibling?.getAttribute("aria-label")).toBe("關於角色");
  });

  it("the preset popover is translated and keeps the licences and LoRA names as the registry gives them", async () => {
    const target = await renderPanel();
    await vi.waitFor(() => expect(byTestId("preset-info-button")).not.toBeNull());
    await click(byTestId("preset-info-button"));
    await vi.waitFor(() => expect(byTestId("preset-info-popover")).not.toBeNull());
    const popover = byTestId("preset-info-popover")!;
    expect(Array.from(popover.querySelectorAll("p"), (line) => line.textContent)).toEqual([
      `模型授權：${PRESET.license} · 模型卡`,
      `LoRA：${PRESET.loras![0]!.name}（模型強度 0.8，CLIP 強度 0.6） · 授權：${PRESET.loras![0]!.license} · 來源`,
    ]);
    expect(englishWords(popover, ALLOWED)).toEqual([]);
    // Long licences and LoRA names would push it past a phone screen; jsdom cannot measure, so the limit itself is checked.
    expect(popover.style.maxWidth).toMatch(/^min\(28rem, .*100vw/);
  });

  it("the tag groups drawer's title, close button, target and hints are translated and character names are not", async () => {
    const target = await renderPanel();
    await vi.waitFor(() => expect(target.querySelector<HTMLInputElement>("#preset")?.value).toBe(PRESET.name));
    await click(byTestId("btn-toggle-tag-groups"));
    const drawer = () => byTestId("tag-group-selector")!.closest<HTMLElement>(".mantine-Drawer-content")!;
    await vi.waitFor(() => expect(byTestId("tag-group-selector")).not.toBeNull());
    expect(drawer().querySelector(".mantine-Drawer-title")?.textContent).toBe("標籤組");
    expect(drawer().querySelector(".mantine-Drawer-close")?.getAttribute("aria-label")).toBe("關閉");
    expect(byTestId("tag-target-none")?.textContent).toBe(
      "標籤組會套用到共用提示詞。選擇角色後，可以讓它使用自己的標籤組。角色的特徵（例如髮型與眼睛）請在角色編輯器中選擇。",
    );
    expect(englishWords(drawer(), [...ALLOWED, GROUP.name, ...GROUP.tags])).toEqual([]);
    await click(drawer().querySelector(".mantine-Drawer-close"));

    await fillBothSlots(target);
    await click(byTestId("btn-toggle-tag-groups"));
    await click(byTestId("tag-group-tg-lantern"));
    expect(drawer().textContent).toContain("套用到");
    expect(byTestId("tag-target")?.getAttribute("aria-label")).toBe("套用到");
    expect(Array.from(byTestId("tag-target")!.querySelectorAll("label"), (label) => label.textContent))
      .toEqual(["共用提示詞 · 1", `A：${CARD.name}`, "B：未儲存的角色"]);
    expect(byTestId("tag-target-hint")?.textContent).toBe(
      "風格標籤組與提示詞包模組會套用到所選對象；負面標籤組一律套用到整張圖片。角色的特徵（例如髮型與眼睛）請在角色編輯器中選擇。",
    );
    expect(englishWords(drawer(), [...ALLOWED, GROUP.name, ...GROUP.tags])).toEqual([]);
    expect(namesNotStartingWithVisibleText(drawer())).toEqual([]);
  });
});

describe("create form notices and errors in Traditional Chinese", () => {
  it("the reuse caption names each reused setting from the catalog and a workflow input it does not know by its name", async () => {
    setup([{ ...PRESET, params: { ...PRESET.params, sampler: "euler", scheduler: "karras", clip_skip: 2 } }]);
    const reused = makeJob({
      id: "reused-caption",
      state: "succeeded",
      preset: PRESET.name,
      workflow: PRESET.workflow,
      inputs: {
        prompt: "1girl", negative_prompt: "", seed: 9, steps: 28,
        cfg: 6, width: 640, height: 960, sampler: "euler_a", scheduler: "normal", clip_skip: 1,
      },
    });
    await renderPanel({ reuse: reused });
    const caption = await vi.waitFor(() => {
      const element = byTestId("reused-settings-caption");
      expect(element).not.toBeNull();
      return element!;
    });
    expect(caption.textContent).toBe("沿用的設定：CFG 6、寬度 640、高度 960、取樣器 euler_a、排程器 normal、clip_skip 1");
    // No message key and no English name of a setting the catalog names.
    expect(caption.textContent).not.toMatch(/[a-z]+\.[a-zA-Z.]+/);
    expect(caption.textContent).not.toMatch(/\b(width|height|sampler|scheduler)\b/);
  });

  it("the reuse notices are translated and keep recorded names and tags as recorded", async () => {
    vi.mocked(listCharacters).mockResolvedValue([{ ...CARD, id: "card-silver", name: "Silver Two", prompt_tags: "silver hair, smile" }]);
    vi.mocked(listTagGroups).mockResolvedValue([]);
    const reused = makeJob({
      id: "reused",
      state: "succeeded",
      preset: PRESET.name,
      workflow: PRESET.workflow,
      inputs: { prompt: "1girl", negative_prompt: "", seed: 9, steps: 28, cfg: 6 },
      settings: {
        version: 2, prompt: "1girl", negative_prompt: "", style_tags: [], negative_tags: [], rating: null, layout: "side_by_side",
        tag_groups: [{ id: "tg-gone", name: "Vintage", kind: "style", tags: ["retro", "sepia"] }],
        characters: [
          {
            id: "card-gone", name: "Old Card", tags: "", weight: 1.2, extra: "red scarf",
            tag_groups: [{ id: "tg-uniform", name: "White shirt", kind: "style", tags: ["white shirt"] }],
          },
          {
            id: "card-silver", name: "Silver", tags: "silver hair", weight: 1,
            tag_groups: [{ id: "tg-ribbon", name: "Ribbon", kind: "style", tags: ["red ribbon"] }],
          },
        ],
      },
    });
    const target = await renderPanel({ reuse: reused });
    await vi.waitFor(() => expect(byTestId("reuse-cast-notice")).not.toBeNull());
    await vi.waitFor(() => expect(byTestId("reuse-group-notice")).not.toBeNull());
    const cast = byTestId("reuse-cast-notice")!;
    expect(cast.querySelector("p")?.textContent).toBe("生成這張圖片後，角色卡有所變更。生成前請檢查這些角色卡：");
    expect(Array.from(byTestId("reuse-cast-notice-lines")!.children, (line) => line.textContent)).toEqual([
      "• Old Card（已刪除；記錄的標籤：無；權重 1.2；記錄的額外標籤：red scarf；記錄的標籤組：White shirt）",
      "• Silver（現在是 Silver Two；記錄的標籤：silver hair；目前的標籤：silver hair, smile）",
      "• 左右並排配置（未還原：需要兩個角色）",
    ]);
    expect(byTestId("reuse-group-notice")?.querySelector("p")?.textContent).toBe([
      "生成這張圖片後，標籤組有所變更。生成前請檢查這些標籤組：",
      "• Vintage（已刪除；已將記錄的標籤以一般標籤加回風格標籤：retro, sepia）",
      "• 「Old Card」的 White shirt（已刪除；記錄的標籤：white shirt）",
      "• 「Silver」的 Ribbon（已刪除；已將記錄的標籤加回該角色的額外標籤：red ribbon）",
    ].join("\n"));
    expect(target.textContent).toContain("沿用的設定：CFG 6");
    const recorded = ["Old Card", "red scarf", "White shirt", "Silver Two", "Silver", "silver hair, smile", "silver hair", "Vintage", "retro, sepia", "white shirt", "Ribbon", "red ribbon", "CFG"];
    expect(englishWords(byTestId("output-model")!, [...ALLOWED, ...recorded])).toEqual([]);
  });

  it("an unnamed unsaved character's recorded label is shown translated, names it lists use the list separator, and a user's name stays as recorded", async () => {
    vi.mocked(listCharacters).mockResolvedValue([CARD, { ...CARD, id: "card-aoi", name: "Aoi" }]);
    vi.mocked(listTagGroups).mockResolvedValue([]);
    const uniform = { id: "tg-uniform", name: "White shirt", kind: "style" as const, tags: ["white shirt"] };
    const maid = { id: "tg-maid", name: "Maid", kind: "style" as const, tags: ["maid"] };
    const reused = makeJob({
      id: "reused-drafts",
      state: "succeeded",
      preset: PRESET.name,
      workflow: PRESET.workflow,
      inputs: { prompt: "1girl", negative_prompt: "", seed: 9, steps: 28 },
      settings: {
        version: 2, prompt: "1girl", negative_prompt: "", style_tags: [], negative_tags: [], rating: null, tag_groups: [],
        characters: [
          { id: CARD.id, name: CARD.name, tags: CARD.prompt_tags, weight: 1 },
          { id: "card-aoi", name: "Aoi", tags: CARD.prompt_tags, weight: 1 },
          { id: "draft-1", name: "Unsaved character", tags: "pink hair", weight: 1, draft: true, tag_groups: [uniform, maid] },
          { id: "draft-2", name: "Rikka", tags: "", weight: 1, draft: true },
        ],
      },
    });
    await renderPanel({ reuse: reused });
    await vi.waitFor(() => expect(byTestId("reuse-cast-notice")).not.toBeNull());
    await vi.waitFor(() => expect(byTestId("reuse-group-notice")).not.toBeNull());
    expect(Array.from(byTestId("reuse-cast-notice-lines")!.children, (line) => line.textContent)).toEqual([
      "• 未儲存的角色（未選取：最多只能放 2 個角色；記錄的標籤：pink hair；記錄的標籤組：White shirt、Maid）",
      "• Rikka（未選取：最多只能放 2 個角色；記錄的標籤：無）",
    ]);
    expect(byTestId("reuse-group-notice")?.querySelector("p")?.textContent).toBe([
      "生成這張圖片後，標籤組有所變更。生成前請檢查這些標籤組：",
      "• 「未儲存的角色」的 White shirt（已刪除；記錄的標籤：white shirt）",
      "• 「未儲存的角色」的 Maid（已刪除；記錄的標籤：maid）",
    ].join("\n"));
  });

  it("empty row summaries and the reports for cards and groups that could not be checked are translated", async () => {
    setup([{ ...PRESET, style_tags: [], negative_tags: [] }]);
    vi.mocked(listCharacters).mockRejectedValue(new Error("cards offline"));
    vi.mocked(listTagGroups).mockRejectedValue(new Error("groups offline"));
    const reused = makeJob({
      id: "reused-unchecked",
      state: "succeeded",
      preset: PRESET.name,
      workflow: PRESET.workflow,
      inputs: { prompt: "1girl", negative_prompt: "", seed: 9, steps: 28 },
      settings: {
        version: 2, prompt: "1girl", negative_prompt: "", style_tags: [], negative_tags: [], rating: null,
        tag_groups: [{ id: "tg-vintage", name: "Vintage", kind: "style", tags: ["retro"] }],
        characters: [{ id: "card-silver", name: "Silver", tags: "silver hair", weight: 1 }],
      },
    });
    await renderPanel({ reuse: reused });
    await vi.waitFor(() => expect(byTestId("reuse-cast-notice")).not.toBeNull());
    await vi.waitFor(() => expect(byTestId("reuse-group-notice")).not.toBeNull());
    expect(byTestId("toggle-style-tags")?.textContent).toBe("風格標籤未設定");
    expect(byTestId("toggle-negative-block")?.textContent).toBe("負面未設定");
    expect(byTestId("reuse-cast-notice")?.querySelector("p")?.textContent).toBe("無法確認生成這張圖片後角色卡是否有變更。記錄的角色卡：");
    expect(Array.from(byTestId("reuse-cast-notice-lines")!.children, (line) => line.textContent)).toEqual(["• Silver：silver hair"]);
    expect(byTestId("reuse-group-notice")?.querySelector("p")?.textContent).toBe([
      "無法確認生成這張圖片後標籤組是否有變更。記錄的標籤組：",
      "• Vintage：retro",
    ].join("\n"));
  });

  it("a group given back as plain tags names the list and the tags already there or left out", async () => {
    vi.mocked(listTagGroups).mockResolvedValue([{ ...GROUP, id: "tg-now-style", name: "Now style", kind: "style" }]);
    const longTag = "x".repeat(129);
    const reused = makeJob({
      id: "reused-fallback",
      state: "succeeded",
      preset: PRESET.name,
      workflow: PRESET.workflow,
      inputs: { prompt: "1girl", negative_prompt: "", seed: 9, steps: 28 },
      settings: {
        version: 2, prompt: "1girl", negative_prompt: "", style_tags: [], negative_tags: ["Blurry"], rating: null, characters: [],
        tag_groups: [
          { id: "tg-gone", name: "Long", kind: "negative", tags: ["blurry", longTag, "lowres"] },
          { id: "tg-now-style", name: "Now style", kind: "negative", tags: ["jpeg artifacts"] },
        ],
      },
    });
    await renderPanel({ reuse: reused });
    await vi.waitFor(() => expect(byTestId("reuse-group-notice")).not.toBeNull());
    expect(byTestId("reuse-group-notice")?.querySelector("p")?.textContent).toBe([
      "生成這張圖片後，標籤組有所變更。生成前請檢查這些標籤組：",
      `• Long（已刪除；已將記錄的標籤以一般標籤加回負面標籤：lowres；原本已有：blurry；超過 128 個字元，未加入：${longTag}）`,
      "• Now style（現在是 Now style，屬於風格標籤組，所以未選取；已將記錄的標籤以一般標籤加回負面標籤：jpeg artifacts）",
    ].join("\n"));
  });

  it("a tag group kind the catalogs do not know is shown as the API sent it", async () => {
    vi.mocked(listCharacters).mockResolvedValue([CARD]);
    vi.mocked(listTagGroups).mockResolvedValue([{ ...GROUP, id: "tg-lantern", kind: "lighting" as "style" }]);
    const reused = makeJob({
      id: "reused-kind",
      state: "succeeded",
      preset: PRESET.name,
      workflow: PRESET.workflow,
      inputs: { prompt: "1girl", negative_prompt: "", seed: 9, steps: 28 },
      settings: {
        version: 2, prompt: "1girl", negative_prompt: "", style_tags: [], negative_tags: [], rating: null, tag_groups: [],
        characters: [{
          id: CARD.id, name: CARD.name, tags: CARD.prompt_tags, weight: 1,
          tag_groups: [{ id: "tg-lantern", name: GROUP.name, kind: "style", tags: GROUP.tags }],
        }],
      },
    });
    await renderPanel({ reuse: reused });
    await vi.waitFor(() => expect(byTestId("reuse-group-notice")).not.toBeNull());
    expect(byTestId("reuse-group-notice")?.querySelector("p")?.textContent).toBe([
      "生成這張圖片後，標籤組有所變更。生成前請檢查這些標籤組：",
      `• 「${CARD.name}」的 ${GROUP.name}（現在是 ${GROUP.name}，屬於lighting標籤組，所以未選取；已將記錄的標籤加回該角色的額外標籤：lantern light, warm glow）`,
    ].join("\n"));
  });

  it("seed and API errors are translated or shown as returned, without repeating job outcomes", async () => {
    const onJobSettled = vi.fn();
    const target = await renderPanel({ onJobSettled });
    await vi.waitFor(() => expect(target.querySelector<HTMLInputElement>("#preset")?.value).toBe(PRESET.name));
    await click(target.querySelector('input[type="radio"][value="fixed"]'));
    await act(async () => { setValue(target.querySelector<HTMLInputElement>("#seed")!, "12a"); });
    await submit(target);
    expect(target.querySelector('[role="alert"]')?.textContent).toBe("種子必須是 0 到 9007199254740991 之間的整數。");
    await act(async () => { setValue(target.querySelector<HTMLInputElement>("#seed")!, "42"); });

    await submit(target);
    const postedJobs = () => fetchMock.mock.calls.filter(([, init]) => init?.method === "POST").length;
    await vi.waitFor(() => expect(postedJobs()).toBe(1));
    expect(target.querySelector('[role="status"]')).toBeNull();
    expect(target.querySelector('[role="alert"]')).toBeNull();

    const failedJob = makeJob({ id: "failed", state: "failed", error: null });
    fetchMock.mockResolvedValueOnce(jsonResponse(failedJob, 201));
    await submit(target);
    await vi.waitFor(() => expect(postedJobs()).toBe(2));
    await vi.waitFor(() => expect(onJobSettled).toHaveBeenCalledExactlyOnceWith(failedJob));
    expect(target.querySelector('[role="alert"]')).toBeNull();
    expect(target.querySelector('[role="status"]')).toBeNull();

    fetchMock.mockResolvedValueOnce(jsonResponse({ detail: { errors: ["prompt is too long for this model"] } }, 422));
    await submit(target);
    await vi.waitFor(() => expect(target.textContent).toContain("prompt is too long for this model"));

    fetchMock.mockResolvedValueOnce(jsonResponse({ detail: { code: "internal_error" } }, 500));
    await submit(target);
    await vi.waitFor(() => expect(Array.from(target.querySelectorAll('[role="alert"] li'), (item) => item.textContent)).toEqual(["操作失敗。"]));

    fetchMock.mockRejectedValueOnce(new TypeError("Failed to fetch"));
    await submit(target);
    await vi.waitFor(() => expect(Array.from(target.querySelectorAll('[role="alert"] li'), (item) => item.textContent)).toEqual(["無法連線到 api 服務。"]));
  });

  it("a job the API refuses shows the message for its code, with names as given, a known limit translated and a language switch followed", async () => {
    const target = await renderPanel();
    await vi.waitFor(() => expect(target.querySelector<HTMLInputElement>("#preset")?.value).toBe(PRESET.name));
    const alerts = () => Array.from(target.querySelectorAll('[role="alert"] li'), (item) => item.textContent);
    const refuse = async (body: object, status: number) => {
      fetchMock.mockResolvedValueOnce(jsonResponse(body, status));
      await submit(target);
    };

    await refuse({ detail: "no model is deployed", code: "no_model_deployed" }, 422);
    await vi.waitFor(() => expect(alerts()).toEqual(["目前沒有部署任何模型。"]));
    await click(byTestId("locale-switch"));
    expect(alerts()).toEqual(["no model is deployed"]);
    await click(byTestId("locale-switch"));
    expect(alerts()).toEqual(["目前沒有部署任何模型。"]);

    // The api's one detail for this code states the 8 MiB limit the form also checks.
    await refuse({ detail: "source image must be at most 8 MiB", code: "source_image_too_large" }, 413);
    await vi.waitFor(() => expect(alerts()).toEqual(["來源圖片不可超過 8 MiB。"]));

    // A preset name is data and is shown as the API names it.
    await refuse({ detail: { errors: [`unknown or disabled preset: ${PRESET.name}`] }, code: "unknown_preset", params: { preset: PRESET.name } }, 422);
    await vi.waitFor(() => expect(alerts()).toEqual([`預設集不存在或已停用：${PRESET.name}`]));

    // Each invalid input keeps its own line and the API's words, which say what failed.
    await refuse({ detail: { errors: ["steps must be at most 150", "mask is required for this workflow"] }, code: "invalid_inputs" }, 422);
    await vi.waitFor(() => expect(alerts()).toEqual(["無法建立工作：steps must be at most 150", "無法建立工作：mask is required for this workflow"]));

    await refuse({ detail: [{ msg: "Field required" }], code: "validation_error" }, 422);
    await vi.waitFor(() => expect(alerts()).toEqual(["請求內容無效：Field required"]));
  });

  it("a failed preset load, an empty deployment and the size and retouch reasons are translated", async () => {
    vi.mocked(getPresets).mockRejectedValueOnce(new Error("presets offline"));
    let target = await renderPanel();
    await vi.waitFor(() => expect(target.querySelector('[role="alert"]')?.textContent).toBe("無法載入預設集：presets offline 重試"));
    await unmount();

    setup([]);
    target = await renderPanel();
    await vi.waitFor(() => expect(byTestId("no-model-notice")).not.toBeNull());
    expect(Array.from(byTestId("no-model-notice")?.children ?? [], (line) => line.textContent)).toEqual([
      "還沒有設定任何模型",
      "要開始生成圖片，請先依照 https://github.com/116lab/waifu-studio/blob/main/docs/adding-models.md 加入模型，然後重新啟動 api 服務。",
    ]);
    expect(byTestId("generate-disabled-reason")?.textContent).toBe("設定好模型後才能生成。");
    expect(byTestId("mode-switch-reason")).toBeNull();
    expect(target.textContent?.split("adding-models.md")).toHaveLength(2);
    await unmount();

    setup([{ ...PRESET, inpaint: null }]);
    target = await renderPanel();
    await vi.waitFor(() => expect(byTestId("mode-switch-reason")?.textContent).toBe("這個模型沒有修圖工作流。請參閱 docs/adding-models.md。"));
    await click(byTestId("toggle-custom-size"));
    await act(async () => { setValue(byTestId("size-width")!.querySelector("input") ?? (byTestId("size-width") as HTMLInputElement), "834"); });
    await vi.waitFor(() => expect(byTestId("generate-disabled-reason")?.textContent).toBe("寬度必須是 8 的倍數。"));
    await unmount();

    setup();
    target = await renderPanel({ retouchFromViewer: { kind: "image", job_id: "viewer-job", index: 0 } });
    await vi.waitFor(() => expect(byTestId("retouch-block")).not.toBeNull());
    const source = byTestId("retouch-source-section")!;
    expect(source.getAttribute("aria-label")).toBe("來源與遮罩");
    expect(source.querySelector(".generate-panel__heading")?.textContent).toBe("來源與遮罩");
    expect(byTestId("generate-disabled-reason")?.textContent).toBe("請繪製遮罩。");
    await vi.waitFor(() => expect(document.body.querySelector(".mantine-Modal-title")?.textContent).toBe("要怎麼修這張圖片？"));
    expect(document.body.querySelector('[role="dialog"]')?.textContent).toContain("在要重畫的範圍上繪製遮罩，或往某一側擴圖。");
    expect([...document.body.querySelectorAll('[role="dialog"] button:not(.mantine-Modal-close)')].map((button) => button.textContent)).toEqual(["取消", "擴圖…", "繪製遮罩"]);
    await click(document.body.querySelector('[data-testid="retouch-entry-paint"]'));
    await vi.waitFor(() => expect(document.body.querySelector(".mantine-Modal-title")?.textContent).toBe("繪製遮罩"));
    expect(document.body.querySelector(".mantine-Modal-title")?.textContent).toBe("繪製遮罩");
  });
});

describe("create form messages across a language switch", () => {
  it("an error list, a removal note and the settings summary already on screen follow a language switch", async () => {
    const target = await renderPanel();
    await vi.waitFor(() => expect(target.querySelector<HTMLInputElement>("#preset")?.value).toBe(PRESET.name));
    await click(byTestId("btn-open-character-drawer"));
    await vi.waitFor(() => expect(byTestId(`character-toggle-${CARD.id}`)).not.toBeNull());
    await click(byTestId(`character-toggle-${CARD.id}`));
    await act(async () => { setValue(target.querySelector<HTMLTextAreaElement>('[data-testid="character-extra-A"]')!, "red scarf"); });
    await click(byTestId("character-chip-remove"));
    await click(target.querySelector('input[type="radio"][value="fixed"]'));
    await act(async () => { setValue(target.querySelector<HTMLInputElement>("#seed")!, "-1"); });
    await submit(target);
    expect(target.querySelector('[role="alert"]')?.textContent).toBe("種子必須是 0 到 9007199254740991 之間的整數。");
    expect(byTestId("character-removed-note")?.textContent).toBe(`已移除「${CARD.name}」；再次加入時，它的權重、額外標籤與標籤組不會保留。`);

    await click(byTestId("locale-switch"));
    expect(target.querySelector('[role="alert"]')?.textContent).toBe("Seed must be an integer between 0 and 9007199254740991.");
    expect(byTestId("character-removed-note")?.textContent).toBe(`${CARD.name} was removed; its weight, extra tags and tag groups are not kept if you add it again.`);
    expect(byTestId("toggle-settings")?.textContent).toBe("Settingsseed fixed · 28 steps");
    expect(target.querySelector('button[type="submit"]')?.textContent).toBe("Generate");

    await click(byTestId("locale-switch"));
    expect(target.querySelector('[role="alert"]')?.textContent).toBe("種子必須是 0 到 9007199254740991 之間的整數。");
    expect(byTestId("toggle-settings")?.textContent).toBe("設定種子：固定 · 28 步");
  });
});

describe("settings summary in each language", () => {
  it("counts steps with the locale's plural forms and shows them as typed, without a group separator", async () => {
    window.localStorage.setItem(LOCALE_STORAGE_KEY, "en");
    const target = await renderPanel();
    await vi.waitFor(() => expect(target.querySelector<HTMLInputElement>("#preset")?.value).toBe(PRESET.name));
    const steps = target.querySelector<HTMLInputElement>("#steps")!;
    await act(async () => { setValue(steps, "1"); });
    expect(byTestId("toggle-settings")?.textContent).toBe("Settingsseed random · 1 step");
    await act(async () => { setValue(steps, "1000"); });
    expect(byTestId("toggle-settings")?.textContent).toBe("Settingsseed random · 1000 steps");
    await click(byTestId("locale-switch"));
    expect(byTestId("toggle-settings")?.textContent).toBe("設定種子：隨機 · 1000 步");
  });
});

describe("job requests in each language", () => {
  it("Generate sends the same request body in English and in Traditional Chinese", async () => {
    const bodies: string[] = [];
    for (const locale of ["en", "zh-Hant"] as const) {
      window.localStorage.setItem(LOCALE_STORAGE_KEY, locale);
      setup();
      const target = await renderPanel();
      await vi.waitFor(() => expect(target.querySelector<HTMLInputElement>("#preset")?.value).toBe(PRESET.name));
      await fillBothSlots(target);
      await click(byTestId("btn-toggle-tag-groups"));
      await click(byTestId("tag-group-tg-lantern"));
      await click(target.querySelector('[data-testid="character-layout"] input[value="side_by_side"]'));
      await click(target.querySelector('input[type="radio"][value="sensitive"]'));
      await click(target.querySelector('input[type="radio"][value="fixed"]'));
      await act(async () => {
        setValue(target.querySelector<HTMLInputElement>("#seed")!, "12345");
        setValue(target.querySelector<HTMLTextAreaElement>("#prompt")!, "1girl, {characters}, 夏祭り");
        setValue(target.querySelector<HTMLTextAreaElement>("#negative-prompt")!, "blurry");
      });
      await submit(target);
      await vi.waitFor(() => expect(posts()).toHaveLength(1));
      bodies.push(String(posts()[0]![1]!.body));
      await unmount();
    }
    expect(bodies[1]).toBe(bodies[0]);
    // An unnamed unsaved character is recorded under its English label in every language.
    expect(JSON.parse(bodies[0]!).settings.characters[1]).toMatchObject({ name: "Unsaved character", draft: true });
  });
});
