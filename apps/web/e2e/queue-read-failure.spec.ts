import { expect, test, type Locator, type Page } from "@playwright/test";
import { activeJobs, mockApi, openAllJobs } from "./fixtures";

// A queue that cannot be read says so once, in the queue popover, and by a warning on the top bar's badge;
// the Create form never hears of it: it only submits. Both go once the restore, tried again on each poll, works.
const runs = [
  { name: "1440x900 with the Create panel closed", use: { viewport: { width: 1440, height: 900 } }, touch: false, opener: "open-create-panel" },
  { name: "390x844 by touch with the Create drawer shut", use: { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true }, touch: true, opener: "open-create-drawer" },
];

let unmocked: string[] = [];

test.afterEach(() => {
  expect(unmocked, "every request is a dev server asset or has a fixture").toEqual([]);
});

const badge = (page: Page): Locator => page.getByTestId("queue-badge");

for (const run of runs) {
  test.describe(`a queue that cannot be read at ${run.name}`, () => {
    test.use(run.use);

    const press = async (locator: Locator): Promise<void> => {
      if (run.touch) await locator.tap();
      else await locator.click();
    };

    test("shows one line in the popover until a read works, and nothing in the form", async ({ page, baseURL }) => {
      if (baseURL === undefined) throw new Error("The Playwright config must set baseURL");
      unmocked = await mockApi(page, new URL(baseURL).origin, { active: activeJobs(2), createOpen: false });
      let refuse = true;
      await page.route(/\/jobs\?(?=.*active=true)/, async (route) => {
        if (route.request().method() !== "GET" || !refuse) return route.fallback();
        return route.fulfill({ status: 503, json: { detail: { errors: ["Queue unavailable."] } } });
      });
      await page.goto("/");
      await openAllJobs(page);

      // The badge warns and says why, in words, while the popover stays shut.
      await expect(badge(page)).toHaveAttribute("aria-label", "Generation queue: could not be read");
      await expect(badge(page)).toHaveAttribute("data-unreadable", "true");
      const colour = await badge(page).evaluate((element) => getComputedStyle(element).color);
      expect(colour).toMatch(/^rgb\((2[0-9]{2}|1[5-9][0-9]), \d+, \d+\)$/);
      await expect(page.getByRole("dialog", { name: "Active jobs" })).toHaveCount(0);

      await press(badge(page));
      const popover = page.getByRole("dialog", { name: "Active jobs" });
      await expect(popover).toBeVisible();
      const notice = popover.getByRole("alert");
      await expect(notice).toHaveText("Could not read the queue: Queue unavailable.");
      await expect(popover).not.toContainText("Nothing is generating");
      const viewport = page.viewportSize()!;
      const box = (await popover.boundingBox())!;
      expect(box.x).toBeGreaterThanOrEqual(-0.5);
      expect(box.x + box.width).toBeLessThanOrEqual(viewport.width + 0.5);
      expect(box.y + box.height).toBeLessThanOrEqual(viewport.height + 0.5);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);

      // The form, opened now, has no alert of its own: the queue's is the page's only one.
      await page.keyboard.press("Escape");
      await expect(popover).toBeHidden();
      await press(page.getByTestId(run.opener));
      await expect(page.locator("form")).toBeVisible();
      await expect(page.locator("form").getByRole("alert")).toHaveCount(0);
      await expect(page.locator("form").getByText("Queue unavailable.")).toHaveCount(0);

      // The restore is tried again on each poll: once the api answers, the badge counts the jobs and the line goes,
      // with no reload. The restore alone reads the list while no job is held, so a successful retry shows both jobs.
      refuse = false;
      await expect(badge(page)).toHaveText("2", { timeout: 10_000 });
      await expect(badge(page)).not.toHaveAttribute("data-unreadable", "true");
      await expect(badge(page)).toHaveAttribute("aria-label", "Generation queue: 2 active jobs");
      if (!run.touch) {
        await press(badge(page));
        await expect(page.getByRole("dialog", { name: "Active jobs" }).getByRole("alert")).toHaveCount(0);
      }
    });

    test("a job whose own read keeps failing leaves the alert in place across polls while the list read works", async ({ page, baseURL }) => {
      if (baseURL === undefined) throw new Error("The Playwright config must set baseURL");
      unmocked = await mockApi(page, new URL(baseURL).origin, { active: activeJobs(2), createOpen: false });
      // The restore lists both jobs; once the badge counts them, every list read leaves active-1 out, so it is read on its own, and that read fails.
      let omit = false;
      await page.route(/\/jobs\?(?=.*active=true)/, async (route) => {
        if (route.request().method() !== "GET") return route.fallback();
        if (!omit) return route.fallback();
        return route.fulfill({ json: activeJobs(2).filter((job) => job.id !== "active-1") });
      });
      let ownReads = 0;
      await page.route("**/jobs/active-1", async (route) => {
        if (route.request().method() !== "GET") return route.fallback();
        ownReads += 1;
        return route.fulfill({ status: 500, json: { detail: { errors: ["History unavailable."] } } });
      });
      await page.goto("/");
      await openAllJobs(page);
      await expect(badge(page)).toHaveText("2");
      omit = true;
      await press(badge(page));
      const popover = page.getByRole("dialog", { name: "Active jobs" });
      const notice = popover.getByRole("alert");
      await expect(notice).toHaveText("Could not read the queue: History unavailable.");

      // From here the notice is watched for any change to its nodes, text or role; the alert element is kept to see it is the same one.
      await popover.locator(".studio-queue-popover__notice").evaluate((element) => {
        const w = window as unknown as { __noticeChanges: number; __noticeNode: Element | null };
        w.__noticeChanges = 0;
        w.__noticeNode = element;
        new MutationObserver((records) => { w.__noticeChanges += records.length; })
          .observe(element, { subtree: true, childList: true, characterData: true, attributes: true });
      });
      const readsBefore = ownReads;
      await expect.poll(() => ownReads - readsBefore, { timeout: 15_000 }).toBeGreaterThanOrEqual(3);
      await expect(notice).toHaveText("Could not read the queue: History unavailable.");
      const changes = await page.evaluate(() => (window as unknown as { __noticeChanges: number }).__noticeChanges);
      expect(changes, "mutations of the notice over three polls").toBe(0);
      expect(await popover.locator(".studio-queue-popover__notice").evaluate((element) => (window as unknown as { __noticeNode: Element }).__noticeNode === element)).toBe(true);
      await expect(notice).toHaveCount(1);
      await expect(badge(page)).toHaveAttribute("data-unreadable", "true");
    });
  });
}
