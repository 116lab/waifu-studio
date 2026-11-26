import { expect, test, type Locator } from "@playwright/test";
import type { components } from "../src/api/schema";
import { finishedJobs, mockApi, networkSettled, openAllJobs } from "./fixtures";

type Schemas = components["schemas"];

// A preset that retouches, so the viewer's Retouch opens the mask editor.
const PRESET: Schemas["PresetResponse"] = {
  name: "anime",
  workflow: "anime",
  model: "anime-model.safetensors",
  license: "Example licence",
  source_url: "https://example.test/anime",
  style_tags: ["masterpiece"],
  negative_tags: ["low quality"],
  rating: {},
  params: { steps: 28, cfg: 5, width: 832, height: 1216 },
  size: { width: { default: 832, min: 64, max: 2048 }, height: { default: 1216, min: 64, max: 2048 } },
  inpaint: { workflow: "inpaint-anime", denoise: { default: 0.7, min: 0.05, max: 1 }, params: { steps: 28, cfg: 5 } },
  default: true,
};
const OPEN = "done-3 succeeded, anime · 1girl, smile, view details";

interface Box { x: number; y: number; width: number; height: number }

let unmocked: string[] = [];

test.beforeEach(async ({ page, baseURL }) => {
  if (baseURL === undefined) throw new Error("The Playwright config must set baseURL");
  unmocked = await mockApi(page, new URL(baseURL).origin, { finished: finishedJobs(3) });
  // Registered after the fixtures' route, so it answers first.
  await page.route(/\/presets(\?.*)?$/, (route) => route.fulfill({ json: [PRESET] }));
  await page.goto("/");
  await openAllJobs(page);
  await expect(page.getByRole("heading", { name: "Waifu Studio" })).toBeVisible();
  await networkSettled(page);
});

test.afterEach(() => {
  expect(unmocked, "every request is a dev server asset or has a fixture").toEqual([]);
});

async function box(locator: Locator): Promise<Box> {
  const value = await locator.boundingBox();
  if (value === null) throw new Error("not rendered");
  return value;
}

function inside(inner: Box, outer: Box): boolean {
  return inner.x >= outer.x - 0.5 && inner.y >= outer.y - 0.5
    && inner.x + inner.width <= outer.x + outer.width + 0.5 && inner.y + inner.height <= outer.y + outer.height + 0.5;
}

test.describe("the phone viewer's Retouch by touch at 390x844", () => {
  const viewport = { width: 390, height: 844 };
  test.use({ viewport, hasTouch: true, isMobile: true });

  test("stands in the collapsed sheet's strip inside the viewport, takes no height from the image, and opens the mask editor", async ({ page }) => {
    await page.getByRole("button", { name: OPEN, exact: true }).tap();
    const viewer = page.getByRole("dialog", { name: "Image viewer" });
    const handle = viewer.getByRole("button", { name: "Details", exact: true });
    await expect(handle).toHaveAttribute("aria-expanded", "false");
    const retouch = viewer.getByRole("button", { name: "Retouch image 1" });
    await expect(retouch).toBeVisible();
    const strip = viewer.locator(".gallery-viewer__strip");
    const canvas = viewer.getByRole("group", { name: "Image canvas" });
    const [stripBox, handleBox, retouchBox, canvasBox] = await Promise.all([box(strip), box(handle), box(retouch), box(canvas)]);
    expect(inside(retouchBox, { x: 0, y: 0, ...viewport }), "Retouch inside the viewport").toBe(true);
    expect(inside(retouchBox, stripBox), "Retouch inside the strip").toBe(true);
    expect(retouchBox.height).toBeGreaterThanOrEqual(36);
    // The strip is as tall as the handle alone, so Retouch takes no room from the image above it.
    expect(stripBox.height).toBeCloseTo(handleBox.height, 1);
    expect(handleBox.height).toBeGreaterThanOrEqual(48);
    expect(canvasBox.y + canvasBox.height).toBeLessThanOrEqual(stripBox.y);
    test.info().annotations.push({ type: "image area", description: `${canvasBox.width} × ${canvasBox.height} at y ${canvasBox.y}; strip ${stripBox.height} px at y ${stripBox.y}` });
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(viewport.width);

    // Expanded, the details hold no second Retouch.
    await handle.tap();
    await expect(handle).toHaveAttribute("aria-expanded", "true");
    await expect(viewer.getByRole("button", { name: "Retouch image 1" })).toHaveCount(1);
    await handle.tap();
    await expect(handle).toHaveAttribute("aria-expanded", "false");

    await retouch.tap();
    await expect(viewer).toHaveCount(0);
    const editor = page.getByRole("dialog", { name: "Paint mask" });
    await expect(editor).toBeVisible();
  });
});

test.describe("the viewer's Retouch with a mouse at 1440x900", () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  test("stays in the details beside the image, with no strip, and opens the mask editor", async ({ page }) => {
    await page.getByRole("button", { name: OPEN, exact: true }).click();
    const viewer = page.getByRole("dialog", { name: "Image viewer" });
    await expect(viewer.locator(".gallery-viewer__strip")).toHaveCount(0);
    const details = viewer.getByLabel("Details", { exact: true });
    await details.getByRole("button", { name: "Retouch image 1" }).click();
    await expect(viewer).toHaveCount(0);
    await expect(page.getByRole("dialog", { name: "Paint mask" })).toBeVisible();
  });
});
