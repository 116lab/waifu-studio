import { expect, test, type Locator, type Page } from "@playwright/test";
import { finishedJobs, mockApi, networkSettled, NO_MATCH, openAllJobs, viewTab } from "./fixtures";

interface Viewport {
  width: number;
  height: number;
}

// The two desktop layouts, the gallery-first layout on a landscape and a portrait tablet, and a phone.
const viewports: Viewport[] = [
  { width: 1920, height: 1080 },
  { width: 1440, height: 900 },
  { width: 1023, height: 768 },
  { width: 768, height: 1024 },
  { width: 390, height: 844 },
];

// Below 48em the Filters panel is a bottom sheet; from 48em it is a popover below its button.
function isPhone({ width }: Viewport): boolean {
  return width < 768;
}

// From 1023 px (the widest tablet, whose gallery is the page's width) the toolbar's controls fit beside the heading at their smallest widths, so it is one line.
function isOneLine({ width }: Viewport): boolean {
  return width >= 1023;
}

const finished = finishedJobs(24);
// A long prompt makes its chip wider than a phone, so the chip must end in an ellipsis.
const longPrompt = "1girl, silver hair, white shirt, standing on a rooftop at sunset with paper lanterns and cherry blossoms";

let unmocked: string[] = [];

test.beforeEach(async ({ page, baseURL }) => {
  if (baseURL === undefined) throw new Error("The Playwright config must set baseURL");
  unmocked = await mockApi(page, new URL(baseURL).origin, { finished });
  await page.goto("/");
  await openAllJobs(page);
  await expect(page.getByRole("heading", { name: "Waifu Studio" })).toBeVisible();
  // The fixtures never answer a later page, so where the end of the grid is near the bottom without
  // scrolling (1920x1080) Load more already shows its loading state.
  await expect(page.getByRole("button", { name: /^(Load more|Loading more…)$/ })).toBeVisible();
  await networkSettled(page);
});

test.afterEach(() => {
  expect(unmocked, "every request is a dev server asset or has a fixture").toEqual([]);
});

function gallery(page: Page): Locator {
  return page.locator(".gallery-area");
}

function toolbar(page: Page): Locator {
  return gallery(page).locator(".gallery-toolbar");
}

async function box(locator: Locator): Promise<{ x: number; y: number; width: number; height: number }> {
  const value = await locator.boundingBox();
  if (value === null) throw new Error("not rendered");
  return value;
}

async function expectInsideViewport(locator: Locator, viewport: Viewport): Promise<void> {
  const { x, y, width, height } = await box(locator);
  expect(x).toBeGreaterThanOrEqual(-0.5);
  expect(y).toBeGreaterThanOrEqual(-0.5);
  expect(x + width).toBeLessThanOrEqual(viewport.width + 0.5);
  expect(y + height).toBeLessThanOrEqual(viewport.height + 0.5);
}

async function expectNoSidewaysScroll(page: Page, viewport: Viewport): Promise<void> {
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(viewport.width);
}

/** The number of rows the parts lie on: parts whose centres are within 12 px of each other share a row. */
async function rows(parts: Locator[]): Promise<number> {
  const centres: number[] = [];
  for (const part of parts) {
    const { y, height } = await box(part);
    centres.push(y + height / 2);
  }
  return centres.sort((a, b) => a - b).filter((centre, index, sorted) => index === 0 || centre - sorted[index - 1]! > 12).length;
}

function filtersButton(page: Page): Locator {
  return toolbar(page).locator(".gallery-toolbar-filters");
}

async function openFilters(page: Page, viewport: Viewport): Promise<Locator> {
  await filtersButton(page).click();
  const panel = isPhone(viewport) ? page.locator(".gallery-filters-sheet .mantine-Drawer-content") : page.locator(".gallery-filters-panel");
  await expect(panel).toBeVisible();
  return panel;
}

for (const viewport of viewports) {
  test.describe(`gallery search at ${viewport.width}x${viewport.height}`, () => {
    test.use({ viewport });

    test(`the toolbar holds the search box and Filters ${isOneLine(viewport) ? "on one line" : "on at most two rows"}, in and out of Select mode, all in view`, async ({ page }) => {
      const bar = toolbar(page);
      for (const select of ["Select", "Leave select mode"]) {
        if (select === "Leave select mode") await bar.getByRole("button", { name: "Select", exact: true }).click();
        const parts = [
          bar.getByRole("heading", { name: "Gallery" }),
          bar.getByRole("searchbox", { name: "Search prompts and tags" }),
          filtersButton(page),
          isPhone(viewport) ? bar.getByRole("radiogroup", { name: "Columns" }) : bar.getByRole("slider", { name: "Thumbnail size" }),
          bar.getByRole("button", { name: "Refresh" }),
          bar.getByRole("button", { name: select, exact: true }),
        ];
        for (const part of parts) {
          await expect(part).toBeVisible();
          await expectInsideViewport(part, viewport);
        }
        const height = (await box(bar)).height;
        const refresh = (await box(bar.getByRole("button", { name: "Refresh" }))).height;
        if (isOneLine(viewport) && select === "Select") {
          expect(await rows(parts.slice(1))).toBe(1);
          expect(height).toBeLessThanOrEqual(refresh + 1);
        } else {
          expect(await rows(parts), select).toBeLessThanOrEqual(2);
          // Two rows of controls and the gap between them, 10 px below 48em and 16 px from it.
          expect(height, select).toBeLessThanOrEqual(2 * refresh + (isPhone(viewport) ? 10 : 16) + 1);
        }
        // Every button shows its whole label: the search box gives way, not the buttons.
        const cut = await bar.locator(".mantine-Button-label").evaluateAll(labels => labels
          .filter(label => label.scrollWidth > label.clientWidth + 0.5).map(label => label.textContent));
        expect(cut, select).toEqual([]);
        // The search box keeps a usable width; on a phone it gives way to Leave select mode, the longest label.
        expect((await box(parts[1]!)).width).toBeGreaterThanOrEqual(isPhone(viewport) ? 100 : 144);
      }
      await expectNoSidewaysScroll(page, viewport);
    });

    test(`the Filters panel opens as ${isPhone(viewport) ? "a bottom sheet" : "a popover below its button"} inside the viewport, and the chips it adds stay in view`, async ({ page }) => {
      const panel = await openFilters(page, viewport);
      await expectInsideViewport(panel, viewport);
      if (isPhone(viewport)) {
        const sheet = await box(panel);
        expect(Math.abs(sheet.y + sheet.height - viewport.height)).toBeLessThanOrEqual(1);
        expect(Math.abs(sheet.width - viewport.width)).toBeLessThanOrEqual(1);
        // As tall as its fields: the sheet does not fill the screen and its body does not scroll.
        expect(sheet.height).toBeLessThanOrEqual(viewport.height * 0.9 + 1);
        const body = panel.locator(".mantine-Drawer-body");
        expect(await body.evaluate((element: HTMLElement) => element.scrollHeight - element.clientHeight)).toBeLessThanOrEqual(1);
        await expectInsideViewport(panel.getByRole("button", { name: "Clear all" }), viewport);
      } else {
        const button = await box(filtersButton(page));
        expect((await box(panel)).y).toBeGreaterThanOrEqual(button.y + button.height);
      }
      const { scrollWidth, clientWidth } = await panel.evaluate((element: HTMLElement) => ({ scrollWidth: element.scrollWidth, clientWidth: element.clientWidth }));
      expect(scrollWidth).toBeLessThanOrEqual(clientWidth);
      for (const name of ["Prompt", "Negative prompt", "Preset", "From", "To", "Content level"]) {
        const control = panel.getByLabel(name, { exact: true });
        await control.scrollIntoViewIfNeeded();
        await expectInsideViewport(control, viewport);
      }
      await expect(panel.getByText("Extend", { exact: true })).toBeVisible();
      await panel.getByLabel("Prompt", { exact: true }).fill(longPrompt);
      await panel.getByLabel("Prompt", { exact: true }).press("Enter");
      await panel.getByLabel("From", { exact: true }).fill("2026-02-30");
      await panel.getByLabel("From", { exact: true }).press("Enter");
      await expect(panel.getByRole("alert")).toHaveText("Enter a date as YYYY-MM-DD, from 1970 on.");
      await expectInsideViewport(panel.getByRole("alert"), viewport);
      await panel.getByLabel("From", { exact: true }).fill("2026-01-01");
      await panel.getByLabel("From", { exact: true }).press("Enter");
      await panel.getByText("Retouch", { exact: true }).click();
      await panel.getByLabel("Content level", { exact: true }).selectOption("unrestricted");
      await expect(filtersButton(page)).toHaveAttribute("aria-label", "Filters (4 active)");
      // The badge draws the count from its data attribute, so its pseudo-element must show it.
      expect(await filtersButton(page).locator(".gallery-filters-count").evaluate((badge) => getComputedStyle(badge, "::before").content)).toBe('"4"');
      await page.keyboard.press("Escape");
      await expect(panel).toBeHidden();

      const chips = gallery(page).getByRole("group", { name: "Active filters" });
      await expect(chips.locator(".gallery-filter-chip")).toHaveCount(4);
      for (const chip of await chips.locator(".gallery-filter-chip").all()) await expectInsideViewport(chip, viewport);
      await expectInsideViewport(chips.getByRole("button", { name: "Clear all" }), viewport);
      await expectNoSidewaysScroll(page, viewport);
      await chips.getByRole("button", { name: "Clear all" }).click();
      await expect(chips).toHaveCount(0);
    });

    test("the Unfiled tab sits in the row of views after Albums and lists its images without overflow, and a search with no match says so", async ({ page }) => {
      const unfiled = viewTab(page, "Unfiled");
      // On a phone the row of tabs scrolls inside itself, so Unfiled may start cut off; the tap brings it whole into view.
      if (!isPhone(viewport)) await expectInsideViewport(unfiled, viewport);
      const albumsTab = await box(viewTab(page, "Albums"));
      const entry = await box(unfiled);
      // After Albums, in the same row.
      expect(entry.x).toBeGreaterThanOrEqual(albumsTab.x + albumsTab.width - 0.5);
      expect(Math.abs(entry.y - albumsTab.y)).toBeLessThanOrEqual(1);
      await unfiled.click();
      await expect(unfiled).toHaveAttribute("aria-current", "true");
      const grid = gallery(page).getByRole("region", { name: "Unfiled images" });
      await expect(grid.locator(".gallery-tile")).toHaveCount(24);
      await expectNoSidewaysScroll(page, viewport);
      const gridBox = await box(grid);
      for (const tile of (await grid.locator(".gallery-tile").all()).slice(0, 4)) {
        const tileBox = await box(tile);
        expect(tileBox.x).toBeGreaterThanOrEqual(gridBox.x - 0.5);
        expect(tileBox.x + tileBox.width).toBeLessThanOrEqual(gridBox.x + gridBox.width + 0.5);
      }

      const search = toolbar(page).getByRole("searchbox", { name: "Search prompts and tags" });
      await search.fill(NO_MATCH);
      await search.press("Enter");
      // The no-match state shows the words, and the gallery's status says them once for a screen reader.
      await expect(gallery(page).locator("p", { hasText: "No images match these filters." })).toBeVisible();
      await expect(gallery(page).getByRole("status").filter({ hasText: "No images match these filters." })).toHaveCount(1);
      const clear = gallery(page).getByRole("button", { name: "Clear filters" });
      await expectInsideViewport(clear, viewport);
      await expectNoSidewaysScroll(page, viewport);
      await clear.click();
      await expect(grid.locator(".gallery-tile")).toHaveCount(24);
    });
  });
}

for (const viewport of viewports.filter((value) => !isPhone(value))) {
  test.describe(`the Filters popover's focus at ${viewport.width}x${viewport.height}`, () => {
    test.use({ viewport });

    test("opening takes focus to the panel's title, Escape or a click outside gives it back to Filters, and a preset typed before a click outside applies", async ({ page }) => {
      await filtersButton(page).click();
      const panel = page.locator(".gallery-filters-panel");
      await expect(panel).toBeVisible();
      const title = panel.getByText("Filters", { exact: true });
      await expect(title).toBeFocused();
      await expect(panel).toHaveAttribute("aria-labelledby", (await title.getAttribute("id"))!);
      // Tab moves into the fields and stays inside the panel.
      await page.keyboard.press("Tab");
      await expect(panel.getByLabel("Prompt", { exact: true })).toBeFocused();
      await page.keyboard.press("Escape");
      await expect(panel).toBeHidden();
      await expect(filtersButton(page)).toBeFocused();
      // Closed by a click outside on text that takes no focus, the panel also hands focus back to Filters
      // instead of leaving it on the page.
      await filtersButton(page).click();
      await expect(title).toBeFocused();
      await page.keyboard.press("Tab");
      await gallery(page).getByRole("heading", { name: "Gallery" }).click();
      await expect(panel).toBeHidden();
      await expect(filtersButton(page)).toBeFocused();
      // A preset typed and left by a click outside still applies, though the field is gone before its blur.
      await filtersButton(page).click();
      await panel.getByLabel("Preset", { exact: true }).fill("retired-preset");
      const searched = page.waitForRequest((request) => new URL(request.url()).pathname === "/jobs"
        && new URL(request.url()).searchParams.get("preset") === "retired-preset");
      await gallery(page).getByRole("heading", { name: "Gallery" }).click();
      await expect(panel).toBeHidden();
      await searched;
      await expect(gallery(page).getByRole("group", { name: "Active filters" }).locator(".gallery-filter-chip")).toHaveText(["Preset: retired-preset"]);
    });
  });
}
