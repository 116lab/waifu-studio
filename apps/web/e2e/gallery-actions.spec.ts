import { expect, test, type Locator, type Page } from "@playwright/test";
import { albumWith, finishedJobs, jobWithImages, mockApi, openAllJobs } from "./fixtures";

interface Viewport {
  width: number;
  height: number;
}

const longAlbumName = "Portraits from the summer evening festival by the river, with paper lanterns";
// A job with three images first, so its Add to album asks which images.
const finished = [jobWithImages("multi-3", 3), ...finishedJobs(5)];
// Twenty albums make the picker's album step taller than a phone's viewport.
const albums = [
  albumWith("album-long", longAlbumName, []),
  ...Array.from({ length: 19 }, (_, index) => {
    const number = String(index + 1).padStart(2, "0");
    return albumWith(`album-${number}`, `Album ${number}`, []);
  }),
];

let unmocked: string[] = [];
let added: string[] = [];

test.beforeEach(async ({ page, baseURL }) => {
  if (baseURL === undefined) throw new Error("The Playwright config must set baseURL");
  unmocked = await mockApi(page, new URL(baseURL).origin, { finished, albums });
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
  await expect(page.getByRole("region", { name: "All jobs grid" }).locator(".gallery-tile")).toHaveCount(6);
  await page.waitForLoadState("networkidle");
});

test.afterEach(() => {
  expect(unmocked, "every request is a dev server asset or has a fixture").toEqual([]);
});

async function box(locator: Locator): Promise<{ x: number; y: number; width: number; height: number }> {
  const value = await locator.boundingBox();
  if (value === null) throw new Error("not rendered");
  return value;
}

async function expectInsideViewport(locator: Locator, viewport: Viewport): Promise<void> {
  const { x, y, width, height } = await box(locator);
  expect(x).toBeGreaterThanOrEqual(0);
  expect(y).toBeGreaterThanOrEqual(0);
  expect(x + width).toBeLessThanOrEqual(viewport.width + 0.5);
  expect(y + height).toBeLessThanOrEqual(viewport.height + 0.5);
}

function picker(page: Page): Locator {
  return page.getByRole("dialog", { name: "Add to album" });
}

// The picker's long album name ends in an ellipsis and carries the full name as its title.
async function expectLongNameCut(dialog: Locator): Promise<void> {
  const long = dialog.getByRole("button", { name: longAlbumName });
  await expect(long).toHaveAttribute("title", longAlbumName);
  const clipped = await long.locator(".gallery-picker-name").evaluate((name: HTMLElement) => ({
    overflow: getComputedStyle(name).textOverflow,
    cut: name.scrollWidth > name.clientWidth,
  }));
  expect(clipped).toEqual({ overflow: "ellipsis", cut: true });
}

async function scrollWidth(page: Page): Promise<number> {
  return page.evaluate(() => document.documentElement.scrollWidth);
}

test.describe("a tile's Add to album picker by keyboard at 1440x900", () => {
  const viewport = { width: 1440, height: 900 };
  test.use({ viewport });

  test("the menu opens it, it asks which image and then the album inside the viewport, and adds that image alone", async ({ page }) => {
    const grid = page.getByRole("region", { name: "All jobs grid" });
    const tile = grid.locator(".gallery-tile").first();
    const more = tile.getByRole("button", { name: "More actions for job multi-3" });
    await tile.getByRole("checkbox").focus();
    await page.keyboard.press("Tab");
    await page.keyboard.press("Tab");
    // Add to album stands between the open button and More actions.
    await expect(tile.getByRole("button", { name: "Add job multi-3 to album" })).toBeFocused();
    await page.keyboard.press("Tab");
    await expect(more).toBeFocused();
    await page.keyboard.press("Enter");
    const menu = page.getByRole("menu");
    await expect(menu.getByRole("menuitem")).toHaveText(["Select", "Open", "Add to album…", "Favorites…", "Move job to trash (3 images)"]);
    await expect.poll(() => menu.evaluate((element) => element.contains(document.activeElement))).toBe(true);
    for (let step = 0; step < 3; step++) await page.keyboard.press("ArrowDown");
    await expect(menu.getByRole("menuitem", { name: "Add to album…" })).toBeFocused();
    await page.keyboard.press("Enter");

    const dialog = picker(page);
    await expect(dialog).toBeVisible();
    await expectInsideViewport(dialog, viewport);
    await expect(dialog).toContainText("Which images of job multi-3?");
    await expect(dialog.getByRole("button", { name: "All images (3)" })).toBeFocused();
    await page.keyboard.press("Tab");
    await expect(dialog.getByRole("button", { name: "Image 1" })).toBeFocused();
    await page.keyboard.press("Tab");
    await expect(dialog.getByRole("button", { name: "Image 2" })).toBeFocused();
    await page.keyboard.press("Enter");

    await expect(dialog).toContainText("Adds image 2 of job multi-3");
    await expect(dialog.getByRole("button", { name: longAlbumName })).toBeFocused();
    await expectInsideViewport(dialog, viewport);
    await expectLongNameCut(dialog);
    // Tab stays inside the dialog: from the last control it comes back to the first.
    for (let step = 0; step < 30; step++) {
      await page.keyboard.press("Tab");
      expect(await dialog.evaluate((element) => element.contains(document.activeElement))).toBe(true);
    }
    await dialog.getByRole("button", { name: "Album 01", exact: true }).focus();
    await page.keyboard.press("Enter");
    await expect(dialog).toBeHidden();
    await expect.poll(() => added).toEqual(["/albums/album-01/items/multi-3/1"]);
    // The result shows as a brief line in the toast's place, and is said by a status too.
    await expect(page.locator(".brief-notice")).toHaveText("Added 1 image to Album 01");
    // The tile stays, and focus is back on its More actions button.
    await expect(more).toBeFocused();
  });
});

test.describe("a tile's Add to album picker by touch at 390x844", () => {
  const viewport = { width: 390, height: 844 };
  test.use({ viewport, hasTouch: true, isMobile: true });

  test("a tap opens it, it stays inside the viewport, scrolls its albums inside, and a tap on an album adds the chosen image", async ({ page }) => {
    const grid = page.getByRole("region", { name: "All jobs grid" });
    await grid.getByRole("button", { name: "More actions for job multi-3" }).tap();
    await page.getByRole("menu").getByRole("menuitem", { name: "Add to album…" }).tap();
    const dialog = picker(page);
    await expect(dialog).toBeVisible();
    await expectInsideViewport(dialog, viewport);
    for (const name of ["All images (3)", "Image 1", "Image 2", "Image 3"]) await expectInsideViewport(dialog.getByRole("button", { name }), viewport);
    await dialog.getByRole("button", { name: "Image 3" }).tap();

    await expect(dialog).toContainText("Adds image 3 of job multi-3");
    await expectInsideViewport(dialog, viewport);
    await expectLongNameCut(dialog);
    // Twenty albums do not fit; the last control scrolls into view inside the dialog.
    const back = dialog.getByRole("button", { name: "Back" });
    await back.scrollIntoViewIfNeeded();
    await expectInsideViewport(back, viewport);
    await expectInsideViewport(dialog, viewport);
    const album = dialog.getByRole("button", { name: "Album 19", exact: true });
    await album.scrollIntoViewIfNeeded();
    await expectInsideViewport(album, viewport);
    expect(await scrollWidth(page)).toBeLessThanOrEqual(viewport.width);
    await album.tap();
    await expect(dialog).toBeHidden();
    await expect.poll(() => added).toEqual(["/albums/album-19/items/multi-3/2"]);
    await expect(page.locator(".brief-notice")).toHaveText("Added 1 image to Album 19");
  });

  test("a single-image job's Add to album goes straight to the albums, and Back is not offered", async ({ page }) => {
    const grid = page.getByRole("region", { name: "All jobs grid" });
    await grid.getByRole("button", { name: "More actions for job done-5" }).tap();
    await expect(page.getByRole("menu").getByRole("menuitem")).toHaveText(["Select", "Open", "Add to album…", "Add to favorites", "Move to trash"]);
    await page.getByRole("menu").getByRole("menuitem", { name: "Add to album…" }).tap();
    const dialog = picker(page);
    await expect(dialog).toContainText("Adds image 1 of job done-5");
    await expectInsideViewport(dialog, viewport);
    await expect(dialog.getByRole("button", { name: "Back" })).toHaveCount(0);
    await dialog.getByRole("button", { name: "Album 02", exact: true }).tap();
    await expect.poll(() => added).toEqual(["/albums/album-02/items/done-5/0"]);
  });
});
