import { expect, test, type Locator, type Page } from "@playwright/test";
import { finishedJobs, mockApi, openAllJobs } from "./fixtures";

// The page runs in Asia/Taipei with its clock at 10:00 on 4 November 2026, so the sections are
// the same on any machine.
const now = new Date("2026-11-04T10:00:00+08:00");
const hour = 3_600_000;

// 36 jobs, newest first: six from today, six from yesterday and 24 from 30 October, so each
// section has more than one row at both widths and the last runs on far enough below a scrolled row.
const finished = finishedJobs(36).map((job, index) => {
  const created = index < 6 ? Date.parse("2026-11-04T09:00:00+08:00") - index * hour
    : index < 12 ? Date.parse("2026-11-03T20:00:00+08:00") - (index - 6) * hour
      : Date.parse("2026-10-30T20:00:00+08:00") - (index - 12) * hour / 2;
  const at = new Date(created).toISOString();
  return { ...job, created_at: at, updated_at: at };
});

let unmocked: string[] = [];

test.use({ timezoneId: "Asia/Taipei" });

test.beforeEach(async ({ page, baseURL }) => {
  if (baseURL === undefined) throw new Error("The Playwright config must set baseURL");
  unmocked = await mockApi(page, new URL(baseURL).origin, { finished });
  await page.clock.setFixedTime(now);
  await page.goto("/");
  await openAllJobs(page);
  await expect(page.getByRole("heading", { name: "Waifu Studio" })).toBeVisible();
  await expect(grid(page).locator(".gallery-tile")).toHaveCount(36);
  await page.waitForLoadState("networkidle");
});

test.afterEach(() => {
  expect(unmocked, "every request is a dev server asset or has a fixture").toEqual([]);
});

function grid(page: Page): Locator {
  return page.getByRole("region", { name: "All jobs grid" });
}

function section(page: Page, heading: string): Locator {
  return grid(page).locator(".gallery-section").filter({ has: page.getByRole("heading", { level: 3, name: heading, exact: true }) });
}

async function box(locator: Locator): Promise<{ x: number; y: number; width: number; height: number }> {
  const value = await locator.boundingBox();
  if (value === null) throw new Error("not rendered");
  return value;
}

/**
 * Scrolls whichever box scrolls the gallery, the desktop gallery column or the window, so the
 * element's top lies `offset` px below the top of the scrolled area, and returns that top.
 */
async function scrollTo(target: Locator, offset: number): Promise<number> {
  return target.evaluate((element, gap) => {
    const column = document.querySelector<HTMLElement>(".studio-gallery-column");
    const scroller = column !== null && getComputedStyle(column).overflowY === "auto" ? column : document.scrollingElement as HTMLElement;
    const top = scroller === column ? column.getBoundingClientRect().top + column.clientTop : 0;
    scroller.scrollTop += element.getBoundingClientRect().top - (top + gap);
    return top;
  }, offset);
}

// The touch context is a phone; the mouse context the desktop layout, where the gallery column scrolls.
for (const { name, use } of [
  { name: "1440x900 with a mouse", use: { viewport: { width: 1440, height: 900 } } },
  { name: "390x844 by touch", use: { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true } },
]) {
  test.describe(`gallery date sections at ${name}`, () => {
    test.use(use);

    test("the headings sit below the toolbar, stick to the top of the scrolled area over their section's tiles, and the tiles of every section share the grid's columns", async ({ page }) => {
      const headings = grid(page).getByRole("heading", { level: 3 });
      await expect(headings).toHaveText(["Today", "Yesterday", "Oct 30"]);
      const toolbar = await box(page.locator(".gallery-toolbar"));
      expect((await box(headings.first())).y).toBeGreaterThanOrEqual(toolbar.y + toolbar.height);

      // The grid region's own columns, from its resolved template and gap: every tile of every
      // section lies on one of them at its width, and each section starts in the first.
      const { columns, width } = await grid(page).evaluate(element => {
        const style = getComputedStyle(element);
        const tracks = style.gridTemplateColumns.split(" ").map(parseFloat);
        const gap = parseFloat(style.columnGap);
        let x = element.getBoundingClientRect().x + parseFloat(style.paddingLeft);
        const starts = tracks.map(track => { const start = x; x += track + gap; return Math.round(start); });
        return { columns: starts, width: Math.round(tracks[0]) };
      });
      expect(columns.length).toBeGreaterThan(1);
      const tiles = await grid(page).locator(".gallery-tile").evaluateAll(elements => elements.map(element => {
        const rect = element.getBoundingClientRect();
        return { section: element.closest(".gallery-section")!.querySelector("h3")!.textContent, x: Math.round(rect.x), width: Math.round(rect.width) };
      }));
      for (const tile of tiles) {
        expect(columns, `${tile.section} tile at ${tile.x}`).toContain(tile.x);
        expect(tile.width, `${tile.section} tile at ${tile.x}`).toBe(width);
      }
      for (const heading of ["Today", "Yesterday", "Oct 30"]) {
        expect(Math.round((await box(section(page, heading).locator(".gallery-tile").first())).x)).toBe(columns[0]);
      }

      // Scrolled into its section, Yesterday's heading stays at the top over the tiles beneath it.
      const yesterday = section(page, "Yesterday");
      const top = await scrollTo(yesterday.locator(".gallery-tile").nth(columns.length), 20);
      const heading = yesterday.getByRole("heading", { level: 3 });
      const stuck = await box(heading);
      // Under the views band, which sticks at the same edge.
      expect(stuck.y).toBeCloseTo(top + (await box(page.locator(".gallery-views"))).height, 0);
      // The second row's tiles start 20 px down, under the heading's lower part: at each column's
      // middle, 2 px above the heading's bottom edge, the heading is what lies on top.
      expect((await box(yesterday.locator(".gallery-tile").nth(columns.length))).y).toBeLessThan(stuck.y + stuck.height - 2);
      const uncovered = await heading.evaluate((element, points) => {
        const rect = element.getBoundingClientRect();
        return points.filter(x => document.elementFromPoint(x, rect.bottom - 2)?.closest("h3") !== element);
      }, columns.map(x => x + width / 2));
      expect(uncovered).toEqual([]);
      // The toolbar has scrolled away above it, so the two do not overlap.
      const scrolledToolbar = await box(page.locator(".gallery-toolbar"));
      expect(scrolledToolbar.y + scrolledToolbar.height).toBeLessThanOrEqual(stuck.y + 0.5);
      // Today's heading has gone with its section.
      expect((await box(section(page, "Today").getByRole("heading", { level: 3 }))).y).toBeLessThan(top);
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(page.viewportSize()!.width);
    });

    test("Tab into a tile under a sticky heading scrolls it below the heading, so the focused control is not covered", async ({ page }) => {
      const october = section(page, "Oct 30");
      const tiles = october.locator(".gallery-tile");
      const columns = await tiles.evaluateAll(elements => new Set(elements.map(element => Math.round(element.getBoundingClientRect().x))).size);
      // The first tile of the section's second row, 10 px below the top of the scrolled area, under the heading.
      const target = tiles.nth(columns);
      const top = await scrollTo(target, 10);
      const heading = october.getByRole("heading", { level: 3 });
      const headingBox = await box(heading);
      expect(headingBox.y).toBeCloseTo(top + (await box(page.locator(".gallery-views"))).height, 0);
      expect((await box(target)).y).toBeLessThan(headingBox.y + headingBox.height);
      // Focus the control before it in Tab order, the last tile of the row above, without scrolling, then Tab.
      await tiles.nth(columns - 1).locator(".gallery-tile-menu").evaluate(element => (element as HTMLElement).focus({ preventScroll: true }));
      await page.keyboard.press("Tab");
      const checkbox = target.getByRole("checkbox");
      await expect(checkbox).toBeFocused();
      const after = await box(heading);
      const control = await box(checkbox);
      expect(control.y).toBeGreaterThanOrEqual(after.y + after.height);
      expect((await box(target)).y).toBeGreaterThanOrEqual(after.y + after.height - 0.5);
      const hit = await checkbox.evaluate(element => {
        const rect = element.getBoundingClientRect();
        return document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2) === element;
      });
      expect(hit).toBe(true);
    });
  });
}
