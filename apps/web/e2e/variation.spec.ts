import { expect, test, type Locator, type Page } from "@playwright/test";
import type { components } from "../src/api/schema";
import { finishedJobs, jobWithImages, mockApi, networkSettled, openAllJobs } from "./fixtures";

type Schemas = components["schemas"];

interface Viewport {
  width: number;
  height: number;
}

interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

const desktop: Viewport = { width: 1440, height: 900 };
const phone: Viewport = { width: 390, height: 844 };
const SEED = 123;

/** The fixtures' anime preset with a workflow that takes a variation seed and strength. */
const variationPreset: Schemas["PresetResponse"] = {
  name: "anime",
  workflow: "anime",
  model: "anime-model.safetensors",
  license: "Example licence",
  source_url: "https://example.test/anime",
  style_tags: ["masterpiece", "best quality"],
  negative_tags: ["low quality"],
  rating: {},
  params: { steps: 28, cfg: 5, width: 832, height: 1216, sampler: "euler" },
  size: { width: { default: 832, min: 64, max: 2048 }, height: { default: 1216, min: 64, max: 2048 } },
  inpaint: null,
  default: true,
  variation: { seed: { default: 0, min: 0, max: 18446744073709551615 }, strength: { default: 0, min: 0, max: 1 } },
};

/** A finished job of that preset, as the api records what the form sends at strength 0. */
const made: Schemas["Job"] = {
  ...jobWithImages("made-1", 1),
  created_at: "2026-11-06T00:00:00Z",
  updated_at: "2026-11-06T00:00:00Z",
  inputs: {
    steps: 28, cfg: 5, width: 832, height: 1216, sampler: "euler",
    prompt: "1girl, smile, masterpiece, best quality", negative_prompt: "low quality", seed: SEED,
    variation_seed: 0, variation_strength: 0,
  },
  settings: {
    version: 2, prompt: "1girl, smile", negative_prompt: "", style_tags: ["masterpiece", "best quality"],
    negative_tags: ["low quality"], tag_groups: [], rating: null, characters: [],
  },
};

let unmocked: string[] = [];
let posted: Schemas["CreateJobRequest"][] = [];

test.beforeEach(async ({ page, baseURL }) => {
  if (baseURL === undefined) throw new Error("The Playwright config must set baseURL");
  posted = [];
  unmocked = await mockApi(page, new URL(baseURL).origin, { presets: [variationPreset], finished: [made, ...finishedJobs(3)] });
  // Any post of a job is recorded and refused, so a spec that expects none sees it whenever it comes.
  await page.route("**/jobs", async (route) => {
    const request = route.request();
    if (request.method() === "POST" && new URL(request.url()).pathname === "/jobs") {
      posted.push(request.postDataJSON() as Schemas["CreateJobRequest"]);
      await route.fulfill({ status: 500, json: { detail: "A spec that posts nothing posted a job" } });
      return;
    }
    await route.fallback();
  });
  await page.goto("/");
  await openAllJobs(page);
  await expect(page.getByRole("heading", { name: "Waifu Studio" })).toBeVisible();
});

test.afterEach(() => {
  expect(unmocked, "every request is a dev server asset or has a fixture").toEqual([]);
});

async function readBox(locator: Locator): Promise<Box> {
  const box = await locator.boundingBox();
  expect(box).not.toBeNull();
  return box!;
}

/**
 * The Variation group in `form`: inside Settings and the form, below Seed, Images and Steps, no sideways overflow, Generate reachable.
 * The variation seed is in the form while the strength is above 0 and is not drawn at all at 0.
 */
async function expectGroupInSettings(page: Page, form: Locator, viewport: Viewport, seedShown = true): Promise<void> {
  const group = form.getByTestId("variation-group");
  const row = form.locator(".generate-panel__settings-row").first();
  await group.scrollIntoViewIfNeeded();
  await expect(group).toBeVisible();
  if (!seedShown) await expect(form.locator("#variation-seed")).toHaveCount(0);
  for (const selector of seedShown ? ["#variation-strength", "#variation-seed"] : ["#variation-strength"]) {
    await form.locator(selector).scrollIntoViewIfNeeded();
    await expect(form.locator(selector)).toBeVisible();
  }
  const [formBox, groupBox, steps, strength] = await Promise.all([
    readBox(form), readBox(group), readBox(row.locator("#steps")), readBox(form.locator("#variation-strength")),
  ]);
  const seed = seedShown ? await readBox(form.locator("#variation-seed")) : null;
  expect(groupBox.x).toBeGreaterThanOrEqual(formBox.x - 0.5);
  expect(groupBox.x + groupBox.width).toBeLessThanOrEqual(formBox.x + formBox.width + 0.5);
  expect(groupBox.x + groupBox.width).toBeLessThanOrEqual(viewport.width);
  for (const box of seed === null ? [strength] : [strength, seed]) {
    expect(box.x).toBeGreaterThanOrEqual(groupBox.x - 0.5);
    expect(box.x + box.width).toBeLessThanOrEqual(groupBox.x + groupBox.width + 0.5);
  }
  // Below Seed, Images and Steps, in the order the group lists its fields.
  expect(groupBox.y).toBeGreaterThan(steps.y);
  if (seed !== null) expect(seed.y).toBeGreaterThan(strength.y);
  expect(await form.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(viewport.width);

  const generate = form.locator('.generate-panel__footer button[type="submit"]');
  await expect(generate).toBeEnabled();
  const generateBox = await readBox(generate);
  expect(generateBox.y).toBeGreaterThanOrEqual(0);
  expect(generateBox.y + generateBox.height).toBeLessThanOrEqual(viewport.height + 0.5);
  expect(generateBox.x + generateBox.width).toBeLessThanOrEqual(viewport.width + 0.5);
}

const tileOf = (page: Page, id: string) => page.locator(`[data-tile-key="job:${id}"]`);

test.describe(`at ${desktop.width}x${desktop.height}`, () => {
  test.use({ viewport: desktop });

  test("the Variation group fits Settings, is off at strength 0 and the variation seed wakes above it", async ({ page }) => {
    const form = page.locator("form.generate-panel__form");
    await expect(form.getByTestId("toggle-settings")).toHaveAttribute("aria-expanded", "false");
    await expect(form.getByTestId("variation-group")).toBeHidden();
    await form.getByTestId("toggle-settings").click();
    // At strength 0 the variation seed is not shown, rather than shown disabled.
    await expectGroupInSettings(page, form, desktop, false);
    await expect(form.locator("#variation-heading")).toHaveText("Variation");
    await expect(form.locator('label[for="variation-strength"]')).toHaveText("Strength");
    await expect(form.locator("#variation-strength")).toHaveValue("0");
    await form.locator("#variation-strength").fill("0.25");
    await expect(form.locator('label[for="variation-seed"]')).toHaveText("Variation seed");
    await expect(form.locator("#variation-seed")).toBeEnabled();
    await expect(form.getByTestId("toggle-settings")).toContainText("var 0.25");
    await expectGroupInSettings(page, form, desktop);
  });

  test("Generate variations in the viewer opens the form with the job's seed Fixed, strength 0.25, a Random variation seed and four images, and posts nothing", async ({ page }) => {
    await tileOf(page, "made-1").locator(".gallery-tile-action").click();
    const viewer = page.getByRole("dialog", { name: "Image viewer" });
    const reuse = viewer.getByRole("button", { name: "Reuse settings", exact: true });
    const variations = viewer.getByRole("button", { name: "Generate variations", exact: true });
    await expect(variations).toBeVisible();
    // It joins Reuse settings and Regenerate in the one row of actions, which wraps as it does for the others:
    // inside the viewport, and clear of the two buttons it follows.
    const regenerate = viewer.getByRole("button", { name: "Regenerate", exact: true });
    const [reuseBox, regenerateBox, variationsBox] = await Promise.all([readBox(reuse), readBox(regenerate), readBox(variations)]);
    const apart = (a: Box, b: Box) => a.x + a.width <= b.x || b.x + b.width <= a.x || a.y + a.height <= b.y || b.y + b.height <= a.y;
    expect(apart(variationsBox, reuseBox)).toBe(true);
    expect(apart(variationsBox, regenerateBox)).toBe(true);
    expect(variationsBox.x).toBeGreaterThanOrEqual(0);
    expect(variationsBox.x + variationsBox.width).toBeLessThanOrEqual(desktop.width);
    expect(variationsBox.y + variationsBox.height).toBeLessThanOrEqual(desktop.height);
    expect(variationsBox.x >= regenerateBox.x + regenerateBox.width - 0.5 || variationsBox.y >= regenerateBox.y + regenerateBox.height - 0.5).toBe(true);
    await variations.click();
    await expect(viewer).toHaveCount(0);

    const form = page.locator("form.generate-panel__form");
    await expect(form.locator("#variation-strength")).toHaveValue("0.25");
    await expect(form.locator("#seed")).toHaveValue(String(SEED));
    await expect(form.locator('input[type="radio"][value="fixed"]').first()).toBeChecked();
    await expect(form.locator("#variation-seed")).toHaveValue("");
    await expect(form.getByTestId("variation-group").locator('input[type="radio"][value="random"]')).toBeChecked();
    await expect(form.locator("#batch-count")).toHaveValue("4");
    await expect(form.getByTestId("toggle-settings")).toHaveAttribute("aria-expanded", "true");
    await expectGroupInSettings(page, form, desktop);
    await networkSettled(page);
    expect(posted).toHaveLength(0);
  });
});

test.describe(`at ${phone.width}x${phone.height} in Traditional Chinese`, () => {
  test.use({ viewport: phone, hasTouch: true, isMobile: true, locale: "zh-TW" });

  test("the 變體 group fits the drawer's Settings, and 生成變體 in the viewer opens the drawer with the stated values", async ({ page }) => {
    const drawer = page.getByRole("dialog", { name: "建立圖片" });
    await page.getByTestId("open-create-drawer").tap();
    await expect(drawer).toBeVisible();
    const form = drawer.locator("form.generate-panel__form");
    await form.getByTestId("toggle-settings").tap();
    await expectGroupInSettings(page, form, phone, false);
    await expect(form.locator("#variation-heading")).toHaveText("變體");
    await expect(form.locator('label[for="variation-strength"]')).toHaveText("強度");
    await form.locator("#variation-strength").fill("0.6");
    await expect(form.locator('label[for="variation-seed"]')).toHaveText("變體種子");
    await expectGroupInSettings(page, form, phone);
    await page.keyboard.press("Escape");
    await expect(drawer).toHaveCount(0);

    await tileOf(page, "made-1").locator(".gallery-tile-action").tap();
    const viewer = page.getByRole("dialog", { name: "圖片檢視器" });
    await viewer.getByRole("button", { name: "詳細資料" }).tap();
    const variations = viewer.getByRole("button", { name: "生成變體", exact: true });
    await variations.scrollIntoViewIfNeeded();
    await expect(variations).toBeVisible();
    const box = await readBox(variations);
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(phone.width + 0.5);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(phone.width);
    await variations.tap();
    await expect(viewer).toHaveCount(0);

    await expect(drawer).toBeVisible();
    await expect(form.locator("#variation-strength")).toHaveValue("0.25");
    await expect(form.locator("#seed")).toHaveValue(String(SEED));
    await expect(form.locator("#variation-seed")).toHaveValue("");
    await expect(form.locator("#batch-count")).toHaveValue("4");
    await expectGroupInSettings(page, form, phone);
    await networkSettled(page);
    expect(posted).toHaveLength(0);
  });
});
