import { expect, test, type Locator, type Page } from "@playwright/test";
import { CLICK_SWALLOW_MS } from "../src/components/queue/queuePopoverTiming";
import { activeJobs, finishedJobs, mockApi, openAllJobs } from "./fixtures";

type Box = { x: number; y: number; width: number; height: number };

let unmocked: string[] = [];

test.beforeEach(async ({ page, baseURL }) => {
  if (baseURL === undefined) throw new Error("The Playwright config must set baseURL");
  unmocked = await mockApi(page, new URL(baseURL).origin, { active: activeJobs(3), finished: finishedJobs(9) });
  await page.goto("/");
  await openAllJobs(page);
  await expect(page.getByTestId("queue-badge")).toHaveText("3");
  await expect(page.getByRole("region", { name: "All jobs grid" }).locator(".gallery-tile")).toHaveCount(9);
});

test.afterEach(() => {
  expect(unmocked, "every request is a dev server asset or has a fixture").toEqual([]);
});

async function box(locator: Locator): Promise<Box> {
  const value = await locator.boundingBox();
  if (value === null) throw new Error("not rendered");
  return value;
}

function overlaps(a: Box, b: Box): boolean {
  return a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;
}

/** The centre of the first gallery tile in the viewport that the popover does not cover. */
async function tileOutside(page: Page, popover: Locator): Promise<{ name: string; x: number; y: number }> {
  const covered = await box(popover);
  const viewport = page.viewportSize()!;
  for (const tile of await page.getByRole("region", { name: "All jobs grid" }).locator(".gallery-tile-action").all()) {
    const tileBox = await box(tile);
    const x = tileBox.x + tileBox.width / 2;
    const y = tileBox.y + tileBox.height / 2;
    if (!overlaps(tileBox, covered) && y > 0 && y < viewport.height && x > 0 && x < viewport.width) {
      return { name: (await tile.getAttribute("aria-label"))!, x, y };
    }
  }
  throw new Error("no tile lies outside the popover");
}

for (const run of [
  { name: "390x844", use: { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true } },
  { name: "1440x900", use: { viewport: { width: 1440, height: 900 }, hasTouch: true } },
]) {
  test.describe(`the queue popover by touch at ${run.name}`, () => {
    test.use(run.use);

    test("a tap outside it on a tile only closes it, opens no viewer, and nothing lies over the page", async ({ page }) => {
      const badge = page.getByTestId("queue-badge");
      await badge.tap();
      const popover = page.getByRole("dialog", { name: "Active jobs" });
      await expect(popover).toBeVisible();
      await expect(popover.getByText("Active jobs", { exact: true })).toBeFocused();
      // The tile is the topmost element at the finger's point: no overlay covers the page.
      expect(await page.locator(".studio-queue-popover__overlay").count()).toBe(0);
      const tile = await tileOutside(page, popover);
      expect(await page.evaluate(({ x, y }) => document.elementFromPoint(x, y)?.closest(".gallery-tile-action")?.getAttribute("aria-label"), tile)).toBe(tile.name);

      await page.touchscreen.tap(tile.x, tile.y);
      await expect(popover).toBeHidden();
      await expect(badge).toBeFocused();
      // The click that followed the tap went nowhere: wait out any late one, then look.
      await page.waitForTimeout(600);
      await expect(page.getByRole("dialog", { name: "Image viewer" })).toHaveCount(0);
      // The next tap at the same point is an ordinary one and opens the tile.
      await page.touchscreen.tap(tile.x, tile.y);
      await expect(page.getByRole("dialog", { name: "Image viewer" })).toBeVisible();
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(run.use.viewport.width);
    });
  });
}

test.describe("the queue popover by touch at 1440x900, then a tap after a press that sends no click", () => {
  test.use({ viewport: { width: 1440, height: 900 }, hasTouch: true });

  test("a tap on a tile straight after a drag over a control that handles its own touch opens it, as the swallowing ended with the next press", async ({ page }) => {
    // The swallowing's wait is made too long to end within the test, so only the next press can end it and the
    // result does not depend on how fast the two touches follow one another. The delay is the app's own constant,
    // and the test counts the waits it stretched and every click on the page, so that neither a changed delay nor
    // a press that starts to send a click can leave it passing without exercising the release.
    await page.evaluate((swallow) => {
      const original = window.setTimeout;
      const seen = window as unknown as { stretched: number; clicks: string[] };
      seen.stretched = 0;
      seen.clicks = [];
      window.setTimeout = ((handler: TimerHandler, delay?: number, ...rest: unknown[]) => {
        if (delay === swallow) seen.stretched += 1;
        return original(handler, delay === swallow ? 600_000 : delay, ...rest);
      }) as typeof window.setTimeout;
      document.addEventListener("click", (event) => seen.clicks.push((event.target as Element).className.toString()), true);
    }, CLICK_SWALLOW_MS);
    await page.getByTestId("queue-badge").tap();
    const popover = page.getByRole("dialog", { name: "Active jobs" });
    await expect(popover).toBeVisible();
    const tiles = await page.getByRole("region", { name: "All jobs grid" }).locator(".gallery-tile-action").all();
    const second = await box(tiles[1]!);
    // The tap that opened the popover sent its click to the badge; only what follows is looked at.
    await page.evaluate(() => { (window as unknown as { clicks: string[] }).clicks.length = 0; });

    // A control that handles its own touch, as a drawing pad does: `touch-action: none`, so the browser neither
    // scrolls nor cancels the pointer, and a drag past the tap slop sends no click. The page has no such control.
    await page.evaluate(() => {
      const pad = document.createElement("div");
      pad.id = "pad";
      pad.style.cssText = "position: fixed; left: 20px; bottom: 20px; width: 160px; height: 160px; touch-action: none; background: #888; z-index: 5;";
      document.body.append(pad);
    });
    const pad = await box(page.locator("#pad"));
    const cdp = await page.context().newCDPSession(page);
    const at = { x: pad.x + 40, y: pad.y + pad.height / 2 };
    await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [at] });
    for (let step = 1; step <= 5; step++) await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x: at.x + step * 16, y: at.y }] });
    await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    await expect(popover).toBeHidden();
    await page.waitForTimeout(200);
    expect(await page.evaluate(() => (window as unknown as { clicks: string[] }).clicks), "a click followed the drag").toEqual([]);
    expect(await page.evaluate(() => (window as unknown as { stretched: number }).stretched), "the swallowing's wait was not stretched").toBeGreaterThan(0);
    await expect(page.getByRole("dialog", { name: "Image viewer" })).toHaveCount(0);

    // Chromium's gesture detection ignores a tap that comes soon after a drag, whatever the page does; this
    // is not the swallowing's wait, which is stretched above. The click that follows is the app's to take or not.
    await page.waitForTimeout(1200);
    // The next tap is an ordinary one.
    await page.touchscreen.tap(second.x + second.width / 2, second.y + second.height / 2);
    await expect(page.getByRole("dialog", { name: "Image viewer" })).toBeVisible();
  });
});

for (const run of [
  { name: "390x844", use: { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true } },
  { name: "1440x900", use: { viewport: { width: 1440, height: 900 }, hasTouch: true } },
]) {
  test.describe(`the queue popover by a mouse on a touch screen at ${run.name}`, () => {
    test.use(run.use);

    test("a click outside it on a tile closes it and opens that tile's viewer, for only a finger's tap is swallowed", async ({ page }) => {
      await page.getByTestId("queue-badge").tap();
      const popover = page.getByRole("dialog", { name: "Active jobs" });
      await expect(popover).toBeVisible();
      const tile = await tileOutside(page, popover);
      await page.mouse.click(tile.x, tile.y);
      await expect(popover).toBeHidden();
      await expect(page.getByRole("dialog", { name: "Image viewer" })).toBeVisible();
    });
  });
}

test.describe("the queue popover with a mouse at 1440x900", () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  test("a click outside it on a tile closes it and opens that tile's viewer", async ({ page }) => {
    await page.getByTestId("queue-badge").click();
    const popover = page.getByRole("dialog", { name: "Active jobs" });
    await expect(popover).toBeVisible();
    const tile = await tileOutside(page, popover);
    await page.mouse.click(tile.x, tile.y);
    await expect(popover).toBeHidden();
    await expect(page.getByRole("dialog", { name: "Image viewer" })).toBeVisible();
  });
});
