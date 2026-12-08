import { expect, test, type Locator } from "@playwright/test";
import { activeJobs, finishedJobs, mockApi, openAllJobs } from "./fixtures";

type Box = { x: number; y: number; width: number; height: number };

let unmocked: string[] = [];

async function box(locator: Locator): Promise<Box> {
  const value = await locator.boundingBox();
  if (value === null) throw new Error("not rendered");
  return value;
}

/** Whether a button's whole label is in view: its content fits its own box. */
function labelFits(button: Locator): Promise<boolean> {
  return button.evaluate((element) => {
    const label = element.querySelector<HTMLElement>(".mantine-Button-label") ?? element;
    const range = document.createRange();
    range.selectNodeContents(label);
    const text = range.getBoundingClientRect();
    const frame = element.getBoundingClientRect();
    return label.scrollWidth <= label.clientWidth + 0.5 && text.left >= frame.left - 0.5 && text.right <= frame.right + 0.5;
  });
}

for (const run of [
  { name: "390x844 by touch in English", locale: "en-US", touch: true, viewport: { width: 390, height: 844 }, details: "Details", cancel: "Cancel generation" },
  { name: "390x844 by touch in Traditional Chinese", locale: "zh-TW", touch: true, viewport: { width: 390, height: 844 }, details: "詳細資料", cancel: "取消生成" },
  { name: "1440x900 with a mouse", locale: "en-US", touch: false, viewport: { width: 1440, height: 900 }, details: "Details", cancel: "Cancel generation" },
]) {
  test.describe(`the queue popover's row actions at ${run.name}`, () => {
    test.use({ viewport: run.viewport, locale: run.locale, hasTouch: run.touch, isMobile: run.touch });

    test.beforeEach(async ({ page, baseURL }) => {
      if (baseURL === undefined) throw new Error("The Playwright config must set baseURL");
      unmocked = await mockApi(page, new URL(baseURL).origin, { active: activeJobs(3), finished: finishedJobs(3) });
      await page.goto("/");
      await openAllJobs(page);
      await expect(page.getByTestId("queue-badge")).toHaveText("3");
    });

    test.afterEach(() => {
      expect(unmocked, "every request is a dev server asset or has a fixture").toEqual([]);
    });

    test("show Details and Cancel generation whole, inside the popover, as touch targets on a phone", async ({ page }) => {
      const badge = page.getByTestId("queue-badge");
      if (run.touch) await badge.tap(); else await badge.click();
      const popover = page.getByTestId("queue-popover");
      await expect(popover).toBeVisible();
      const popoverBox = await box(popover);
      const rows = popover.locator("[data-popover-row]");
      await expect(rows).toHaveCount(3);
      for (const row of await rows.all()) {
        const rowId = await row.getAttribute("data-popover-row");
        const buttons = [
          { name: "Details", locator: row.locator("button[aria-expanded]") },
          { name: "Cancel generation", locator: row.getByRole("button", { name: run.cancel, exact: true }) },
        ];
        for (const { name, locator } of buttons) {
          await expect(locator, `${rowId} ${name}`).toBeVisible();
          expect(await labelFits(locator), `${rowId} ${name} label whole`).toBe(true);
          const frame = await box(locator);
          expect(frame.x, `${rowId} ${name} left`).toBeGreaterThanOrEqual(popoverBox.x - 0.5);
          expect(frame.x + frame.width, `${rowId} ${name} right`).toBeLessThanOrEqual(popoverBox.x + popoverBox.width + 0.5);
          if (run.touch) expect(frame.height, `${rowId} ${name} height`).toBeGreaterThanOrEqual(36);
        }
        await expect(row.locator("button[aria-expanded]")).toHaveText(run.details);
        await expect(row.getByRole("button", { name: run.cancel, exact: true })).toHaveText(run.cancel);
      }
      const list = popover.locator(".studio-queue-popover__list");
      expect(await list.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(run.viewport.width);
      // An expanded row keeps the checkbox level with its prompt, not in the middle of the details.
      const queued = rows.nth(1);
      await queued.locator("button[aria-expanded]").evaluate((element: HTMLElement) => element.click());
      await expect(queued.locator(".studio-queue-popover__details")).toBeVisible();
      const [boxPrompt, boxSelect, boxDetails] = await Promise.all([
        box(queued.locator(".studio-queue-popover__prompt")), box(queued.getByRole("checkbox")), box(queued.locator(".studio-queue-popover__details")),
      ]);
      expect(Math.abs(boxSelect.y - boxPrompt.y), "checkbox level with the prompt").toBeLessThanOrEqual(12);
      expect(boxSelect.y + boxSelect.height, "checkbox above the details").toBeLessThanOrEqual(boxDetails.y + 0.5);
      // An expanded row keeps them whole too.
      await rows.first().locator("button[aria-expanded]").evaluate((element: HTMLElement) => element.click());
      expect(await labelFits(rows.first().getByRole("button", { name: run.cancel, exact: true }))).toBe(true);
      expect(await labelFits(rows.first().locator("button[aria-expanded]"))).toBe(true);
    });
  });
}
