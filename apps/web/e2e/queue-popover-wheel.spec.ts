import { expect, test, type Page } from "@playwright/test";
import { activeJobs, albumWith, finishedJobs, mockApi, openAllJobs } from "./fixtures";

// Enough jobs and albums that the gallery and the Create panel each scroll.
let unmocked: string[] = [];

test.beforeEach(async ({ page, baseURL }) => {
  if (baseURL === undefined) throw new Error("The Playwright config must set baseURL");
  unmocked = await mockApi(page, new URL(baseURL).origin, {
    active: activeJobs(3), finished: finishedJobs(24),
    albums: Array.from({ length: 40 }, (_, index) => albumWith(`album-${index}`, `Album ${index}`, [])),
  });
  await page.goto("/");
  await openAllJobs(page);
  await expect(page.getByTestId("queue-badge")).toHaveText("3");
  await expect(page.getByRole("region", { name: "All jobs grid" }).locator(".gallery-tile")).toHaveCount(24);
  await page.waitForLoadState("networkidle");
});

test.afterEach(() => {
  expect(unmocked, "every request is a dev server asset or has a fixture").toEqual([]);
});

type Mover = "window" | "gallery" | "create";

/** Where every box that can scroll the page has scrolled to. */
async function scrolled(page: Page): Promise<Record<Mover, number>> {
  return page.evaluate(() => ({
    window: window.scrollY,
    gallery: document.querySelector<HTMLElement>(".studio-gallery-column")?.scrollTop ?? 0,
    create: document.querySelector<HTMLElement>(".generate-panel__fields")?.scrollTop ?? 0,
  }));
}

/** Wheels over an element's middle, at a height below the popover, which fills the top right. */
async function wheelOver(page: Page, selector: string): Promise<void> {
  const box = (await page.locator(selector).first().boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, Math.max(box.y, 0) + Math.min(box.height / 2, 560));
  await page.mouse.wheel(0, 200);
}

/** Over `selector` with the popover open, exactly `mover` scrolls by up to 200 px, limited by its remaining range. */
async function expectOnlyScrolls(page: Page, selector: string, mover: Mover): Promise<void> {
  const before = await scrolled(page);
  const expectedDelta = mover === "window" ? null : await page.evaluate((target) => {
    const element = document.querySelector<HTMLElement>(target === "gallery" ? ".studio-gallery-column" : ".generate-panel__fields");
    if (element === null) throw new Error(`Missing ${target} scroll container`);
    return Math.min(200, element.scrollHeight - element.clientHeight - element.scrollTop);
  }, mover);
  await wheelOver(page, selector);
  await expect.poll(async () => (await scrolled(page))[mover]).toBeGreaterThan(before[mover]);
  // Let any second scroll the wheel might also cause happen, then read every candidate.
  await page.waitForTimeout(400);
  const after = await scrolled(page);
  for (const other of Object.keys(after) as Mover[]) {
    if (other !== mover) expect(after[other], `${other} moved with the wheel over ${selector}`).toBe(before[other]);
  }
  if (expectedDelta !== null) expect(after[mover] - before[mover], `${mover} moved by more than the wheel or its remaining range`).toBeCloseTo(expectedDelta, 0);
}

// The gallery column scrolls from 64em (1024 px); below it the window does, and the Create panel is a drawer.
const cases: { width: number; touch: boolean; over: [string, Mover][] }[] = [
  { width: 1440, touch: true, over: [[".gallery-main", "gallery"], [".generate-panel__fields", "create"]] },
  { width: 1440, touch: false, over: [[".gallery-main", "gallery"], [".generate-panel__fields", "create"]] },
  { width: 1184, touch: true, over: [[".gallery-main", "gallery"]] },
  { width: 1100, touch: true, over: [[".gallery-main", "gallery"]] },
  { width: 1023, touch: true, over: [[".gallery-main", "window"]] },
];

for (const run of cases) {
  test.describe(`a wheel with the queue popover open at ${run.width}x900 ${run.touch ? "by touch" : "with a mouse"}`, () => {
    test.use({ viewport: { width: run.width, height: 900 }, hasTouch: run.touch });

    for (const [selector, mover] of run.over) {
      test(`over ${selector} scrolls the ${mover} and nothing else`, async ({ page }) => {
        const badge = page.getByTestId("queue-badge");
        if (run.touch) await badge.tap(); else await badge.click();
        await expect(page.getByRole("dialog", { name: "Active jobs" })).toBeVisible();
        expect(await page.locator(".studio-queue-popover__overlay").count()).toBe(0);
        await expectOnlyScrolls(page, selector, mover);
      });
    }
  });
}

test.describe("a wheel with the queue popover open at 390x844 by touch", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

  test("scrolls the window once, and the popover, its badge gone from view, closes and gives focus back to the badge", async ({ page }) => {
    const badge = page.getByTestId("queue-badge");
    await badge.tap();
    await expect(page.getByRole("dialog", { name: "Active jobs" })).toBeVisible();
    await page.mouse.move(195, 560);
    await page.mouse.wheel(0, 600);
    await expect.poll(async () => (await scrolled(page)).window).toBe(600);
    await expect(badge).not.toBeInViewport();
    await expect(page.getByRole("dialog", { name: "Active jobs" })).toBeHidden();
    // The badge is off screen, and focus goes back to it without scrolling the page back.
    await expect(badge).toBeFocused();
    await page.waitForTimeout(400);
    expect((await scrolled(page)).window).toBe(600);
    // With nothing over the page, the next tap opens the tile under the finger.
    const tile = page.getByRole("region", { name: "All jobs grid" }).locator(".gallery-tile-action").filter({ has: page.locator("img") }).first();
    await tile.scrollIntoViewIfNeeded();
    await tile.tap();
    await expect(page.getByRole("dialog", { name: "Image viewer" })).toBeVisible();
  });
});
