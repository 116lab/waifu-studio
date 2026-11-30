import { expect, test, type Locator, type Page, type Route } from "@playwright/test";
import { finishedJobs, mockApi, openAllJobs } from "./fixtures";

// 96 finished jobs, newest first. The first page lists 24; each later page is the 24 after its cursor.
const all = finishedJobs(96);

let unmocked: string[] = [];
// The cursor of every job list request that carried one, in order.
let cursors: string[] = [];
// While set, a cursor request waits for it before it is answered.
let hold: Promise<void> | null = null;
// How many of the 96 jobs exist, so a test can make a later page the last one.
let total = all.length;

test.beforeEach(async ({ page, baseURL }) => {
  if (baseURL === undefined) throw new Error("The Playwright config must set baseURL");
  cursors = [];
  hold = null;
  total = all.length;
  unmocked = await mockApi(page, new URL(baseURL).origin, { finished: all.slice(0, 24) });
  // Registered after the fixtures, so it answers the cursor requests in their place.
  await page.route((url) => url.pathname === "/jobs" && url.searchParams.has("before"), async (route: Route) => {
    const before = new URL(route.request().url()).searchParams.get("before")!;
    cursors.push(before);
    if (hold !== null) await hold;
    const from = all.findIndex((job) => job.id === before) + 1;
    await route.fulfill({ status: 200, json: from > 0 ? all.slice(from, Math.min(from + 24, total)) : [] });
  });
  await page.goto("/");
  await openAllJobs(page);
  await expect(page.getByRole("heading", { name: "Waifu Studio" })).toBeVisible();
  // On a tall screen the end of the first page is within the margin, so the next page may already be on its way.
  await expect(tiles(page).first()).toBeVisible();
  await expect(loadMore(page)).toBeVisible();
  await page.waitForLoadState("networkidle");
});

test.afterEach(() => {
  expect(unmocked, "every request is a dev server asset or has a fixture").toEqual([]);
});

function grid(page: Page): Locator {
  return page.getByRole("region", { name: "All jobs grid" });
}

function tiles(page: Page): Locator {
  return grid(page).locator(".gallery-tile");
}

function loadMore(page: Page): Locator {
  return page.getByRole("button", { name: /^(Load more|Loading more…)$/ });
}

async function box(locator: Locator): Promise<{ x: number; y: number; width: number; height: number }> {
  const value = await locator.boundingBox();
  if (value === null) throw new Error("not rendered");
  return value;
}

/** Whichever box scrolls the gallery: the gallery column where it scrolls, else the window. */
async function columnScrolls(page: Page): Promise<boolean> {
  return page.evaluate(() => {
    const column = document.querySelector<HTMLElement>(".studio-gallery-column");
    return column !== null && getComputedStyle(column).overflowY === "auto";
  });
}

/** Scrolls whatever scrolls the gallery by `delta` px, or to its end. */
async function scrollGallery(page: Page, delta: number | "end"): Promise<void> {
  await page.evaluate((by) => {
    const column = document.querySelector<HTMLElement>(".studio-gallery-column");
    const scroller = column !== null && getComputedStyle(column).overflowY === "auto" ? column : document.scrollingElement as HTMLElement;
    scroller.scrollTop = by === "end" ? scroller.scrollHeight : scroller.scrollTop + by;
  }, delta);
}

/** Asserts that `target` lies wholly inside `within` and the viewport, and is what its centre hits. */
async function expectWholeAndHit(target: Locator, within: Locator, viewport: { width: number; height: number }): Promise<void> {
  const outer = await box(within);
  const inner = await box(target);
  expect(inner.x).toBeGreaterThanOrEqual(Math.max(0, outer.x) - 0.5);
  expect(inner.y).toBeGreaterThanOrEqual(Math.max(0, outer.y) - 0.5);
  expect(inner.x + inner.width).toBeLessThanOrEqual(Math.min(viewport.width, outer.x + outer.width) + 0.5);
  expect(inner.y + inner.height).toBeLessThanOrEqual(Math.min(viewport.height, outer.y + outer.height) + 0.5);
  expect(await target.evaluate((button) => {
    const { x, y, width, height } = button.getBoundingClientRect();
    return document.elementFromPoint(x + width / 2, y + height / 2)?.closest("button") === button;
  })).toBe(true);
}

// The mouse context is the desktop layout, where the gallery column scrolls; the touch context a
// phone, where the window does.
for (const { name, use, column } of [
  { name: "1440x900 with a mouse", use: { viewport: { width: 1440, height: 900 } }, column: true },
  // The tablet layout, where the window scrolls; from 1024 px the gallery column does, as at 1440.
  { name: "1023x768 with a mouse", use: { viewport: { width: 1023, height: 768 } }, column: false },
  { name: "1024x768 with a mouse", use: { viewport: { width: 1024, height: 768 } }, column: true },
  { name: "390x844 by touch", use: { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true }, column: false },
]) {
  test.describe(`gallery infinite scroll at ${name}`, () => {
    test.use(use);

    test("scrolling to the end loads the next page once, however often the end comes into view, and the layout keeps Load more where it was", async ({ page }) => {
      expect(await columnScrolls(page)).toBe(column);
      expect(cursors).toEqual([]);
      // The end-of-grid marker adds no room: Load more sits one column gap below the grid, as before.
      const gap = await page.locator(".gallery-main").evaluate((element) => parseFloat(getComputedStyle(element).rowGap));
      const sentinel = await box(page.locator(".gallery-load-sentinel"));
      const gridBox = await box(grid(page));
      expect(sentinel.height).toBe(1);
      expect(sentinel.y + sentinel.height).toBeCloseTo(gridBox.y + gridBox.height, 0);
      expect((await box(loadMore(page))).y - (gridBox.y + gridBox.height)).toBeCloseTo(gap, 0);

      let release!: () => void;
      hold = new Promise((resolve) => { release = resolve; });
      if (column) {
        await grid(page).hover();
        await page.mouse.wheel(0, 20_000);
      } else {
        await scrollGallery(page, "end");
      }
      await expect.poll(() => cursors).toEqual(["done-73"]);
      await expect(loadMore(page)).toHaveText("Loading more…");
      await expect(loadMore(page)).toHaveAttribute("aria-disabled", "true");
      // The end leaves view and comes back, and Load more is clicked, while the page is on its way.
      for (let i = 0; i < 3; i++) {
        await scrollGallery(page, -1500);
        await page.waitForTimeout(100);
        await scrollGallery(page, "end");
        await page.waitForTimeout(100);
      }
      // Forced, because Playwright will not click a button that says it is disabled; the page must
      // ignore the click itself.
      await loadMore(page).click({ force: true });
      await page.waitForTimeout(300);
      expect(cursors).toEqual(["done-73"]);
      hold = null;
      release();
      await expect(tiles(page)).toHaveCount(48);
      await expect(loadMore(page)).toHaveText("Load more");
      // The page has pushed the end out of view, with its first new tile in view, so nothing more loads.
      await page.waitForTimeout(500);
      expect(cursors).toEqual(["done-73"]);
      const firstNew = await box(tiles(page).nth(24));
      expect(firstNew.y).toBeLessThan(page.viewportSize()!.height);
      expect((await box(page.locator(".gallery-load-sentinel"))).y).toBeGreaterThan(page.viewportSize()!.height);

      // The views band sticks to the top of the scrolled area, and the one section heading under it.
      const heading = grid(page).getByRole("heading", { level: 3 });
      await expect(heading).toHaveCount(1);
      await scrollGallery(page, -400);
      const top = await page.evaluate(() => {
        const column = document.querySelector<HTMLElement>(".studio-gallery-column");
        return column !== null && getComputedStyle(column).overflowY === "auto" ? column.getBoundingClientRect().top + column.clientTop : 0;
      });
      const band = await box(page.locator(".gallery-views"));
      expect(band.y).toBeCloseTo(top, 0);
      expect((await box(heading)).y).toBeCloseTo(top + band.height, 0);
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(page.viewportSize()!.width);
    });

    test("Tab reaches Load more after the last tile, and an automatic load started by the scroll that brings it into view leaves focus on it", async ({ page }) => {
      const last = tiles(page).last();
      await last.locator(".gallery-tile-menu").evaluate((element) => (element as HTMLElement).focus({ preventScroll: true }));
      let release!: () => void;
      hold = new Promise((resolve) => { release = resolve; });
      await page.keyboard.press("Tab");
      await expect(loadMore(page)).toBeFocused();
      // Focus scrolled Load more into view, and the end with it, so the next page loads by itself.
      await expect.poll(() => cursors).toEqual(["done-73"]);
      await expect(loadMore(page)).toHaveText("Loading more…");
      await expect(loadMore(page)).toBeFocused();
      hold = null;
      release();
      await expect(tiles(page)).toHaveCount(48);
      await expect(loadMore(page)).toHaveText("Load more");
      await expect(loadMore(page)).toBeFocused();
      // Enter on the focused button still loads the page after it.
      await page.keyboard.press("Enter");
      await expect(tiles(page)).toHaveCount(72);
      await expect.poll(() => cursors).toEqual(["done-73", "done-49"]);
      await expect(loadMore(page)).toBeFocused();
    });

    test("the views and Trash's menu lie in the first screen with no scrolling while every page is loaded, and stay in view at the end of the gallery", async ({ page }) => {
      // Load more is pressed by script, which scrolls nothing, until all 96 jobs show.
      for (const count of [48, 72, 96]) {
        await loadMore(page).evaluate((button) => (button as HTMLElement).click());
        await expect(tiles(page)).toHaveCount(count);
      }
      expect(cursors).toEqual(["done-73", "done-49", "done-25"]);
      const scrolled = await page.evaluate(() => ({
        window: [window.scrollX, window.scrollY],
        column: document.querySelector<HTMLElement>(".studio-gallery-column")?.scrollTop ?? 0,
        tabs: document.querySelector<HTMLElement>(".gallery-view-tabs__scroller")!.scrollLeft,
      }));
      expect(scrolled).toEqual({ window: [0, 0], column: 0, tabs: 0 });
      const viewport = page.viewportSize()!;
      const more = page.locator(".gallery-view-more");
      await expectWholeAndHit(more, page.locator(".gallery-views"), viewport);
      // The gallery's end: the band has stuck to the top of what scrolls, with the menu in it, whole and pressable.
      await scrollGallery(page, "end");
      await expect.poll(async () => (await box(tiles(page).last())).y).toBeLessThan(viewport.height);
      const end = await page.evaluate(() => {
        const column = document.querySelector<HTMLElement>(".studio-gallery-column");
        return column !== null && getComputedStyle(column).overflowY === "auto" ? column.scrollTop : window.scrollY;
      });
      expect(end).toBeGreaterThan(5000);
      await expectWholeAndHit(more, page.locator(".gallery-views"), viewport);
      await more.click();
      const trash = page.locator(".gallery-view-menu").getByRole("menuitem", { name: "Trash (0)", exact: true });
      await expect(trash).toBeVisible();
      const item = await box(trash);
      expect(item.x).toBeGreaterThanOrEqual(0);
      expect(item.x + item.width).toBeLessThanOrEqual(viewport.width + 0.5);
      expect(item.y + item.height).toBeLessThanOrEqual(viewport.height + 0.5);
      await trash.click();
      await expect(page.getByText("The trash is empty.")).toBeVisible();
    });
  });
}

test.describe("gallery infinite scroll at 1440x900 with a mouse, reaching the last page", () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  test("an automatic load that brings the last page and takes away the focused Load more gives focus to the first tile it added", async ({ page }) => {
    // 30 jobs: the page after the first holds the last six.
    total = 30;
    await tiles(page).last().locator(".gallery-tile-menu").evaluate((element) => (element as HTMLElement).focus({ preventScroll: true }));
    let release!: () => void;
    hold = new Promise((resolve) => { release = resolve; });
    await page.keyboard.press("Tab");
    await expect(loadMore(page)).toBeFocused();
    await expect.poll(() => cursors).toEqual(["done-73"]);
    hold = null;
    release();
    await expect(tiles(page)).toHaveCount(30);
    await expect(loadMore(page)).toHaveCount(0);
    await expect(page.getByRole("button", { name: "done-72 succeeded, anime · 1girl, smile, view details", exact: true })).toBeFocused();
  });
});

// Each job tile shows its prompt line, and the grid spans the gallery's whole width, so at 1920x800 a full
// first page ends 676 px below the bottom, past the 600 px margin: the screen is full and the next page
// waits for a scroll. (At 1920x1080 it ends 396 px below, within the margin.)
test.describe("gallery infinite scroll on a full screen at 1920x800", () => {
  test.use({ viewport: { width: 1920, height: 800 } });

  test("a full first page reaches past the margin, so nothing loads until the user scrolls, and then the next page does", async ({ page }) => {
    await page.waitForTimeout(1000);
    expect(cursors).toEqual([]);
    await expect(tiles(page)).toHaveCount(24);
    const beyond = await page.evaluate(() => document.querySelector(".gallery-grid")!.getBoundingClientRect().bottom - window.innerHeight);
    expect(beyond).toBeGreaterThan(600);
    // Over the gallery, which has the left of the page; the one open panel is at the right.
    await page.mouse.move(700, 600);
    await page.mouse.wheel(0, 400);
    await expect.poll(() => cursors).toEqual(["done-73"]);
  });
});

// At 1920x1200 a full first page ends 276 px below the bottom, within the margin.
test.describe("gallery infinite scroll on a tall screen at 1920x1200", () => {
  test.use({ viewport: { width: 1920, height: 1200 } });

  test("the end of a full first page is near the bottom without scrolling, so the next page loads by itself, once, and then the screen is full", async ({ page }) => {
    // Nothing here scrolls the page.
    await expect.poll(() => cursors).toEqual(["done-73"]);
    await expect(tiles(page)).toHaveCount(48);
    await expect(loadMore(page)).toHaveText("Load more");
    await page.waitForTimeout(500);
    expect(cursors).toEqual(["done-73"]);
    expect(await page.evaluate(() => document.querySelector<HTMLElement>(".studio-gallery-column")!.scrollTop)).toBe(0);
  });
});
