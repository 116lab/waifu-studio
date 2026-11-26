import { expect, test, type Locator, type Page } from "@playwright/test";
import { albumWith, finishedJobs, mockApi, networkSettled, NO_MATCH, openAlbum, openAlbums, openAllJobs, openTrash, trashedJobs, viewTabs } from "./fixtures";

interface Viewport {
  width: number;
  height: number;
}

// The desktop layout, where the gallery column scrolls beside the form, and the gallery-first
// layout, where the window scrolls, on a landscape and a portrait tablet (1023 px is the widest, 1024 px has the panel).
const viewports: Viewport[] = [
  { width: 1440, height: 900 },
  { width: 1023, height: 768 },
  { width: 768, height: 1024 },
];

// The gallery-first layout on a landscape tablet, a portrait tablet and a phone.
const compactViewports: Viewport[] = [
  { width: 1023, height: 768 },
  { width: 768, height: 1024 },
  { width: 390, height: 844 },
];

const phone: Viewport = { width: 390, height: 844 };

// Below 64em the gallery comes first and the fixed Create button sits at the bottom right.
function isCompact({ width }: Viewport): boolean {
  return width < 1024;
}

// The bar's bottom edge sits 16 px above the viewport's, and in the gallery-first layout also above
// the 42 px Create button and a 10 px gap. Chromium reports no safe-area inset, so env() adds 0.
function barBottomOffset(viewport: Viewport): number {
  return isCompact(viewport) ? 16 + 42 + 10 : 16;
}

// Desktop viewports, where the form sits beside the gallery.
const desktopViewports: Viewport[] = [
  { width: 1440, height: 900 },
  { width: 1920, height: 1080 },
];

// A long album name makes the album view's “Remove from …” action, and so its bar, wide.
const longAlbumName = "Portraits from the summer evening festival by the river, with paper lanterns";
const finished = finishedJobs(24);
// Nineteen more albums make the album list and the Add to album picker taller than the window.
const shortAlbums = Array.from({ length: 19 }, (_, index) => {
  const number = String(index + 1).padStart(2, "0");
  return albumWith(`album-${number}`, `Album ${number}`, []);
});

let unmocked: string[] = [];

test.beforeEach(async ({ page, baseURL }) => {
  if (baseURL === undefined) throw new Error("The Playwright config must set baseURL");
  // A full page of 24 jobs, so the grid overflows and Load more shows. The fixtures never answer a
  // later page, so where the end of the grid is near the bottom without scrolling (1920x1080) Load more
  // already shows its loading state, and scrolled to the end it shows it everywhere.
  unmocked = await mockApi(page, new URL(baseURL).origin, {
    finished,
    trashed: trashedJobs(3),
    // The long-name album holds all 24 images, so its grid also runs past the window.
    albums: [albumWith("album-long", longAlbumName, finished), ...shortAlbums],
  });
  await page.goto("/");
  await openAllJobs(page);
  await expect(page.getByRole("heading", { name: "Waifu Studio" })).toBeVisible();
  await expect(page.getByRole("button", { name: /^(Load more|Loading more…)$/ })).toBeVisible();
  await networkSettled(page);
});

test.afterEach(() => {
  expect(unmocked, "every request is a dev server asset or has a fixture").toEqual([]);
});

function gallery(page: Page): Locator {
  return page.locator(".gallery-area");
}

function selectionBar(page: Page): Locator {
  return page.getByRole("group", { name: "Selection actions" });
}

async function box(locator: Locator): Promise<{ x: number; y: number; width: number; height: number }> {
  const value = await locator.boundingBox();
  if (value === null) throw new Error("not rendered");
  return value;
}

interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

async function expectInsideViewport(locator: Locator, viewport: Viewport): Promise<void> {
  const { x, y, width, height } = await box(locator);
  expect(x).toBeGreaterThanOrEqual(0);
  expect(y).toBeGreaterThanOrEqual(0);
  expect(x + width).toBeLessThanOrEqual(viewport.width + 0.5);
  expect(y + height).toBeLessThanOrEqual(viewport.height + 0.5);
}

/** The Albums page: the cards of the albums, once its tab has opened it. */
function albumList(page: Page): Locator {
  return page.locator(".gallery-album-page");
}

async function openLongAlbum(page: Page): Promise<void> {
  await openAlbum(page, longAlbumName);
}

// Asserts that the bar lies within the gallery's width and that their midpoints match.
function expectWithinAndCentred(bar: Box, galleryBox: Box): void {
  expect(bar.x).toBeGreaterThanOrEqual(galleryBox.x - 0.5);
  expect(bar.x + bar.width).toBeLessThanOrEqual(galleryBox.x + galleryBox.width + 0.5);
  expect(Math.abs(bar.x + bar.width / 2 - (galleryBox.x + galleryBox.width / 2))).toBeLessThanOrEqual(1);
}

// Hit-tests Generate as expectHittable does.
async function expectGenerateHittable(page: Page): Promise<void> {
  await expectHittable(page.getByRole("button", { name: "Generate", exact: true }));
}

// Hit-tests a button at its centre, near each edge and near two corners; every point must reach it.
async function expectHittable(target: Locator): Promise<void> {
  const { x, y, width, height } = await box(target);
  const points = [
    [x + width / 2, y + height / 2],
    [x + 4, y + height / 2],
    [x + width - 4, y + height / 2],
    [x + width / 2, y + 4],
    [x + width / 2, y + height - 4],
    [x + 4, y + 4],
    [x + width - 4, y + height - 4],
  ];
  const misses = await target.evaluate((button, targets) => targets
    .filter(([px, py]) => document.elementFromPoint(px, py)?.closest("button") !== button)
    .map(([px, py]) => {
      const hit = document.elementFromPoint(px, py);
      return `(${Math.round(px)}, ${Math.round(py)}) hits ${hit?.closest("[class]")?.className ?? "nothing"}`;
    }), points);
  expect(misses).toEqual([]);
}

// Scrolls whichever box scrolls the gallery, the desktop gallery column or the window, to its end.
async function scrollGalleryToEnd(page: Page): Promise<void> {
  await page.evaluate(() => {
    const column = document.querySelector<HTMLElement>('[data-layout-column="gallery"]');
    if (column !== null) column.scrollTop = column.scrollHeight;
    window.scrollTo(0, document.documentElement.scrollHeight);
  });
}

for (const viewport of viewports) {
  test.describe(`gallery at ${viewport.width}x${viewport.height}`, () => {
    test.use({ viewport });

    test("the gallery has no frame: no border or shadow up to the layout column and no padding inside it", async ({ page }) => {
      const frames = await gallery(page).evaluate((element: HTMLElement) => {
        const found: string[] = [];
        for (let node: HTMLElement | null = element; node !== null; node = node.parentElement) {
          const style = getComputedStyle(node);
          const sides = ["top", "right", "bottom", "left"];
          const name = node.className || node.tagName;
          if (sides.some((side) => parseFloat(style.getPropertyValue(`border-${side}-width`)) > 0)) found.push(`border on ${name}`);
          if (style.boxShadow !== "none") found.push(`shadow on ${name}`);
          // The layout column keeps its own scrollbar gutter; inside it nothing pads the gallery.
          if (node.dataset.layoutColumn === "gallery") break;
          if (sides.some((side) => parseFloat(style.getPropertyValue(`padding-${side}`)) > 0)) found.push(`padding on ${name}`);
        }
        return found;
      });
      expect(frames).toEqual([]);
    });

    test("the toolbar holds only its controls, on one line where they fit", async ({ page }) => {
      const toolbar = gallery(page).locator(".gallery-toolbar");
      await expect(toolbar.getByRole("heading", { name: "Gallery" })).toBeVisible();
      const controls = await toolbar.locator("button, [role='slider'], input:not([type='hidden'])").evaluateAll((elements) =>
        elements.map((element) => element.getAttribute("aria-label") ?? element.textContent?.trim() ?? ""),
      );
      expect(controls).toEqual(["Search prompts and tags", "Filters", "Thumbnail size", "Refresh", "Select"]);
      // At 768 px the controls do not fit beside the heading at their smallest widths, so Select takes a
      // second row; gallery-search.spec.ts measures the rows there.
      if (viewport.width < 1023) return;
      const toolbarBox = await box(toolbar);
      const refreshBox = await box(toolbar.getByRole("button", { name: "Refresh" }));
      // One line: the toolbar is no taller than its tallest control.
      expect(toolbarBox.height).toBeLessThanOrEqual(refreshBox.height + 1);
      for (const part of [
        toolbar.getByRole("heading", { name: "Gallery" }),
        toolbar.getByRole("slider", { name: "Thumbnail size" }),
        toolbar.getByRole("button", { name: "Select" }),
      ]) {
        const partBox = await box(part);
        expect(partBox.y).toBeGreaterThanOrEqual(toolbarBox.y - 0.5);
        expect(partBox.y + partBox.height).toBeLessThanOrEqual(toolbarBox.y + toolbarBox.height + 0.5);
      }
    });

    test("the selection bar is fixed to the bottom while jobs are selected and covers neither the last row nor Load more", async ({
      page,
    }) => {
      await expect(selectionBar(page)).toHaveCount(0);
      await page.getByRole("button", { name: "Select", exact: true }).click();
      // In Select mode a click on a tile selects it; the last tile is in the last row.
      await page.getByRole("button", { name: "done-1 succeeded, anime · 1girl, smile, view details", exact: true }).click();
      await expect(page.getByRole("checkbox", { name: "Select job done-1", exact: true })).toHaveAttribute("aria-checked", "true");
      const bar = selectionBar(page);
      await expect(bar).toBeVisible();
      await expect(bar).toHaveCSS("position", "fixed");
      await expect(bar).toContainText("1 selected");
      for (const name of ["Add to album ▾", "Move to trash", "Clear"]) {
        await expect(bar.getByRole("button", { name, exact: true })).toBeVisible();
      }

      const barBox = await box(bar);
      expect(barBox.y + barBox.height).toBeCloseTo(viewport.height - barBottomOffset(viewport), 0);
      // The bar sits over the gallery, not over the form beside it.
      expectWithinAndCentred(barBox, await box(gallery(page)));
      // The bottom reserve, the bar's height plus its offset and a 16 px gap, is the gallery's only
      // padding, and only while the bar shows.
      await expect(gallery(page)).toHaveCSS("padding-bottom", `${barBox.height + barBottomOffset(viewport) + 16}px`);

      await scrollGalleryToEnd(page);
      const lastTile = gallery(page).locator(".gallery-tile").last();
      const loadMore = page.getByRole("button", { name: "Loading more…" });
      await expect(loadMore).toBeVisible();
      // Trash sits with the views at the top of the album column, which ends far above the end of
      // the gallery, so the bar has no album list entry to cover there.
      for (const target of [lastTile, loadMore]) {
        const targetBox = await box(target);
        expect(targetBox.y).toBeGreaterThanOrEqual(0);
        expect(targetBox.y + targetBox.height).toBeLessThanOrEqual(barBox.y);
      }
      // The bar stays put after scrolling.
      expect((await box(bar)).y).toBeCloseTo(barBox.y, 0);
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(viewport.width);

      await bar.getByRole("button", { name: "Clear", exact: true }).click();
      await expect(selectionBar(page)).toHaveCount(0);
      await expect(gallery(page)).toHaveCSS("padding-bottom", "0px");
    });
  });
}

const views = [
  {
    name: "All jobs",
    open: async (_page: Page) => {},
    tile: "done-24 succeeded, anime · 1girl, smile, view details",
    actions: ["Add to album ▾", "Move to trash", "Clear"],
  },
  {
    name: "an album with a long name",
    open: async (page: Page) => {
      await openLongAlbum(page);
    },
    tile: "View image 1 for job done-24",
    actions: [`Remove from ${longAlbumName}`, "Move 1 job to trash", "Clear"],
  },
  {
    name: "Trash",
    open: async (page: Page) => {
      await openTrash(page);
    },
    // The days left until the purge date depend on today.
    tile: /^trashed-3 succeeded, anime · 1girl, smile, deleted in \d+ days?, view details$/,
    actions: ["Restore", "Delete permanently…", "Clear"],
  },
];

for (const viewport of desktopViewports) {
  test.describe(`gallery beside the form at ${viewport.width}x${viewport.height}`, () => {
    test.use({ viewport });

    test("the gallery fills its layout column, keeps its width in Select mode, and the row of views stands above the grid at its left edge", async ({
      page,
    }) => {
      const columnWidth = await page.locator('[data-layout-column="gallery"]').evaluate((column: HTMLElement) => {
        const style = getComputedStyle(column);
        return column.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
      });
      const before = await box(gallery(page));
      expect(before.width).toBeCloseTo(columnWidth, 0);
      const tabsBox = await box(viewTabs(page));
      const gridBox = await box(page.getByRole("region", { name: "All jobs grid" }));
      expect(tabsBox.x).toBeCloseTo(before.x, 0);
      expect(tabsBox.y + tabsBox.height).toBeLessThanOrEqual(gridBox.y);
      expect(gridBox.x).toBeCloseTo(before.x, 0);
      await page.getByRole("button", { name: "Select", exact: true }).click();
      await expect(page.getByRole("button", { name: "Leave select mode" })).toBeVisible();
      const after = await box(gallery(page));
      expect(after.x).toBeCloseTo(before.x, 0);
      expect(after.width).toBeCloseTo(before.width, 0);
    });

    for (const view of views) {
      test(`in ${view.name} the selection bar lies within the gallery, centred over it, and Generate stays clickable`, async ({
        page,
      }) => {
        await view.open(page);
        await page.getByRole("button", { name: "Select", exact: true }).click();
        await page.getByRole("button", { name: view.tile, exact: true }).click();
        const bar = selectionBar(page);
        await expect(bar).toBeVisible();
        await expect(bar).toContainText("1 selected");
        for (const name of view.actions) {
          await expect(bar.getByRole("button", { name, exact: true })).toBeVisible();
        }
        const barBox = await box(bar);
        expect(barBox.y + barBox.height).toBeCloseTo(viewport.height - 16, 0);
        await expectGenerateHittable(page);
        expectWithinAndCentred(barBox, await box(gallery(page)));
      });
    }
  });
}

test.describe("a wrapped selection bar at 1440x900", () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  test("at the end of a long album the reserve follows the bar's height, so it does not cover the last row", async ({
    page,
  }) => {
    await openLongAlbum(page);
    await page.getByRole("button", { name: "Select", exact: true }).click();
    await page.getByRole("button", { name: "View image 1 for job done-24", exact: true }).click();
    const bar = selectionBar(page);
    await expect(bar).toBeVisible();
    const barBox = await box(bar);
    // The long album name wraps the bar onto a second line, taller than the 6rem fallback allows for.
    expect(barBox.height).toBeGreaterThan(96 - 32);
    await scrollGalleryToEnd(page);
    const lastTile = gallery(page).locator(".gallery-tile").last();
    const lastTileBox = await box(lastTile);
    expect(lastTileBox.y).toBeGreaterThanOrEqual(0);
    expect(lastTileBox.y + lastTileBox.height).toBeLessThanOrEqual(barBox.y);
    await expect(gallery(page)).toHaveCSS("padding-bottom", `${barBox.height + 32}px`);
  });
});

for (const viewport of [
  { width: 1440, height: 900 },
  { width: 390, height: 844 },
]) {
  test.describe(`the Add to album picker at ${viewport.width}x${viewport.height}`, () => {
    test.use({ viewport });

    test("stays inside the viewport and ends a long album name in an ellipsis with the full name as its title", async ({ page }) => {
      await page.getByRole("button", { name: "Select", exact: true }).click();
      await page.getByRole("button", { name: "done-24 succeeded, anime · 1girl, smile, view details", exact: true }).click();
      await selectionBar(page).getByRole("button", { name: "Add to album ▾" }).click();
      const menu = page.getByRole("menu", { name: "Add to album" });
      await expect(menu).toBeVisible();
      await expectInsideViewport(menu, viewport);
      const longItem = menu.getByRole("menuitem", { name: longAlbumName });
      await expect(longItem).toHaveAttribute("title", longAlbumName);
      const clipped = await longItem.locator(".gallery-picker-name").evaluate((name: HTMLElement) => ({
        overflow: getComputedStyle(name).textOverflow,
        cut: name.scrollWidth > name.clientWidth,
      }));
      expect(clipped).toEqual({ overflow: "ellipsis", cut: true });
      // Every item, including the last, can be scrolled into view inside the menu and clicked.
      const last = menu.getByRole("menuitem", { name: "New album…" });
      await last.scrollIntoViewIfNeeded();
      await expectInsideViewport(last, viewport);
    });
  });
}

function createButton(page: Page): Locator {
  return page.getByTestId("open-create-drawer");
}

// The phone bar's wrapped height is fractional, which the computed padding rounds to three places.
async function paddingBottom(target: Locator): Promise<number> {
  return target.evaluate((element) => parseFloat(getComputedStyle(element).paddingBottom));
}

function overlaps(a: Box, b: Box): boolean {
  return a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;
}

async function scrollWidth(page: Page): Promise<number> {
  return page.evaluate(() => document.documentElement.scrollWidth);
}

for (const viewport of compactViewports) {
  test.describe(`the selection bar beside the Create button at ${viewport.width}x${viewport.height}`, () => {
    test.use({ viewport });

    for (const view of views) {
      test(`in ${view.name} the bar sits above the Create button, apart from it, and both stay clickable`, async ({ page }) => {
        await view.open(page);
        await page.getByRole("button", { name: "Select", exact: true }).click();
        await page.getByRole("button", { name: view.tile, exact: true }).click();
        const bar = selectionBar(page);
        await expect(bar).toBeVisible();
        const barBox = await box(bar);
        const createBox = await box(createButton(page));
        expect(overlaps(barBox, createBox)).toBe(false);
        expect(barBox.y + barBox.height).toBeLessThanOrEqual(createBox.y);
        expect(barBox.y + barBox.height).toBeCloseTo(viewport.height - barBottomOffset(viewport), 0);
        expect(createBox.y + createBox.height).toBeCloseTo(viewport.height - 16, 0);
        await expectInsideViewport(bar, viewport);
        for (const name of view.actions) {
          const action = bar.getByRole("button", { name, exact: true });
          expect(overlaps(await box(action), createBox)).toBe(false);
          await expectHittable(action);
        }
        await expectHittable(createButton(page));
        expect(await scrollWidth(page)).toBeLessThanOrEqual(viewport.width);
        // Both are clickable: Create opens the drawer over the bar, and after it closes Clear ends the selection.
        await createButton(page).click();
        const drawer = page.getByRole("dialog", { name: "Create image" });
        await expect(drawer).toBeVisible();
        await drawer.getByRole("button", { name: "Close" }).click();
        await expect(drawer).toBeHidden();
        await bar.getByRole("button", { name: "Clear", exact: true }).click();
        await expect(selectionBar(page)).toHaveCount(0);
      });
    }
  });
}

test.describe("a selection bar wrapped onto several lines at 390x844", () => {
  test.use({ viewport: phone });

  test("at the end of All jobs and of a long album the bar covers neither the last row nor Load more", async ({ page }) => {
    await page.getByRole("button", { name: "Select", exact: true }).click();
    await page.getByRole("button", { name: "done-24 succeeded, anime · 1girl, smile, view details", exact: true }).click();
    let bar = selectionBar(page);
    let barBox = await box(bar);
    // At phone width the bar's three actions already take two lines.
    expect(barBox.height).toBeGreaterThan(64);
    await scrollGalleryToEnd(page);
    await expect(page.getByRole("button", { name: "Loading more…" })).toBeVisible();
    for (const target of [gallery(page).locator(".gallery-tile").last(), page.getByRole("button", { name: "Loading more…" })]) {
      const targetBox = await box(target);
      expect(targetBox.y).toBeGreaterThanOrEqual(0);
      expect(targetBox.y + targetBox.height).toBeLessThanOrEqual(barBox.y);
    }
    expect(await paddingBottom(gallery(page))).toBeCloseTo(barBox.height + barBottomOffset(phone) + 16, 1);
    await bar.getByRole("button", { name: "Clear", exact: true }).click();
    await page.getByRole("button", { name: "Leave select mode" }).click();

    await page.evaluate(() => window.scrollTo(0, 0));
    await openLongAlbum(page);
    await page.getByRole("button", { name: "Select", exact: true }).click();
    await page.getByRole("button", { name: "View image 1 for job done-24", exact: true }).click();
    bar = selectionBar(page);
    barBox = await box(bar);
    // The long album name wraps the bar onto three lines or more.
    expect(barBox.height).toBeGreaterThan(120);
    await scrollGalleryToEnd(page);
    const lastBox = await box(gallery(page).locator(".gallery-tile").last());
    expect(lastBox.y + lastBox.height).toBeLessThanOrEqual(barBox.y);
    expect(await paddingBottom(gallery(page))).toBeCloseTo(barBox.height + barBottomOffset(phone) + 16, 1);
    expect(await scrollWidth(page)).toBeLessThanOrEqual(phone.width);
  });
});

// Counts the columns of the All jobs grid from the distinct left edges of its tiles.
async function gridColumnCount(page: Page): Promise<number> {
  const lefts = await page.getByRole("region", { name: "All jobs grid" }).locator(".gallery-tile").evaluateAll((tiles) =>
    tiles.map((tile) => Math.round(tile.getBoundingClientRect().left)),
  );
  return new Set(lefts).size;
}

test.describe("thumbnail columns at 390x844", () => {
  test.use({ viewport: phone });

  test("a 2, 3 or 4 column control replaces the slider, the grid follows it, square tiles fill the width, and the choice is remembered", async ({
    page,
  }) => {
    const toolbar = gallery(page).locator(".gallery-toolbar");
    await expect(toolbar.getByRole("slider")).toHaveCount(0);
    const columns = toolbar.getByRole("radiogroup", { name: "Columns" });
    await expect(columns).toBeVisible();
    await expect(columns.getByRole("radio")).toHaveCount(3);
    await expect(columns.getByRole("radio", { name: "3" })).toBeChecked();
    expect(await gridColumnCount(page)).toBe(3);
    for (const count of [2, 4, 3, 4]) {
      await columns.getByText(String(count), { exact: true }).click();
      await expect(columns.getByRole("radio", { name: String(count) })).toBeChecked();
      expect(await gridColumnCount(page)).toBe(count);
      const gridBox = await box(page.getByRole("region", { name: "All jobs grid" }));
      const tiles = gallery(page).locator(".gallery-tile");
      const last = await box(tiles.nth(count - 1));
      // The row of tiles spans the grid's width.
      expect(last.x + last.width).toBeCloseTo(gridBox.x + gridBox.width, 0);
      const image = await box(tiles.first().getByRole("img"));
      expect(image.height).toBeCloseTo(image.width, 0);
      expect(await scrollWidth(page)).toBeLessThanOrEqual(phone.width);
    }
    await page.reload();
    // The page opens on Favorites again; the choice of columns is kept for every view.
    await openAllJobs(page);
    await expect(page.getByRole("button", { name: /^(Load more|Loading more…)$/ })).toBeVisible();
    await expect(gallery(page).getByRole("radiogroup", { name: "Columns" }).getByRole("radio", { name: "4" })).toBeChecked();
    expect(await gridColumnCount(page)).toBe(4);
  });
});

for (const viewport of [
  { width: 768, height: 1024 },
  { width: 1024, height: 768 },
]) {
  test.describe(`thumbnail size at ${viewport.width}x${viewport.height}`, () => {
    test.use({ viewport });

    test("tablets keep the thumbnail size slider and no column control", async ({ page }) => {
      const toolbar = gallery(page).locator(".gallery-toolbar");
      await expect(toolbar.getByRole("slider", { name: "Thumbnail size" })).toBeVisible();
      await expect(toolbar.getByRole("radiogroup")).toHaveCount(0);
    });
  });
}

async function openViewer(page: Page): Promise<Locator> {
  await page.getByRole("button", { name: "done-24 succeeded, anime · 1girl, smile, view details", exact: true }).click();
  const viewer = page.getByRole("dialog", { name: "Image viewer" });
  await expect(viewer).toBeVisible();
  await expect(viewer.getByRole("img", { name: "Generated image 1 for job done-24" })).toBeVisible();
  return viewer;
}

test.describe("the image viewer at 390x844", () => {
  test.use({ viewport: phone });

  test("the details are a bottom sheet, collapsed to a strip under the image, which a tap, the keyboard and a drag expand and collapse", async ({
    page,
  }) => {
    const viewer = await openViewer(page);
    const image = viewer.getByRole("img", { name: "Generated image 1 for job done-24" });
    const sheet = viewer.locator(".gallery-viewer__sheet");
    const handle = viewer.getByRole("button", { name: "Details", exact: true });
    const details = viewer.getByLabel("Details", { exact: true }).and(viewer.locator(".gallery-viewer__sheet-body"));

    // Collapsed by default: a strip at the bottom, with the large image above it.
    const expectCollapsed = async () => {
      await expect(handle).toHaveAttribute("aria-expanded", "false");
      await expect(details).toBeHidden();
      const sheetBox = await box(sheet);
      expect(sheetBox.height).toBeLessThan(80);
      expect(sheetBox.y + sheetBox.height).toBeLessThanOrEqual(phone.height);
      const imageBox = await box(image);
      expect(imageBox.y).toBeGreaterThanOrEqual(0);
      expect(imageBox.y + imageBox.height).toBeLessThanOrEqual(sheetBox.y);
      expect(imageBox.height).toBeGreaterThan(400);
    };
    // Expanded: the details show and the image, smaller, is still in view above the sheet.
    const expectExpanded = async () => {
      await expect(handle).toHaveAttribute("aria-expanded", "true");
      await expect(details).toBeVisible();
      await expect(details.getByRole("button", { name: "Reuse settings" })).toBeVisible();
      const sheetBox = await box(sheet);
      expect(sheetBox.height).toBeGreaterThan(300);
      expect(sheetBox.y + sheetBox.height).toBeLessThanOrEqual(phone.height);
      const imageBox = await box(image);
      expect(imageBox.y).toBeGreaterThanOrEqual(0);
      expect(imageBox.y + imageBox.height).toBeLessThanOrEqual(sheetBox.y);
      expect(imageBox.height).toBeGreaterThan(100);
    };

    await expectCollapsed();
    expect(await scrollWidth(page)).toBeLessThanOrEqual(phone.width);
    await handle.click();
    await expectExpanded();
    expect(await scrollWidth(page)).toBeLessThanOrEqual(phone.width);
    await handle.click();
    await expectCollapsed();

    await handle.focus();
    await page.keyboard.press("Enter");
    await expectExpanded();
    await page.keyboard.press("Space");
    await expectCollapsed();

    const drag = async (rise: number) => {
      const { x, y, width, height } = await box(handle);
      await page.mouse.move(x + width / 2, y + height / 2);
      await page.mouse.down();
      await page.mouse.move(x + width / 2, y + height / 2 - rise, { steps: 8 });
      await page.mouse.up();
    };
    await drag(250);
    await expectExpanded();
    // Expanded, the sheet takes 60% of the stage below the viewer's top row.
    const stageHeight = (await box(viewer.locator(".gallery-viewer__stage"))).height;
    expect((await box(sheet)).height).toBeCloseTo(stageHeight * 0.6, 0);
    // A drag past the top stops at 85% of the stage until it is released.
    {
      const { x, y, width, height } = await box(handle);
      await page.mouse.move(x + width / 2, y + height / 2);
      await page.mouse.down();
      await page.mouse.move(x + width / 2, 0, { steps: 8 });
      expect((await box(sheet)).height).toBeCloseTo(stageHeight * 0.85, 0);
      await page.mouse.up();
      await expectExpanded();
    }
    await drag(-250);
    await expectCollapsed();
    // A short drag springs back.
    await drag(30);
    await expectCollapsed();
  });
});

// The details take 5 of 12 columns below 75em and 4 of 12 from there.
for (const { viewport, detailColumns } of [
  { viewport: { width: 768, height: 1024 }, detailColumns: 5 },
  { viewport: { width: 1024, height: 768 }, detailColumns: 5 },
  { viewport: { width: 1440, height: 900 }, detailColumns: 4 },
]) {
  test.describe(`the image viewer at ${viewport.width}x${viewport.height}`, () => {
    test.use({ viewport });

    test(`the details sit beside the image in ${detailColumns} of 12 columns, and the fitted image and the details stay inside the viewport`, async ({ page }) => {
      const viewer = await openViewer(page);
      await expect(viewer.locator(".gallery-viewer__sheet")).toHaveCount(0);
      const imageBox = await box(viewer.getByRole("img", { name: "Generated image 1 for job done-24" }));
      const columns = viewer.locator(".gallery-viewer__grid .mantine-Grid-col");
      await expect(columns).toHaveCount(2);
      const [imageColumn, detailsColumn] = [await box(columns.nth(0)), await box(columns.nth(1))];
      expect(detailsColumn.width / (imageColumn.width + detailsColumn.width)).toBeCloseTo(detailColumns / 12, 1);
      // At Fit the 832 × 1216 image is scaled to its column's height as well as its width.
      expect(imageBox.height).toBeLessThanOrEqual(imageColumn.height);
      expect(imageBox.width).toBeLessThanOrEqual(imageColumn.width + 0.5);
      const details = viewer.getByLabel("Details", { exact: true });
      await expect(details.getByRole("button", { name: "Reuse settings" })).toBeVisible();
      const detailsBox = await box(details);
      expect(imageBox.x + imageBox.width).toBeLessThanOrEqual(detailsBox.x);
      for (const part of [imageBox, detailsBox]) {
        expect(part.y).toBeGreaterThanOrEqual(0);
        expect(part.y + part.height).toBeLessThanOrEqual(viewport.height + 0.5);
      }
      expect(await scrollWidth(page)).toBeLessThanOrEqual(viewport.width);
    });
  });
}

// Drives a finger with raw CDP touch events: a touch start, `steps` moves up by `rise` and a touch end.
async function touchDrag(page: Page, x: number, y: number, rise: number, steps: number): Promise<void> {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y }] });
  for (let step = 1; step <= steps; step += 1) {
    await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x, y: y - (rise * step) / steps }] });
  }
  await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  await cdp.detach();
}

test.describe("the image viewer by touch at 390x844", () => {
  test.use({ viewport: phone, hasTouch: true });

  test("a fast finger drag on the sheet's handle expands it, and the very next tap works", async ({ page }) => {
    // Opened by a tap, so the page has seen touch input before the drag, as on a phone.
    await page.getByRole("button", { name: "done-24 succeeded, anime · 1girl, smile, view details", exact: true }).tap();
    const viewer = page.getByRole("dialog", { name: "Image viewer" });
    const handle = viewer.getByRole("button", { name: "Details", exact: true });
    const next = viewer.getByRole("button", { name: "Next image" });
    for (const [rise, counter] of [[250, "2 / 24"], [-250, "3 / 24"]] as const) {
      const { x, y, width, height } = await box(handle);
      await touchDrag(page, x + width / 2, y + height / 2, rise, 10);
      await expect(handle).toHaveAttribute("aria-expanded", rise > 0 ? "true" : "false");
      const nextBox = await box(next);
      await page.touchscreen.tap(nextBox.x + nextBox.width / 2, nextBox.y + nextBox.height / 2);
      await expect(viewer.getByText(counter, { exact: true })).toBeVisible();
    }
    // A tap on the handle still toggles it.
    const { x, y, width, height } = await box(handle);
    await page.touchscreen.tap(x + width / 2, y + height / 2);
    await expect(handle).toHaveAttribute("aria-expanded", "true");
  });
});

test.describe("the gallery toolbar at 390x844", () => {
  test.use({ viewport: phone });

  test("takes at most two rows, in and out of Select mode, with every control in view", async ({ page }) => {
    const toolbar = gallery(page).locator(".gallery-toolbar");
    for (const select of ["Select", "Leave select mode"]) {
      if (select === "Leave select mode") await toolbar.getByRole("button", { name: "Select", exact: true }).click();
      const parts = [
        toolbar.getByRole("heading", { name: "Gallery" }),
        toolbar.getByRole("radiogroup", { name: "Columns" }),
        toolbar.getByRole("button", { name: "Refresh" }),
        toolbar.getByRole("searchbox", { name: "Search prompts and tags" }),
        toolbar.getByRole("button", { name: "Filters" }),
        toolbar.getByRole("button", { name: select, exact: true }),
      ];
      const centres: number[] = [];
      for (const part of parts) {
        await expect(part).toBeVisible();
        await expectInsideViewport(part, phone);
        const { y, height } = await box(part);
        centres.push(y + height / 2);
      }
      // Parts whose centres lie within 12 px of each other share a row.
      const rows = centres.sort((a, b) => a - b).filter((centre, index, sorted) => index === 0 || centre - sorted[index - 1]! > 12);
      expect(rows.length, `${select}: ${JSON.stringify(centres)}`).toBeLessThanOrEqual(2);
      // Two rows of 36 px controls and the gap between them.
      expect((await box(toolbar)).height, select).toBeLessThanOrEqual(2 * 36 + 10 + 1);
    }
  });
});

for (const viewport of [phone, { width: 1440, height: 900 }]) {
  test.describe(`the album options menu at ${viewport.width}x${viewport.height}`, () => {
    test.use({ viewport });

    test("opens outside the album cards for the first and the last album, inside the viewport, and Rename and Delete album work", async ({ page }) => {
      await openAlbums(page);
      const renamed: string[] = [];
      const deleted: string[] = [];
      await page.route("**/albums/*", async (route) => {
        const request = route.request();
        const id = new URL(request.url()).pathname.split("/").pop() ?? "";
        if (request.method() === "PATCH") {
          renamed.push(`${id}: ${(request.postDataJSON() as { name: string }).name}`);
          await route.fulfill({ status: 200, json: { id, name: "Renamed", created_at: "2026-10-01T00:00:00Z", item_count: 0, cover: null, updated_at: "2026-10-01T00:00:00Z" } });
        } else if (request.method() === "DELETE") {
          deleted.push(id);
          await route.fulfill({ status: 204 });
        } else await route.fallback();
      });
      for (const [name, id] of [[longAlbumName, "album-long"], ["Album 19", "album-19"]]) {
        const options = albumList(page).getByRole("button", { name: `Album options for ${name}` });
        // The last album is far down the page, scrolled into view to be pressed.
        await options.click();
        const menu = page.getByRole("menu", { name: `Album options for ${name}` });
        await expect(menu).toBeVisible();
        await expectInsideViewport(menu, viewport);
        // The menu is not inside the album cards, whose box could clip it.
        expect(await menu.evaluate((element) => element.closest(".gallery-album-page") === null)).toBe(true);
        for (const item of ["Rename", "Delete album"]) await expectHittable(menu.getByRole("menuitem", { name: item }));

        await menu.getByRole("menuitem", { name: "Rename" }).click();
        const rename = page.getByRole("dialog", { name: "Rename album" });
        await expect(rename.getByLabel("Album name")).toHaveValue(name);
        await rename.getByLabel("Album name").fill("Renamed");
        await rename.getByRole("button", { name: "Save album" }).click();
        await expect(rename).toBeHidden();
        expect(renamed.at(-1)).toBe(`${id}: Renamed`);
        await expect(options).toBeFocused();

        // The keyboard opens it too, and Escape closes it and gives focus back to its button.
        await options.focus();
        await page.keyboard.press("Enter");
        await expect(menu).toBeVisible();
        // The menu takes focus as it opens, and handles Escape from there.
        await expect.poll(() => menu.evaluate((element) => element.contains(document.activeElement))).toBe(true);
        await page.keyboard.press("Escape");
        await expect(menu).toBeHidden();
        await expect(options).toBeFocused();

        await options.click();
        await menu.getByRole("menuitem", { name: "Delete album" }).click();
        const confirm = page.getByRole("dialog", { name: "Delete album?" });
        await confirm.getByRole("button", { name: "Delete album" }).click();
        await expect(confirm).toBeHidden();
        expect(deleted.at(-1)).toBe(id);
      }
    });
  });
}

test.describe("the album options menu while the page moves at 390x844", () => {
  test.use({ viewport: phone });

  test("a page scroll, a scroll of the album cards and a resize each close the menu without moving focus or the page", async ({ page }) => {
    await openAlbums(page);
    const options = albumList(page).getByRole("button", { name: `Album options for ${longAlbumName}` });
    const menu = page.getByRole("menu", { name: `Album options for ${longAlbumName}` });
    const open = async () => {
      await page.evaluate(() => window.scrollTo(0, 0));
      await options.click();
      await expect(menu).toBeVisible();
      await expect(options).toHaveAttribute("aria-expanded", "true");
    };
    const expectClosedInPlace = async (scrollY: number) => {
      await expect(menu).toBeHidden();
      await expect(options).toHaveAttribute("aria-expanded", "false");
      // Mantine returns focus after a short delay; give it the chance to, then check it did not.
      await page.waitForTimeout(100);
      await expect(options).not.toBeFocused();
      expect(await page.evaluate(() => window.scrollY)).toBe(scrollY);
    };

    await open();
    await page.mouse.move(195, 600);
    await page.mouse.wheel(0, 400);
    await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(0);
    await expectClosedInPlace(await page.evaluate(() => window.scrollY));

    await open();
    // The page itself scrolls; a scroll event of the cards' own box that moves nothing does not close it (below), and one that moves the button does.
    await page.evaluate(() => window.scrollBy(0, 150));
    await expectClosedInPlace(await page.evaluate(() => window.scrollY));

    await open();
    await page.setViewportSize({ width: 430, height: 844 });
    await expectClosedInPlace(0);
  });
});

test.describe("the album options menu opened by touch at 390x844", () => {
  test.use({ viewport: phone, hasTouch: true });

  test("a scroll that does not move the button leaves the menu open, and one that moves it closes the menu", async ({ page }) => {
    await openAlbums(page);
    const settle = () => page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    // First the long-named album's button, brought into view and settled before the tap, so only the
    // press, which shifts the button while it lasts, is at work; then the last album, far down the
    // page, which the tap itself scrolls into view, so that scroll's event reaches the page after
    // the menu has opened.
    for (const [name, settleFirst] of [[longAlbumName, true], ["Album 19", false]] as const) {
      await page.evaluate(() => window.scrollTo(0, 0));
      const options = albumList(page).getByRole("button", { name: `Album options for ${name}` });
      const menu = page.getByRole("menu", { name: `Album options for ${name}` });
      if (settleFirst) {
        await options.scrollIntoViewIfNeeded();
        await settle();
        await page.waitForTimeout(100);
      }
      await options.tap();
      await expect(menu).toBeVisible();
      await settle();
      await page.evaluate(() => document.dispatchEvent(new Event("scroll")));
      await page.locator(".gallery-album-cards").evaluate((cards) => cards.dispatchEvent(new Event("scroll")));
      await settle();
      await page.waitForTimeout(100);
      await expect(menu).toBeVisible();
      await expect(options).toHaveAttribute("aria-expanded", "true");
      // A real scroll of the page moves the button and closes the menu; up where the page cannot go further down.
      await page.evaluate(() => window.scrollBy(0, window.scrollY + window.innerHeight >= document.documentElement.scrollHeight - 250 ? -200 : 200));
      await expect(menu).toBeHidden();
      await expect(options).toHaveAttribute("aria-expanded", "false");
    }
  });
});

const tileViewports: Viewport[] = [{ width: 1920, height: 1080 }, ...viewports, phone];

// A tile control's box and how it is drawn.
async function controlLook(control: Locator) {
  return control.evaluate(async (element) => {
    // Measured once a fade in or out has ended.
    await Promise.all(element.getAnimations().map((animation) => animation.finished));
    const style = getComputedStyle(element);
    const rect = element.getBoundingClientRect();
    return {
      width: rect.width,
      height: rect.height,
      opacity: Number(style.opacity),
      border: parseFloat(style.borderTopWidth),
      borderColor: style.borderTopColor,
    };
  });
}

for (const viewport of tileViewports) {
  test.describe(`gallery tiles at ${viewport.width}x${viewport.height}`, () => {
    test.use({ viewport });
    const minimum = viewport.width < 768 ? 36 : 24;

    test("a shown checkbox is one bordered box whether checked or not, at least the target size", async ({ page }) => {
      await gallery(page).getByRole("button", { name: "Select", exact: true }).click();
      const grid = page.getByRole("region", { name: "All jobs grid" });
      const first = grid.getByRole("checkbox", { name: "Select job done-24" });
      const second = grid.getByRole("checkbox", { name: "Select job done-23" });
      const unchecked = await controlLook(first);
      await first.click();
      await expect(first).toHaveAttribute("aria-checked", "true");
      await page.waitForTimeout(150);
      const checked = await controlLook(first);
      const other = await controlLook(second);
      for (const look of [unchecked, checked, other]) {
        expect(look.width).toBeGreaterThanOrEqual(minimum);
        expect(look.height).toBeGreaterThanOrEqual(minimum);
        expect(look.opacity).toBe(1);
        expect(look.border).toBeGreaterThanOrEqual(1);
        expect(look.borderColor).not.toBe("rgba(0, 0, 0, 0)");
      }
      expect(checked.width).toBe(unchecked.width);
      expect(checked.height).toBe(unchecked.height);
      expect(other.width).toBe(unchecked.width);
      // The More actions button is a target of the same size.
      const more = await controlLook(grid.getByRole("button", { name: "More actions for job done-24" }));
      expect(more.width).toBe(unchecked.width);
      expect(more.height).toBe(unchecked.height);
      expect(await scrollWidth(page)).toBeLessThanOrEqual(viewport.width);
    });

    test("with a mouse the More actions button shows on hover, and its menu selects and opens", async ({ page }) => {
      const grid = page.getByRole("region", { name: "All jobs grid" });
      const tile = grid.locator(".gallery-tile").first();
      const more = tile.getByRole("button", { name: "More actions for job done-24" });
      await page.mouse.move(0, 0);
      await page.waitForTimeout(150);
      expect((await controlLook(more)).opacity).toBe(0);
      await tile.hover();
      await page.waitForTimeout(150);
      expect((await controlLook(more)).opacity).toBe(1);
      await more.click();
      const menu = page.getByRole("menu");
      await expectInsideViewport(menu, viewport);
      await expect(menu.getByRole("menuitem")).toHaveText(["Select", "Open", "Add to album…", "Add to favorites", "Move to trash"]);
      await menu.getByRole("menuitem", { name: "Select" }).click();
      await expect(selectionBar(page)).toContainText("1 selected");
      await expect(tile.getByRole("checkbox")).toHaveAttribute("aria-checked", "true");
      await more.click();
      await page.getByRole("menu").getByRole("menuitem", { name: "Open" }).click();
      await expect(page.getByRole("dialog", { name: "Image viewer" })).toBeVisible();
    });

    if (viewport.width >= 768) {
      test("with the slider at its default the columns share the row, leaving no more than a gap, and images stay as tall as their tile is wide", async ({ page }) => {
        await expect(gallery(page).getByRole("slider", { name: "Thumbnail size" })).toHaveAttribute("aria-valuenow", "190");
        const grid = page.getByRole("region", { name: "All jobs grid" });
        const gridBox = await box(grid);
        const tiles = await grid.locator(".gallery-tile").evaluateAll((elements) => elements.map((element) => {
          const rect = element.getBoundingClientRect();
          const image = element.querySelector("img")!.getBoundingClientRect();
          return { top: Math.round(rect.top), right: rect.right, width: rect.width, imageHeight: image.height };
        }));
        const firstRow = tiles.filter((tile) => tile.top === tiles[0]!.top);
        expect(firstRow.length).toBeGreaterThan(1);
        expect(gridBox.x + gridBox.width - firstRow.at(-1)!.right).toBeLessThanOrEqual(16);
        for (const tile of firstRow) {
          expect(tile.width).toBeGreaterThanOrEqual(190);
          expect(tile.imageHeight).toBeCloseTo(tile.width, 0);
        }
        // The thumbnail is chosen for the rendered width, at Chromium's device pixel ratio of 1.
        const size = await grid.locator("img").first().evaluate((image) => new URL((image as HTMLImageElement).src).searchParams.get("size"));
        expect(size).toBe(firstRow[0]!.width <= 256 ? "256" : "512");
        expect(await scrollWidth(page)).toBeLessThanOrEqual(viewport.width);
      });
    }
  });

  test.describe(`gallery tiles by touch at ${viewport.width}x${viewport.height}`, () => {
    test.use({ viewport, hasTouch: true, isMobile: true });

    test("the More actions button shows without hover, and a tap opens its menu, whose Select starts a selection", async ({ page }) => {
      expect(await page.evaluate(() => matchMedia("(hover: none)").matches || matchMedia("(pointer: coarse)").matches)).toBe(true);
      const grid = page.getByRole("region", { name: "All jobs grid" });
      const tile = grid.locator(".gallery-tile").first();
      const more = tile.getByRole("button", { name: "More actions for job done-24" });
      const look = await controlLook(more);
      expect(look.opacity).toBe(1);
      expect(look.width).toBeGreaterThanOrEqual(36);
      expect(look.height).toBeGreaterThanOrEqual(36);
      await more.tap();
      const menu = page.getByRole("menu");
      await expectInsideViewport(menu, viewport);
      await menu.getByRole("menuitem", { name: "Select" }).tap();
      await expect(selectionBar(page)).toContainText("1 selected");
      const checkbox = await controlLook(tile.getByRole("checkbox"));
      expect(checkbox.opacity).toBe(1);
      expect(checkbox.width).toBeGreaterThanOrEqual(36);
      expect(await scrollWidth(page)).toBeLessThanOrEqual(viewport.width);
    });
  });
}

// The tile control at a point, by what elementFromPoint finds there.
async function controlAt(page: Page, x: number, y: number): Promise<string> {
  return page.evaluate(([px, py]) => {
    const control = document.elementFromPoint(px, py)?.closest(".gallery-tile-checkbox, .gallery-tile-menu, .gallery-tile-action");
    return control?.className.split(" ").find((name) => name.startsWith("gallery-tile-")) ?? "nothing";
  }, [x, y]);
}

for (const viewport of [phone, { width: 1024, height: 768 }]) {
  test.describe(`a tile's corner by touch at ${viewport.width}x${viewport.height}`, () => {
    test.use({ viewport, hasTouch: true, isMobile: true });

    test("with no selection a tap 16 px inside the corner opens the tile; with a selection or in Select mode it toggles the shown checkbox", async ({ page }) => {
      const grid = page.getByRole("region", { name: "All jobs grid" });
      const tile = grid.locator(".gallery-tile").first();
      const checkbox = tile.getByRole("checkbox", { name: "Select job done-24" });
      const viewer = page.getByRole("dialog", { name: "Image viewer" });
      const tapCorner = async () => {
        const { x, y } = await box(tile);
        await page.touchscreen.tap(x + 16, y + 16);
      };
      // Hidden, the checkbox takes no tap: the open button beneath it does.
      expect((await controlLook(checkbox)).opacity).toBe(0);
      await tapCorner();
      await expect(viewer).toBeVisible();
      await expect(checkbox).toHaveAttribute("aria-checked", "false");
      await page.keyboard.press("Escape");
      await expect(viewer).toBeHidden();

      // A selection made through another tile's menu shows the checkbox, and the tap toggles it.
      await grid.getByRole("button", { name: "More actions for job done-23" }).tap();
      await page.getByRole("menu").getByRole("menuitem", { name: "Select" }).tap();
      await expect(selectionBar(page)).toContainText("1 selected");
      expect((await controlLook(checkbox)).opacity).toBe(1);
      await tapCorner();
      await expect(checkbox).toHaveAttribute("aria-checked", "true");
      await expect(selectionBar(page)).toContainText("2 selected");
      await tapCorner();
      await expect(checkbox).toHaveAttribute("aria-checked", "false");
      await expect(viewer).toBeHidden();
      await selectionBar(page).getByRole("button", { name: "Clear" }).tap();
      await expect(selectionBar(page)).toBeHidden();

      // Select mode shows it too.
      await gallery(page).getByRole("button", { name: "Select", exact: true }).tap();
      expect((await controlLook(checkbox)).opacity).toBe(1);
      await tapCorner();
      await expect(checkbox).toHaveAttribute("aria-checked", "true");
      await expect(viewer).toBeHidden();
    });
  });
}

for (const viewport of [phone, { width: 360, height: 780 }, { width: 320, height: 640 }]) {
  test.describe(`tile controls in narrow columns by touch at ${viewport.width}x${viewport.height}`, () => {
    test.use({ viewport, hasTouch: true, isMobile: true });

    test("with 4 columns the checkbox and More actions of a selected tile shrink apart, at least 24 px, and with 2 or 3 they stay 36 px", async ({ page }) => {
      const grid = page.getByRole("region", { name: "All jobs grid" });
      const tile = grid.locator(".gallery-tile").first();
      await tile.getByRole("button", { name: "More actions for job done-24" }).tap();
      await page.getByRole("menu").getByRole("menuitem", { name: "Select" }).tap();
      await expect(selectionBar(page)).toContainText("1 selected");
      const columns = gallery(page).getByRole("radiogroup", { name: "Columns" });
      for (const count of [4, 3, 2]) {
        await columns.getByText(String(count), { exact: true }).tap();
        await expect(columns.getByRole("radio", { name: String(count) })).toBeChecked();
        expect((await controlLook(tile.getByRole("checkbox"))).opacity).toBe(1);
        expect((await controlLook(tile.locator(".gallery-tile-menu"))).opacity).toBe(1);
        const left = await box(tile.getByRole("checkbox"));
        const right = await box(tile.locator(".gallery-tile-menu"));
        for (const control of [left, right]) {
          expect(control.width, `${count} columns`).toBeGreaterThanOrEqual(24);
          expect(control.height, `${count} columns`).toBeGreaterThanOrEqual(24);
          if (count < 4) expect(control.width, `${count} columns`).toBe(36);
        }
        // Side by side with at least 4 px between them.
        expect(right.x - (left.x + left.width), `${count} columns`).toBeGreaterThanOrEqual(4);
      }
    });
  });
}

test.describe("More actions with a mouse at 1440x900", () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  test("shows with keyboard focus in the tile, in Select mode and while its menu is open, and takes no clicks while hidden", async ({ page }) => {
    const grid = page.getByRole("region", { name: "All jobs grid" });
    const tile = grid.locator(".gallery-tile").first();
    const more = tile.getByRole("button", { name: "More actions for job done-24" });
    const centre = async () => {
      const { x, y, width, height } = await box(more);
      return [x + width / 2, y + height / 2] as [number, number];
    };
    const blur = () => page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    await page.mouse.move(0, 0);
    expect((await controlLook(more)).opacity).toBe(0);
    // Hidden, it takes no click: the open button beneath it does.
    expect(await controlAt(page, ...(await centre()))).toBe("gallery-tile-action");

    // Keyboard focus in the tile shows it, and it then takes clicks.
    await tile.getByRole("checkbox").focus();
    await page.keyboard.press("Tab");
    await expect(tile.getByRole("button", { name: "done-24 succeeded, anime · 1girl, smile, view details" })).toBeFocused();
    expect((await controlLook(more)).opacity).toBe(1);
    expect(await controlAt(page, ...(await centre()))).toBe("gallery-tile-menu");
    await blur();
    expect((await controlLook(more)).opacity).toBe(0);

    // Select mode shows it on every tile.
    await gallery(page).getByRole("button", { name: "Select", exact: true }).click();
    await page.mouse.move(0, 0);
    await blur();
    expect((await controlLook(more)).opacity).toBe(1);
    expect((await controlLook(grid.locator(".gallery-tile").nth(5).locator(".gallery-tile-menu"))).opacity).toBe(1);
    await gallery(page).getByRole("button", { name: "Leave select mode" }).click();
    await page.mouse.move(0, 0);
    await blur();
    expect((await controlLook(more)).opacity).toBe(0);

    // An open menu keeps it shown with neither hover nor focus in the tile.
    await tile.hover();
    await more.click();
    const menu = page.getByRole("menu");
    await expect(menu).toBeVisible();
    await menu.getByRole("menuitem").first().focus();
    const { x, y } = await box(menu);
    await page.mouse.move(x + 4, y + 4);
    expect(await tile.evaluate((element) => element.contains(document.activeElement))).toBe(false);
    expect(await tile.evaluate((element) => element.matches(":hover"))).toBe(false);
    expect((await controlLook(more)).opacity).toBe(1);
  });
});

test.describe("a tile's menu by keyboard at 1440x900", () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  test("Enter opens it, ArrowDown reaches its first item, Tab stays in it while it is open, and Escape closes it back to its button, keeping the selection", async ({ page }) => {
    const grid = page.getByRole("region", { name: "All jobs grid" });
    const tile = grid.locator(".gallery-tile").first();
    const more = tile.getByRole("button", { name: "More actions for job done-24" });
    // A selection made from the keyboard, on another tile.
    await grid.getByRole("checkbox", { name: "Select job done-23" }).focus();
    await page.keyboard.press("Space");
    await expect(selectionBar(page)).toContainText("1 selected");

    await tile.getByRole("checkbox").focus();
    await page.keyboard.press("Tab");
    await page.keyboard.press("Tab");
    await expect(more).toBeFocused();
    await page.keyboard.press("Enter");
    const menu = page.getByRole("menu");
    await expect(menu).toBeVisible();
    await expect.poll(() => menu.evaluate((element) => element.contains(document.activeElement))).toBe(true);
    await page.keyboard.press("ArrowDown");
    await expect(menu.getByRole("menuitem", { name: "Deselect" }).or(menu.getByRole("menuitem", { name: "Select" }))).toBeFocused();
    await page.keyboard.press("Tab");
    // The menu stays open, and focus stays in it rather than moving to a control outside.
    await page.waitForTimeout(200);
    await expect(menu).toBeVisible();
    expect(await menu.evaluate((element) => element.contains(document.activeElement))).toBe(true);
    await page.keyboard.press("Escape");
    await expect(menu).toBeHidden();
    await expect(more).toBeFocused();
    await expect(selectionBar(page)).toContainText("1 selected");
    await expect(grid.getByRole("checkbox", { name: "Select job done-23" })).toHaveAttribute("aria-checked", "true");
  });
});
