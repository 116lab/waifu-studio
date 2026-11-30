import { expect, test, type Locator, type Page } from "@playwright/test";
import { mockApi, openAllJobs } from "./fixtures";
import type { components } from "../src/api/schema";

type Preset = components["schemas"]["PresetResponse"];

// A long name, as a deployment's presets often have, so the Model field is judged on what it shows of it.
const LONG_PRESET_NAME = "Anime portrait detailed watercolour v2 long name 1216";

const ratedLayoutPresets: Preset[] = [{
  name: LONG_PRESET_NAME,
  workflow: "anime",
  model: "anime-model.safetensors",
  license: "Example licence",
  source_url: "https://example.test/anime",
  style_tags: ["masterpiece"],
  negative_tags: ["low quality"],
  rating: { safe: { style: ["safe"], negative: ["nsfw"] }, sensitive: { style: ["sensitive"], negative: ["explicit"] } },
  params: { steps: 28, cfg: 5, width: 832, height: 1216, sampler: "euler" },
  size: { width: { default: 832, min: 64, max: 2048 }, height: { default: 1216, min: 64, max: 2048 } },
  inpaint: null,
  default: true,
}];

interface Viewport {
  width: number;
  height: number;
}

// Desktop viewports are at least 64em wide and show the form beside the gallery;
// the others use the gallery-first layout with a fixed Create button and drawer.
const desktopViewports: Viewport[] = [
  { width: 1920, height: 1080 },
  { width: 1440, height: 900 },
  { width: 1024, height: 768 },
];
const compactViewports: Viewport[] = [
  { width: 1023, height: 768 },
  { width: 768, height: 1024 },
  { width: 390, height: 844 },
];

let unmocked: string[] = [];

test.beforeEach(async ({ page, baseURL }) => {
  if (baseURL === undefined) throw new Error("The Playwright config must set baseURL");
  unmocked = await mockApi(page, new URL(baseURL).origin, { presets: ratedLayoutPresets });
  await page.goto("/");
  await openAllJobs(page);
  await expect(page.getByRole("heading", { name: "Waifu Studio" })).toBeVisible();
  await page.waitForLoadState("networkidle");
});

test.afterEach(() => {
  expect(unmocked, "every request is a dev server asset or has a fixture").toEqual([]);
});

function label({ width, height }: Viewport): string {
  return `${width}x${height}`;
}

async function expectInsideViewport(locator: Locator, viewport: Viewport): Promise<void> {
  // Polls so drawer transitions can settle before the box is judged.
  await expect
    .poll(async () => {
      const box = await locator.boundingBox();
      if (box === null) return "not rendered";
      const inside =
        box.x >= 0 &&
        box.y >= 0 &&
        box.x + box.width <= viewport.width + 0.5 &&
        box.y + box.height <= viewport.height + 0.5;
      return inside ? "inside" : `outside: ${JSON.stringify(box)}`;
    })
    .toBe("inside");
}

async function scrollWidth(page: Page): Promise<number> {
  return page.evaluate(() => document.documentElement.scrollWidth);
}

function topBar(page: Page): Locator {
  return page.locator("header.studio-topbar");
}

// The top bar is 52 px tall from 48em up and 48 px below, where its actions move into a menu.
function expectedTopBarHeight({ width }: Viewport): number {
  return width >= 768 ? 52 : 48;
}

async function openCreateDrawer(page: Page): Promise<Locator> {
  await page.getByTestId("open-create-drawer").click();
  const drawer = page.getByRole("dialog", { name: "Create image" });
  await expect(drawer).toBeVisible();
  return drawer;
}

for (const viewport of [...desktopViewports, ...compactViewports]) {
  test.describe(`at ${label(viewport)}`, () => {
    test.use({ viewport });

    test("the page has no horizontal overflow", async ({ page }) => {
      expect(await scrollWidth(page)).toBeLessThanOrEqual(viewport.width);
    });

    test("the top bar is compact and sits at the top", async ({ page }) => {
      const box = await topBar(page).boundingBox();
      expect(box).not.toBeNull();
      expect(box?.y).toBe(0);
      expect(box?.height).toBeCloseTo(expectedTopBarHeight(viewport), 0);
      expect(box?.width).toBeLessThanOrEqual(viewport.width);
    });

    test("every visible top bar button is at least 36 px tall and inside the viewport", async ({ page }) => {
      const buttons = topBar(page).locator("button:visible");
      const sizes = await buttons.evaluateAll((elements) =>
        elements.map((button) => {
          const rect = button.getBoundingClientRect();
          return {
            name: button.getAttribute("aria-label") ?? button.textContent?.trim() ?? "",
            height: rect.height,
            right: rect.right,
          };
        }),
      );
      expect(sizes.length).toBeGreaterThan(0);
      expect(sizes.filter(({ height }) => height < 36)).toEqual([]);
      expect(sizes.filter(({ right }) => right > viewport.width + 0.5)).toEqual([]);
    });

    test("a full-page screenshot is saved", async ({ page }, testInfo) => {
      await page.screenshot({
        path: testInfo.outputPath(`layout-${label(viewport)}.png`),
        fullPage: true,
      });
    });
  });
}

for (const viewport of desktopViewports) {
  test.describe(`at ${label(viewport)}`, () => {
    test.use({ viewport });

    test("the window does not scroll vertically", async ({ page }) => {
      const height = await page.evaluate(() => document.documentElement.scrollHeight);
      expect(height).toBeLessThanOrEqual(viewport.height);
    });

    test("the Generate button is fully inside the viewport", async ({ page }) => {
      const generate = page.getByRole("button", { name: "Generate", exact: true });
      await expect(generate).toBeVisible();
      await expectInsideViewport(generate, viewport);
    });
  });
}

for (const viewport of compactViewports) {
  test.describe(`at ${label(viewport)}`, () => {
    test.use({ viewport });

    test("the Create button is visible and fixed", async ({ page }) => {
      const create = page.getByTestId("open-create-drawer");
      await expect(create).toBeVisible();
      await expect(create).toHaveCSS("position", "fixed");
    });

    test("the create drawer opens inside the viewport", async ({ page }) => {
      const drawer = await openCreateDrawer(page);
      await expectInsideViewport(drawer, viewport);
    });
  });
}

test.describe("at 390x844", () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test("Models, System and the language sit in the More menu", async ({ page }) => {
    const bar = topBar(page);
    await expect(bar.getByRole("button", { name: "Models" })).toHaveCount(0);
    await expect(bar.getByRole("button", { name: "System" })).toHaveCount(0);
    await bar.getByRole("button", { name: "More" }).click();
    const menu = page.getByRole("menu");
    await expect(menu.getByRole("menuitem", { name: "Models" })).toBeVisible();
    await expect(menu.getByRole("menuitem", { name: "System" })).toBeVisible();
    await expect(menu.getByRole("menuitemradio", { name: "繁體中文" })).toBeVisible();
    await expectInsideViewport(menu, { width: 390, height: 844 });
  });

  test("every visible button in the create drawer is at least 36 px tall", async ({ page }) => {
    const drawer = await openCreateDrawer(page);
    await expectInsideViewport(drawer, { width: 390, height: 844 });
    const buttons = await drawer.locator("button:visible").evaluateAll((elements) =>
      elements.map((button) => ({
        name: button.getAttribute("aria-label") ?? button.textContent?.trim() ?? "",
        height: button.getBoundingClientRect().height,
      })),
    );
    expect(buttons.length).toBeGreaterThan(0);
    expect(buttons.filter(({ height }) => height < 36)).toEqual([]);
  });
});

// Chromium reports every safe-area inset as 0, so a non-zero inset cannot be emulated; what the
// browser can show is that the page asks to cover the display and that it keeps, rather than
// drops as invalid, each declaration that adds the bottom inset to a bottom control's offset.
test.describe("safe areas at 390x844", () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test("the page covers the display and the bottom controls add the bottom safe-area inset", async ({ page }) => {
    const viewport = await page.locator('meta[name="viewport"]').getAttribute("content");
    expect(viewport?.split(",").map((part) => part.trim())).toContain("viewport-fit=cover");
    await page.locator(".gallery-tile-action").first().click();
    const viewer = page.getByRole("dialog", { name: "Image viewer" });
    await expect(viewer.locator(".gallery-viewer__content")).toBeVisible();
    const declarations = await page.evaluate(() => {
      const found: Record<string, string> = {};
      const visit = (rules: CSSRuleList) => {
        for (const rule of Array.from(rules)) {
          if (rule instanceof CSSStyleRule) {
            for (const property of ["bottom", "padding-bottom", "--gallery-selection-bar-bottom"]) {
              const value = rule.style.getPropertyValue(property);
              if (value !== "") found[`${rule.selectorText} ${property}`] = value;
            }
          } else if (rule instanceof CSSGroupingRule) visit(rule.cssRules);
        }
      };
      for (const sheet of Array.from(document.styleSheets)) visit(sheet.cssRules);
      return found;
    });
    for (const key of [
      ".studio-create-button.mantine-Button-root bottom",
      ".studio-create-drawer .mantine-Drawer-body padding-bottom",
      ".studio-gallery-column padding-bottom",
      ".gallery-area --gallery-selection-bar-bottom",
      ".gallery-viewer__sheet padding-bottom",
    ]) {
      expect(declarations[key], key).toContain("env(safe-area-inset-bottom");
    }
    expect(declarations[".gallery-selection-bar bottom"]).toBe("var(--gallery-selection-bar-bottom)");
    // With a zero inset the Create button keeps its 16 px offset.
    const create = await page.getByTestId("open-create-drawer").boundingBox();
    expect(create && create.y + create.height).toBeCloseTo(844 - 16, 0);
  });
});

const foldViewports: Viewport[] = [
  { width: 1184, height: 800 },
  { width: 1440, height: 900 },
];
const foldLocales = [
  { locale: "en", label: "en" },
  { locale: "zh-Hant", label: "zh-TW" },
] as const;

for (const viewport of foldViewports) {
  for (const locale of foldLocales) {
    test.describe(`Create form fold at ${label(viewport)} in ${locale.label}`, () => {
      test.use({ viewport });

      test("keeps Mode, a readable Model field, Characters with both empty slots and Prompt on the first screen, with Size and Content below", async ({ page }) => {
        if (locale.locale !== "en") {
          await page.evaluate((value) => window.localStorage.setItem("waifu.locale", value), locale.locale);
          await page.reload();
          await expect(page.getByRole("heading", { name: "Waifu Studio" })).toBeVisible();
        }

        const fields = page.locator(".generate-panel__fields");
        const visibleFields = await fields.boundingBox();
        expect(visibleFields).not.toBeNull();
        expect(await fields.evaluate((element) => element.scrollTop)).toBe(0);
        expect(await page.evaluate(() => window.scrollY)).toBe(0);

        const mode = await page.getByTestId("mode-switch").boundingBox();
        const model = await page.getByTestId("output-model").boundingBox();
        expect(mode).not.toBeNull();
        expect(model).not.toBeNull();
        expect(model!.y, "Model sits under Mode").toBeGreaterThanOrEqual(mode!.y + mode!.height - 0.5);
        expect(model!.x + model!.width).toBeLessThanOrEqual(visibleFields!.x + visibleFields!.width + 0.5);
        const presetBox = await page.locator("#preset").boundingBox();
        expect(presetBox).not.toBeNull();
        expect(presetBox!.width, "the preset field shows enough of a long name").toBeGreaterThanOrEqual(200);
        await expect(page.locator("#preset")).toHaveAttribute("title", LONG_PRESET_NAME);
        const info = await page.getByTestId("preset-info-button").boundingBox();
        expect(info).not.toBeNull();
        expect(info!.width).toBeGreaterThanOrEqual(36);
        expect(info!.height).toBeGreaterThanOrEqual(36);
        expect(info!.x, "the information control sits beside the field, not over it").toBeGreaterThanOrEqual(presetBox!.x + presetBox!.width - 0.5);
        expect(await page.locator(".generate-panel__mode-model").evaluate((element) => element.scrollWidth))
          .toBeLessThanOrEqual(await page.locator(".generate-panel__mode-model").evaluate((element) => element.clientWidth) + 1);
        expect(await page.locator(".generate-panel__output-stack").evaluate((element) => element.scrollWidth))
          .toBeLessThanOrEqual(await page.locator(".generate-panel__output-stack").evaluate((element) => element.clientWidth) + 1);

        for (const control of [
          page.locator("#prompt").locator("xpath=ancestor::div[contains(@class, 'mantine-InputWrapper-root')]").first(),
          page.locator("#preset"),
          page.getByTestId("character-selection-row"),
          page.getByTestId("character-slot-A"),
          page.getByTestId("character-slot-B"),
        ]) {
          await expect(control).toBeVisible();
          const box = await control.boundingBox();
          expect(box).not.toBeNull();
          expect(box!.y).toBeGreaterThanOrEqual(visibleFields!.y - 0.5);
          expect(box!.y + box!.height).toBeLessThanOrEqual(visibleFields!.y + visibleFields!.height + 0.5);
        }

        // The empty Characters section is its header and two slot rows, found at once; Size and Content start below the first screen.
        const characters = page.getByTestId("character-selection-row");
        await expect(characters).toBeVisible();
        expect((await characters.boundingBox())?.height).toBeLessThanOrEqual(110);
        const prompt = await page.locator("#prompt").boundingBox();
        const size = await page.getByTestId("size-control").boundingBox();
        expect(prompt).not.toBeNull();
        expect(size!.y, "Size starts below Prompt").toBeGreaterThanOrEqual(prompt!.y + prompt!.height - 0.5);
      });
    });
  }
}

const drawerViewports: Viewport[] = [
  { width: 1023, height: 768 },
  { width: 390, height: 844 },
];

for (const viewport of drawerViewports) {
  test.describe(`Create drawer at ${label(viewport)}`, () => {
    test.use({ viewport });

    test("has no horizontal overflow and keeps Generate in the viewport", async ({ page }) => {
      const drawer = await openCreateDrawer(page);
      expect(await scrollWidth(page)).toBeLessThanOrEqual(viewport.width);
      expect(await drawer.evaluate((element) => element.scrollWidth)).toBeLessThanOrEqual(await drawer.evaluate((element) => element.clientWidth) + 1);
      const generate = drawer.getByRole("button", { name: "Generate", exact: true });
      await expect(generate).toBeVisible();
      await expectInsideViewport(generate, viewport);
    });
  });
}

test.describe("preset information icon at 1440x900", () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  test("the preset information control shows an svg icon and no text glyph", async ({ page }) => {
    const info = page.getByRole("button", { name: "Preset information" });
    await expect(info).toBeVisible();
    await expect(info.locator("svg")).toBeVisible();
    expect((await info.textContent())?.trim()).toBe("");
  });
});

test.describe("body text at 1440x900", () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  test("the body renders a 1.6 line height", async ({ page }) => {
    const ratio = await page.evaluate(() => {
      const style = getComputedStyle(document.body);
      return parseFloat(style.lineHeight) / parseFloat(style.fontSize);
    });
    expect(ratio).toBeCloseTo(1.6, 3);
  });
});
