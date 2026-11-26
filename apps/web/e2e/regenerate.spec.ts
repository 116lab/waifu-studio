import { expect, test, type Locator, type Page, type Route } from "@playwright/test";
import type { components } from "../src/api/schema";
import { finishedJobs, jobWithImages, mockApi, openAllJobs } from "./fixtures";

type Schemas = components["schemas"];

interface Viewport {
  width: number;
  height: number;
}

const desktop: Viewport = { width: 1440, height: 900 };
const phone: Viewport = { width: 390, height: 844 };
const SEED = 123;

/** A finished job as the api records what the form sends for these settings with the fixtures' anime preset. */
const made: Schemas["Job"] = {
  ...jobWithImages("made-1", 1),
  created_at: "2026-11-06T00:00:00Z",
  updated_at: "2026-11-06T00:00:00Z",
  inputs: {
    steps: 28, cfg: 5, width: 832, height: 1216, sampler: "euler",
    prompt: "1girl, smile, masterpiece, best quality", negative_prompt: "low quality", seed: SEED,
  },
  settings: {
    version: 2, prompt: "1girl, smile", negative_prompt: "", style_tags: ["masterpiece", "best quality"],
    negative_tags: ["low quality"], tag_groups: [], rating: null, characters: [],
  },
};

let unmocked: string[] = [];
let posted: { body: Schemas["CreateJobRequest"]; key: string | null }[] = [];

/** Records each posted job, which stays queued, as the api would answer it; registered last, so it answers first. */
async function recordJobs(page: Page): Promise<void> {
  const created = new Map<string, Schemas["Job"]>();
  await page.route("**/jobs**", async (route: Route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (request.method() === "POST" && url.pathname === "/jobs") {
      const body = request.postDataJSON() as Schemas["CreateJobRequest"];
      posted.push({ body, key: await request.headerValue("Idempotency-Key") });
      const now = new Date(Date.UTC(2026, 10, 6, 1, 0, posted.length)).toISOString();
      const job: Schemas["Job"] = {
        id: `regenerated-${posted.length}`, workflow: body.workflow, preset: body.preset ?? null, contract_version: 1,
        inputs: { ...body.inputs }, settings: body.settings ?? null, state: "queued", images: [], error: null,
        created_at: now, updated_at: now, trashed_at: null, purge_at: null,
      };
      created.set(job.id, job);
      await route.fulfill({ status: 201, json: job });
      return;
    }
    const queued = created.get(url.pathname.replace(/^\/jobs\//, ""));
    if (request.method() === "GET" && queued !== undefined) {
      await route.fulfill({ status: 200, json: queued });
      return;
    }
    await route.fallback();
  });
}

test.beforeEach(async ({ page, baseURL }) => {
  if (baseURL === undefined) throw new Error("The Playwright config must set baseURL");
  posted = [];
  unmocked = await mockApi(page, new URL(baseURL).origin, { finished: [made, ...finishedJobs(3)] });
  await recordJobs(page);
  await page.goto("/");
  await openAllJobs(page);
  await expect(page.getByRole("heading", { name: "Waifu Studio" })).toBeVisible();
});

test.afterEach(() => {
  expect(unmocked, "every request is a dev server asset or has a fixture").toEqual([]);
});

async function expectInsideViewport(locator: Locator, viewport: Viewport): Promise<void> {
  const box = await locator.boundingBox();
  expect(box).not.toBeNull();
  expect(box!.x).toBeGreaterThanOrEqual(0);
  expect(box!.y).toBeGreaterThanOrEqual(0);
  expect(box!.x + box!.width).toBeLessThanOrEqual(viewport.width + 0.5);
  expect(box!.y + box!.height).toBeLessThanOrEqual(viewport.height + 0.5);
}

async function expectNoSidewaysScroll(page: Page, viewport: Viewport): Promise<void> {
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(viewport.width);
}

/** One job was posted: the job's workflow, preset and inputs, a seed other than the job's, and an Idempotency-Key. */
async function expectOneRegeneratedJob(page: Page): Promise<void> {
  await expect.poll(() => posted.length).toBe(1);
  const [{ body, key }] = posted;
  expect(body.workflow).toBe(made.workflow);
  expect(body.preset).toBe(made.preset);
  expect(body.settings?.prompt).toBe("1girl, smile");
  const { seed, ...inputs } = body.inputs ?? {};
  const { seed: _original, ...madeInputs } = made.inputs;
  expect(inputs).toEqual(madeInputs);
  expect(seed).not.toBe(SEED);
  expect(key).toMatch(/^[0-9a-f-]{36}$/);
  await expect(page.getByTestId("queue-badge")).toHaveText("1");
  await expect(page.getByRole("dialog", { name: "Generate the same image again?" })).toHaveCount(0);
  await page.waitForTimeout(300);
  expect(posted).toHaveLength(1);
}

const tileOf = (page: Page, id: string) => page.locator(`[data-tile-key="job:${id}"]`);

test.describe(`at ${desktop.width}x${desktop.height}`, () => {
  test.use({ viewport: desktop });

  test("Regenerate queues one job whatever the Images field holds, also text no browser would read as a number", async ({ page }) => {
    const form = page.locator("form.generate-panel__form");
    await form.getByTestId("toggle-settings").click();
    await form.locator("#batch-count").fill("");
    await form.locator("#batch-count").pressSequentially("1e");
    await tileOf(page, "made-1").locator(".gallery-tile-action").click();
    await page.getByRole("dialog", { name: "Image viewer" }).getByRole("button", { name: "Regenerate", exact: true }).click();
    await expectOneRegeneratedJob(page);
    // Nothing stopped it, and the field is as it was left.
    await expect(page.getByTestId("regenerate-stopped")).toHaveCount(0);
    await expect(form.locator("#batch-count")).toHaveValue("1e");
  });

  test("Regenerate in the viewer lies beside Reuse settings, closes the viewer and queues one job", async ({ page }) => {
    await tileOf(page, "made-1").locator(".gallery-tile-action").click();
    const viewer = page.getByRole("dialog", { name: "Image viewer" });
    const regenerate = viewer.getByRole("button", { name: "Regenerate", exact: true });
    const reuse = viewer.getByRole("button", { name: "Reuse settings", exact: true });
    await expect(regenerate).toBeVisible();
    await expectInsideViewport(regenerate, desktop);
    const [regenerateBox, reuseBox] = [await regenerate.boundingBox(), await reuse.boundingBox()];
    expect(Math.abs(regenerateBox!.y - reuseBox!.y)).toBeLessThan(1);
    expect(regenerateBox!.x).toBeGreaterThan(reuseBox!.x + reuseBox!.width);
    await regenerate.click();
    await expect(viewer).toHaveCount(0);
    await expectOneRegeneratedJob(page);
    await expect(page.locator('input[type="radio"][value="random"]')).toBeChecked();
    await expect(page.locator("#prompt")).toHaveValue("1girl, smile");
    await expectNoSidewaysScroll(page, desktop);
  });

  test("Regenerate in a job tile's More actions lies inside the viewport and queues one job", async ({ page }) => {
    // The button shows on hover; a mouse reaches it over the tile.
    await tileOf(page, "made-1").hover();
    await tileOf(page, "made-1").getByRole("button", { name: "More actions for job made-1" }).click();
    const entry = page.getByRole("menuitem", { name: "Regenerate", exact: true });
    await expect(entry).toBeVisible();
    await expectInsideViewport(entry, desktop);
    await expectInsideViewport(page.getByRole("menu"), desktop);
    await entry.click();
    await expectOneRegeneratedJob(page);
    await expectNoSidewaysScroll(page, desktop);
  });
});

test.describe(`at ${phone.width}x${phone.height} by touch`, () => {
  test.use({ viewport: phone, hasTouch: true, isMobile: true });

  test("Regenerate in the viewer's details sheet lies inside the viewport and queues one job", async ({ page }) => {
    await tileOf(page, "made-1").locator(".gallery-tile-action").tap();
    const viewer = page.getByRole("dialog", { name: "Image viewer" });
    await viewer.getByRole("button", { name: "Details" }).tap();
    const regenerate = viewer.getByRole("button", { name: "Regenerate", exact: true });
    await regenerate.scrollIntoViewIfNeeded();
    await expectInsideViewport(regenerate, phone);
    await expectNoSidewaysScroll(page, phone);
    await regenerate.tap();
    await expect(viewer).toHaveCount(0);
    await expectOneRegeneratedJob(page);
    // A post closes the create drawer, as Generate's does.
    await expect(page.getByRole("dialog", { name: "Create image" })).toHaveCount(0);
    await expectNoSidewaysScroll(page, phone);
  });

  test("Regenerate in a job tile's More actions lies inside the viewport, queues one job and gives focus back to More actions", async ({ page }) => {
    const more = tileOf(page, "made-1").getByRole("button", { name: "More actions for job made-1" });
    await more.tap();
    const entry = page.getByRole("menuitem", { name: "Regenerate", exact: true });
    await expect(entry).toBeVisible();
    await expectInsideViewport(entry, phone);
    await expectInsideViewport(page.getByRole("menu"), phone);
    await expectNoSidewaysScroll(page, phone);
    await entry.tap();
    await expectOneRegeneratedJob(page);
    await expect(page.getByRole("dialog", { name: "Create image" })).toHaveCount(0);
    // The create drawer Regenerate opened closes after the post and hands focus back to the tile's More actions.
    await expect(more).toBeFocused();
    await expectNoSidewaysScroll(page, phone);
  });
});
