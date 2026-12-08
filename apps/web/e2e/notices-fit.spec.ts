import { expect, test, type Locator, type Page } from "@playwright/test";
import type { components } from "../src/api/schema";
import { albumWith, finishedJobs, mockApi, networkSettled, openAllJobs } from "./fixtures";

type FavoriteItem = components["schemas"]["FavoriteItem"];

interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

const desktop = { width: 1440, height: 900 };
const phone = { width: 390, height: 844 };

let unmocked: string[] = [];

test.afterEach(() => {
  expect(unmocked, "every request is a dev server asset or has a fixture").toEqual([]);
});

function favoriteOf(jobId: string): FavoriteItem {
  const url = `/jobs/${jobId}/images/0`;
  return { job_id: jobId, image_index: 0, url, thumbnail_url: `${url}/thumbnail`, width: null, height: null, favorite: true, favorited_at: "2026-11-15T00:00:00Z" };
}

/** Opens the app on fixtures; the trash and restore batches are answered as the api answers them. */
async function openApp(page: Page, baseURL: string | undefined, jobCount: number, options: { language?: string; favorites?: FavoriteItem[]; albums?: ReturnType<typeof albumWith>[] } = {}): Promise<void> {
  if (baseURL === undefined) throw new Error("The Playwright config must set baseURL");
  const finished = finishedJobs(jobCount);
  unmocked = await mockApi(page, new URL(baseURL).origin, { finished, favorites: options.favorites ?? [], ...options.albums ? { albums: options.albums } : {} });
  await page.route("**/jobs/batch", async (route) => {
    const request = route.request().postDataJSON() as { action: string; ids: string[] };
    const results = request.ids.map((id) => ({ id, status: "ok", job: { ...finished.find((value) => value.id === id)!, trashed_at: request.action === "trash" ? "2026-11-15T00:00:00Z" : null } }));
    await route.fulfill({ status: 200, json: { results } });
  });
  await page.route(/\/jobs\/[^/]+\/trash$/, async (route) => {
    const id = new URL(route.request().url()).pathname.split("/")[2]!;
    await route.fulfill({ status: 200, json: { ...finished.find((value) => value.id === id)!, trashed_at: "2026-11-15T00:00:00Z" } });
  });
  // Adding an image to an album answers with no body.
  await page.route(/\/albums\/[^/]+\/items\/[^/]+\/\d+$/, (route) => (route.request().method() === "PUT" ? route.fulfill({ status: 204 }) : route.fallback()));
  if (options.language !== undefined) await page.addInitScript((language) => window.localStorage.setItem("waifu.locale", language), options.language);
  await page.goto("/");
  await openAllJobs(page);
  await expect(page.getByRole("heading", { name: "Waifu Studio" })).toBeVisible();
  await expect(page.locator(".gallery-grid .gallery-tile").first()).toBeVisible();
  await networkSettled(page);
}

async function box(locator: Locator): Promise<Box> {
  const value = await locator.boundingBox();
  if (value === null) throw new Error("not rendered");
  return value;
}

/** Selects every tile but the last five, which stay to open the viewer from. */
async function selectAllButFive(page: Page, count: number): Promise<void> {
  const grid = page.locator(".gallery-grid").first();
  await grid.focus();
  await page.keyboard.press("Control+a");
  await expect(page.locator(".gallery-selection-bar")).toBeVisible();
  for (let index = count - 5; index < count; index += 1) await grid.locator(".gallery-tile").nth(index).locator(".gallery-tile-checkbox").click();
}
/** Presses a control the way the run does: a tap by touch, a click with a mouse. */
type Go = (locator: Locator) => Promise<void>;


const ALL_JOBS = ".gallery-view-tab--all";

// How long a case may take. The 120 removals from Favorites go out one request after another, 60 ms each on a
// laptop (7.2 s for the 120, 12 s for the case); the GitHub runner took 50 s for the case at 1023 px and over 30 s
// for the removals alone. The wait allows 60 s, 8 times the laptop's 7.2 s and twice what the runner outlasted, and
// the case 150 s, 12 times the laptop's 12 s, so a runner six times slower than the laptop still passes.
const usual = { toastWithin: 30_000, testTimeout: 90_000 };
const slowRemoval = { toastWithin: 60_000, testTimeout: 150_000 };

const cases = [
  {
    name: "a move from Favorites and a removal together",
    en: "1 job moved to the trash with all its images; 1 image removed from favorites",
    "zh-Hant": "已將 1 個工作連同所有圖片移到垃圾桶；已取消收藏 1 張圖片",
    async make(page: Page, go: Go) {
      await go(page.locator(".gallery-view-tab--favorites"));
      const grid = page.locator(".gallery-grid").first();
      // With a mouse More actions takes clicks once its tile is hovered.
      await grid.locator('[data-tile-key="image:done-12:0"]').hover();
      await go(grid.locator('[data-tile-key="image:done-12:0"] .gallery-tile-menu'));
      await go(page.getByRole("menuitem").filter({ hasText: /Remove from favorites|取消收藏/ }));
      await expect(page.locator(".undo-toast")).toBeVisible();
      await grid.locator('[data-tile-key="image:done-11:0"]').hover();
      await go(grid.locator('[data-tile-key="image:done-11:0"] .gallery-tile-menu'));
      await go(page.getByRole("menuitem").filter({ hasText: /Move job to trash|移到垃圾桶/ }));
    },
    jobs: 12,
    favorites: ["done-12", "done-11"],
    ...usual,
  },
  {
    name: "a hundred and twenty jobs moved to the trash",
    en: "120 jobs moved to the trash",
    "zh-Hant": "已將 120 個工作移到垃圾桶",
    async make(page: Page, go: Go) {
      await go(page.locator(".gallery-toolbar-select"));
      await selectAllButFive(page, 125);
      await go(page.locator(".gallery-selection-bar button").filter({ hasText: /Move to trash|移到垃圾桶/ }));
    },
    jobs: 125,
    favorites: [],
    ...usual,
  },
  {
    name: "a hundred and twenty jobs moved from Unfiled with all their images",
    en: "120 jobs moved to the trash with all their images",
    "zh-Hant": "已將 120 個工作連同所有圖片移到垃圾桶",
    async make(page: Page, go: Go) {
      await go(page.locator(".gallery-view-tab--unfiled"));
      await go(page.locator(".gallery-toolbar-select"));
      await selectAllButFive(page, 125);
      await go(page.locator(".gallery-selection-bar button").filter({ hasText: /Move \d+ jobs? to trash|移到垃圾桶/ }));
    },
    jobs: 125,
    favorites: [],
    ...usual,
  },
  {
    name: "a hundred and twenty images removed from favorites",
    en: "120 images removed from favorites",
    "zh-Hant": "已取消收藏 120 張圖片",
    async make(page: Page, go: Go) {
      await go(page.locator(".gallery-view-tab--favorites"));
      await go(page.locator(".gallery-toolbar-select"));
      await selectAllButFive(page, 125);
      await go(page.locator(".gallery-selection-bar button").first());
    },
    jobs: 125,
    favorites: Array.from({ length: 125 }, (_, index) => `done-${125 - index}`),
    ...slowRemoval,
  },
] as const;

// The phone, where the details are a sheet and the toast has its own row; a tablet at 1023 px and a laptop at 1180 px, where
// the details sit beside the image and the column is narrow; and one where it fits on one line.
const runs = [
  { size: phone, touch: true, languages: ["en", "zh-Hant"] },
  { size: { width: 1023, height: 768 }, touch: false, languages: ["en"] },
  { size: { width: 1180, height: 800 }, touch: false, languages: ["en"] },
  { size: desktop, touch: false, languages: ["en"] },
] as const;

for (const run of runs) {
  for (const language of run.languages) {
    test.describe(`the viewer's Undo toast in ${language} at ${run.size.width}x${run.size.height} ${run.touch ? "by touch" : "with a mouse"}`, () => {
      test.use({ viewport: run.size, hasTouch: run.touch });
      const go: Go = (locator) => (run.touch ? locator.tap() : locator.click());

      for (const item of cases) {
        test(`reads ${item.name} whole, above the canvas, without moving it`, async ({ page, baseURL }) => {
          test.setTimeout(item.testTimeout);
          await openApp(page, baseURL, item.jobs, { language, favorites: item.favorites.map(favoriteOf) });
          await item.make(page, go);
          const toast = page.locator(".undo-toast");
          await expect(toast.locator(".undo-toast__text")).toHaveText(item[language], { timeout: item.toastWithin });
          // The toast follows into the viewer, opened from a tile of the view shown, out of Select mode. On a
          // phone the toast stands over the tabs, so the view cannot be changed while it shows.
          if (await page.locator('.gallery-toolbar-select[aria-pressed="true"]').count() > 0) await go(page.locator(".gallery-toolbar-select"));
          await go(page.locator(".gallery-grid").first().locator(".gallery-tile-action").first());
          const viewerToast = page.locator(".gallery-viewer .undo-toast");
          await expect(viewerToast).toBeVisible();
          await expect(page.locator(".gallery-viewer img.gallery-viewer__picture")).toBeVisible();
          const text = viewerToast.locator(".undo-toast__text");
          await expect(text).toHaveText(item[language]);
          // Whole: nothing of the words, the buttons or the toast is cut off, and it lies inside its slot and the screen.
          const cut = await viewerToast.evaluate((element) => [element, ...Array.from(element.querySelectorAll<HTMLElement>(".undo-toast__text, .mantine-Button-label"))]
            .filter((part) => part.scrollWidth > part.clientWidth + 1 || part.scrollHeight > part.clientHeight + 1).map((part) => part.className));
          expect(cut).toEqual([]);
          const toastBox = await box(viewerToast);
          const slot = await box(page.locator(".gallery-viewer__undo"));
          expect(toastBox.x).toBeGreaterThanOrEqual(slot.x - 0.5);
          expect(toastBox.x + toastBox.width).toBeLessThanOrEqual(slot.x + slot.width + 0.5);
          expect(toastBox.y).toBeGreaterThanOrEqual(slot.y - 0.5);
          expect(toastBox.y + toastBox.height).toBeLessThanOrEqual(slot.y + slot.height + 0.5);
          expect(toastBox.x + toastBox.width).toBeLessThanOrEqual(run.size.width);
          expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(run.size.width);
          // Above the canvas, which is the same size with the toast and without it.
          const canvas = await box(page.locator(".gallery-viewer__canvas"));
          expect(toastBox.y + toastBox.height).toBeLessThanOrEqual(canvas.y);
          await go(viewerToast.getByRole("button", { name: language === "en" ? "Close" : "關閉" }));
          await expect(viewerToast).toHaveCount(0);
          expect(await box(page.locator(".gallery-viewer__canvas"))).toEqual(canvas);
        });
      }
    });
  }
}

/**
 * Samples every animation frame until stopped: where the toast and the progress line lie against each
 * album card, the part of each card that the sticky views band does not hide, and against the band itself.
 */
async function sampleCards(page: Page): Promise<void> {
  await page.evaluate(() => {
    const state = { frames: 0, toastFrames: 0, hits: [] as string[], escapes: [] as string[], running: true };
    (window as unknown as { __cards: typeof state }).__cards = state;
    const frame = () => {
      if (!state.running) return;
      state.frames += 1;
      const band = document.querySelector(".gallery-views")!.getBoundingClientRect();
      for (const toast of document.querySelectorAll(".undo-toast, .gallery-notice")) {
        state.toastFrames += 1;
        const t = toast.getBoundingClientRect();
        if (t.bottom > band.bottom + 1) state.escapes.push(`frame ${state.frames}`);
        for (const card of document.querySelectorAll(".gallery-album-card, .gallery-album-card__options button")) {
          const c = card.getBoundingClientRect();
          // What the band hides is not on screen, so only the part below it counts.
          const top = Math.max(c.top, band.bottom);
          if (c.width < 1 || c.bottom - top <= 0.5) continue;
          if (c.left < t.right - 0.5 && t.left < c.right - 0.5 && top < t.bottom - 0.5 && t.top < c.bottom - 0.5) state.hits.push(`${card.className} at frame ${state.frames}`);
        }
      }
      requestAnimationFrame(frame);
    };
    requestAnimationFrame(frame);
  });
}

async function stopSamplingCards(page: Page): Promise<{ frames: number; toastFrames: number; hits: string[]; escapes: string[] }> {
  return page.evaluate(() => {
    const state = (window as unknown as { __cards: { frames: number; toastFrames: number; hits: string[]; escapes: string[]; running: boolean } }).__cards;
    state.running = false;
    return { frames: state.frames, toastFrames: state.toastFrames, hits: state.hits, escapes: state.escapes };
  });
}

for (const run of [{ size: desktop, touch: false }, { size: phone, touch: true }]) {
  test.describe(`the album cards at ${run.size.width}x${run.size.height} ${run.touch ? "by touch" : "with a mouse"}`, () => {
    test.use({ viewport: run.size, hasTouch: run.touch });
    const go: Go = (locator) => (run.touch ? locator.tap() : locator.click());

    // On a phone the toast is at the foot over the cards for its seconds (see below); beside the tabs it covers none.
    (run.touch ? test.skip : test)("with 30 albums the toast covers no card or its menu while the page scrolls, and never moves the cards", async ({ page, baseURL }) => {
      const albums = Array.from({ length: 30 }, (_, index) => albumWith(`album-${index + 1}`, `Album number ${index + 1}`, finishedJobs(12).slice(0, 1)));
      await openApp(page, baseURL, 12, { albums });
      await go(page.locator(".gallery-view-tab--albums"));
      await expect(page.locator(".gallery-album-card")).toHaveCount(31);
      const tops = async () => page.evaluate(() => Array.from(document.querySelectorAll(".gallery-album-cards")).map((cards) => {
        let top = 0;
        for (let element = cards as HTMLElement | null; element !== null; element = element.offsetParent as HTMLElement | null) top += element.offsetTop;
        return Math.round(top);
      }));
      const before = await tops();
      await sampleCards(page);
      // The toast comes from a move to the trash made in All jobs and carried to the cards: do one there first.
      await go(page.locator(ALL_JOBS));
      const grid = page.getByRole("region", { name: "All jobs grid" });
      if (!run.touch) await grid.locator('[data-tile-key="job:done-12"]').hover();
      await go(grid.getByRole("button", { name: "More actions for job done-12" }));
      await go(page.getByRole("menu").getByRole("menuitem", { name: /^Move (job )?to trash/ }));
      const toast = page.locator(".undo-toast");
      await expect(toast).toContainText("1 job moved to the trash");
      await go(page.locator(".gallery-view-tab--albums"));
      await expect(page.locator(".gallery-album-card")).toHaveCount(31);
      await scrollTo(page, 300);
      await page.waitForTimeout(300);
      await scrollTo(page, 900);
      await expect(toast).toBeVisible();
      // The toast stays in the band, whose box holds it whole.
      const band = await box(page.locator(".gallery-views"));
      const toastBox = await box(toast);
      expect(toastBox.y).toBeGreaterThanOrEqual(band.y - 0.5);
      expect(toastBox.y + toastBox.height).toBeLessThanOrEqual(band.y + band.height + 1);
      expect(toastBox.x + toastBox.width).toBeLessThanOrEqual(run.size.width);
      const cut = await toast.evaluate((element) => [element, ...Array.from(element.querySelectorAll<HTMLElement>(".undo-toast__text, .mantine-Button-label"))]
        .filter((part) => part.scrollWidth > part.clientWidth + 1 || part.scrollHeight > part.clientHeight + 1).map((part) => part.className));
      expect(cut).toEqual([]);
      await page.waitForTimeout(300);
      const sampled = await stopSamplingCards(page);
      expect(sampled.toastFrames).toBeGreaterThan(10);
      expect(sampled.hits).toEqual([]);
      expect(sampled.escapes).toEqual([]);
      expect(await tops()).toEqual(before);
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(run.size.width);
    });

  });
}

// Where the band is too narrow for the toast beside the tabs: a phone, where it stands fixed at the foot of the screen,
// and, with a mouse, 1280x800 beside the form and 768x1024, where it has a row of its own under the tabs.
for (const run of [
  { size: phone, touch: true, place: "foot" },
  { size: { width: 1280, height: 800 }, touch: false, place: "row" },
  { size: { width: 768, height: 1024 }, touch: false, place: "row" },
] as const) {
  test.describe(`the toast where the band is narrow at ${run.size.width}x${run.size.height} ${run.touch ? "by touch" : "with a mouse"}`, () => {
    test.use({ viewport: run.size, hasTouch: run.touch });
    const go: Go = (locator) => (run.touch ? locator.tap() : locator.click());

    test(`stands ${run.place === "foot" ? "fixed above the bottom controls" : "in the band's row under the tabs"}, never over the tabs or their menu, which stay pressable while it shows`, async ({ page, baseURL }) => {
      await openApp(page, baseURL, 12, { albums: Array.from({ length: 30 }, (_, index) => albumWith(`album-${index + 1}`, `Album number ${index + 1}`, [])) });
      const grid = page.getByRole("region", { name: "All jobs grid" });
      const lane = page.locator(".gallery-notices");
      await expect(lane).toHaveAttribute("data-place", run.place);
      // In the row the band keeps the room whether or not a notice shows, so the grid does not move when one comes.
      const gridTop = async () => (await box(page.getByRole("region", { name: "All jobs grid" }))).y + (await page.evaluate(() => window.scrollY));
      const before = await gridTop();
      if (!run.touch) await grid.locator('[data-tile-key="job:done-12"]').hover();
      await go(grid.getByRole("button", { name: "More actions for job done-12" }));
      await go(page.getByRole("menu").getByRole("menuitem", { name: /^Move (job )?to trash/ }));
      const toast = page.locator(".undo-toast");
      await expect(toast).toContainText("1 job moved to the trash");
      await expect(lane).toHaveAttribute("data-place", run.place);
      expect(Math.round(await gridTop())).toBe(Math.round(before));
      const toastBox = await box(toast);
      expect(toastBox.x).toBeGreaterThanOrEqual(0);
      expect(toastBox.x + toastBox.width).toBeLessThanOrEqual(run.size.width);
      expect(toastBox.y + toastBox.height).toBeLessThanOrEqual(run.size.height);
      if (run.place === "foot") {
        // Fixed, below the band's own box, above the Create button.
        const band = await box(page.locator(".gallery-views"));
        expect(toastBox.y).toBeGreaterThanOrEqual(band.y + band.height);
        expect(await toast.evaluate((element) => getComputedStyle(element.closest(".gallery-notices")!).position)).toBe("fixed");
        expect(toastBox.y + toastBox.height).toBeLessThanOrEqual((await box(page.locator(".studio-create-button"))).y + 0.5);
      } else {
        // Inside the band, wholly below the tabs and the menu.
        const band = await box(page.locator(".gallery-views"));
        expect(toastBox.y).toBeGreaterThanOrEqual(band.y - 0.5);
        expect(toastBox.y + toastBox.height).toBeLessThanOrEqual(band.y + band.height + 1);
        const tabs = await box(page.locator(".gallery-view-tabs"));
        expect(toastBox.y).toBeGreaterThanOrEqual(tabs.y + tabs.height - 1);
      }
      // Every tab and the menu: nothing of the notices lies over its centre.
      for (const target of [...await page.locator(".gallery-view-tab").all(), page.locator(".gallery-view-more")]) {
        const targetBox = await box(target);
        expect(targetBox.y).toBeGreaterThanOrEqual(0);
        expect(await target.evaluate((element) => {
          const { x, y, width, height } = element.getBoundingClientRect();
          return document.elementFromPoint(x + width / 2, y + height / 2)?.closest(".gallery-notices") ?? null;
        })).toBeNull();
      }
      // A tab pressed meanwhile changes the view, the toast staying; and so does Trash from the menu.
      await go(page.locator(".gallery-view-tab--albums"));
      await expect(page.locator(".gallery-album-card")).toHaveCount(31);
      await expect(toast).toHaveCount(1);
      await go(page.locator(".gallery-view-more"));
      await go(page.locator(".gallery-view-menu").getByRole("menuitem"));
      await expect(page.getByRole("button", { name: "Back to Albums" })).toBeVisible();
      await expect(toast).toHaveCount(1);
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(run.size.width);
    });
  });
}

test.describe("the toast while the window is resized with a mouse", () => {
  test.use({ viewport: desktop });

  for (const [start, sizes] of [
    // Beside the form, from 64em the gallery's own column: beside the tabs, then a row under them, and back.
    [{ width: 1440, height: 900 }, [[{ width: 1280, height: 800 }, "row"], [{ width: 1440, height: 900 }, "band"]]],
    // Below 64em the gallery is the page's width: beside the tabs, a row, across 48em to the foot of a phone, and back.
    [{ width: 1023, height: 800 }, [[{ width: 800, height: 900 }, "row"], [{ width: 390, height: 844 }, "foot"], [{ width: 1000, height: 800 }, "band"]]],
  ] as const) test(`keeps focus on Undo, and the toast itself, as the band crosses places from ${start.width}x${start.height}`, async ({ page, baseURL }) => {
    await page.setViewportSize(start);
    await openApp(page, baseURL, 12);
    const grid = page.getByRole("region", { name: "All jobs grid" });
    await grid.locator('[data-tile-key="job:done-12"]').hover();
    await grid.getByRole("button", { name: "More actions for job done-12" }).click();
    await page.getByRole("menu").getByRole("menuitem", { name: /^Move (job )?to trash/ }).click();
    const toast = page.locator(".undo-toast");
    await expect(toast).toContainText("1 job moved to the trash");
    const undo = toast.getByRole("button", { name: "Undo" });
    await undo.focus();
    await expect(undo).toBeFocused();
    // The toast is marked, so that a new element in its place would be found.
    await toast.evaluate((element) => { element.setAttribute("data-first", "yes"); });
    await expect(page.locator(".gallery-notices")).toHaveAttribute("data-place", "band");
    for (const [size, place] of sizes) {
      await page.setViewportSize(size);
      await expect(page.locator(".gallery-notices")).toHaveAttribute("data-place", place);
      await expect(page.locator('.undo-toast[data-first="yes"]')).toHaveCount(1);
      await expect(undo).toBeFocused();
    }
  });
});

test.describe("the brief line at 1440x900 with a mouse", () => {
  test.use({ viewport: desktop });

  test("images added to an album show a line in the toast's place in the views band, beside the tabs, with no button, and it goes by itself", async ({ page, baseURL }) => {
    await openApp(page, baseURL, 12, { albums: [albumWith("album-notices", "Notices", [])] });
    await page.locator(".gallery-view-tab--all").click();
    const grid = page.getByRole("region", { name: "All jobs grid" });
    await page.locator(".gallery-toolbar-select").click();
    await grid.locator(".gallery-tile").first().locator(".gallery-tile-checkbox").click();
    const bar = page.locator(".gallery-selection-bar");
    await bar.getByRole("button", { name: "Add to album ▾" }).click();
    await page.getByRole("dialog", { name: "Add to album" }).getByRole("button", { name: "Notices" }).click();
    const brief = page.locator(".gallery-notices .brief-notice");
    await expect(brief).toHaveText("Added 1 image to Notices");
    await expect(brief.getByRole("button")).toHaveCount(0);
    // In the toast's place in the band, right of the tabs and above every tile.
    const briefBox = await box(brief);
    const tabs = await box(page.locator(".gallery-view-tabs"));
    const band = await box(page.locator(".gallery-views"));
    const tile = await box(grid.locator(".gallery-tile").first());
    expect(briefBox.x).toBeGreaterThanOrEqual(tabs.x + tabs.width - 0.5);
    expect(briefBox.y).toBeGreaterThanOrEqual(band.y - 0.5);
    expect(briefBox.y + briefBox.height).toBeLessThanOrEqual(Math.min(band.y + band.height + 1, tile.y + 0.5));
    // It goes by itself, a few seconds on; the wait is longer than that, so a slow machine does not fail it.
    await expect(brief).toHaveCount(0, { timeout: 15_000 });
  });
});

// Where the page scrolls: the gallery column from 64em, where it scrolls itself, else the window.
async function scrolled(page: Page): Promise<number> {
  return page.evaluate(() => {
    const column = document.querySelector<HTMLElement>(".studio-gallery-column");
    return column !== null && getComputedStyle(column).overflowY === "auto" ? column.scrollTop : window.scrollY;
  });
}

async function scrollTo(page: Page, y: number): Promise<void> {
  await page.evaluate((top) => {
    const column = document.querySelector<HTMLElement>(".studio-gallery-column");
    if (column !== null && getComputedStyle(column).overflowY === "auto") column.scrollTop = top;
    else window.scrollTo(0, top);
  }, y);
}

for (const run of [{ size: desktop, touch: false }, { size: phone, touch: true }]) {
  test.describe(`focus going back at ${run.size.width}x${run.size.height} ${run.touch ? "by touch" : "with a mouse"}`, () => {
    test.use({ viewport: run.size, hasTouch: run.touch });
    test.setTimeout(90_000);
    const go: Go = (locator) => (run.touch ? locator.tap() : locator.click());

    /** Moves the last job of a long grid to the trash from its menu, which leaves focus on a tile down there. */
    async function trashLastTile(page: Page, baseURL: string | undefined, failing: boolean): Promise<void> {
      await openApp(page, baseURL, 60);
      if (failing) await page.route("**/jobs/batch", (route) => route.fulfill({ status: 200, json: { results: [{ id: "done-1", status: "internal_error" }] } }));
      const last = page.locator(".gallery-grid").first().locator(".gallery-tile").last();
      await last.scrollIntoViewIfNeeded();
      if (!run.touch) await last.hover();
      await go(last.locator(".gallery-tile-menu"));
      await go(page.getByRole("menuitem").filter({ hasText: /^Move to trash/ }));
    }

    test("closing the toast leaves the page where the user scrolled to and puts focus on the control that had it", async ({ page, baseURL }) => {
      await trashLastTile(page, baseURL, false);
      await expect(page.locator(".undo-toast")).toBeVisible();
      expect(await page.evaluate(() => document.activeElement?.closest(".gallery-tile") !== null)).toBe(true);
      // Scrolled far from that tile, where the toast, fixed in place, is still in reach.
      await scrollTo(page, 300);
      const before = await scrolled(page);
      expect(before).toBeGreaterThan(100);
      await go(page.locator('.undo-toast [aria-label="Close"]'));
      await expect(page.locator(".undo-toast")).toHaveCount(0);
      expect(await scrolled(page)).toBe(before);
      // Focus did go back, to that tile, which is out of view: it did not take the page there.
      expect(await page.evaluate(() => document.activeElement?.closest(".gallery-tile") !== null)).toBe(true);
    });

    test("clearing the messages leaves the page where it is and puts focus on the control that had it", async ({ page, baseURL }) => {
      await trashLastTile(page, baseURL, true);
      const line = page.locator(".gallery-errors");
      await expect(line).toBeVisible();
      // The failed tile keeps focus on its More actions, far below the line, which is in view when the page is scrolled a little.
      expect(await page.evaluate(() => document.activeElement?.classList.contains("gallery-tile-menu"))).toBe(true);
      await scrollTo(page, 20);
      expect((await box(line)).y).toBeGreaterThan(0);
      const before = await scrolled(page);
      expect(before).toBeGreaterThan(0);
      // The line leaves the layout above the grid, which moves the page by about as much as the grid moves up (scroll anchoring
      // adds a few px), where a jump to that tile, thousands of px down, would move it by far more.
      // The grid's place in the page, whichever of the column and the window scrolls.
      const gridTop = () => page.evaluate(() => {
        const column = document.querySelector<HTMLElement>(".studio-gallery-column");
        const own = column !== null && getComputedStyle(column).overflowY === "auto";
        return document.querySelector(".gallery-grid")!.getBoundingClientRect().top + (own ? column.scrollTop : window.scrollY);
      });
      const gridOnScreen = () => page.evaluate(() => document.querySelector(".gallery-grid")!.getBoundingClientRect().top);
      const screenBefore = await gridOnScreen();
      const gridBefore = await gridTop();
      await go(line.getByRole("button", { name: "Clear messages" }));
      await expect(line).toHaveCount(0);
      const shift = gridBefore - (await gridTop());
      expect(shift).toBeGreaterThan(0);
      if (run.touch) {
        // The window moves by about the shift, not by a jump to the tile.
        expect(Math.abs((await scrolled(page)) - before)).toBeLessThanOrEqual(shift + 24);
      } else {
        // From a scroll of 20 px, which keeps the press out of the range where Chrome anchors the column (at 55 to 60 px it drops the
        // scroll by 44 px and keeps the tiles still, which is harmless and why no `overflow-anchor: none` rule was added), the column
        // holds its scroll position and the tiles come up by exactly what left above them, the line and its gap.
        expect(await scrolled(page)).toBe(before);
        expect(screenBefore - (await gridOnScreen())).toBe(shift);
      }
      expect(await page.evaluate(() => document.activeElement?.classList.contains("gallery-tile-menu"))).toBe(true);
    });
  });
}
