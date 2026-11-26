import { expect, test, type Locator } from "@playwright/test";
import { activeJobs, finishedJobs, mockApi, openAllJobs } from "./fixtures";

// The Generating row with a mouse and a keyboard on a desktop. Playwright hides scrollbars in
// headless Chromium; this check needs them as a desktop browser shows them, so it launches without
// that flag, which forces a worker of its own and so needs a file of its own.
test.use({ viewport: { width: 1440, height: 900 }, launchOptions: { ignoreDefaultArgs: ["--hide-scrollbars"] } });

let unmocked: string[] = [];

test.beforeEach(async ({ page, baseURL }) => {
  if (baseURL === undefined) throw new Error("The Playwright config must set baseURL");
  unmocked = await mockApi(page, new URL(baseURL).origin, { active: activeJobs(15), finished: finishedJobs(6) });
  await page.goto("/");
  await openAllJobs(page);
  await expect(page.getByTestId("queue-badge")).toHaveText("15");
});

test.afterEach(() => {
  expect(unmocked, "every request is a dev server asset or has a fixture").toEqual([]);
});

async function box(locator: Locator) {
  const value = await locator.boundingBox();
  expect(value).not.toBeNull();
  return value!;
}


test("shows a scrollbar, scrolls to the tile Tab reaches, and leaves a vertical wheel to the gallery", async ({ page }) => {
  const row = page.locator("section.gallery-generating");
  const tiles = row.locator(".gallery-tile");
  await expect(tiles).toHaveCount(15);
  const scroller = row.locator(".gallery-generating-row");
  // A classic scrollbar takes room below the tiles, where a mouse can drag it.
  const scrollbar = await scroller.evaluate((element: HTMLElement) => element.offsetHeight - element.clientHeight - parseFloat(getComputedStyle(element).borderTopWidth) - parseFloat(getComputedStyle(element).borderBottomWidth));
  expect(scrollbar).toBeGreaterThan(0);

  // A plain mouse wheel over the row scrolls the gallery column, not the row.
  const column = page.locator(".studio-gallery-column");
  const before = await column.evaluate(element => element.scrollTop);
  // The page's wheel listeners, React's among them, are passive, so Chromium scrolls the column first and
  // hands the page the event afterwards, at the pointer's place in the scrolled page. The wheel is sent
  // near the row's top and is shorter than the row is tall, so the event still lands in the row; a
  // listener on the document, which the event reaches last, says when the page has handled it and where.
  await page.evaluate(() => document.addEventListener("wheel", event => {
    (window as unknown as { wheelTargets?: boolean[] }).wheelTargets = [
      ...((window as unknown as { wheelTargets?: boolean[] }).wheelTargets ?? []),
      (event.target as Element).closest(".gallery-generating-row") !== null,
    ];
  }, { passive: true }));
  await scroller.hover({ position: { x: 100, y: 20 } });
  await page.mouse.wheel(0, 100);
  await expect.poll(() => page.evaluate(() => (window as unknown as { wheelTargets?: boolean[] }).wheelTargets ?? [])).toEqual([true]);
  await expect.poll(() => column.evaluate(element => element.scrollTop)).toBeGreaterThan(before);
  expect(await scroller.evaluate(element => element.scrollLeft)).toBe(0);

  // Tab goes from tile to tile, and the row scrolls to keep the focused one in view, to the last.
  await tiles.first().locator(".gallery-tile-action").focus();
  const last = tiles.last().locator(".gallery-tile-action");
  for (let press = 0; press < 40 && !(await last.evaluate(element => element === document.activeElement)); press++) {
    await page.keyboard.press("Tab");
  }
  await expect(last).toBeFocused();
  expect(await scroller.evaluate(element => element.scrollLeft)).toBeGreaterThan(0);
  const scrollerBox = await box(scroller);
  const lastBox = await box(tiles.last());
  expect(lastBox.x).toBeGreaterThanOrEqual(scrollerBox.x - 0.5);
  expect(lastBox.x + lastBox.width).toBeLessThanOrEqual(scrollerBox.x + scrollerBox.width + 0.5);
});
