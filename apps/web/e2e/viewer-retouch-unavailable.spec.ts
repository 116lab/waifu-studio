import { expect, test, type Locator } from "@playwright/test";
import type { components } from "../src/api/schema";
import { finishedJobs, mockApi, networkSettled, openAllJobs } from "./fixtures";

type Schemas = components["schemas"];

// A preset with no retouch workflow, so the viewer's Retouch is unavailable.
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
  inpaint: null,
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

const REASON = "Retouch needs a preset with a retouch workflow; the one chosen in Create has none.";

test.describe("the viewer's Retouch when the preset has no retouch workflow", () => {
  test.describe("with a mouse at 1440x900", () => {
    test.use({ viewport: { width: 1440, height: 900 } });

    test("is unavailable with its reason in view, and a press keeps the viewer open", async ({ page }) => {
      await page.getByRole("button", { name: OPEN, exact: true }).click();
      const viewer = page.getByRole("dialog", { name: "Image viewer" });
      const retouch = viewer.getByRole("button", { name: "Retouch image 1" });
      await expect(retouch).toHaveAttribute("aria-disabled", "true");
      await expect(retouch).toHaveAttribute("title", REASON);
      const reason = viewer.getByText(REASON, { exact: true });
      await expect(reason).toBeVisible();
      await expect(retouch).toHaveAccessibleDescription(REASON);
      await retouch.click({ force: true });
      await expect(viewer).toBeVisible();
      await expect(page.getByRole("dialog", { name: "Paint mask" })).toHaveCount(0);
    });
  });

  test.describe("by touch at 390x844", () => {
    const viewport = { width: 390, height: 844 };
    test.use({ viewport, hasTouch: true, isMobile: true });

    test("shows the reason under the strip, inside the viewport, and a tap keeps the viewer open", async ({ page }) => {
      await page.getByRole("button", { name: OPEN, exact: true }).tap();
      const viewer = page.getByRole("dialog", { name: "Image viewer" });
      const retouch = viewer.getByRole("button", { name: "Retouch image 1" });
      const reason = viewer.getByText(REASON, { exact: true });
      await expect(reason).toBeVisible();
      await expect(retouch).toHaveAttribute("aria-disabled", "true");
      const [retouchBox, reasonBox, stripBox, canvasBox] = await Promise.all([
        box(retouch), box(reason), box(viewer.locator(".gallery-viewer__strip")), box(viewer.getByRole("group", { name: "Image canvas" })),
      ]);
      expect(inside(retouchBox, { x: 0, y: 0, ...viewport })).toBe(true);
      expect(inside(reasonBox, { x: 0, y: 0, ...viewport })).toBe(true);
      expect(reasonBox.y).toBeGreaterThanOrEqual(stripBox.y + stripBox.height - 0.5);
      expect(retouchBox.height).toBeGreaterThanOrEqual(36);
      expect(canvasBox.y + canvasBox.height).toBeLessThanOrEqual(stripBox.y);
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(viewport.width);
      await retouch.tap({ force: true });
      await expect(viewer).toBeVisible();
      await expect(page.getByRole("dialog", { name: "Paint mask" })).toHaveCount(0);
    });
  });
});
