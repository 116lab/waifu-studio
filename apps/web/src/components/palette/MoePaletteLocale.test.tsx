import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";
import { LOCALE_STORAGE_KEY, type Locale, type MessageKey } from "../../i18n";
import { catalogs } from "../../i18n/translate";
import { AppProviders } from "../../theme";
import { englishWords, LocaleSwitch, namesNotStartingWithVisibleText } from "../localeTestKit";
import { MoePalette } from "./MoePalette";
import { allMoeTags, MOE_CATEGORIES, MOE_GROUPS } from "./moeAttributes";

Object.defineProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT", { configurable: true, value: true });

// Every palette tag is written into the prompt as it is, in every language.
const TAGS = allMoeTags(MOE_CATEGORIES).map(({ tag }) => tag);
const TYPED = "1girl, (cat ears:1.2), classroom";
const testId = (tag: string) => tag.replace(/\s+/g, "-");

let root: Root | undefined;
let target: HTMLDivElement | undefined;
let changes: string[] = [];

function Harness({ initial }: { initial: string }) {
  const [prompt, setPrompt] = useState(initial);
  return (
    <>
      <LocaleSwitch />
      <MoePalette prompt={prompt} onChange={(next) => { changes.push(next); setPrompt(next); }} />
    </>
  );
}

async function renderPalette(locale: Locale, initial = TYPED): Promise<HTMLDivElement> {
  window.localStorage.setItem(LOCALE_STORAGE_KEY, locale);
  changes = [];
  target = document.createElement("div");
  document.body.append(target);
  root = createRoot(target);
  await act(async () => root?.render(<AppProviders><Harness initial={initial} /></AppProviders>));
  return target;
}

async function unmount(): Promise<void> {
  if (root !== undefined) await act(async () => root?.unmount());
  root = undefined;
  target?.remove();
  target = undefined;
}

async function clickId(id: string): Promise<void> {
  const element = document.body.querySelector<HTMLElement>(`[data-testid="${id}"]`);
  if (element === null) throw new Error(`Expected ${id}`);
  await act(async () => element.click());
}

async function setFilter(value: string): Promise<void> {
  const input = document.body.querySelector<HTMLInputElement>('[data-testid="moe-filter"]')!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

const text = (id: string) => document.body.querySelector(`[data-testid="${id}"]`)?.textContent;
const tabs = () => Array.from(document.body.querySelectorAll('[role="tab"]'), tab => tab.textContent?.trim());

/** Opens the palette and chooses options from every group, as a user would; returns each prompt the palette wrote. */
async function chooseOptions(locale: Locale): Promise<string[]> {
  await renderPalette(locale);
  await clickId("moe-palette-toggle");
  await clickId("tag-btn-pink-hair");
  await clickId("tag-btn-black-hair");
  await clickId("tab-hair_style");
  await clickId("tag-btn-short-twintails");
  await clickId("group-face");
  await clickId("section-toggle-eye_color_effects");
  await clickId("tag-btn-heterochromia");
  await clickId("tag-btn-blue-eyes");
  await clickId("tag-btn-red-eyes");
  await clickId("group-character");
  await clickId("tab-traits");
  await clickId("tag-btn-cat-ears");
  await clickId("section-toggle-traits_face");
  await clickId("tag-btn-mole-under-eye");
  await clickId("selected-short-twintails");
  const written = [...changes];
  await unmount();
  return written;
}

afterEach(async () => {
  await unmount();
  document.documentElement.lang = "";
  window.localStorage.clear();
});

describe("palette in Traditional Chinese", () => {
  it("translates groups, categories, sections, notes and option labels and shows each option's tag beside it", async () => {
    const palette = await renderPalette("zh-Hant");
    expect(text("moe-palette-toggle")).toBe("萌屬性面板 ▼");
    await clickId("moe-palette-toggle");
    expect(text("moe-palette-toggle")).toBe("隱藏萌屬性面板 ▲");
    expect(Array.from(palette.querySelectorAll('[data-testid^="group-"]:not([data-testid="group-control"])'), group => group.textContent))
      .toEqual(["頭髮", "臉部", "角色"]);
    expect(tabs()).toEqual(["髮色", "髮長", "髮型"]);
    expect(text("section-toggle-hair_color")).toBe("顏色−");
    expect(text("tag-btn-pink-hair")).toBe("粉紅髮 pink hair");
    expect(text("tag-original-pink-hair")).toBe("pink hair");
    expect(palette.querySelector('[data-testid="tag-original-pink-hair"]')?.closest("button"))
      .toBe(palette.querySelector('[data-testid="tag-btn-pink-hair"]'));
    expect(document.body.querySelector('[data-testid="moe-filter"]')?.getAttribute("placeholder")).toBe("篩選標籤");
    expect(document.body.querySelector('[data-testid="moe-filter"]')?.getAttribute("aria-label")).toBe("篩選標籤");
    expect(text("selected-cat-ears")).toBe("cat ears");
    expect(document.body.querySelector('[data-testid="selected-cat-ears"]')?.getAttribute("aria-label")).toBe("cat ears，移除");
    expect(text("expand-all")).toBe("全部展開");
    expect(text("collapse-all")).toBe("全部收合");

    await clickId("tab-hair_length");
    expect(palette.textContent).toContain("頭髮的整體長度。「髮型」分頁裡的馬尾類髮型自帶長度。");
    await clickId("group-face");
    expect(tabs()).toEqual(["瞳色", "眼型"]);
    await clickId("section-toggle-eye_color_effects");
    expect(palette.textContent).toContain("開啟「異色瞳」後，可以在上方選兩種瞳色。");
    await clickId("group-character");
    expect(tabs()).toEqual(["個性", "萌要素", "身材"]);
    await clickId("tab-personality");
    expect(text("category-note-personality")).toBe("這些角色類型對畫面的影響比表情小。");
    await clickId("tab-traits");
    await clickId("tag-btn-fox-ears");
    expect(text("clear-traits")).toBe("清除此分類");
    expect(text("clear-section-traits_ears")).toBe("清除此區");
    expect(text("section-toggle-traits_ears")).toBe("耳朵與角（2）−");
    expect(text("active-tags-count")).toBe("已選取：2");
    expect(palette.querySelector('[aria-live="polite"]')?.textContent).toBe("已選取 2 個萌屬性");

    await clickId("expand-all");
    expect(englishWords(palette, [...TAGS, TYPED])).toEqual([]);
    expect(namesNotStartingWithVisibleText(palette)).toEqual([]);
  });

  it("filters by the translated label or the tag and names the category and section in the results", async () => {
    await renderPalette("zh-Hant");
    await clickId("moe-palette-toggle");
    await setFilter("雙馬尾");
    expect(text("moe-search-results")).toContain("髮型 › 雙馬尾");
    expect(document.body.querySelector('[data-testid="tag-btn-short-twintails"]')).not.toBeNull();
    await setFilter("mole under");
    expect(text("moe-search-results")).toContain("萌要素 › 臉部細節");
    expect(text("tag-btn-mole-under-eye")).toBe("淚痣 mole under eye");
    await setFilter("不存在的標籤");
    expect(text("moe-no-results")).toBe("沒有符合的標籤。");
    expect(document.body.querySelector('[data-testid="clear-tag-filter"]')?.getAttribute("aria-label")).toBe("清除標籤篩選");
  });

  it("gives every built-in option, section, category and group a Traditional Chinese name of its own", () => {
    const keys: MessageKey[] = [
      ...MOE_GROUPS.map(({ nameKey }) => nameKey),
      ...MOE_CATEGORIES.flatMap(({ nameKey, noteKey, sections }) => [
        nameKey, ...(noteKey ? [noteKey] : []),
        ...sections.flatMap(section => [section.nameKey, ...(section.noteKey ? [section.noteKey] : []), ...section.tags.map(({ labelKey }) => labelKey)]),
      ]),
    ];
    expect(keys.length).toBeGreaterThan(200);
    const untranslated = keys.filter(key => catalogs["zh-Hant"][key] === catalogs.en[key] || /[A-Za-z]{2,}/.test(String(catalogs["zh-Hant"][key])));
    expect(untranslated).toEqual([]);
  });

  it("the live count and the toggle follow a language switch", async () => {
    await renderPalette("zh-Hant", "pink hair, cat ears");
    expect(document.body.querySelector('[aria-live="polite"]')?.textContent).toBe("已選取 2 個萌屬性");
    await clickId("locale-switch");
    expect(document.body.querySelector('[aria-live="polite"]')?.textContent).toBe("2 moe attributes selected");
    expect(text("active-tags-count")).toBe("Selected: 2");
    expect(text("moe-palette-toggle")).toBe("Moe Attribute Palette ▼");
  });
});

describe("palette in English", () => {
  it("shows option labels alone, as before, with no tag beside them", async () => {
    const palette = await renderPalette("en");
    await clickId("moe-palette-toggle");
    expect(text("tag-btn-pink-hair")).toBe("Pink");
    expect(palette.querySelector('[data-testid^="tag-original-"]')).toBeNull();
  });
});

describe("prompt written by the palette", () => {
  it("is byte-identical in English and Traditional Chinese", async () => {
    const english = await chooseOptions("en");
    const chinese = await chooseOptions("zh-Hant");
    expect(chinese).toEqual(english);
    expect(english.at(-1)).toBe(
      "1girl, classroom, black hair, heterochromia, blue eyes, red eyes, mole under eye",
    );
    expect(english).toHaveLength(9);
  });
});

describe("palette notes and new sections in Traditional Chinese", () => {
  it("shows the caution notes and the new section titles in Traditional Chinese, without English words", async () => {
    const palette = await renderPalette("zh-Hant", "1girl");
    await clickId("moe-palette-toggle");
    await clickId("tab-hair_color");
    await clickId("expand-all");
    expect(text("section-note-hair_color")).toContain("標示（舊版）的是已被棄用的舊標籤");
    expect(text("tag-btn-silver-hair")).toBe("銀髮（舊版） silver hair");
    await clickId("tab-hair_style");
    await clickId("expand-all");
    expect(text("section-toggle-hair_side_up")).toBe("側邊半紮−");
    expect(text("section-note-hair_braids_buns")).toBe("沒有「超長辮子」這個選項：請在這裡選「辮子」，再到「髮長」分頁選「超長髮」。");
    expect(text("section-note-hair_texture")).toBe("「俏麗短髮」的效果尚未驗證。");
    await clickId("group-character");
    await clickId("tab-personality");
    await clickId("expand-all");
    expect(text("section-note-personality_types")).toBe("「冷嬌」與「默嬌」的效果很弱。");
    await clickId("tab-traits");
    await clickId("expand-all");
    expect(text("section-toggle-traits_species")).toBe("種族−");
    expect(text("section-toggle-traits_jewelry")).toBe("飾品−");
    expect(text("section-note-traits_jewelry")).toBe("「婚戒」會帶出已婚的故事；只在角色設定本來就已婚時使用。");
    expect(text("tag-btn-cat-girl")).toBe("貓娘 cat girl");
    await clickId("tab-body");
    await clickId("expand-all");
    expect(text("section-note-body_proportions")).toBe("「寬肩」的效果尚未驗證。");
    expect(text("section-note-body_breast_shape")).toBe("「胸型尖挺」的效果尚未驗證。");
    expect(text("section-note-body_skin")).toContain("「深膚色（女性）」是女性深膚色的主要標籤，「深膚色」是通用標籤");
    expect(text("tag-btn-dark-skinned-female")).toBe("深膚色（女性） dark-skinned female");
    expect(text("tag-btn-colored-skin")).toBe("奇幻膚色 colored skin");
    expect(englishWords(palette, [...TAGS, TYPED])).toEqual([]);
  });
});
