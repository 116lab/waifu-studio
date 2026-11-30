import { expect, test, type Page } from "@playwright/test";
import { albumWith, finishedJobs, mockApi, networkSettled, openAllJobs } from "./fixtures";

interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

const desktop = { width: 1440, height: 900 };
const phone = { width: 390, height: 844 };
const finished = finishedJobs(12);
const album = albumWith("album-notices", "Notices", finished.slice(0, 8));

let unmocked: string[] = [];
let sent: string[] = [];

test.beforeEach(async ({ page, baseURL }) => {
  if (baseURL === undefined) throw new Error("The Playwright config must set baseURL");
  unmocked = await mockApi(page, new URL(baseURL).origin, { finished, albums: [album] });
  sent = [];
  const trashed = new Set<string>();
  const answer = (id: string) => finished.find((value) => value.id === id)!;
  // Registered after mockApi, so these answer first. Each move takes a moment, as a real one does.
  await page.route(/\/jobs\/[^/]+\/trash$/, async (route) => {
    const id = new URL(route.request().url()).pathname.split("/")[2]!;
    sent.push(`POST /jobs/${id}/trash`);
    trashed.add(id);
    await new Promise((resolve) => setTimeout(resolve, 150));
    await route.fulfill({ status: 200, json: { ...answer(id), trashed_at: "2026-11-15T00:00:00Z" } });
  });
  await page.route("**/jobs/batch", async (route) => {
    const request = route.request().postDataJSON() as { action: string; ids: string[] };
    sent.push(`POST /jobs/batch ${request.action} ${request.ids.join(",")}`);
    for (const id of request.ids) {
      if (request.action === "trash") trashed.add(id);
      else trashed.delete(id);
    }
    await new Promise((resolve) => setTimeout(resolve, 150));
    const results = request.ids.map((id) => ({ id, status: "ok", job: { ...answer(id), trashed_at: request.action === "trash" ? "2026-11-15T00:00:00Z" : null } }));
    await route.fulfill({ status: 200, json: { results } });
  });
  // The album lists the images of its jobs not in the trash, as the api does.
  await page.route(/\/albums\/album-notices\/items(\?.*)?$/, (route) =>
    route.fulfill({ status: 200, json: album.items.filter((item) => !trashed.has(item.job_id)) }));
  await page.goto("/");
  await openAllJobs(page);
  await expect(page.getByRole("heading", { name: "Waifu Studio" })).toBeVisible();
  await networkSettled(page);
});

test.afterEach(() => {
  expect(unmocked, "every request is a dev server asset or has a fixture").toEqual([]);
});

/**
 * Records, on every animation frame until stopped, the boxes of the toast and of what it must not
 * cover, so a toast that crosses them for a frame on its way in or out is caught too.
 */
async function startSampling(page: Page, covered: string): Promise<void> {
  await page.evaluate((selector) => {
    const state = { frames: 0, toastFrames: 0, hits: [] as string[], escapes: [] as string[], tops: [] as number[], running: true };
    // Where the grid or the canvas starts, each frame: a notice that moved the layout would move it.
    const anchor = () => document.querySelector(".gallery-viewer__canvas") ?? document.querySelector(".gallery-grid");
    (window as unknown as { __sampling: typeof state }).__sampling = state;
    const rect = (element: Element) => element.getBoundingClientRect();
    const overlap = (p: DOMRect, q: DOMRect) => p.left < q.right - 0.5 && q.left < p.right - 0.5 && p.top < q.bottom - 0.5 && q.top < p.bottom - 0.5;
    const frame = () => {
      if (!state.running) return;
      state.frames += 1;
      // Its place in the layout, summed through its offset parents, which no scroll changes.
      let top: number | undefined;
      for (let element = anchor() as HTMLElement | null; element !== null; element = element.offsetParent as HTMLElement | null) top = (top ?? 0) + element.offsetTop;
      if (top !== undefined && !state.tops.includes(Math.round(top))) state.tops.push(Math.round(top));
      // A tile or a card scrolled under the sticky views band is hidden by it, so only the part below the band is on screen.
      const band = document.querySelector(".gallery-views");
      const bandBottom = band === null ? -Infinity : rect(band).bottom;
      const shown = (other: Element, otherBox: DOMRect) => {
        if (!other.matches(".gallery-tile, .gallery-album-card")) return otherBox;
        const top = Math.max(otherBox.top, bandBottom);
        return new DOMRect(otherBox.left, top, otherBox.width, Math.max(0, otherBox.bottom - top));
      };
      for (const toast of document.querySelectorAll(".undo-toast")) {
        state.toastFrames += 1;
        const box = rect(toast);
        // In the gallery the toast stays inside the band, so it lies over nothing the band does not hide.
        if (band !== null && toast.closest(".gallery-notices")?.getAttribute("data-place") !== "foot" && box.bottom > bandBottom + 1) state.escapes.push(`frame ${state.frames}`);
        for (const other of document.querySelectorAll(selector)) {
          const otherBox = shown(other, rect(other));
          if (otherBox.width > 0 && otherBox.height > 0 && overlap(box, otherBox)) state.hits.push(`${other.className} at frame ${state.frames}`);
        }
      }
      requestAnimationFrame(frame);
    };
    requestAnimationFrame(frame);
  }, covered);
}

async function stopSampling(page: Page): Promise<{ frames: number; toastFrames: number; hits: string[]; escapes: string[]; tops: number[] }> {
  return page.evaluate(() => {
    const state = (window as unknown as { __sampling: { frames: number; toastFrames: number; hits: string[]; escapes: string[]; tops: number[]; running: boolean } }).__sampling;
    state.running = false;
    return { frames: state.frames, toastFrames: state.toastFrames, hits: state.hits, escapes: state.escapes, tops: state.tops };
  });
}

async function box(page: Page, selector: string): Promise<Box> {
  const value = await page.locator(selector).first().boundingBox();
  if (value === null) throw new Error(`${selector} is not rendered`);
  return value;
}

async function noSidewaysScroll(page: Page, width: number): Promise<void> {
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
}

// Where the toast stands follows the room the band has: beside the tabs from 52rem of band, in a row under them
// below it on a screen 48em or wider (1280x800 beside the form, 768x1024), fixed at the foot of a phone's screen.
// 1024 px has the panel open beside the gallery, so its band is as narrow as at 1280 px.
const places: Record<number, string> = { 1440: "band", 1280: "row", 1024: "row", 768: "row", 390: "foot" };
for (const viewport of [desktop, phone, { width: 1280, height: 800 }, { width: 1024, height: 768 }, { width: 768, height: 1024 }]) {
  const touch = viewport === phone;
  test.describe(`notices at ${viewport.width}x${viewport.height}`, () => {
    test.use({ viewport, hasTouch: touch });

    test("three moves to the trash in the viewer share one toast beside the controls that never covers the image, whose Undo brings all three back", async ({ page }) => {
      const tile = page.getByRole("button", { name: "done-12 succeeded, anime · 1girl, smile, view details", exact: true });
      if (touch) await tile.tap();
      else await tile.click();
      const viewer = page.getByRole("dialog", { name: "Image viewer" });
      const image = viewer.locator("img.gallery-viewer__picture");
      await expect(image).toBeVisible();
      const canvas = await box(page, ".gallery-viewer__canvas");
      await startSampling(page, ".gallery-viewer__canvas, img.gallery-viewer__picture, .gallery-viewer__header, .gallery-viewer__handle");
      for (const [step, shown] of [[1, "done-11"], [2, "done-10"], [3, "done-9"]] as const) {
        if (!touch && step === 2) {
          // By the button once, which keeps focus through the move.
          const move = viewer.getByRole("button", { name: "Move to trash", exact: true });
          await move.focus();
          await page.keyboard.press("Enter");
          await expect(viewer.getByText(`Job ${shown}`, { exact: true })).toBeVisible();
          await viewer.locator(".gallery-viewer__content").focus();
        } else {
          await page.keyboard.press("Delete");
        }
        await expect(viewer.getByText(`Job ${shown}`, { exact: true })).toBeVisible();
        await expect(viewer.getByText(`1 / ${12 - step}`, { exact: true })).toBeVisible();
        await expect(viewer.locator(".undo-toast")).toContainText(step === 1 ? "1 job moved to the trash" : `${step} jobs moved to the trash`);
        await expect(image).toBeVisible();
        // The canvas keeps its size and place with the toast shown.
        expect(await box(page, ".gallery-viewer__canvas")).toEqual(canvas);
      }
      const sampled = await stopSampling(page);
      expect(sampled.hits).toEqual([]);
      expect(sampled.tops).toHaveLength(1);
      expect(sampled.toastFrames).toBeGreaterThan(0);
      const toast = viewer.locator(".undo-toast");
      await expect(toast).toHaveCount(1);
      await expect(toast).toHaveText(/3 jobs moved to the trash/);
      // The toast is in the row of Previous and Next, above the canvas, and no label in it is cut off.
      const toastBox = await box(page, ".gallery-viewer__undo .undo-toast");
      expect(toastBox.y + toastBox.height).toBeLessThanOrEqual(canvas.y);
      const cut = await toast.evaluate((element) => Array.from(element.querySelectorAll<HTMLElement>("p, .mantine-Button-label"))
        .filter((part) => part.scrollWidth > part.clientWidth + 1).map((part) => part.textContent));
      expect(cut).toEqual([]);
      await noSidewaysScroll(page, viewport.width);
      const undo = toast.getByRole("button", { name: "Undo" });
      if (touch) await undo.tap();
      else await undo.click();
      await expect(toast).toHaveCount(0);
      // All three are back in their places, before the image still shown.
      await expect(viewer.getByText("4 / 12", { exact: true })).toBeVisible();
      await expect(viewer.getByText("Job done-9", { exact: true })).toBeVisible();
      for (const shown of ["done-10", "done-11", "done-12"]) {
        await viewer.locator(".gallery-viewer__content").focus();
        await page.keyboard.press("ArrowLeft");
        await expect(viewer.getByText(`Job ${shown}`, { exact: true })).toBeVisible();
      }
      expect(await box(page, ".gallery-viewer__canvas")).toEqual(canvas);
      expect(sent).toEqual(["POST /jobs/done-12/trash", "POST /jobs/done-11/trash", "POST /jobs/done-10/trash", "POST /jobs/batch restore done-12,done-11,done-10"]);
    });

    for (const view of ["All jobs", "Notices"] as const) {
      // Beside the tabs, in the views band, where it is wide enough (1440x900), the toast covers no tile and no
      // album card; where it is not, as on a phone, it is fixed at the foot of the screen, above the Create button
      // and the selection bar, covering neither nor the tile focus moved to, and a tile for the seconds it shows.
      // At both sizes it covers neither the tabs nor their menu, and the grid never moves.
      const name = touch ? "covers neither the selection bar, the Create button, the tabs nor the tile focus moved to" : "covers no tile, no album card, not the selection bar and not the Create button";
      test(`moves to the trash from tiles in ${view} share one toast that ${name}`, async ({ page }) => {
        if (view !== "All jobs") {
          const albums = page.locator(".gallery-view-tab--albums");
          if (touch) await albums.tap();
          else await albums.click();
          const card = page.locator(".gallery-album-card__open").filter({ hasText: "Notices" });
          if (touch) await card.tap();
          else await card.click();
          await expect(page.getByRole("region", { name: "Album images" }).locator(".gallery-tile")).toHaveCount(8);
        }
        const grid = page.getByRole("region", { name: view === "All jobs" ? "All jobs grid" : "Album images" });
        // A tile at the end of the grid is selected, so the selection bar shows throughout.
        const press = async (locator: ReturnType<Page["locator"]>) => (touch ? locator.tap() : locator.click());
        await press(page.getByRole("button", { name: "Select", exact: true }));
        await press(grid.locator(".gallery-tile").last().getByRole("checkbox"));
        await expect(page.locator(".gallery-selection-bar")).toBeVisible();
        await startSampling(page, touch
          ? ".gallery-selection-bar, .studio-create-button, .gallery-view-tab, .gallery-view-more"
          : ".gallery-tile, .gallery-album-card, .gallery-selection-bar, .studio-create-button, .gallery-view-tab, .gallery-view-more");
        const ids = ["done-12", "done-11", "done-10"];
        for (const [step, id] of ids.entries()) {
          const more = grid.getByRole("button", { name: view === "All jobs" ? `More actions for job ${id}` : `More actions for image 1 of job ${id}` });
          await more.scrollIntoViewIfNeeded();
          await press(more);
          await press(page.getByRole("menu").getByRole("menuitem", { name: /^Move (job )?to trash/ }));
          await expect(page.locator(".undo-toast")).toContainText(step === 0 ? "1 job moved to the trash" : `${step + 1} jobs moved to the trash`);
          // Focus went to the next tile, which the toast leaves uncovered.
          const next = await page.evaluate(() => {
            const tile = document.activeElement?.closest(".gallery-tile");
            const toast = document.querySelector(".undo-toast");
            if (!tile || !toast) return null;
            const band = document.querySelector(".gallery-views")!.getBoundingClientRect().bottom;
            if (toast.closest(".gallery-views") === null) {
              // At the foot the toast lies over tiles in general; the tile focus moved to must be clear of it.
              const f = tile.getBoundingClientRect();
              const g = toast.getBoundingClientRect();
              return f.left < g.right && g.left < f.right && f.top < g.bottom && g.top < f.bottom;
            }
            const p = tile.getBoundingClientRect();
            const q = toast.getBoundingClientRect();
            // Only the part of the tile below the sticky band is on screen.
            return p.left < q.right && q.left < p.right && Math.max(p.top, band) < p.bottom && Math.max(p.top, band) < q.bottom && q.top < p.bottom;
          });
          expect(next).toBe(false);
        }
        const sampled = await stopSampling(page);
        expect(sampled.toastFrames).toBeGreaterThan(0);
        expect(sampled.hits).toEqual([]);
        expect(sampled.escapes).toEqual([]);
        // The grid never moved while the moves ran, their progress showed and the toast came.
        expect(sampled.tops).toHaveLength(1);
        await expect(page.locator(".undo-toast")).toHaveCount(1);
        await expect(page.locator(".gallery-notices")).toHaveAttribute("data-place", places[viewport.width]!);
        await noSidewaysScroll(page, viewport.width);
        await press(page.locator(".undo-toast").getByRole("button", { name: "Undo" }));
        await expect(page.locator(".undo-toast")).toHaveCount(0);
        for (const id of ids) await expect(grid.locator(`[data-tile-key*="${id}"]`)).toHaveCount(1);
      });
    }
  });
}
