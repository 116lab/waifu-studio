import { expect, test, type Locator, type Page } from "@playwright/test";
import { mockApi, networkSettled } from "./fixtures";

interface Viewport {
  width: number;
  height: number;
}

// The desktop layout and the phone, where the chips and notes have the least room.
const cases = [
  { name: "1440x900", viewport: { width: 1440, height: 900 }, touch: false },
  { name: "390x844 by touch", viewport: { width: 390, height: 844 }, touch: true },
] as const;
const languages = [{ locale: "en-US", label: "English" }, { locale: "zh-TW", label: "Traditional Chinese" }] as const;

const createdAt = "2026-10-01T00:00:00Z";
// Tags the palette used to offer, saved on a card before they were taken out.
const STORED = "1girl, silver hair, messy hair, (witch hat:1.2), collar, empty eyes, surgical mask, very long braid";
const REMOVED = ["messy hair", "(witch hat:1.2)", "collar", "empty eyes", "surgical mask", "very long braid"];
const characters = [
  { id: "card-old", name: "Rikka", prompt_tags: STORED, seed: null, preset: null, album_id: null, created_at: createdAt, updated_at: createdAt },
];

// Every note the palette shows beside a section's tags, where the section is, and its text in each language.
const NOTES = [
  { group: "hair", tab: "hair_color", section: "hair_color", en: "Colours marked (legacy)", zh: "標示（舊版）" },
  { group: "hair", tab: "hair_style", section: "hair_braids_buns", en: "There is no Very long braid option", zh: "沒有「超長辮子」這個選項" },
  { group: "hair", tab: "hair_style", section: "hair_texture", en: "The effect of Pixie Cut is unverified.", zh: "「俏麗短髮」的效果尚未驗證。" },
  { group: "character", tab: "personality", section: "personality_types", en: "The effect of Kuudere and Dandere is weak.", zh: "「冷嬌」與「默嬌」的效果很弱。" },
  { group: "character", tab: "traits", section: "traits_jewelry", en: "Wedding Ring suggests a married story", zh: "「婚戒」會帶出已婚的故事" },
  { group: "character", tab: "body", section: "body_proportions", en: "The effect of Broad Shoulders is unverified.", zh: "「寬肩」的效果尚未驗證。" },
  { group: "character", tab: "body", section: "body_breast_shape", en: "The effect of Pointy is unverified.", zh: "「胸型尖挺」的效果尚未驗證。" },
  { group: "character", tab: "body", section: "body_skin", en: "Dark-Skinned Female is the main tag", zh: "「深膚色（女性）」是女性深膚色的主要標籤" },
  { group: "character", tab: "traits", section: "traits_face", en: "Facial Scar and Scar Across Eye are fixed design marks", zh: "「臉上疤痕」與「橫過眼睛的疤」是角色固定的設計記號" },
] as const;
const NEW_SECTIONS = [
  { group: "hair", tab: "hair_style", section: "hair_side_up", en: "Side up", zh: "側邊半紮" },
  { group: "character", tab: "traits", section: "traits_species", en: "Species", zh: "種族" },
  { group: "character", tab: "traits", section: "traits_jewelry", en: "Jewelry", zh: "飾品" },
] as const;

let unmocked: string[] = [];

test.afterEach(() => {
  expect(unmocked, "every request is a dev server asset or has a fixture").toEqual([]);
});

async function sidewaysScroll(page: Page): Promise<number> {
  return page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
}

/**
 * What in `scope` sticks out of it or is cut off: an element whose box leaves the scope's box
 * sideways, and a chip or note whose text is drawn outside its own box (a clipped label or a note running past its edge), and a chip taller than one line.
 * Elements without a box, which are the ones of a closed section, are skipped.
 */
async function overflowing(scope: Locator): Promise<string[]> {
  return scope.evaluate((root: HTMLElement) => {
    const rootBox = root.getBoundingClientRect();
    const problems: string[] = [];
    for (const element of root.querySelectorAll<HTMLElement>("*")) {
      const box = element.getBoundingClientRect();
      if (box.width === 0 || box.height === 0) continue;
      const name = `${element.tagName.toLowerCase()}[${element.dataset["testid"] ?? ""}] "${(element.textContent ?? "").slice(0, 40)}"`;
      if (box.left < rootBox.left - 0.5 || box.right > rootBox.right + 0.5) problems.push(`${name} leaves the palette sideways`);
      const note = element.matches('[data-testid^="section-note-"]');
      if (note && element.scrollWidth > element.clientWidth + 0.5) problems.push(`${name} is wider than its box`);
      // A chip is one line (36 px tall on a phone): a narrower box makes its label wrap and the chip grow.
      if (element.matches('[data-testid^="tag-btn-"]') && box.height > 40) problems.push(`${name} wraps onto several lines`);
      // A chip clips its label (overflow hidden), so its text is measured by a range: where the text is
      // drawn, not how far the box scrolls.
      if (note || element.matches('[data-testid^="tag-btn-"]')) {
        const range = document.createRange();
        range.selectNodeContents(element);
        const text = range.getBoundingClientRect();
        if (text.width > 0 && (text.left < box.left - 0.5 || text.right > box.right + 0.5 || text.top < box.top - 0.5 || text.bottom > box.bottom + 0.5)) {
          problems.push(`${name} draws its text outside its box`);
        }
      }
    }
    return problems;
  });
}

for (const { name, viewport, touch } of cases) {
  for (const { locale, label } of languages) {
    test.describe(`${label} at ${name}`, () => {
      test.use({ locale, viewport, ...(touch ? { hasTouch: true, isMobile: true } : {}) });

      const choose = (target: Locator) => (touch ? target.tap() : target.click());

      /** The character editor of the saved card, opened as a person does from the form. */
      async function openEditor(page: Page, baseURL: string | undefined): Promise<Locator> {
        if (baseURL === undefined) throw new Error("The Playwright config must set baseURL");
        unmocked = await mockApi(page, new URL(baseURL).origin);
        // Registered after the fixtures' own route, so this one answers first.
        await page.route(/\/characters(\?.*)?$/, (route) => route.fulfill({ json: characters }));
        await page.goto("/");
        await expect(page.getByRole("heading", { name: "Waifu Studio" })).toBeVisible();
        await networkSettled(page);
        const create = page.getByTestId("open-create-drawer");
        if (await create.isVisible()) await choose(create);
        await choose(page.getByTestId("btn-open-character-drawer"));
        const edit = page.getByTestId("btn-edit-character-card-old");
        await expect(edit).toBeVisible();
        await choose(edit);
        const editor = page.getByTestId("character-modal");
        await expect(editor.getByTestId("moe-palette")).toBeVisible();
        return editor;
      }

      test("shows the new sections and every note beside its tags, with nothing cut off or sticking out", async ({ page, baseURL }) => {
        const editor = await openEditor(page, baseURL);
        const palette = editor.getByTestId("moe-palette");
        const language = locale === "en-US" ? "en" : "zh";
        const open = async (group: string, tab: string, section: string) => {
          await choose(palette.getByTestId(`group-${group}`));
          await choose(palette.getByTestId(`tab-${tab}`));
          await choose(palette.getByRole("tabpanel").getByTestId("expand-all"));
          const toggle = palette.getByTestId(`section-toggle-${section}`);
          await toggle.scrollIntoViewIfNeeded();
          await expect(toggle).toBeVisible();
          return toggle;
        };
        const settled = async (where: string) => {
          expect(await overflowing(palette), where).toEqual([]);
          expect(await sidewaysScroll(page)).toBeLessThanOrEqual(0);
        };
        for (const { group, tab, section, ...title } of NEW_SECTIONS) {
          await expect(await open(group, tab, section)).toContainText(title[language]);
          await expect(palette.locator(`#section-body-${section} [data-testid^="tag-btn-"]`).first()).toBeVisible();
          await settled(`${group}/${tab}/${section}`);
        }
        for (const { group, tab, section, ...text } of NOTES) {
          await open(group, tab, section);
          const note = palette.getByTestId(`section-note-${section}`);
          await note.scrollIntoViewIfNeeded();
          await expect(note).toBeVisible();
          await expect(note).toContainText(text[language]);
          // The note sits in its section, with the chips it is about.
          await expect(palette.locator(`#section-body-${section}`).getByTestId(`section-note-${section}`)).toHaveCount(1);
          await expect(palette.locator(`#section-body-${section} [data-testid^="tag-btn-"]`).first()).toBeVisible();
          await settled(`${group}/${tab}/${section}`);
        }
        // Every tab of the palette, opened fully, keeps its chips and notes inside the editor.
        for (const group of ["hair", "face", "character"]) {
          await choose(palette.getByTestId(`group-${group}`));
          for (const tab of await palette.getByRole("tab").all()) {
            await choose(tab);
            await choose(palette.getByRole("tabpanel").getByTestId("expand-all"));
            await settled(`${group} tab`);
          }
        }
      });

      test("shows a saved card's tags that the palette no longer offers, in the tags field and in the card's list entry", async ({ page, baseURL }) => {
        const editor = await openEditor(page, baseURL);
        const field = editor.getByTestId("input-character-prompt");
        await expect(field).toHaveValue(STORED);
        // The field wraps its text: nothing sticks out and no tag is cut off.
        const box = await field.evaluate((element: HTMLTextAreaElement) => ({ scrollWidth: element.scrollWidth, clientWidth: element.clientWidth }));
        expect(box.scrollWidth).toBeLessThanOrEqual(box.clientWidth);
        expect(await sidewaysScroll(page)).toBeLessThanOrEqual(0);
        // Only silver hair is still a palette tag, so it alone is a chip; the others stay where a person can edit them.
        await expect(editor.locator('[data-testid^="selected-"]')).toHaveCount(1);
        await expect(editor.getByTestId("selected-silver-hair")).toBeVisible();
        for (const tag of REMOVED) expect(await field.inputValue()).toContain(tag);
        // A palette choice replaces the colour and leaves them all.
        await choose(editor.getByTestId("moe-palette").getByTestId("tag-btn-white-hair"));
        await expect(field).toHaveValue(STORED.replace("silver hair", "white hair"));
        await choose(editor.getByRole("button", { name: /^(Cancel|取消)$/ }));
        await expect(page.getByTestId("character-tags-card-old")).toHaveText(STORED);
      });
    });
  }
}
