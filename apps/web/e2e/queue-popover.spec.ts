import { expect, test, type Locator, type Page, type Route } from "@playwright/test";
import type { components } from "../src/api/schema";
import { activeJobs, finishedJobs, mockApi, openAllJobs } from "./fixtures";

type Schemas = components["schemas"];

type Box = { x: number; y: number; width: number; height: number };

// The badge's popover holds the whole queue, with no strip above the gallery: a short and a long
// queue, on the desktop with a mouse and on a phone by touch.
const runs = [
  { name: "1440x900 with a mouse", use: { viewport: { width: 1440, height: 900 } }, touch: false },
  { name: "390x844 by touch", use: { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true }, touch: true },
];

let unmocked: string[] = [];

test.afterEach(() => {
  expect(unmocked, "every request is a dev server asset or has a fixture").toEqual([]);
});

function badge(page: Page): Locator {
  return page.getByTestId("queue-badge");
}

async function box(locator: Locator): Promise<Box> {
  const value = await locator.boundingBox();
  expect(value).not.toBeNull();
  return value!;
}

function inside(inner: Box, outer: Box): boolean {
  return inner.x >= outer.x - 0.5 && inner.y >= outer.y - 0.5
    && inner.x + inner.width <= outer.x + outer.width + 0.5 && inner.y + inner.height <= outer.y + outer.height + 0.5;
}

async function load(page: Page, baseURL: string | undefined, count: number): Promise<void> {
  if (baseURL === undefined) throw new Error("The Playwright config must set baseURL");
  unmocked = await mockApi(page, new URL(baseURL).origin, { active: activeJobs(count), finished: finishedJobs(6) });
  await page.goto("/");
  await openAllJobs(page);
  await expect(badge(page)).toHaveText(String(count));
}

for (const run of runs) {
  test.describe(`the queue popover at ${run.name}`, () => {
    test.use(run.use);

    const press = async (locator: Locator): Promise<void> => {
      if (run.touch) await locator.tap();
      else await locator.click();
    };

    for (const count of [3, 60]) {
      test(`with ${count} jobs it fits the viewport, lists every job and keeps its batch controls in view while the list scrolls`, async ({ page, baseURL }) => {
        await load(page, baseURL, count);
        const viewport = page.viewportSize()!;
        const screen = { x: 0, y: 0, width: viewport.width, height: viewport.height };
        await press(badge(page));
        const popover = page.getByRole("dialog", { name: "Active jobs" });
        await expect(popover).toBeVisible();
        const rows = popover.locator("[data-popover-row]");
        await expect(rows).toHaveCount(count);
        const popoverBox = await box(popover);
        // Nothing is ticked yet: the empty result line takes no room, so the list follows Cancel all
        // queued by the popover's one gap.
        const cancelAllBox = await box(popover.getByRole("button", { name: `Cancel all queued (${count - 1})` }));
        expect((await box(popover.locator("ul"))).y - (cancelAllBox.y + cancelAllBox.height)).toBeLessThanOrEqual(10.5);
        expect(inside(popoverBox, screen), JSON.stringify(popoverBox)).toBe(true);
        const cancelAll = popover.getByRole("button", { name: `Cancel all queued (${count - 1})` });
        const list = popover.locator("ul");
        const listBox = await box(list);
        const { scrollHeight, clientHeight } = await list.evaluate((element) => ({ scrollHeight: element.scrollHeight, clientHeight: element.clientHeight }));
        if (count === 60) {
          expect(scrollHeight).toBeGreaterThan(clientHeight);
          // Scrolled to its end, the list shows its last job, and the heading and the batch controls above it stay.
          await list.evaluate((element) => { element.scrollTop = element.scrollHeight; });
          await expect.poll(async () => inside(await box(rows.last()), listBox)).toBe(true);
          await expect(rows.last()).toHaveAttribute("data-popover-row", "active-60");
        } else {
          expect(scrollHeight).toBeLessThanOrEqual(clientHeight + 1);
        }
        await press(popover.getByRole("checkbox", { name: `Select: queued prompt ${count}`, exact: true }));
        await expect(popover.getByRole("button", { name: "Cancel selected (1)" })).toBeVisible();
        // Cancel selected and Clear selection joined the controls; the popover still fits, above the list.
        const ticked = await box(popover);
        expect(inside(ticked, screen), JSON.stringify(ticked)).toBe(true);
        const tickedList = await box(list);
        await list.evaluate((element) => { element.scrollTop = element.scrollHeight; });
        await expect.poll(async () => inside(await box(rows.last()), tickedList)).toBe(true);
        for (const control of [popover.getByText("Active jobs", { exact: true }), cancelAll,
          popover.getByRole("button", { name: "Cancel selected (1)" }), popover.getByRole("button", { name: "Clear selection" })]) {
          const controlBox = await box(control);
          expect(inside(controlBox, ticked)).toBe(true);
          expect(controlBox.y + controlBox.height).toBeLessThanOrEqual(tickedList.y + 0.5);
        }
        expect(await popover.evaluate((element) => element.scrollWidth - element.clientWidth)).toBeLessThanOrEqual(0);
        expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(viewport.width);
        expect(await page.evaluate(() => window.scrollX)).toBe(0);
        test.info().annotations.push({ type: "geometry", description: `${count} jobs: popover ${JSON.stringify(popoverBox)}, list ${JSON.stringify(listBox)} of ${scrollHeight}` });
      });
    }

    test("the gallery's top stays where it is as a job is submitted and starts", async ({ page, baseURL }) => {
      if (baseURL === undefined) throw new Error("The Playwright config must set baseURL");
      unmocked = await mockApi(page, new URL(baseURL).origin, { finished: finishedJobs(6) });
      // The posted job is answered queued, and its own reads answer running from the second on.
      let posted: Schemas["Job"] | null = null;
      let reads = 0;
      await page.route("**/jobs**", async (route: Route) => {
        const request = route.request();
        const url = new URL(request.url());
        if (request.method() === "POST" && url.pathname === "/jobs") {
          const body = request.postDataJSON() as Schemas["CreateJobRequest"];
          const now = new Date(Date.UTC(2026, 10, 14, 1, 0, 0)).toISOString();
          posted = {
            id: "started-1", workflow: body.workflow, preset: body.preset ?? null, contract_version: 1,
            inputs: { ...body.inputs }, settings: body.settings ?? null, state: "queued", images: [], error: null,
            created_at: now, updated_at: now, trashed_at: null, purge_at: null,
          };
          await route.fulfill({ status: 201, json: posted });
          return;
        }
        if (request.method() === "GET" && posted !== null && url.pathname === "/jobs/started-1") {
          reads += 1;
          await route.fulfill({ status: 200, json: reads > 1 ? { ...posted, state: "running" } : posted });
          return;
        }
        await route.fallback();
      });
      await page.goto("/");
      await openAllJobs(page);
      await expect(badge(page)).toHaveText("0");
      const toolbar = page.locator(".gallery-toolbar");
      await expect(toolbar).toBeVisible();
      const top = (await box(toolbar)).y;
      if (run.touch) await press(page.getByTestId("open-create-drawer"));
      const form = run.touch ? page.getByTestId("create-drawer") : page.locator("[data-layout-column=form]");
      await press(form.getByRole("button", { name: "Generate", exact: true }));
      await expect(badge(page)).toHaveText("1");
      if (run.touch) await expect(page.getByTestId("create-drawer").getByRole("dialog")).toBeHidden();
      expect((await box(toolbar)).y).toBe(top);
      // The job's own second read answers running; the gallery shows neither state.
      await expect.poll(() => reads, { timeout: 10_000 }).toBeGreaterThan(1);
      expect(await page.locator(".gallery-main").getByText("started-1").count()).toBe(0);
      expect((await box(toolbar)).y).toBe(top);
      await expect(page.getByRole("region", { name: "Generation queue" })).toHaveCount(0);
    });

    test("with a row expanded the popover still fits the viewport, only its list scrolls, and Reuse settings fills the form and closes it", async ({ page, baseURL }) => {
      if (baseURL === undefined) throw new Error("The Playwright config must set baseURL");
      // One job holds long prompts and two characters, so its details are taller than the popover's list.
      const long = `1girl, ${"silver hair, cherry blossoms, ".repeat(40)}smiling`;
      const jobs = activeJobs(8).map((value): Schemas["Job"] => value.id !== "active-5" ? value : {
        ...value,
        inputs: { prompt: long, negative_prompt: long, seed: 817, steps: 30, cfg: 6, width: 832, height: 1216 },
        settings: {
          version: 2, prompt: long, negative_prompt: long, negative_tags: [], style_tags: [], tag_groups: [], rating: "safe",
          characters: [{ id: "c1", name: "Rin", tags: "1girl", weight: 1 }, { id: "c2", name: "Yui", tags: "1girl", weight: 0.8 }],
        },
      });
      unmocked = await mockApi(page, new URL(baseURL).origin, { active: jobs, finished: finishedJobs(6) });
      await page.goto("/");
      await openAllJobs(page);
      await expect(badge(page)).toHaveText("8");
      const viewport = page.viewportSize()!;
      const screen = { x: 0, y: 0, width: viewport.width, height: viewport.height };
      await press(badge(page));
      const popover = page.getByRole("dialog", { name: "Active jobs" });
      await expect(popover).toBeVisible();
      const list = popover.locator("ul");
      const row = popover.locator('[data-popover-row="active-5"]');
      await press(row.getByRole("button", { name: /^Details: / }));
      await expect(row.getByRole("button", { name: /^Details: / })).toHaveAttribute("aria-expanded", "true");
      await expect(row.locator(".studio-queue-popover__details")).toContainText("Character: Rin");

      // The popover fits the viewport, the list alone scrolls, and nothing scrolls sideways.
      const popoverBox = await box(popover);
      expect(inside(popoverBox, screen), JSON.stringify(popoverBox)).toBe(true);
      const { scrollHeight, clientHeight } = await list.evaluate((element) => ({ scrollHeight: element.scrollHeight, clientHeight: element.clientHeight }));
      expect(scrollHeight, "the expanded details are taller than the list").toBeGreaterThan(clientHeight);
      expect(await popover.evaluate((element) => element.scrollHeight - element.clientHeight)).toBeLessThanOrEqual(0);
      expect(await popover.evaluate((element) => element.scrollWidth - element.clientWidth)).toBeLessThanOrEqual(0);
      expect(await list.evaluate((element) => element.scrollWidth - element.clientWidth)).toBeLessThanOrEqual(0);
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(viewport.width);
      expect(await page.evaluate(() => window.scrollX)).toBe(0);
      // The heading and the batch controls stay above the list while it scrolls to the end of the details.
      const head = await box(popover.locator(".studio-queue-popover__head"));
      await list.evaluate((element) => { element.scrollTop = element.scrollHeight; });
      const reuse = row.getByRole("button", { name: "Reuse settings" });
      await expect.poll(async () => inside(await box(reuse), await box(list))).toBe(true);
      expect(await box(popover.locator(".studio-queue-popover__head"))).toEqual(head);
      const details = await box(row.locator(".studio-queue-popover__details"));
      expect(details.x + details.width, "the details stay inside the list").toBeLessThanOrEqual((await box(list)).x + (await box(list)).width + 0.5);
      test.info().annotations.push({ type: "geometry", description: `popover ${JSON.stringify(popoverBox)}, list ${clientHeight} of ${scrollHeight}` });

      // Expanding another row collapses this one, and the popover still fits.
      await list.evaluate((element) => { element.scrollTop = 0; });
      await press(popover.locator('[data-popover-row="active-7"]').getByRole("button", { name: /^Details: / }));
      await expect(popover.locator(".studio-queue-popover__details")).toHaveCount(1);
      expect(inside(await box(popover), screen)).toBe(true);
      await press(popover.locator('[data-popover-row="active-5"]').getByRole("button", { name: /^Details: / }));

      // Reuse settings fills the Create form with the job's prompt and closes the popover; the job stays queued.
      await list.evaluate((element) => { element.scrollTop = element.scrollHeight; });
      await press(reuse);
      await expect(popover).toBeHidden();
      const form = run.touch ? page.getByTestId("create-drawer") : page.locator("[data-layout-column=form]");
      await expect(form.locator("#prompt")).toHaveValue(long);
      await expect(badge(page)).toHaveText("8");
    });

    test("the gallery's top stays where it is as jobs end", async ({ page, baseURL }) => {
      await load(page, baseURL, 3);
      const toolbar = page.locator(".gallery-toolbar");
      const top = (await box(toolbar)).y;
      await press(badge(page));
      const popover = page.getByRole("dialog", { name: "Active jobs" });
      await press(popover.getByRole("button", { name: "Cancel all queued (2)" }));
      const dialog = page.getByRole("dialog", { name: "Cancel 2 queued jobs? They will be deleted." });
      await press(dialog.getByRole("button", { name: "Cancel and delete" }));
      await expect(dialog).toBeHidden();
      await expect(badge(page)).toHaveText("1");
      expect((await box(toolbar)).y).toBe(top);
      await press(popover.getByRole("button", { name: "Cancel generation" }));
      await press(page.getByRole("dialog", { name: "Cancel this job? It will be deleted." }).getByRole("button", { name: "Cancel and delete" }));
      await expect(badge(page)).toHaveText("0");
      expect((await box(toolbar)).y).toBe(top);
    });
  });
}
