import { expect, test, type Locator, type Page } from "@playwright/test";
import type { components } from "../src/api/schema";
import { finishedJobs, mockApi, networkSettled, openAllJobs } from "./fixtures";

type Schemas = components["schemas"];

// Owner D7: on a phone the viewer's collapsed sheet shows Reuse settings, Move to trash and Download as icon buttons in its
// handle row, so they are reachable without expanding the details.
const phone = { width: 390, height: 844 };
const retouching: Schemas["PresetResponse"] = {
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
const languages = [
  { locale: "en", viewer: "Image viewer", reuse: "Reuse settings", trash: "Move to trash", download: "Download", details: "Details", create: "Create image", retouch: /^Retouch image 1$/ },
  { locale: "zh-Hant", viewer: "圖片檢視器", reuse: "沿用設定", trash: "移到垃圾桶", download: "下載", details: "詳細資料", create: "建立圖片", retouch: /^修圖（第 1 張）$/ },
] as const;

interface Box { x: number; y: number; width: number; height: number }

let unmocked: string[] = [];

test.afterEach(() => {
  expect(unmocked, "every request is a dev server asset or has a fixture").toEqual([]);
});

async function box(locator: Locator): Promise<Box> {
  const value = await locator.boundingBox();
  if (value === null) throw new Error("not rendered");
  return value;
}

async function start(page: Page, baseURL: string | undefined, locale: string, preset: Schemas["PresetResponse"], options: { trash?: boolean } = {}): Promise<void> {
  if (baseURL === undefined) throw new Error("The Playwright config must set baseURL");
  unmocked = await mockApi(page, new URL(baseURL).origin, { finished: finishedJobs(3), ...options.trash ? { trashed: finishedJobs(3).map((job) => ({ ...job, id: job.id.replace("done-", "trashed-"), trashed_at: "2026-10-20T00:00:00Z", purge_at: "2026-11-19T00:00:00Z" })) } : {} });
  await page.route(/\/presets(\?.*)?$/, (route) => route.fulfill({ json: [preset] }));
  await page.route(/\/jobs\/[^/]+\/trash$/, (route) => route.fulfill({ status: 200, json: { ...finishedJobs(3)[2]!, trashed_at: "2026-11-15T00:00:00Z" } }));
  await page.addInitScript((value) => window.localStorage.setItem("waifu.locale", value), locale);
  await page.goto("/");
  await openAllJobs(page);
  await expect(page.locator(".gallery-grid .gallery-tile").first()).toBeVisible();
  await networkSettled(page);
}

for (const language of languages) {
  test.describe(`the phone viewer's handle row at 390x844 in ${language.locale}`, () => {
    test.use({ viewport: phone, hasTouch: true, isMobile: true });

    test("holds the three actions as 36 px icon buttons inside the strip, whole, beside Retouch, with the sheet under 80 px", async ({ page, baseURL }) => {
      await start(page, baseURL, language.locale, retouching);
      await page.getByRole("button", { name: /^done-3 / }).click();
      const viewer = page.getByRole("dialog", { name: language.viewer });
      const handle = viewer.getByRole("button", { name: language.details, exact: true });
      await expect(handle).toHaveAttribute("aria-expanded", "false");
      const strip = viewer.locator(".gallery-viewer__strip");
      const sheet = viewer.locator(".gallery-viewer__sheet");
      const controls = [
        viewer.getByRole("button", { name: language.reuse, exact: true }),
        viewer.getByRole("button", { name: language.trash, exact: true }),
        viewer.getByRole("link", { name: language.download, exact: true }),
      ];
      const retouch = viewer.getByRole("button", { name: language.retouch });
      const [stripBox, sheetBox, handleBox] = await Promise.all([box(strip), box(sheet), box(handle)]);
      expect(sheetBox.height).toBeLessThan(80);
      expect(sheetBox.y + sheetBox.height).toBeLessThanOrEqual(phone.height);
      const parts: Box[] = [];
      for (const control of [...controls, retouch]) {
        await expect(control).toBeVisible();
        const controlBox = await box(control);
        parts.push(controlBox);
        expect(controlBox.width, "wide enough").toBeGreaterThanOrEqual(36);
        expect(controlBox.height, "tall enough").toBeGreaterThanOrEqual(36);
        expect(controlBox.x).toBeGreaterThanOrEqual(stripBox.x - 0.5);
        expect(controlBox.x + controlBox.width).toBeLessThanOrEqual(stripBox.x + stripBox.width + 0.5);
        expect(controlBox.y).toBeGreaterThanOrEqual(stripBox.y - 0.5);
        expect(controlBox.y + controlBox.height).toBeLessThanOrEqual(stripBox.y + stripBox.height + 0.5);
      }
      // Each is named, and has a title as its tooltip.
      for (const [index, control] of controls.entries()) {
        await expect(control).toHaveAttribute("title", [language.reuse, language.trash, language.download][index]!);
      }
      // Nothing overlaps: the handle, then Retouch, then the icons, each clear of the one before.
      const row = [handleBox, parts[3]!, parts[0]!, parts[1]!, parts[2]!];
      for (let index = 1; index < row.length; index += 1) expect(row[index]!.x).toBeGreaterThanOrEqual(row[index - 1]!.x + row[index - 1]!.width - 0.5);
      // The handle keeps its label and chevron whole, and the page does not scroll sideways.
      const label = handle.locator(".gallery-viewer__handle-label");
      expect(await label.evaluate((element) => element.scrollWidth <= element.clientWidth + 0.5)).toBe(true);
      expect(handleBox.width).toBeGreaterThan(60);
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(phone.width);
      // The grip stays above the icons.
      const grip = await box(viewer.locator(".gallery-viewer__grip"));
      for (const part of parts) expect(grip.y + grip.height).toBeLessThanOrEqual(part.y + 0.5);
    });

    test("Reuse settings from the strip closes the viewer and opens Create, with the details never expanded", async ({ page, baseURL }) => {
      await start(page, baseURL, language.locale, retouching);
      await page.getByRole("button", { name: /^done-3 / }).click();
      const viewer = page.getByRole("dialog", { name: language.viewer });
      await viewer.getByRole("button", { name: language.reuse, exact: true }).tap();
      await expect(viewer).toBeHidden();
      await expect(page.getByRole("dialog", { name: language.create })).toBeVisible();
    });

    test("expanding the details takes the icons out, so each action is one control, and collapsing brings them back", async ({ page, baseURL }) => {
      await start(page, baseURL, language.locale, retouching);
      await page.getByRole("button", { name: /^done-3 / }).click();
      const viewer = page.getByRole("dialog", { name: language.viewer });
      const handle = viewer.getByRole("button", { name: language.details, exact: true });
      const reuse = viewer.getByRole("button", { name: language.reuse, exact: true });
      await expect(reuse).toHaveCount(1);
      await handle.click();
      await expect(handle).toHaveAttribute("aria-expanded", "true");
      await expect(viewer.getByTestId("viewer-strip-actions")).toHaveCount(0);
      await expect(reuse).toHaveCount(1);
      await expect(viewer.getByRole("button", { name: language.trash, exact: true })).toHaveCount(1);
      await expect(viewer.getByRole("link", { name: language.download, exact: true })).toHaveCount(1);
      await handle.click();
      await expect(viewer.getByTestId("viewer-strip-actions")).toBeVisible();
    });

    test("with no retouch workflow Retouch stays unavailable with its reason, and the strip is still under 80 px with the icons whole", async ({ page, baseURL }) => {
      await start(page, baseURL, language.locale, { ...retouching, inpaint: null });
      await page.getByRole("button", { name: /^done-3 / }).click();
      const viewer = page.getByRole("dialog", { name: language.viewer });
      const retouch = viewer.getByRole("button", { name: language.retouch });
      await expect(retouch).toHaveAttribute("aria-disabled", "true");
      await expect(retouch).toHaveAttribute("aria-describedby", /.+/);
      expect((await box(viewer.locator(".gallery-viewer__sheet"))).height).toBeLessThan(80);
      const sheet = await box(viewer.locator(".gallery-viewer__sheet"));
      for (const control of [viewer.getByRole("button", { name: language.reuse, exact: true }), viewer.getByRole("button", { name: language.trash, exact: true }), retouch]) {
        const controlBox = await box(control);
        expect(controlBox.x + controlBox.width).toBeLessThanOrEqual(sheet.x + sheet.width + 0.5);
      }
    });

    test("a trashed job has Reuse settings and Download in the strip, and no Move to trash", async ({ page, baseURL }) => {
      await start(page, baseURL, language.locale, retouching, { trash: true });
      await page.locator(".gallery-view-more").click();
      await page.locator(".gallery-view-menu").getByRole("menuitem").click();
      await page.getByRole("button", { name: /^trashed-3 / }).click();
      const viewer = page.getByRole("dialog", { name: language.viewer });
      const actions = viewer.getByTestId("viewer-strip-actions");
      await expect(actions.getByRole("button", { name: language.reuse, exact: true })).toBeVisible();
      await expect(actions.getByRole("link", { name: language.download, exact: true })).toBeVisible();
      await expect(actions.getByRole("button")).toHaveCount(1);
    });
  });
}
