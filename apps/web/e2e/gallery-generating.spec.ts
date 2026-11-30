import { expect, test, type Locator, type Page } from "@playwright/test";
import { activeJobs, finishedJobs, mockApi, openAllJobs } from "./fixtures";

type Box = { x: number; y: number; width: number; height: number };

// The desktop layout with a mouse, and a phone with four columns by touch.
const runs = [
  { name: "1440x900 with a mouse", use: { viewport: { width: 1440, height: 900 } }, touch: false },
  { name: "390x844 by touch with four columns", use: { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true }, touch: true },
];

let unmocked: string[] = [];

test.beforeEach(async ({ page, baseURL }) => {
  if (baseURL === undefined) throw new Error("The Playwright config must set baseURL");
  // Fifteen active jobs, one running and fourteen queued, and six finished ones.
  unmocked = await mockApi(page, new URL(baseURL).origin, { active: activeJobs(15), finished: finishedJobs(6) });
  await page.goto("/");
  await openAllJobs(page);
  await expect(page.getByRole("heading", { name: "Waifu Studio" })).toBeVisible();
  await expect(page.getByTestId("queue-badge")).toHaveText("15");
});

test.afterEach(() => {
  expect(unmocked, "every request is a dev server asset or has a fixture").toEqual([]);
});

async function box(locator: Locator): Promise<Box> {
  const value = await locator.boundingBox();
  expect(value).not.toBeNull();
  return value!;
}

function overlaps(left: Box, right: Box): boolean {
  return left.x < right.x + right.width - 0.5 && right.x < left.x + left.width - 0.5
    && left.y < right.y + right.height - 0.5 && right.y < left.y + left.height - 0.5;
}

async function press(locator: Locator, touch: boolean): Promise<void> {
  if (touch) await locator.tap();
  else await locator.click();
}

function generating(page: Page): Locator {
  return page.locator("section.gallery-generating");
}

for (const run of runs) {
  test.describe(`the Generating row at ${run.name}`, () => {
    test.use(run.use);

    test.beforeEach(async ({ page }) => {
      if (run.touch) await page.getByRole("radiogroup", { name: "Columns" }).getByText("4", { exact: true }).tap();
    });

    test("lies between the toolbar and the grid, with no queue strip above the gallery, keeps its tiles the grid's size on one line, and scrolls sideways inside itself", async ({ page }) => {
      const row = generating(page);
      await expect(row.getByRole("heading", { name: "Generating (15)" })).toBeVisible();
      const tiles = row.locator(".gallery-tile");
      await expect(tiles).toHaveCount(15);
      // The running job comes first and its placeholder is marked.
      await expect(tiles.first().locator(".gallery-tile-action")).toHaveAttribute("aria-label", /^active-1 running, /);
      await expect(tiles.first().locator(".gallery-tile-image")).toHaveAttribute("data-state", "running");
      await expect(tiles.nth(1).locator(".gallery-tile-action")).toHaveAttribute("aria-label", /^active-2 queued, /);
      const grid = page.getByRole("region", { name: "All jobs grid" });
      await expect(grid.locator(".gallery-tile")).toHaveCount(6);
      if (run.touch) expect(await grid.getAttribute("data-columns")).toBe("4");

      // Top to bottom: the toolbar, the row, the grid, with none over another, and no queue strip
      // above the gallery, whose content is the first thing in its column.
      await expect(page.getByRole("region", { name: "Generation queue" })).toHaveCount(0);
      const content = page.locator("[data-layout-column=gallery] [data-layout-gallery-content]");
      expect(await content.evaluate((element) => element.previousElementSibling)).toBeNull();
      const contentBox = await box(content);
      const toolbar = await box(page.locator(".gallery-toolbar"));
      const rowBox = await box(row);
      const gridBox = await box(grid);
      expect(contentBox.y).toBeLessThanOrEqual(toolbar.y + 0.5);
      expect(toolbar.y + toolbar.height).toBeLessThanOrEqual(rowBox.y + 0.5);
      expect(rowBox.y + rowBox.height).toBeLessThanOrEqual(gridBox.y + 0.5);
      for (const [name, other] of [["toolbar", toolbar], ["grid", gridBox]] as const) {
        expect(overlaps(rowBox, other), name).toBe(false);
      }

      // One line of tiles as wide as the grid's, inside the row.
      const gridTile = await box(grid.locator(".gallery-tile").first());
      const first = await box(tiles.first());
      expect(Math.abs(first.width - gridTile.width)).toBeLessThanOrEqual(1);
      for (let index = 1; index < 15; index++) expect(Math.abs((await box(tiles.nth(index))).y - first.y)).toBeLessThanOrEqual(0.5);
      expect(rowBox.x).toBeGreaterThanOrEqual(gridBox.x - 0.5);
      expect(rowBox.x + rowBox.width).toBeLessThanOrEqual(gridBox.x + gridBox.width + 0.5);

      // The row overflows and scrolls inside itself to its last tile; the page never scrolls sideways.
      const scroller = row.locator(".gallery-generating-row");
      const { scrollWidth, clientWidth } = await scroller.evaluate(element => ({ scrollWidth: element.scrollWidth, clientWidth: element.clientWidth }));
      expect(scrollWidth).toBeGreaterThan(clientWidth);
      if (run.touch) {
        // A swipe to the left moves the row, as a finger does.
        await scroller.scrollIntoViewIfNeeded();
        const start = await box(scroller);
        const client = await page.context().newCDPSession(page);
        const y = Math.round(start.y + Math.min(start.height / 2, 40));
        const from = Math.round(start.x + start.width - 20);
        await client.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: from, y }] });
        for (let step = 1; step <= 10; step++) {
          await client.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x: from - step * 25, y }] });
        }
        await client.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
      } else {
        // A horizontal wheel delta, as a trackpad or a tilting wheel sends, scrolls the row.
        await scroller.hover();
        await page.mouse.wheel(4000, 0);
      }
      await expect.poll(() => scroller.evaluate(element => element.scrollLeft)).toBeGreaterThan(0);
      await scroller.evaluate(element => { element.scrollLeft = element.scrollWidth; });
      const scrollerBox = await box(scroller);
      const last = await box(tiles.last());
      expect(last.x).toBeGreaterThanOrEqual(scrollerBox.x - 0.5);
      expect(last.x + last.width).toBeLessThanOrEqual(scrollerBox.x + scrollerBox.width + 0.5);
      const viewport = page.viewportSize()!;
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(viewport.width);
      expect(await page.evaluate(() => window.scrollX)).toBe(0);
    });

    test("has no checkbox, opens the viewer, and stays clear of the selection bar while a grid tile is selected", async ({ page }) => {
      const row = generating(page);
      await expect(row.locator(".gallery-tile")).toHaveCount(15);
      await expect(row.locator('[role="checkbox"]')).toHaveCount(0);
      await press(row.locator(".gallery-tile").nth(1).locator(".gallery-tile-action"), run.touch);
      const viewer = page.getByRole("dialog");
      await expect(viewer).toContainText("Image viewer");
      await expect(viewer).toContainText("active-2");
      await page.keyboard.press("Escape");
      await expect(viewer).toHaveCount(0);

      const grid = page.getByRole("region", { name: "All jobs grid" });
      await press(page.getByRole("button", { name: "Select", exact: true }), run.touch);
      await press(grid.getByRole("checkbox", { name: "Select job done-6" }), run.touch);
      const bar = page.getByRole("group", { name: "Selection actions" });
      await expect(bar).toContainText("1 selected");
      await expect(row.locator('[role="checkbox"]')).toHaveCount(0);
      const barBox = await box(bar);
      const viewport = page.viewportSize()!;
      // At rest the fixed bar lies below the row and the toolbar, over neither of them.
      for (const [name, other] of [["row", row], ["toolbar", page.locator(".gallery-toolbar")]] as const) {
        expect(overlaps(await box(other), barBox), name).toBe(false);
      }
      expect(barBox.y + barBox.height).toBeLessThanOrEqual(viewport.height + 0.5);
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(viewport.width);
    });
  });
}
