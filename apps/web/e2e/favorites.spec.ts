import { expect, test, type Locator, type Page } from "@playwright/test";
import { finishedJobs, mockApi, openAllJobs, viewTab } from "./fixtures";

// Twelve jobs of one image each, so four phone columns hold three full rows of favorites.
const finished = finishedJobs(12);

let unmocked: string[] = [];
let marks: string[] = [];

interface Box { x: number; y: number; width: number; height: number }

async function box(locator: Locator): Promise<Box> {
  const value = await locator.boundingBox();
  if (value === null) throw new Error("not rendered");
  return value;
}

function overlaps(a: Box, b: Box): boolean {
  return a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;
}

/** The heart lies inside its tile and clear of the tile's checkbox and More actions button. */
async function expectHeartClear(tile: Locator): Promise<void> {
  const tileBox = await box(tile);
  const heart = await box(tile.locator(".gallery-tile-favorite"));
  const checkbox = await box(tile.locator(".gallery-tile-checkbox"));
  const menu = await box(tile.locator(".gallery-tile-menu"));
  expect(heart.x).toBeGreaterThanOrEqual(tileBox.x);
  expect(heart.y).toBeGreaterThanOrEqual(tileBox.y);
  expect(heart.x + heart.width).toBeLessThanOrEqual(tileBox.x + tileBox.width + 0.5);
  expect(heart.y + heart.height).toBeLessThanOrEqual(tileBox.y + tileBox.height + 0.5);
  expect(overlaps(heart, checkbox), "the heart overlaps the checkbox").toBe(false);
  expect(overlaps(heart, menu), "the heart overlaps More actions").toBe(false);
}

test.beforeEach(async ({ page, baseURL }) => {
  if (baseURL === undefined) throw new Error("The Playwright config must set baseURL");
  unmocked = await mockApi(page, new URL(baseURL).origin, { finished });
  marks = [];
  page.on("request", (request) => {
    if (/\/favorite$/.test(new URL(request.url()).pathname)) marks.push(`${request.method()} ${new URL(request.url()).pathname}`);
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

async function press(page: Page, locator: Locator, touch: boolean): Promise<void> {
  if (touch) await locator.tap();
  else await locator.click();
}

function favoritesGrid(page: Page): Locator {
  return page.getByRole("region", { name: "Favorite images" });
}

const runs = [
  { name: "1440x900 with a mouse", use: { viewport: { width: 1440, height: 900 } }, touch: false },
  { name: "390x844 by touch", use: { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true }, touch: true },
];

for (const run of runs) {
  test.describe(`favorites at ${run.name}`, () => {
    test.use(run.use);

    test("marks an image from the viewer, lists it in Favorites, and unmarks it there with Undo", async ({ page }) => {
      const grid = page.getByRole("region", { name: "All jobs grid" });
      await press(page, grid.locator(".gallery-tile-action").first(), run.touch);
      const viewer = page.getByRole("dialog", { name: "Image viewer" });
      const heart = viewer.getByRole("button", { name: "Add to favorites" });
      await expect(heart).toHaveAttribute("aria-pressed", "false");
      await press(page, heart, run.touch);
      await expect(viewer.getByRole("button", { name: "Remove from favorites" })).toHaveAttribute("aria-pressed", "true");
      expect(marks).toEqual(["PUT /jobs/done-12/images/0/favorite"]);
      // The heart button stays inside the viewer's header, on screen.
      const viewport = page.viewportSize()!;
      const button = await box(viewer.getByRole("button", { name: "Remove from favorites" }));
      expect(button.x + button.width).toBeLessThanOrEqual(viewport.width);
      await press(page, viewer.getByRole("button", { name: "Close" }).last(), run.touch);
      await expect(viewer).toHaveCount(0);

      await press(page, viewTab(page, "Favorites"), run.touch);
      const tile = favoritesGrid(page).locator('[data-tile-key="image:done-12:0"]');
      await expect(tile.getByRole("button", { name: "View image 1 for job done-12, favorite" })).toBeVisible();
      await expectHeartClear(tile);
      // The search box and Filters are not offered in Favorites.
      await expect(page.getByRole("searchbox", { name: "Search prompts and tags" })).toHaveCount(0);

      // With a mouse More actions shows on hover, as it does for every tile.
      if (!run.touch) await tile.hover();
      await press(page, tile.getByRole("button", { name: "More actions for image 1 of job done-12" }), run.touch);
      await press(page, page.getByRole("menuitem", { name: "Remove from favorites" }), run.touch);
      await expect(tile).toHaveCount(0);
      expect(marks).toEqual(["PUT /jobs/done-12/images/0/favorite", "DELETE /jobs/done-12/images/0/favorite"]);
      await expect(page.getByText("No favorites yet.")).toBeVisible();
      await press(page, page.getByRole("button", { name: "Undo" }), run.touch);
      await expect(tile).toHaveCount(1);
      await expect(tile.getByRole("button", { name: "View image 1 for job done-12, favorite" })).toBeFocused();
      expect(marks.at(-1)).toBe("PUT /jobs/done-12/images/0/favorite");
    });
  });
}

test.describe("favorites with four phone columns at 390x844 by touch", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

  test("the heart stays clear of the checkbox and More actions in every tile", async ({ page }) => {
    await page.getByRole("radiogroup", { name: "Columns" }).getByText("4", { exact: true }).tap();
    const grid = page.getByRole("region", { name: "All jobs grid" });
    for (let index = 0; index < 12; index++) {
      await grid.locator(".gallery-tile").nth(index).getByRole("button", { name: /^More actions for job / }).tap();
      await page.getByRole("menuitem", { name: "Add to favorites" }).tap();
      await expect(page.getByRole("menu")).toHaveCount(0);
    }
    expect(marks).toHaveLength(12);
    await viewTab(page, "Favorites").tap();
    const tiles = favoritesGrid(page).locator(".gallery-tile");
    await expect(tiles).toHaveCount(12);
    expect(await favoritesGrid(page).getAttribute("data-columns")).toBe("4");
    // Select mode shows every checkbox, as a tap on one does.
    await page.getByRole("button", { name: "Select", exact: true }).tap();
    for (let index = 0; index < 12; index++) {
      const tile = tiles.nth(index);
      await expect(tile.locator(".gallery-tile-checkbox")).toHaveCSS("opacity", "1");
      await expectHeartClear(tile);
    }
  });
});
