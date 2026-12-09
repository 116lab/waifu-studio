import { expect, test, type Locator, type Page } from "@playwright/test";
import { activeJobs, mockApi, openAllJobs } from "./fixtures";

interface Viewport {
  width: number;
  height: number;
}

// The desktop bar, the portrait tablet's bar in the gallery-first layout, and the phone bar with
// the More menu.
const viewports: Viewport[] = [
  { width: 1440, height: 900 },
  { width: 768, height: 1024 },
  { width: 390, height: 844 },
];

let unmocked: string[] = [];

test.beforeEach(async ({ page, baseURL }) => {
  if (baseURL === undefined) throw new Error("The Playwright config must set baseURL");
  unmocked = await mockApi(page, new URL(baseURL).origin, { active: activeJobs(15) });
  await page.goto("/");
  await openAllJobs(page);
  await expect(page.getByRole("heading", { name: "Waifu Studio" })).toBeVisible();
  await expect(badge(page)).toHaveText("15");
});

test.afterEach(() => {
  expect(unmocked, "every request is a dev server asset or has a fixture").toEqual([]);
});

function badge(page: Page): Locator {
  return page.getByTestId("queue-badge");
}

async function openPopover(page: Page): Promise<Locator> {
  await badge(page).click();
  const popover = page.getByRole("dialog", { name: "Active jobs" });
  await expect(popover).toBeVisible();
  return popover;
}

async function expectInsideViewport(locator: Locator, viewport: Viewport): Promise<void> {
  const box = await locator.boundingBox();
  expect(box).not.toBeNull();
  expect(box!.y).toBeGreaterThanOrEqual(0);
  expect(box!.x).toBeGreaterThanOrEqual(0);
  expect(box!.y + box!.height).toBeLessThanOrEqual(viewport.height + 0.5);
  expect(box!.x + box!.width).toBeLessThanOrEqual(viewport.width + 0.5);
}

for (const viewport of viewports) {
  test.describe(`with 15 active jobs at ${viewport.width}x${viewport.height}`, () => {
    test.use({ viewport });

    test("no queue strip lies above the gallery, and the page does not scroll sideways", async ({ page }) => {
      await expect(page.locator(".gallery-toolbar")).toBeVisible();
      await expect(page.getByRole("region", { name: "Generation queue" })).toHaveCount(0);
      await expect(page.locator("[data-layout-column=gallery] [data-layout-gallery-content]")).toBeVisible();
      expect(await page.locator("[data-layout-column=gallery] [data-layout-gallery-content]")
        .evaluate((element) => element.previousElementSibling)).toBeNull();
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(viewport.width);
    });

    test("the popover stays inside the viewport and its list scrolls to the last job by wheel", async ({ page }) => {
      const popover = await openPopover(page);
      await expectInsideViewport(popover, viewport);
      const rows = popover.locator("[data-popover-row]");
      await expect(rows).toHaveCount(15);
      const list = popover.locator("ul");
      const { scrollHeight, clientHeight } = await list.evaluate((element) => ({
        scrollHeight: element.scrollHeight,
        clientHeight: element.clientHeight,
      }));
      expect(scrollHeight).toBeGreaterThan(clientHeight);
      await list.hover();
      await page.mouse.wheel(0, 5000);
      const last = rows.last();
      await expect(last).toHaveAttribute("data-popover-row", "active-15");
      await expect.poll(async () => {
        const [row, box] = [await last.boundingBox(), await list.boundingBox()];
        return row !== null && box !== null && row.y + row.height <= box.y + box.height + 0.5;
      }).toBe(true);
      await expectInsideViewport(last, viewport);
    });

    test("opening focuses the heading, Tab reaches the last job and stays inside, Escape returns to the badge", async ({ page }) => {
      const popover = await openPopover(page);
      await expect(popover.getByText("Active jobs", { exact: true })).toBeFocused();
      const cancels = popover.getByRole("button", { name: "Cancel generation" });
      await expect(cancels).toHaveCount(15);
      await expect(popover.getByRole("checkbox")).toHaveCount(14);
      // Cancel all queued, then each row's checkbox, the running row having none, its Details button and its Cancel generation.
      await expect(popover.getByRole("button", { name: /^Details: / })).toHaveCount(15);
      for (let index = 0; index < 1 + 14 + 15 + 15; index += 1) await page.keyboard.press("Tab");
      await expect(cancels.last()).toBeFocused();
      await expectInsideViewport(cancels.last(), viewport);
      await page.keyboard.press("Tab");
      await expect(popover.getByRole("button", { name: "Cancel all queued (14)" })).toBeFocused();
      await page.keyboard.press("Escape");
      await expect(popover).toBeHidden();
      await expect(badge(page)).toBeFocused();
    });

    test("closing the popover by clicking outside on something unfocusable returns focus to the badge", async ({ page }) => {
      const popover = await openPopover(page);
      await expect(popover.getByText("Active jobs", { exact: true })).toBeFocused();
      await page.getByRole("heading", { name: "Waifu Studio" }).click();
      await expect(popover).toBeHidden();
      await expect(badge(page)).toBeFocused();
    });

    test("after Cancel generation in the popover, either confirmation button returns focus to the badge", async ({ page }) => {
      const confirm = async (): Promise<Locator> => {
        const popover = await openPopover(page);
        await popover.getByRole("button", { name: "Cancel generation" }).first().click();
        const dialog = page.getByRole("dialog", { name: "Cancel this job? It will be deleted." });
        await expect(dialog).toBeVisible();
        return dialog;
      };
      await (await confirm()).getByRole("button", { name: "Keep job" }).click();
      await expect(badge(page)).toBeFocused();
      await (await confirm()).getByRole("button", { name: "Cancel and delete" }).click();
      await expect(badge(page)).toHaveText("14");
      await expect(badge(page)).toBeFocused();
    });
  });
}

test("Escape returns focus to the badge when its click did not take focus", async ({ page }) => {
  const queueBadge = badge(page);
  await queueBadge.evaluate((element) => {
    (document.activeElement as HTMLElement | null)?.blur();
    (element as HTMLButtonElement).click();
  });
  const popover = page.getByRole("dialog", { name: "Active jobs" });
  await expect(popover).toBeVisible();
  await expect(popover.getByText("Active jobs", { exact: true })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(popover).toBeHidden();
  await expect(queueBadge).toBeFocused();
});

// Batch cancel in the badge's popover, by mouse on the desktop and by touch on the phone.
const batchConfigs = [
  { name: "1440x900", use: { viewport: { width: 1440, height: 900 } }, touch: false },
  { name: "390x844 by touch", use: { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true }, touch: true },
];

for (const config of batchConfigs) {
  test.describe(`queue batch cancel at ${config.name}`, () => {
    test.use(config.use);

    const press = async (locator: Locator): Promise<void> => {
      if (config.touch) await locator.tap();
      else await locator.click();
    };

    const open = async (page: Page): Promise<Locator> => {
      await press(badge(page));
      const popover = page.getByRole("dialog", { name: "Active jobs" });
      await expect(popover).toBeVisible();
      return popover;
    };

    /** The DELETE requests the page sends, in order. */
    function deletes(page: Page): string[] {
      const sent: string[] = [];
      page.on("request", (request) => {
        if (request.method() === "DELETE") {
          const url = new URL(request.url());
          sent.push(url.pathname + url.search);
        }
      });
      return sent;
    }

    test("two ticked queued rows are cancelled together after the confirmation, which the popover stays open under", async ({ page }) => {
      const sent = deletes(page);
      const popover = await open(page);
      await expect(popover.getByRole("checkbox", { name: "Select: queued prompt 1", exact: true })).toHaveCount(0);
      await press(popover.getByRole("checkbox", { name: "Select: queued prompt 2", exact: true }));
      await press(popover.getByRole("checkbox", { name: "Select: queued prompt 3", exact: true }));
      const cancelSelected = popover.getByRole("button", { name: "Cancel selected (2)" });
      await press(cancelSelected);
      const dialog = page.getByRole("dialog", { name: "Cancel 2 queued jobs? They will be deleted." });
      await expect(dialog).toBeVisible();
      // The confirmation lies over the popover: its Keep jobs is what a press at its centre reaches.
      const keep = dialog.getByRole("button", { name: "Keep jobs" });
      const keepBox = (await keep.boundingBox())!;
      expect(await page.evaluate(({ x, y }) => document.elementFromPoint(x, y)?.closest("button")?.textContent,
        { x: keepBox.x + keepBox.width / 2, y: keepBox.y + keepBox.height / 2 })).toBe("Keep jobs");
      await press(keep);
      await expect(dialog).toBeHidden();
      // Keep jobs leaves the popover open and gives focus back to the button that opened the confirmation.
      await expect(popover).toBeVisible();
      await expect(cancelSelected).toBeFocused();
      expect(sent).toEqual([]);
      await press(cancelSelected);
      await press(dialog.getByRole("button", { name: "Cancel and delete" }));
      await expect(dialog).toBeHidden();
      await expect(badge(page)).toHaveText("13");
      await expect(popover).toBeVisible();
      await expect(popover.getByText("queued prompt 2", { exact: true })).toHaveCount(0);
      await expect(popover.getByText("queued prompt 3", { exact: true })).toHaveCount(0);
      await expect(popover.getByRole("button", { name: /^Cancel selected/ })).toHaveCount(0);
      // Its opener has gone with the jobs it named, so the popover's heading takes focus.
      await expect(popover.getByText("Active jobs", { exact: true })).toBeFocused();
      expect(sent).toEqual(["/jobs/active-2?only_if_queued=true", "/jobs/active-3?only_if_queued=true"]);
    });

    test("Cancel all queued cancels every queued job and keeps the running one", async ({ page }) => {
      const sent = deletes(page);
      // The last job's request waits, so the batch is still running once Cancel all queued has left.
      let release!: () => void;
      const held = new Promise<void>((resolve) => { release = resolve; });
      await page.route("**/jobs/active-15?only_if_queued=true", async (route) => {
        await held;
        await route.fulfill({ status: 204 });
      });
      const popover = await open(page);
      await press(popover.getByRole("button", { name: "Cancel all queued (14)" }));
      const dialog = page.getByRole("dialog", { name: "Cancel 14 queued jobs? They will be deleted." });
      await expect(dialog).toBeVisible();
      await press(dialog.getByRole("button", { name: "Cancel and delete" }));
      // Thirteen requests, sent one after another through the mocked routes, answer first; the run
      // took 7.6 s on a loaded machine.
      await expect(badge(page)).toHaveText("2", { timeout: 30_000 });
      await expect(popover.getByRole("button", { name: /^Cancel all queued/ })).toHaveCount(0);
      await expect(dialog).toBeVisible();
      // Its button gone mid-batch, focus does not move to the popover's heading, so Escape there
      // cannot close the popover under the busy confirmation.
      await expect(popover.getByText("Active jobs", { exact: true })).not.toBeFocused();
      await page.keyboard.press("Escape");
      await expect(popover).toBeVisible();
      await expect(dialog).toBeVisible();
      release();
      await expect(dialog).toBeHidden({ timeout: 30_000 });
      await expect(badge(page)).toHaveText("1");
      await expect(popover).toBeVisible();
      await expect(popover.locator("[data-popover-row]")).toHaveCount(1);
      await expect(popover.locator('[data-popover-row="active-1"]')).toBeVisible();
      await expect(popover.getByText("14 jobs were cancelled", { exact: true })).toBeVisible();
      expect(sent).toEqual(Array.from({ length: 14 }, (_, index) => `/jobs/active-${index + 2}?only_if_queued=true`));
      await expect(popover.getByText("Active jobs", { exact: true })).toBeFocused();
    });

    test("a batch that keeps a job reports it in the popover, which stays open, with the kept job running and out of the selection", async ({ page }) => {
      // The api answers that the third job is no longer queued, as when ComfyUI has just started it;
      // from then on its own read and the list of active jobs answer it running, as the api would.
      let started = false;
      await page.route("**/jobs/active-3?only_if_queued=true", async (route) => {
        started = true;
        await route.fulfill({ status: 409, json: { detail: "Job is no longer queued.", code: "job_not_queued" } });
      });
      const isActiveRead = (url: URL) => url.pathname === "/jobs/active-3" || (url.pathname === "/jobs" && url.searchParams.get("active") === "true");
      await page.route(isActiveRead, async (route) => {
        if (!started || route.request().method() !== "GET") return route.fallback();
        const jobs = activeJobs(15).map((job) => job.id === "active-3" ? { ...job, state: "running" as const } : job);
        const url = new URL(route.request().url());
        await route.fulfill({ status: 200, json: url.pathname === "/jobs" ? jobs : jobs.find((job) => job.id === "active-3") });
      });
      const popover = await open(page);
      await press(popover.getByRole("checkbox", { name: "Select: queued prompt 2", exact: true }));
      await press(popover.getByRole("checkbox", { name: "Select: queued prompt 3", exact: true }));
      await press(popover.getByRole("button", { name: "Cancel selected (2)" }));
      const dialog = page.getByRole("dialog", { name: "Cancel 2 queued jobs? They will be deleted." });
      await press(dialog.getByRole("button", { name: "Cancel and delete" }));
      await expect(dialog).toBeHidden();
      await expect(popover).toBeVisible();
      const line = popover.getByText("1 job was cancelled; 1 was no longer queued and was kept.");
      await expect(line).toBeVisible();
      await expectInsideViewport(line, config.use.viewport);
      // The kept row shows it running without a checkbox, and nothing is left selected.
      const kept = popover.locator('[data-popover-row="active-3"]');
      await expect(kept).toContainText("running");
      await expect(kept.getByRole("checkbox")).toHaveCount(0);
      await expect(popover.locator('[data-popover-row="active-2"]')).toHaveCount(0);
      await expect(popover.getByRole("button", { name: /^Cancel selected/ })).toHaveCount(0);
      await expect(popover.getByRole("button", { name: "Clear selection" })).toHaveCount(0);
      await expect(popover.getByRole("button", { name: "Cancel all queued (12)" })).toBeVisible();
      // A later poll, which lists it running too, leaves it so.
      await page.waitForRequest((request) => request.url().includes("active=true"));
      await expect(kept).toContainText("running");
      await expect(badge(page)).toHaveText("14");
    });

    test("rows with checkboxes keep Cancel inside the row and the popover inside the page", async ({ page }) => {
      const popover = await open(page);
      await press(popover.getByRole("checkbox", { name: "Select: queued prompt 2", exact: true }));
      const viewport = config.use.viewport;
      const rows = popover.locator("[data-popover-row]");
      await expect(rows).toHaveCount(15);
      for (const index of [0, 1, 14]) {
        const row = rows.nth(index);
        await row.scrollIntoViewIfNeeded();
        const rowBox = (await row.boundingBox())!;
        const cancel = (await row.getByRole("button", { name: "Cancel generation" }).boundingBox())!;
        const prompt = (await row.locator(".studio-queue-popover__prompt").boundingBox())!;
        expect(cancel.x + cancel.width).toBeLessThanOrEqual(rowBox.x + rowBox.width + 0.5);
        expect(cancel.x + cancel.width).toBeLessThanOrEqual(viewport.width + 0.5);
        const select = (await row.locator(".studio-queue-popover__select").boundingBox())!;
        expect(select.width).toBeGreaterThanOrEqual(24);
        expect(select.x).toBeGreaterThanOrEqual(rowBox.x - 0.5);
        expect(select.x + select.width).toBeLessThanOrEqual(prompt.x + 0.5);
        if (index === 0) await expect(row.getByRole("checkbox")).toHaveCount(0);
        else await expect(row.getByRole("checkbox")).toHaveCount(1);
      }
      for (const name of ["Cancel selected (1)", "Clear selection", "Cancel all queued (14)"]) {
        await expectInsideViewport(popover.getByRole("button", { name }), viewport);
      }
      expect(await popover.evaluate((element) => element.scrollWidth - element.clientWidth)).toBeLessThanOrEqual(0);
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(viewport.width);
    });
  });
}
