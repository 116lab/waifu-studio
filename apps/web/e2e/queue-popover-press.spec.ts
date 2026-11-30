import { expect, test as base, type Page } from "@playwright/test";
import { activeJobs, albumWith, CREATE_OPEN_KEY, finishedJobs, mockApi, networkSettled, openAllJobs } from "./fixtures";

// How many jobs are active, so the popover holds that many rows: a short one leaves the toolbar and the form clear.
const test = base.extend<{ activeCount: number }>({ activeCount: [3, { option: true }] });

// Enough jobs and albums that the gallery scrolls.
let unmocked: string[] = [];

test.beforeEach(async ({ page, baseURL, activeCount }) => {
  if (baseURL === undefined) throw new Error("The Playwright config must set baseURL");
  unmocked = await mockApi(page, new URL(baseURL).origin, {
    active: activeJobs(activeCount), finished: finishedJobs(24),
    albums: Array.from({ length: 40 }, (_, index) => albumWith(`album-${index}`, `Album ${index}`, [])),
  });
  await page.goto("/");
  await openAllJobs(page);
  await expect(page.getByTestId("queue-badge")).toHaveText(String(activeCount));
  await expect(page.getByRole("region", { name: "All jobs grid" }).locator(".gallery-tile")).toHaveCount(24);
  await page.waitForLoadState("networkidle");
});

test.afterEach(() => {
  expect(unmocked, "every request is a dev server asset or has a fixture").toEqual([]);
});

/**
 * Closes the Create panel and loads the page again. Open, the panel narrows the gallery, whose thumbnail slider then
 * lies under the popover; with the gallery as wide as the page the slider is clear of it, as it was beside the form. The
 * wider grid ends nearer the bottom, so the next page is asked for by itself and never answered: the wait ignores it.
 */
async function withoutPanel(page: Page): Promise<void> {
  await page.evaluate((key) => window.localStorage.setItem(key, "false"), CREATE_OPEN_KEY);
  await page.reload();
  await openAllJobs(page);
  await expect(page.getByRole("region", { name: "All jobs grid" }).locator(".gallery-tile")).toHaveCount(24);
  await networkSettled(page);
}

type Mover = "window" | "gallery" | "create";

/** Where every box that can scroll the page has scrolled to. */
async function scrolled(page: Page): Promise<Record<Mover, number>> {
  return page.evaluate(() => ({
    window: window.scrollY,
    gallery: document.querySelector<HTMLElement>(".studio-gallery-column")?.scrollTop ?? 0,
    create: document.querySelector<HTMLElement>(".generate-panel__fields")?.scrollTop ?? 0,
  }));
}

/** The centre of an element, and the badge's popover open over the page. */
async function centre(page: Page, selector: string): Promise<{ x: number; y: number }> {
  const box = (await page.locator(selector).first().boundingBox())!;
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
}

async function openPopover(page: Page): Promise<void> {
  await page.getByTestId("queue-badge").tap();
  await expect(page.getByRole("dialog", { name: "Active jobs" })).toBeVisible();
}

/** A finger drag up from (x, y) by `distance` px, as touch events the browser scrolls by. */
async function swipeUp(page: Page, x: number, y: number, distance: number): Promise<void> {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y }] });
  for (let step = 1; step <= 20; step++) {
    await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x, y: y - (distance * step) / 20 }] });
    await page.waitForTimeout(16);
  }
  await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
}

const closed = async (page: Page) => {
  await expect(page.getByRole("dialog", { name: "Active jobs" })).toBeHidden();
  await expect(page.getByTestId("queue-badge")).toBeFocused();
};

test.describe("a tap outside the queue popover on a control that acts on the press, at 1440x900 by touch", () => {
  test.use({ viewport: { width: 1440, height: 900 }, hasTouch: true, activeCount: 0 });

  test("leaves the thumbnail slider where it was", async ({ page }) => {
    await withoutPanel(page);
    const slider = page.getByRole("slider", { name: "Thumbnail size" });
    const before = await slider.getAttribute("aria-valuenow");
    await openPopover(page);
    // On the track, near its far end, where a press moves the thumb a long way; the thumb itself is 16 px.
    const track = (await page.locator(".mantine-Slider-root").boundingBox())!;
    await page.touchscreen.tap(track.x + track.width * 0.95, track.y + track.height / 2);
    await closed(page);
    await expect(slider).toHaveAttribute("aria-valuenow", before!);
  });

  test("focuses nothing in the prompt, and focus is on the badge", async ({ page }) => {
    // The search field lies under the popover, which is as wide as it is; the prompt, on the form, does not.
    const field = page.getByRole("textbox", { name: "Prompt" });
    await expect(field).toBeVisible();
    await openPopover(page);
    // Focus goes back to the badge when the click is swallowed, which would hide a field that took it at the
    // press, so every focus the field gets is recorded.
    await page.evaluate(() => {
      const seen = window as unknown as { focused: string[] };
      seen.focused = [];
      document.addEventListener("focusin", (event) => seen.focused.push((event.target as Element).tagName), true);
    });
    const box = (await field.boundingBox())!;
    await page.touchscreen.tap(box.x + box.width / 2, box.y + box.height / 2);
    await closed(page);
    await expect(field).not.toBeFocused();
    expect(await page.evaluate(() => (window as unknown as { focused: string[] }).focused), "the press focused something under the finger").not.toContain("TEXTAREA");
  });

  test("lets a vertical swipe that starts outside scroll the one box under it natively", async ({ page }) => {
    await openPopover(page);
    const before = await scrolled(page);
    const start = await centre(page, ".gallery-main");
    await swipeUp(page, start.x, Math.min(start.y, 700), 400);
    await expect.poll(async () => (await scrolled(page)).gallery).toBeGreaterThan(before.gallery);
    await page.waitForTimeout(400);
    const after = await scrolled(page);
    for (const other of ["window", "create"] as const) expect(after[other], `${other} moved with the swipe`).toBe(before[other]);
    // The press closed the popover, and no click followed the swipe to do anything else.
    await expect(page.getByRole("dialog", { name: "Active jobs" })).toBeHidden();
    await expect(page.getByRole("dialog", { name: "Image viewer" })).toHaveCount(0);
  });
});

test.describe("a tap outside the queue popover on a control that acts on the press, at 390x844 by touch", () => {
  // Every control that acts on its press lies under the popover here, which spans the width, so only the swipe is tried.
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, activeCount: 0 });

  test("lets a vertical swipe that starts outside scroll the window natively, and nothing else", async ({ page }) => {
    await openPopover(page);
    const before = await scrolled(page);
    await swipeUp(page, 195, 600, 400);
    await expect.poll(async () => (await scrolled(page)).window).toBeGreaterThan(before.window);
    await page.waitForTimeout(400);
    const after = await scrolled(page);
    for (const other of ["gallery", "create"] as const) expect(after[other], `${other} moved with the swipe`).toBe(before[other]);
    await expect(page.getByRole("dialog", { name: "Image viewer" })).toHaveCount(0);
  });
});

test.describe("a press on the popover's own controls and the page with a mouse at 1440x900", () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  test("a mouse press on the slider still moves it, and the popover closes as before", async ({ page }) => {
    await withoutPanel(page);
    const slider = page.getByRole("slider", { name: "Thumbnail size" });
    const before = Number(await slider.getAttribute("aria-valuenow"));
    await page.getByTestId("queue-badge").click();
    await expect(page.getByRole("dialog", { name: "Active jobs" })).toBeVisible();
    const box = (await slider.boundingBox())!;
    await page.mouse.click(box.x + box.width * 0.95, box.y + box.height / 2);
    await expect(page.getByRole("dialog", { name: "Active jobs" })).toBeHidden();
    expect(Number(await slider.getAttribute("aria-valuenow"))).toBeGreaterThan(before);
  });
});

test.describe("a tap on the queue popover's own controls by touch at 390x844", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

  test("is untouched: a row's checkbox is ticked and the popover stays open", async ({ page }) => {
    await openPopover(page);
    const popover = page.getByRole("dialog", { name: "Active jobs" });
    const box = popover.getByRole("checkbox").first();
    await box.tap();
    await expect(box).toBeChecked();
    await expect(popover).toBeVisible();
  });
});

// Why the slider presses above unpin the panel: with it pinned the open popover covers the thumbnail slider at the two
// widths below, so a press on the slider is a press inside the popover, not outside it. The prompt, on the panel below the
// popover, is what a pinned page leaves to press outside it, which the touch case above uses.
for (const viewport of [{ width: 1184, height: 800 }, { width: 1440, height: 900 }]) {
  test.describe(`the open popover with the panel pinned at ${viewport.width}x${viewport.height}`, () => {
    test.use({ viewport, activeCount: 0 });

    test("covers the thumbnail slider, so a press on it is not outside the popover", async ({ page }) => {
      await page.getByTestId("queue-badge").click();
      const popover = (await page.getByTestId("queue-popover").boundingBox())!;
      const slider = (await page.locator(".mantine-Slider-root").boundingBox())!;
      const overlap = slider.x < popover.x + popover.width && popover.x < slider.x + slider.width
        && slider.y < popover.y + popover.height && popover.y < slider.y + slider.height;
      expect(overlap).toBe(true);
    });
  });
}
