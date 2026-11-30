import { expect, test, type Locator, type Page } from "@playwright/test";
import { albumWith, finishedJobs, jobWithImages, mockApi, openAllJobs, viewTab } from "./fixtures";

// A job with three images first, then eleven of one image, so four phone columns hold three rows.
const finished = [jobWithImages("multi-3", 3), ...finishedJobs(11)];
const albums = Array.from({ length: 3 }, (_, index) => albumWith(`album-0${index + 1}`, `Album 0${index + 1}`, []));
// A marked image draws its heart in the bottom-left corner of its Unfiled tile.
const favorites = [{
  job_id: "done-11", image_index: 0, url: "/jobs/done-11/images/0", thumbnail_url: "/jobs/done-11/images/0/thumbnail",
  width: null, height: null, favorite: true, favorited_at: "2026-10-02T00:00:00Z",
}];

let unmocked: string[] = [];
let added: string[] = [];

interface Box { x: number; y: number; width: number; height: number }

async function box(locator: Locator): Promise<Box> {
  const value = await locator.boundingBox();
  if (value === null) throw new Error("not rendered");
  return value;
}

function overlaps(a: Box, b: Box): boolean {
  return a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;
}

function inside(inner: Box, outer: Box): boolean {
  return inner.x >= outer.x - 0.5 && inner.y >= outer.y - 0.5
    && inner.x + inner.width <= outer.x + outer.width + 0.5 && inner.y + inner.height <= outer.y + outer.height + 0.5;
}

/**
 * The tile's Add to album button lies inside the tile and overlaps none of the tile's
 * other controls, the checkbox, More actions and, on a favorite, the heart, nor a job tile's caption.
 */
async function expectAlbumClear(tile: Locator): Promise<void> {
  const album = await box(tile.locator(".gallery-tile-album"));
  const name = await tile.getAttribute("data-tile-key");
  expect(inside(album, await box(tile)), `${name}: inside the tile`).toBe(true);
  // A job tile's caption, its id and state, stays readable below the image.
  const caption = tile.locator(".gallery-tile-caption");
  if (await caption.count() > 0) expect(overlaps(album, await box(caption)), `${name}: clear of the caption`).toBe(false);
  expect(overlaps(album, await box(tile.locator(".gallery-tile-checkbox"))), `${name}: clear of the checkbox`).toBe(false);
  expect(overlaps(album, await box(tile.locator(".gallery-tile-menu"))), `${name}: clear of More actions`).toBe(false);
  const heart = tile.locator(".gallery-tile-favorite");
  if (await heart.count() > 0) expect(overlaps(album, await box(heart)), `${name}: clear of the heart`).toBe(false);
}

async function scrollWidth(page: Page): Promise<number> {
  return page.evaluate(() => document.documentElement.scrollWidth);
}

function navButton(page: Page, name: string): Locator {
  return viewTab(page, name);
}

test.beforeEach(async ({ page, baseURL }) => {
  if (baseURL === undefined) throw new Error("The Playwright config must set baseURL");
  unmocked = await mockApi(page, new URL(baseURL).origin, { finished, albums, favorites });
  // Adding an image to an album; registered after mockApi, so it is matched first.
  added = [];
  await page.route(/\/albums\/[^/]+\/items\/[^/]+\/\d+$/, async (route) => {
    if (route.request().method() !== "PUT") return route.fallback();
    added.push(new URL(route.request().url()).pathname);
    await route.fulfill({ status: 204 });
  });
  await page.goto("/");
  await openAllJobs(page);
  await expect(page.getByRole("heading", { name: "Waifu Studio" })).toBeVisible();
  await expect(page.getByRole("region", { name: "All jobs grid" }).locator(".gallery-tile")).toHaveCount(12);
  await page.waitForLoadState("networkidle");
});

test.afterEach(() => {
  expect(unmocked, "every request is a dev server asset or has a fixture").toEqual([]);
});

test.describe("a tile's Add to album button with a mouse at 1440x900", () => {
  const viewport = { width: 1440, height: 900 };
  test.use({ viewport });

  test("shows on hover beside More actions, clear of the tile's other controls, and files the image chosen", async ({ page }) => {
    const grid = page.getByRole("region", { name: "All jobs grid" });
    const tiles = grid.locator(".gallery-tile");
    for (let index = 0; index < 12; index++) {
      const tile = tiles.nth(index);
      await tile.hover();
      await expect(tile.locator(".gallery-tile-album")).toHaveCSS("opacity", "1");
      await expectAlbumClear(tile);
    }
    // Away from the pointer it is hidden, as More actions is.
    await page.mouse.move(viewport.width - 4, viewport.height - 4);
    await expect(tiles.first().locator(".gallery-tile-album")).toHaveCSS("opacity", "0");

    const multi = tiles.first();
    await multi.hover();
    await multi.getByRole("button", { name: "Add job multi-3 to album" }).click();
    const dialog = page.getByRole("dialog", { name: "Add to album" });
    await expect(dialog).toContainText("Which images of job multi-3?");
    await dialog.getByRole("button", { name: "Image 2" }).click();
    await dialog.getByRole("button", { name: "Album 01", exact: true }).click();
    await expect(dialog).toBeHidden();
    await expect.poll(() => added).toEqual(["/albums/album-01/items/multi-3/1"]);
    // The result shows as the brief line in the toast's place, which the button gets as the picker does, and a status says it too.
    await expect(page.locator(".brief-notice")).toHaveText("Added 1 image to Album 01");

    await navButton(page, "Unfiled").click();
    const unfiled = page.getByRole("region", { name: "Unfiled images" }).locator(".gallery-tile");
    await expect(unfiled).toHaveCount(14);
    for (let index = 0; index < 14; index++) {
      await unfiled.nth(index).hover();
      await expectAlbumClear(unfiled.nth(index));
    }
    expect(await scrollWidth(page)).toBeLessThanOrEqual(viewport.width);
  });
});

/** The element's opacity in each of the next five animation frames. */
async function opacityOverFrames(locator: Locator): Promise<string[]> {
  return locator.evaluate((element) => new Promise<string[]>((resolve) => {
    const seen: string[] = [];
    const sample = () => {
      seen.push(getComputedStyle(element).opacity);
      if (seen.length === 5) resolve(seen);
      else requestAnimationFrame(sample);
    };
    requestAnimationFrame(sample);
  }));
}

test.describe("a tile's Add to album button by keyboard at 1440x900", () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  test("shows while keyboard focus is in its tile, held over several frames, and hides once focus leaves", async ({ page }) => {
    await page.mouse.move(1436, 896);
    const tiles = page.getByRole("region", { name: "All jobs grid" }).locator(".gallery-tile");
    const first = tiles.first();
    const album = first.getByRole("button", { name: "Add job multi-3 to album" });
    await expect(album).toHaveCSS("opacity", "0");
    await first.getByRole("checkbox").focus();
    await page.keyboard.press("Tab");
    await page.keyboard.press("Tab");
    await expect(album).toBeFocused();
    // It fades in over 100 ms, then stays shown.
    await expect(album).toHaveCSS("opacity", "1");
    expect(await opacityOverFrames(album)).toEqual(["1", "1", "1", "1", "1"]);
    await expect(album).toHaveCSS("pointer-events", "auto");
    await page.keyboard.press("Tab");
    await expect(first.getByRole("button", { name: "More actions for job multi-3" })).toBeFocused();
    expect(await opacityOverFrames(album)).toEqual(["1", "1", "1", "1", "1"]);
    // Focus moves on to the next tile, and the first tile's button hides again.
    await page.keyboard.press("Tab");
    await expect(tiles.nth(1).getByRole("checkbox")).toBeFocused();
    await expect(album).toHaveCSS("opacity", "0");
  });
});

test.describe("a tile's Add to album button by touch at 390x844", () => {
  const viewport = { width: 390, height: 844 };
  test.use({ viewport, hasTouch: true, isMobile: true });

  test("shows on every tile at 2, 3 and 4 columns clear of the other controls, and an Unfiled image is filed without asking which", async ({ page }) => {
    const columns = page.getByRole("radiogroup", { name: "Columns" });
    for (const count of ["2", "3", "4"]) {
      await columns.getByText(count, { exact: true }).tap();
      for (const view of [{ nav: "All jobs", grid: "All jobs grid", tiles: 12 }, { nav: "Unfiled", grid: "Unfiled images", tiles: 14 }]) {
        await navButton(page, view.nav).tap();
        const grid = page.getByRole("region", { name: view.grid });
        await expect(grid).toHaveAttribute("data-columns", count);
        const tiles = grid.locator(".gallery-tile");
        await expect(tiles).toHaveCount(view.tiles);
        for (let index = 0; index < view.tiles; index++) {
          const tile = tiles.nth(index);
          // Without hover it always shows, as More actions does.
          await expect(tile.locator(".gallery-tile-album")).toHaveCSS("opacity", "1");
          await expectAlbumClear(tile);
        }
        expect(await scrollWidth(page), `${view.nav} at ${count} columns`).toBeLessThanOrEqual(viewport.width);
      }
    }

    // In Unfiled the tile shows the second image of multi-3, and its button files that image alone.
    const tile = page.getByRole("region", { name: "Unfiled images" }).locator('[data-tile-key="image:multi-3:1"]');
    await tile.getByRole("button", { name: "Add image 2 of job multi-3 to album" }).tap();
    const dialog = page.getByRole("dialog", { name: "Add to album" });
    await expect(dialog).toContainText("Adds image 2 of job multi-3");
    await expect(dialog).not.toContainText("Which images");
    await dialog.getByRole("button", { name: "Album 03", exact: true }).tap();
    await expect(dialog).toBeHidden();
    await expect.poll(() => added).toEqual(["/albums/album-03/items/multi-3/1"]);
    await expect(page.locator(".brief-notice")).toHaveText("Added 1 image to Album 03");

    // Select mode leaves the button out: a tap there belongs to the selection.
    await page.getByRole("button", { name: "Select", exact: true }).tap();
    await expect(page.locator(".gallery-tile-album")).toHaveCount(0);
  });
});
