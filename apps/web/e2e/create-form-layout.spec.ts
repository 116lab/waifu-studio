import { expect, test, type Locator, type Page } from "@playwright/test";
import type { components } from "../src/api/schema";
import { mockApi, openAllJobs } from "./fixtures";

type Schemas = components["schemas"];

// A long name, as a deployment's presets often have; with a rating (so Content shows), img2img (so Image input shows),
// inpaint (so Retouch is offered) and variation (so Settings holds the Variation group), every row of the form is there.
const preset: Schemas["PresetResponse"] = {
  name: "Anime portrait detailed watercolour v2 long name 1216",
  workflow: "anime",
  model: "anime-model.safetensors",
  license: "Example licence",
  source_url: "https://example.test/anime",
  style_tags: ["masterpiece"],
  negative_tags: ["low quality"],
  rating: {
    safe: { style: ["safe"], negative: ["nsfw"] },
    sensitive: { style: ["sensitive"], negative: ["explicit"] },
    unrestricted: { style: [], negative: [] },
  },
  params: { steps: 28, cfg: 5, width: 832, height: 1216, sampler: "euler" },
  size: { width: { default: 832, min: 64, max: 2048 }, height: { default: 1216, min: 64, max: 2048 } },
  img2img: { workflow: "anime-img2img", denoise: { default: 0.65, min: 0.2, max: 0.9 }, params: { steps: 28 } },
  inpaint: { workflow: "inpaint-anime", denoise: { default: 0.7, min: 0.05, max: 1 }, params: { steps: 28, cfg: 5 } },
  variation: { seed: { default: 0, min: 0, max: 18446744073709551615 }, strength: { default: 0, min: 0, max: 1 } },
  default: true,
};

const card = (id: string, name: string): Schemas["CharacterCard"] => ({
  id, name, prompt_tags: "1girl, silver hair", seed: null, preset: null, album_id: null,
  created_at: "2026-10-01T00:00:00Z", updated_at: "2026-10-01T00:00:00Z",
});

interface Setup {
  name: string;
  viewport: { width: number; height: number };
  /** The Create form is in the panel beside the gallery (64em and up) or in a drawer. */
  panel: boolean;
  touch: boolean;
}

const setups: Setup[] = [
  { name: "1440x900", viewport: { width: 1440, height: 900 }, panel: true, touch: false },
  { name: "1024x768", viewport: { width: 1024, height: 768 }, panel: true, touch: false },
  { name: "900x700", viewport: { width: 900, height: 700 }, panel: false, touch: false },
  { name: "390x844", viewport: { width: 390, height: 844 }, panel: false, touch: true },
];
const locales = ["en", "zh-Hant"] as const;

let unmocked: string[] = [];

test.afterEach(() => {
  expect(unmocked, "every request is a dev server asset or has a fixture").toEqual([]);
});

/** Opens the page with the Create form and returns the form's own locator. */
async function openForm(page: Page, baseURL: string | undefined, setup: Setup, locale: string, cards: Schemas["CharacterCard"][] = []): Promise<Locator> {
  if (baseURL === undefined) throw new Error("The Playwright config must set baseURL");
  unmocked = await mockApi(page, new URL(baseURL).origin, { presets: [preset], createOpen: setup.panel });
  if (cards.length > 0) {
    await page.route("**/characters", async (route) => {
      if (route.request().method() === "GET" && new URL(route.request().url()).pathname === "/characters") await route.fulfill({ json: cards });
      else await route.fallback();
    });
  }
  await page.addInitScript((value) => window.localStorage.setItem("waifu.locale", value), locale);
  await page.goto("/");
  await openAllJobs(page);
  await expect(page.getByRole("heading", { name: "Waifu Studio" })).toBeVisible();
  if (!setup.panel) {
    const opener = page.getByTestId("open-create-drawer");
    if (setup.touch) await opener.tap();
    else await opener.click();
    await expect(page.getByTestId("create-drawer").getByRole("dialog")).toBeVisible();
  }
  await expect(page.locator("#preset")).toHaveValue(preset.name);
  await page.waitForLoadState("networkidle");
  const fields = page.locator(".generate-panel__fields");
  // A drawer slides in: the form is measured once its box has stood still for several frames, not after a fixed wait.
  await fields.evaluate((element) => new Promise<void>((resolve) => {
    let last = "";
    let still = 0;
    const step = () => {
      const bounds = element.getBoundingClientRect();
      const now = `${bounds.x},${bounds.y},${bounds.width},${bounds.height}`;
      still = now === last ? still + 1 : 0;
      last = now;
      if (still >= 8) resolve(); else requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
  }));
  return fields;
}

interface Box { x: number; y: number; width: number; height: number }

async function box(locator: Locator): Promise<Box> {
  await expect(locator).toBeVisible();
  const found = await locator.boundingBox();
  expect(found).not.toBeNull();
  return found!;
}

async function style(locator: Locator, ...properties: string[]): Promise<string[]> {
  return locator.evaluate((element, names) => {
    const computed = getComputedStyle(element);
    return names.map((name) => computed.getPropertyValue(name));
  }, properties);
}

const rowTestIds = ["toggle-custom-size", "toggle-style-tags", "toggle-negative-block", "toggle-image-input", "toggle-settings"];

for (const setup of setups) {
  for (const locale of locales) {
    test.describe(`Create form layout at ${setup.name} in ${locale}`, () => {
      test.use({ viewport: setup.viewport, ...(setup.touch ? { hasTouch: true, isMobile: true } : {}) });

      test("shows both empty character slots beside Add, Prompt and Generate, with no sideways overflow", async ({ page, baseURL }) => {
        const fields = await openForm(page, baseURL, setup, locale);
        const visible = await box(fields);
        for (const slot of ["A", "B"]) {
          const slotBox = await box(page.getByTestId(`character-slot-${slot}`));
          expect(slotBox.height).toBeGreaterThan(0);
          await expect(page.getByTestId(`character-slot-${slot}`)).toHaveText(new RegExp(`^${slot} · \\S`));
        }
        // The empty slots are bordered rows like the others, each as wide as the character section.
        const section = await box(page.getByTestId("character-selection-row"));
        const rowA = await box(page.getByTestId("character-slot-A").locator("xpath=ancestor::div[contains(@class, 'generate-panel__character-chip')]"));
        expect(Math.abs(rowA.width - section.width)).toBeLessThanOrEqual(1);
        await expect(page.getByTestId("btn-open-character-drawer")).toBeVisible();

        // The first screen holds Mode, Preset, Characters with both slots and Prompt where the form is as tall as a laptop's.
        if (setup.panel && setup.viewport.height >= 800 || setup.viewport.height >= 844) {
          for (const control of [page.getByTestId("mode-switch"), page.locator("#preset"), page.getByTestId("character-slot-B"), page.locator("#prompt")]) {
            const found = await box(control);
            expect(found.y).toBeGreaterThanOrEqual(visible.y - 0.5);
            expect(found.y + found.height).toBeLessThanOrEqual(visible.y + visible.height + 0.5);
          }
        }

        expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(setup.viewport.width);
        expect(await fields.evaluate((element) => element.scrollWidth - element.clientWidth)).toBeLessThanOrEqual(0);

        const generate = page.getByTestId("generate-footer").locator('button[type="submit"]');
        const generateBox = await box(generate);
        expect(generateBox.y + generateBox.height).toBeLessThanOrEqual(setup.viewport.height + 0.5);
        expect(generateBox.x).toBeGreaterThanOrEqual(0);
        expect(generateBox.x + generateBox.width).toBeLessThanOrEqual(setup.viewport.width + 0.5);
      });

      test("sizes section headings 15px/700 and field labels 14px/600, one level each", async ({ page, baseURL }) => {
        const fields = await openForm(page, baseURL, setup, locale);
        const settings = page.getByTestId("toggle-settings");
        await settings.scrollIntoViewIfNeeded();
        if (setup.touch) await settings.tap(); else await settings.click();
        await page.locator("#variation-strength").fill("0.25");

        const headings = [
          page.getByTestId("character-selection-row").locator(".generate-panel__heading"),
          page.locator('label[for="prompt"]'),
          page.getByTestId("output-block").locator(".generate-panel__heading"),
          page.locator("#variation-heading"),
        ];
        const headingStyles: string[][] = [];
        for (const heading of headings) {
          await heading.scrollIntoViewIfNeeded();
          headingStyles.push(await style(heading, "font-size", "font-weight", "color"));
        }
        for (const [size, weight] of headingStyles) {
          expect(size).toBe("15px");
          expect(weight).toBe("700");
        }
        expect(new Set(headingStyles.map(([, , color]) => color)).size, "one heading colour").toBe(1);

        const labels = [
          page.locator('label[for="preset"]'),
          page.getByTestId("size-control").locator("p").first(),
          page.getByTestId("output-block").locator(".generate-panel__field-label"),
          page.locator('label[for="seed"]'),
          page.locator('label[for="batch-count"]'),
          page.locator('label[for="steps"]'),
          page.locator('label[for="variation-strength"]'),
          page.locator('label[for="variation-seed"]'),
        ];
        const labelColors: string[] = [];
        for (const label of labels) {
          await label.scrollIntoViewIfNeeded();
          const [size, weight, color] = await style(label, "font-size", "font-weight", "color");
          expect([size, weight]).toEqual(["14px", "600"]);
          labelColors.push(color!);
        }
        // A heading is brighter than a field label.
        const channel = (color: string) => Number(/\d+/.exec(color)![0]);
        expect(channel(headingStyles[0]![2]!)).toBeGreaterThan(Math.max(...labelColors.map(channel)));
        await expect(fields).toBeVisible();
      });

      test("spaces fields 12px, sections 20px and what is inside a field 6px, as Create and Retouch alike", async ({ page, baseURL }) => {
        const fields = await openForm(page, baseURL, setup, locale);

        /** The gaps between the form's visible children, and what each following child is. */
        const gaps = async () => fields.evaluate((element) => {
          const children = [...element.children].filter((child) => child.getClientRects().length > 0 && child.getBoundingClientRect().height > 0);
          return children.slice(1).map((child, index) => {
            const previous = children[index]!;
            return {
              name: `${(child as HTMLElement).dataset["testid"] ?? child.className}`,
              gap: child.getBoundingClientRect().top - previous.getBoundingClientRect().bottom,
              section: child.classList.contains("generate-panel__section") || previous.classList.contains("generate-panel__output"),
            };
          });
        });
        const createGaps = await gaps();
        expect(createGaps.length).toBeGreaterThan(6);
        for (const { name, gap, section } of createGaps) {
          expect(Math.abs(gap - (section ? 20 : 12)), `${name}: ${gap}px`).toBeLessThanOrEqual(1);
        }

        // Inside Output: heading to Size, Size to Content 12, Content's label to its control.
        const output = page.getByTestId("output-block");
        const heading = await box(output.locator(".generate-panel__heading"));
        const size = await box(page.getByTestId("size-control"));
        const content = await box(page.locator(".generate-panel__output-content"));
        expect(Math.abs(size.y - (heading.y + heading.height) - 6)).toBeLessThanOrEqual(1);
        expect(Math.abs(content.y - (size.y + size.height) - 12)).toBeLessThanOrEqual(1);
        const contentLabel = await box(page.locator(".generate-panel__output-content .generate-panel__label-row"));
        const contentControl = await box(page.getByTestId("content-level-control"));
        expect(Math.abs(contentControl.y - (contentLabel.y + contentLabel.height) - 6)).toBeLessThanOrEqual(1);

        // Retouch keeps the spacing, so the rows do not move 10px when the mode changes: Mode and Model stay put, and the
        // Source & mask section stands where Characters stood, 20 px under them, with Characters a section after it.
        const before = await fields.evaluate((element) => [...element.children].slice(0, 2).map((child) => child.getBoundingClientRect().top - element.getBoundingClientRect().top));
        const retouchSwitch = page.getByTestId("mode-switch").locator('input[value="retouch"]');
        await retouchSwitch.evaluate((input) => (input as HTMLInputElement).click());
        await expect(page.getByTestId("mask-status")).toBeVisible();
        const after = await fields.evaluate((element) => [...element.children].slice(0, 2).map((child) => child.getBoundingClientRect().top - element.getBoundingClientRect().top));
        expect(after.map(Math.round)).toEqual(before.map(Math.round));
        await expect(fields.locator(":scope > *").nth(1)).toHaveAttribute("data-testid", "retouch-source-section");
        for (const { name, gap, section } of await gaps()) {
          expect(Math.abs(gap - (section ? 20 : 12)), `retouch ${name}: ${gap}px`).toBeLessThanOrEqual(1);
        }

        // Settings: fields 12px apart, the Variation group 20px after them, its heading 12px over its first field.
        await page.getByTestId("mode-switch").locator('input[value="create"]').evaluate((input) => (input as HTMLInputElement).click());
        await page.getByTestId("toggle-settings").evaluate((button) => (button as HTMLButtonElement).click());
        const rows = page.locator(".generate-panel__settings-row");
        const first = await box(rows.nth(0));
        const variation = await box(rows.nth(1));
        expect(Math.abs(variation.y - (first.y + first.height) - 20)).toBeLessThanOrEqual(1);
        const seed = await box(page.locator("#seed").locator("xpath=ancestor::div[contains(@class, 'generate-panel__hinted')]").first());
        const count = await box(page.locator("#batch-count").locator("xpath=ancestor::div[contains(@class, 'generate-panel__hinted')]").first());
        expect(Math.abs(count.y - (seed.y + seed.height) - 12)).toBeLessThanOrEqual(1);
      });

      test("styles every collapsible row alike: chevron, label, plain summary, one height and width", async ({ page, baseURL }) => {
        const fields = await openForm(page, baseURL, setup, locale);
        const rows = [
          ...rowTestIds.map((id) => page.getByTestId(id)),
          page.locator(".generate-panel__tag-segment"),
        ];
        const fieldsBox = await box(fields);
        const measured = [];
        for (const row of rows) {
          await row.scrollIntoViewIfNeeded();
          const found = await box(row);
          const [borderColor, radius, borderWidth] = await style(row, "border-top-color", "border-top-left-radius", "border-top-width");
          const label = row.locator("button").first();
          const [weight, fontSize] = await style(await row.evaluate((element) => element.tagName) === "BUTTON" ? row : label, "font-weight", "font-size");
          const chevrons = await row.locator("svg").count();
          measured.push({ height: found.height, width: found.width, x: found.x, borderColor, radius, borderWidth, weight, fontSize, chevrons });
        }
        for (const row of measured) {
          expect(row.height, "36px rows").toBeCloseTo(36, 0);
          expect(Math.abs(row.width - measured[0]!.width)).toBeLessThanOrEqual(1);
          expect(Math.abs(row.x - measured[0]!.x)).toBeLessThanOrEqual(1);
          expect(row.width).toBeGreaterThan(fieldsBox.width - 12);
          expect(row.borderColor).toBe(measured[0]!.borderColor);
          expect(row.radius).toBe(measured[0]!.radius);
          expect(row.borderWidth).toBe("1px");
          expect(row.weight).toBe("600");
          expect(row.fontSize).toBe("14px");
          expect(row.chevrons, "a chevron").toBeGreaterThanOrEqual(1);
        }
        // The Tag groups count is plain text like the other summaries: no badge background, not upper-case.
        const [background, transform] = await style(page.getByTestId("tag-group-selected-count"), "background-color", "text-transform");
        expect(background).toBe("rgba(0, 0, 0, 0)");
        expect(transform).toBe("none");
      });

      test("stacks Size over Content at the form's width, so no option is cut and no chip wraps alone", async ({ page, baseURL }) => {
        const fields = await openForm(page, baseURL, setup, locale);
        const fieldsBox = await box(fields);
        const sizeControl = page.getByTestId("size-control");
        await sizeControl.scrollIntoViewIfNeeded();
        const size = await box(sizeControl);
        const control = page.getByTestId("content-level-control");
        const content = await box(control);
        expect(content.y).toBeGreaterThanOrEqual(size.y + size.height - 0.5);
        expect(Math.abs(content.x - size.x)).toBeLessThanOrEqual(1);
        expect(content.width).toBeGreaterThan(fieldsBox.width - 12);
        expect(size.width).toBeGreaterThan(fieldsBox.width - 12);
        // Nothing in Content's control is cut: it and each option fit their own box.
        expect(await control.evaluate((element) => element.scrollWidth - element.clientWidth)).toBeLessThanOrEqual(0);
        for (const option of await control.locator("label").all()) {
          expect(await option.evaluate((element) => element.scrollWidth - element.clientWidth)).toBeLessThanOrEqual(0);
        }
        // The aspect chips stand in one line.
        const tops = await page.getByTestId("size-chip").evaluateAll((chips) => chips.map((chip) => Math.round(chip.getBoundingClientRect().top)));
        expect(tops).toHaveLength(4);
        expect(new Set(tops).size).toBe(1);
      });

      test("puts Retouch's Source & mask first, under a section heading, with Choose image and the footer's reason on the first screen", async ({ page, baseURL }) => {
        const fields = await openForm(page, baseURL, setup, locale);
        await page.getByTestId("mode-switch").locator('input[value="retouch"]').evaluate((input) => (input as HTMLInputElement).click());
        const source = page.getByTestId("retouch-source-section");
        await expect(source.getByTestId("mask-status")).toBeVisible();
        expect(await fields.evaluate((element) => element.scrollTop)).toBe(0);

        // Source & mask stands between Model and Characters, a section of its own; Output keeps only its own heading.
        const model = await box(page.getByTestId("output-model"));
        const sourceBox = await box(source);
        const characters = await box(page.getByTestId("character-selection-row"));
        expect(sourceBox.y).toBeGreaterThanOrEqual(model.y + model.height - 0.5);
        expect(sourceBox.y + sourceBox.height).toBeLessThanOrEqual(characters.y + 0.5);
        const heading = source.locator(".generate-panel__heading");
        await expect(heading).toHaveText(locale === "en" ? "Source & mask" : "來源與遮罩");
        expect(await style(heading, "font-size", "font-weight")).toEqual(["15px", "700"]);
        await expect(page.getByTestId("output-block").getByTestId("retouch-block")).toHaveCount(0);
        await expect(page.getByTestId("output-block").locator(".generate-panel__heading")).toHaveCount(1);

        // Without scrolling, Choose image lies in the form's visible part and the footer says why Generate waits.
        const visible = await box(fields);
        const choose = await box(source.getByRole("button", { name: locale === "en" ? "Choose image" : "選擇圖片", exact: true }));
        expect(choose.y).toBeGreaterThanOrEqual(visible.y - 0.5);
        expect(choose.y + choose.height).toBeLessThanOrEqual(visible.y + visible.height + 0.5);
        const reason = page.getByTestId("generate-footer").getByTestId("generate-disabled-reason");
        await expect(reason).toHaveText(locale === "en" ? "Choose a source image." : "請選擇來源圖片。");
        const reasonBox = await box(reason);
        expect(reasonBox.y + reasonBox.height).toBeLessThanOrEqual(setup.viewport.height + 0.5);
        expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(setup.viewport.width);
      });

      for (const mode of ["create", "retouch"] as const) {
        test(`puts Style tags 12px under Tag groups, above Output and Negative, in ${mode === "create" ? "Create" : "Retouch"}`, async ({ page, baseURL }) => {
          await openForm(page, baseURL, setup, locale);
          if (mode === "retouch") {
            await page.getByTestId("mode-switch").locator('input[value="retouch"]').evaluate((input) => (input as HTMLInputElement).click());
            await expect(page.getByTestId("mask-status")).toBeVisible();
          }
          const tagGroups = await box(page.locator(".generate-panel__tag-segment"));
          const styleTags = await box(page.getByTestId("toggle-style-tags"));
          const output = await box(page.getByTestId("output-block"));
          const negative = await box(page.getByTestId("toggle-negative-block"));
          expect(Math.abs(styleTags.y - (tagGroups.y + tagGroups.height) - 12), `${styleTags.y} after ${tagGroups.y + tagGroups.height}`).toBeLessThanOrEqual(1);
          expect(styleTags.y + styleTags.height).toBeLessThanOrEqual(output.y + 0.5);
          expect(output.y + output.height).toBeLessThanOrEqual(negative.y + 0.5);
          await expect(page.getByTestId("style-tags-summary")).toHaveText("masterpiece");
        });
      }

      test("keeps each field's hint behind its (?), opened by a click or tap and by keyboard focus and closed by Escape, the form staying open", async ({ page, baseURL }) => {
        const fields = await openForm(page, baseURL, setup, locale);
        const press = async (locator: Locator) => { if (setup.touch) await locator.tap(); else await locator.click(); };
        const popover = page.locator(".generate-panel__hint-popover");
        const contentHint = page.getByRole("button", { name: locale === "en" ? "About Content" : "關於內容", exact: true });
        const caption = page.getByTestId("rating-caption");
        // The text is in the page, out of sight, until the (?) is opened.
        await expect(caption).toBeHidden();
        await expect(caption).toHaveText(locale === "en" ? "Positive: safe; Negative: nsfw; adds tags; not a filter" : "正面：safe；負面：nsfw；只會加入標籤，不會過濾內容");
        await expect(popover).toBeHidden();

        // By keyboard: Shift+Tab from Content's chosen level reaches the (?) beside its label, and focus opens it.
        await page.getByTestId("content-level-control").locator("input:checked").focus();
        await page.keyboard.press("Shift+Tab");
        await expect(contentHint).toBeFocused();
        await expect(popover).toBeVisible();
        await expect(popover).toHaveText((await caption.textContent())!);
        const shown = await box(popover);
        expect(shown.x).toBeGreaterThanOrEqual(-0.5);
        expect(shown.x + shown.width).toBeLessThanOrEqual(setup.viewport.width + 0.5);
        await page.keyboard.press("Escape");
        await expect(popover).toBeHidden();
        await expect(contentHint).toBeFocused();
        await expect(fields).toBeVisible();

        // By a click or a tap, with no hover on a touch screen: one opens it, the next closes it.
        await press(contentHint);
        await expect(popover).toBeVisible();
        await expect(popover).toHaveText((await caption.textContent())!);
        await press(contentHint);
        await expect(popover).toBeHidden();

        // Settings' fields keep their descriptions behind (?) controls too, and Escape closes one opened by a tap.
        const settings = page.getByTestId("toggle-settings");
        await settings.scrollIntoViewIfNeeded();
        await press(settings);
        const seedHint = page.getByRole("button", { name: locale === "en" ? "About Seed" : "關於種子", exact: true });
        await seedHint.scrollIntoViewIfNeeded();
        // When Settings' Collapse finishes opening, the form scrolls its fields into view smoothly. Wait until they sit
        // inside the form's scrolling area and stay put: while the content still moves under the resting pointer,
        // another field's (?) can pass under it and open its hint on hover.
        await expect.poll(() => page.getByTestId("settings-fields").evaluate((element) => new Promise<boolean>((resolve) => {
          const inView = () => {
            const shown = element.getBoundingClientRect();
            const frame = element.closest(".generate-panel__fields")!.getBoundingClientRect();
            return shown.top >= frame.top - 0.5 && shown.bottom <= frame.bottom + 0.5 ? `${shown.top}` : null;
          };
          const before = inView();
          requestAnimationFrame(() => requestAnimationFrame(() => resolve(before !== null && inView() === before)));
        }))).toBe(true);
        await expect(page.locator("#seed-description")).toBeHidden();
        const seedLabel = await box(page.locator('label[for="seed"]'));
        const seedHintBox = await box(seedHint);
        // Beside the label, on its line, and not inside it, so the field's name stays its label.
        expect(seedHintBox.x).toBeGreaterThanOrEqual(seedLabel.x + seedLabel.width - 0.5);
        expect(Math.abs((seedHintBox.y + seedHintBox.height / 2) - (seedLabel.y + seedLabel.height / 2))).toBeLessThanOrEqual(2);
        await expect(page.locator("#seed")).toHaveAccessibleName(locale === "en" ? "Seed" : "種子");
        await press(seedHint);
        await expect(popover).toHaveText((await page.locator("#seed-description").textContent())!);
        await page.keyboard.press("Escape");
        await expect(popover).toBeHidden();
        await expect(fields).toBeVisible();
        for (const label of locale === "en" ? ["Images", "Steps", "Strength"] : ["張數", "步數", "強度"]) {
          await expect(page.getByRole("button", { name: `${locale === "en" ? "About " : "關於"}${label}`, exact: true })).toHaveCount(1);
        }
        // Tab reaches each (?) after the label it stands beside and before the input under them.
        const about = (label: string) => page.getByRole("button", { name: `${locale === "en" ? "About " : "關於"}${label}`, exact: true });
        await seedHint.focus();
        const order = [
          page.locator("#seed"),
          page.getByRole("button", { name: locale === "en" ? "Randomize seed" : "隨機產生種子", exact: true }),
          about(locale === "en" ? "Images" : "張數"),
          page.locator("#batch-count"),
          about(locale === "en" ? "Steps" : "步數"),
          page.locator("#steps"),
          about(locale === "en" ? "Strength" : "強度"),
          page.locator("#variation-strength"),
        ];
        for (const next of order) {
          await page.keyboard.press("Tab");
          await expect(next).toBeFocused();
        }
        expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(setup.viewport.width);
      });

      test("keeps the layout's (?) beside the layout control with two characters, never alone on a line", async ({ page, baseURL }) => {
        await openForm(page, baseURL, setup, locale, [card("c1", "Aoi"), card("c2", "Mio Kisaragi")]);
        const press = async (locator: Locator) => { if (setup.touch) await locator.tap(); else await locator.click(); };
        await press(page.getByTestId("btn-open-character-drawer"));
        const drawer = page.locator('[data-testid="character-drawer"] [role="dialog"]');
        await expect(drawer).toBeVisible();
        await press(page.getByTestId("character-toggle-c1"));
        await press(page.getByTestId("character-toggle-c2"));
        await press(drawer.locator(".mantine-Drawer-close").first());
        await expect(drawer).toBeHidden();
        const control = page.getByTestId("character-layout");
        await control.scrollIntoViewIfNeeded();
        const hint = page.getByRole("button", { name: locale === "en" ? "About Character layout" : "關於角色配置", exact: true });
        const controlBox = await box(control);
        const hintBox = await box(hint);
        // On the control's line, after it.
        const middle = hintBox.y + hintBox.height / 2;
        expect(middle, JSON.stringify({ controlBox, hintBox })).toBeGreaterThanOrEqual(controlBox.y);
        expect(middle, JSON.stringify({ controlBox, hintBox })).toBeLessThanOrEqual(controlBox.y + controlBox.height);
        expect(hintBox.x).toBeGreaterThanOrEqual(controlBox.x + controlBox.width - 0.5);
        expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(setup.viewport.width);
      });

      if (!setup.touch) {
        test("closes a (?) shown by the pointer resting on it with Escape while the focus is in another field, then the form with the next Escape", async ({ page, baseURL }) => {
          const fields = await openForm(page, baseURL, setup, locale);
          const popover = page.locator(".generate-panel__hint-popover");
          await page.locator("#prompt").focus();
          const contentHint = page.getByRole("button", { name: locale === "en" ? "About Content" : "關於內容", exact: true });
          await contentHint.scrollIntoViewIfNeeded();
          await contentHint.hover();
          await expect(popover).toBeVisible();
          await expect(page.locator("#prompt")).toBeFocused();
          await page.keyboard.press("Escape");
          await expect(popover).toBeHidden();
          await expect(fields).toBeVisible();
          await expect(page.locator("#prompt")).toBeFocused();
          // The next Escape closes the panel or the drawer.
          await page.keyboard.press("Escape");
          await expect(fields).toBeHidden();
        });
      }

      if (setup.panel) {
        test("closes a (?) shown by the pointer with Escape while the focus is in the gallery, keeping the gallery's selection, which the next Escape clears", async ({ page, baseURL }) => {
          const fields = await openForm(page, baseURL, setup, locale);
          const popover = page.locator(".generate-panel__hint-popover");
          const tile = page.locator(".gallery-tile").filter({ has: page.locator(".gallery-tile-checkbox") }).first();
          const checkbox = tile.locator(".gallery-tile-checkbox");
          // The checkbox shows on a tile the pointer rests on.
          await tile.hover();
          await checkbox.click();
          await expect(checkbox).toHaveAttribute("aria-checked", "true");
          await expect(checkbox).toBeFocused();
          const contentHint = page.getByRole("button", { name: locale === "en" ? "About Content" : "關於內容", exact: true });
          await contentHint.scrollIntoViewIfNeeded();
          await contentHint.hover();
          await expect(popover).toBeVisible();
          await expect(checkbox).toBeFocused();
          // One Escape closes the hint and does nothing else.
          await page.keyboard.press("Escape");
          await expect(popover).toBeHidden();
          await expect(checkbox).toHaveAttribute("aria-checked", "true");
          await expect(fields).toBeVisible();
          // The next is the gallery's, which clears its selection; the panel stays open, as the press was not in it.
          await page.keyboard.press("Escape");
          await expect(checkbox).toHaveAttribute("aria-checked", "false");
          await expect(fields).toBeVisible();
        });
      }

      test("keeps the {characters} line under Prompt in sight on one line", async ({ page, baseURL }) => {
        await openForm(page, baseURL, setup, locale);
        const hint = page.getByTestId("prompt-marker-hint");
        await expect(hint).toBeVisible();
        await expect(hint).toContainText("{characters}");
        const lines = await hint.evaluate((element) => {
          const range = document.createRange();
          range.selectNodeContents(element);
          return new Set(Array.from(range.getClientRects(), (rect) => Math.round(rect.top))).size;
        });
        expect(lines).toBe(1);
      });

      test("scrolls Settings' first field into the form's view when Settings is opened", async ({ page, baseURL }) => {
        const fields = await openForm(page, baseURL, setup, locale);
        const toggle = page.getByTestId("toggle-settings");
        // The row at the bottom edge of the form's view, where a viewer scrolling down first meets it.
        await toggle.evaluate((element) => element.scrollIntoView({ block: "end" }));
        if (setup.touch) await toggle.tap(); else await toggle.click();
        await expect(toggle).toHaveAttribute("aria-expanded", "true");
        const inView = async () => {
          const area = (await fields.boundingBox())!;
          return Promise.all([page.locator('[data-testid="settings-fields"] .mantine-SegmentedControl-root').first(), page.locator("#seed")].map(async (control) => {
            const found = await control.boundingBox();
            return found !== null && found.y >= area.y - 0.5 && found.y + found.height <= area.y + area.height + 0.5;
          }));
        };
        await expect.poll(inView).toEqual([true, true]);
      });
    });
  }
}

// 600x800 is below 48em with a mouse, where only the narrow-width rule makes the buttons 36 px.
for (const setup of [setups[0]!, { name: "600x800", viewport: { width: 600, height: 800 }, panel: false, touch: false }, setups[3]!]) {
  test.describe(`Create form buttons at ${setup.name}`, () => {
    test.use({ viewport: setup.viewport, ...(setup.touch ? { hasTouch: true, isMobile: true } : {}) });

    test("styles Add, Swap A and B and Remove alike, 28px tall and 36px below 48em", async ({ page, baseURL }) => {
      const narrow = setup.viewport.width < 768;
      await openForm(page, baseURL, setup, "en", [card("c1", "Aoi"), card("c2", "Mio")]);
      const press = async (locator: Locator) => { if (setup.touch) await locator.tap(); else await locator.click(); };
      await press(page.getByTestId("btn-open-character-drawer"));
      const drawer = page.locator('[data-testid="character-drawer"] [role="dialog"]');
      await expect(drawer).toBeVisible();
      await press(page.getByTestId("character-toggle-c1"));
      await press(page.getByTestId("character-toggle-c2"));
      await press(drawer.locator('[aria-label="Close"]').first());
      await expect(page.getByTestId("character-slot-B")).toContainText("Mio");

      const buttons = [
        page.getByTestId("btn-open-character-drawer"),
        page.getByTestId("character-swap"),
        page.getByTestId("character-chip-remove").first(),
      ];
      const measured = [];
      for (const button of buttons) {
        await button.scrollIntoViewIfNeeded();
        const found = await box(button);
        const [background, borderColor, color, fontWeight] = await style(button, "background-color", "border-top-color", "color", "font-weight");
        measured.push({ height: found.height, width: found.width, background, borderColor, color, fontWeight });
      }
      for (const found of measured) {
        expect(found.height).toBeGreaterThanOrEqual(narrow ? 35.5 : 27.5);
        expect(found.width).toBeGreaterThanOrEqual(narrow ? 35.5 : 27.5);
        expect(found.background).toBe(measured[0]!.background);
        expect(found.borderColor).toBe(measured[0]!.borderColor);
        expect(found.color).toBe(measured[0]!.color);
        expect(found.fontWeight).toBe(measured[0]!.fontWeight);
      }
      // The buttons keep their names.
      await expect(page.getByTestId("character-swap")).toHaveAccessibleName("Swap A and B");
      await expect(page.getByTestId("character-chip-remove").first()).toHaveAccessibleName("Remove Aoi");
    });
  });
}
