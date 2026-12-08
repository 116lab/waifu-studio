import { expect, test, type Locator, type Page } from "@playwright/test";
import { activeJobs, mockApi, openAllJobs } from "./fixtures";

// A cancel the api refuses says so in the queue popover, naming the job, whether or not the Create form is
// open: with the form shut, nothing else on the page would. The desktop panel is closed here and the phone's
// drawer is shut, as it is on first sight.
const runs = [
  { name: "1440x900 with a mouse and the Create panel closed", use: { viewport: { width: 1440, height: 900 } }, touch: false },
  { name: "390x844 by touch with the Create drawer shut", use: { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true }, touch: true },
];

let unmocked: string[] = [];

test.afterEach(() => {
  expect(unmocked, "every request is a dev server asset or has a fixture").toEqual([]);
});

function badge(page: Page): Locator {
  return page.getByTestId("queue-badge");
}

for (const run of runs) {
  test.describe(`a failed cancel at ${run.name}`, () => {
    test.use(run.use);

    const press = async (locator: Locator): Promise<void> => {
      if (run.touch) await locator.tap();
      else await locator.click();
    };

    test("reopens the popover with the job and the api's reason, writes nothing to the form, and a later cancel clears it", async ({ page, baseURL }) => {
      if (baseURL === undefined) throw new Error("The Playwright config must set baseURL");
      unmocked = await mockApi(page, new URL(baseURL).origin, { active: activeJobs(3), createOpen: false });
      let refuse = true;
      const sent: string[] = [];
      await page.route("**/jobs/active-2", async (route) => {
        if (route.request().method() !== "DELETE") return route.fallback();
        sent.push(`${route.request().method()} ${new URL(route.request().url()).pathname}`);
        return refuse
          ? route.fulfill({ status: 503, json: { detail: { errors: ["ComfyUI refused the cancel"] } } })
          : route.fulfill({ status: 204 });
      });
      await page.goto("/");
      await openAllJobs(page);
      await expect(badge(page)).toHaveText("3");

      await press(badge(page));
      const popover = page.getByRole("dialog", { name: "Active jobs" });
      await expect(popover).toBeVisible();
      await press(popover.locator('[data-popover-row="active-2"]').getByRole("button", { name: "Cancel generation" }));
      const dialog = page.getByRole("dialog", { name: "Cancel this job? It will be deleted." });
      await expect(dialog).toBeVisible();
      await press(dialog.getByRole("button", { name: "Cancel and delete" }));
      await expect(dialog).toBeHidden();
      expect(sent).toEqual(["DELETE /jobs/active-2"]);

      // The popover the confirmation closed is open again, with the job as its row shows it and the api's words.
      await expect(popover).toBeVisible();
      const failure = popover.getByRole("alert");
      await expect(failure).toHaveText("Could not cancel “queued prompt 2” (anime): ComfyUI refused the cancel");
      // It is the page's one alert: nothing was written to the form, which only submits.
      await expect(page.getByRole("alert")).toHaveCount(1);
      await expect(badge(page)).toHaveText("3");
      await expect(popover.locator('[data-popover-row="active-2"]')).toBeVisible();
      const viewport = page.viewportSize()!;
      const popoverBox = (await popover.boundingBox())!;
      expect(popoverBox.x).toBeGreaterThanOrEqual(-0.5);
      expect(popoverBox.y + popoverBox.height).toBeLessThanOrEqual(viewport.height + 0.5);
      expect(popoverBox.x + popoverBox.width).toBeLessThanOrEqual(viewport.width + 0.5);
      const failureBox = (await failure.boundingBox())!;
      expect(failureBox.y).toBeGreaterThanOrEqual(popoverBox.y);
      expect(failureBox.y + failureBox.height).toBeLessThanOrEqual(popoverBox.y + popoverBox.height + 0.5);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
      // Focus is inside the popover, on its heading, where Escape closes it.
      await expect(popover.getByText("Active jobs", { exact: true })).toBeFocused();

      // Trying again, which now works, takes the line away with the job.
      refuse = false;
      await press(popover.locator('[data-popover-row="active-2"]').getByRole("button", { name: "Cancel generation" }));
      await press(dialog.getByRole("button", { name: "Cancel and delete" }));
      await expect(dialog).toBeHidden();
      await expect(badge(page)).toHaveText("2");
      await expect(page.getByRole("alert")).toHaveCount(0);
    });
  });
}
