import { expect, test, type Locator, type Page, type Route } from "@playwright/test";
import type { components } from "../src/api/schema";
import { mockApi, openAllJobs } from "./fixtures";

type Schemas = components["schemas"];

interface Viewport {
  width: number;
  height: number;
}

interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

const desktop: Viewport = { width: 1440, height: 900 };
const phone: Viewport = { width: 390, height: 844 };

let unmocked: string[] = [];
let posted: Schemas["CreateJobRequest"][] = [];

/** Queues each posted job as the api does, so the queue and the gallery's Generating row list it. */
async function queueJobs(page: Page): Promise<void> {
  const queued: Schemas["Job"][] = [];
  await page.route("**/jobs**", async (route: Route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (request.method() === "POST" && url.pathname === "/jobs") {
      const body = request.postDataJSON() as Schemas["CreateJobRequest"];
      posted.push(body);
      const created = new Date(Date.UTC(2026, 10, 3, 10, 0, posted.length)).toISOString();
      const job: Schemas["Job"] = {
        id: `batch-${posted.length}`, workflow: body.workflow, preset: body.preset ?? null, contract_version: 1,
        inputs: { ...body.inputs }, settings: body.settings ?? null, state: "queued", images: [], error: null,
        created_at: created, updated_at: created, trashed_at: null, purge_at: null,
      };
      queued.unshift(job);
      await route.fulfill({ status: 201, json: job });
      return;
    }
    if (request.method() === "GET" && url.pathname === "/jobs" && url.searchParams.get("active") === "true") {
      await route.fulfill({ status: 200, json: queued });
      return;
    }
    const own = queued.find((job) => url.pathname === `/jobs/${job.id}`);
    if (request.method() === "GET" && own !== undefined) {
      await route.fulfill({ status: 200, json: own });
      return;
    }
    await route.fallback();
  });
}

test.beforeEach(async ({ page, baseURL }) => {
  if (baseURL === undefined) throw new Error("The Playwright config must set baseURL");
  posted = [];
  unmocked = await mockApi(page, new URL(baseURL).origin);
  await queueJobs(page);
  await page.goto("/");
  await openAllJobs(page);
  await expect(page.getByRole("heading", { name: "Waifu Studio" })).toBeVisible();
});

test.afterEach(() => {
  expect(unmocked, "every request is a dev server asset or has a fixture").toEqual([]);
});

async function readBox(locator: Locator): Promise<Box> {
  const box = await locator.boundingBox();
  expect(box).not.toBeNull();
  return box!;
}

/** What the new field must satisfy in `form`: beside Seed in Settings, inside the form, no sideways overflow, Generate reachable. */
async function expectFieldInSettings(page: Page, form: Locator, viewport: Viewport): Promise<void> {
  const field = form.locator("#batch-count");
  const row = form.locator(".generate-panel__settings-row");
  await expect(row.locator("#seed")).toBeAttached();
  await expect(row.locator("#batch-count")).toBeAttached();
  await expect(row.locator("#steps")).toBeAttached();
  await field.scrollIntoViewIfNeeded();
  await expect(field).toBeVisible();

  const [formBox, rowBox, fieldBox, seedBox, stepsBox] = await Promise.all([
    readBox(form), readBox(row), readBox(field), readBox(row.locator("#seed")), readBox(row.locator("#steps")),
  ]);
  // Inside the form and the Settings row, and as wide as the Seed field's input it follows.
  expect(fieldBox.x).toBeGreaterThanOrEqual(formBox.x - 0.5);
  expect(fieldBox.x + fieldBox.width).toBeLessThanOrEqual(formBox.x + formBox.width + 0.5);
  expect(fieldBox.x).toBeGreaterThanOrEqual(rowBox.x - 0.5);
  expect(fieldBox.x + fieldBox.width).toBeLessThanOrEqual(rowBox.x + rowBox.width + 0.5);
  expect(fieldBox.x + fieldBox.width).toBeLessThanOrEqual(viewport.width);
  // In the Settings row between Seed and Steps, in the order the form lists them.
  expect(fieldBox.y).toBeGreaterThan(seedBox.y);
  expect(stepsBox.y).toBeGreaterThan(fieldBox.y);
  expect(await form.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(viewport.width);

  const generate = form.locator('.generate-panel__footer button[type="submit"]');
  await expect(generate).toBeEnabled();
  const generateBox = await readBox(generate);
  expect(generateBox.y).toBeGreaterThanOrEqual(0);
  expect(generateBox.y + generateBox.height).toBeLessThanOrEqual(viewport.height + 0.5);
  expect(generateBox.x + generateBox.width).toBeLessThanOrEqual(viewport.width + 0.5);
}

/** A count of three, one press of Generate: three POST /jobs, three seeds, and three tiles in the gallery's Generating row. */
async function expectThreeJobs(page: Page, form: Locator): Promise<void> {
  await form.locator("#batch-count").fill("3");
  await form.locator('.generate-panel__footer button[type="submit"]').click();
  await expect.poll(() => posted.length).toBe(3);
  const seeds = posted.map((body) => body.inputs?.["seed"]);
  expect(new Set(seeds).size).toBe(3);
  await expect(page.locator("section.gallery-generating .gallery-tile")).toHaveCount(3);
  await expect(page.getByTestId("queue-badge")).toHaveText("3");
  // Nothing beyond the three was posted once the page has settled.
  await page.waitForLoadState("networkidle");
  expect(posted).toHaveLength(3);
}

test.describe(`at ${desktop.width}x${desktop.height}`, () => {
  test.use({ viewport: desktop });

  test("the Images field sits in Settings beside Seed, fits the form, keeps Generate reachable, and a count of three posts three jobs", async ({ page }) => {
    const form = page.locator("form.generate-panel__form");
    // Settings stays below the fold, shut: the field adds nothing to the first screen.
    await expect(form.getByTestId("toggle-settings")).toHaveAttribute("aria-expanded", "false");
    await expect(form.locator("#batch-count")).toBeHidden();
    await form.getByTestId("toggle-settings").click();
    await expectFieldInSettings(page, form, desktop);
    await expect(form.locator('label[for="batch-count"]')).toHaveText("Images");
    await expectThreeJobs(page, form);
    await expect(form.getByTestId("toggle-settings")).toContainText("seed random · 28 steps · ×3");
  });
});

/** A Chinese input method types full-width digits; Seed and Images hold them as ASCII digits, and the jobs carry them. */
test.describe(`full-width digits at ${desktop.width}x${desktop.height} in Traditional Chinese`, () => {
  test.use({ viewport: desktop, locale: "zh-TW" });

  test("１２３ typed into 種子 becomes 123, ２ typed into 張數 becomes 2, and Generate posts seeds 123 and 124", async ({ page }) => {
    const form = page.locator("form.generate-panel__form");
    await form.getByTestId("toggle-settings").click();
    const seed = form.locator("#seed");
    // Clicked, as a user puts the caret there; focused while Settings is still opening, Chromium reports the caret at 0.
    await seed.click();
    await seed.pressSequentially("１２３");
    await expect(seed).toHaveValue("123");
    await expect(form.getByRole("radio", { name: "固定" })).toBeChecked();
    await typeCount(form, "２");
    await expect(form.locator("#batch-count")).toHaveValue("2");
    await form.locator('.generate-panel__footer button[type="submit"]').click();
    await expect.poll(() => posted.length).toBe(2);
    expect(posted.map((body) => body.inputs?.["seed"])).toEqual([123, 124]);
    await expect(form.locator('[role="alert"]')).toHaveCount(0);
  });

  test("full-width digits typed in the middle of 種子 become ASCII digits there, with the caret after them", async ({ page }) => {
    const form = page.locator("form.generate-panel__form");
    await form.getByTestId("toggle-settings").click();
    const seed = form.locator("#seed");
    await seed.fill("13");
    await seed.evaluate((input: HTMLInputElement) => input.setSelectionRange(1, 1));
    await page.keyboard.insertText("２");
    await page.keyboard.insertText("９");
    await expect(seed).toHaveValue("1293");
    expect(await seed.evaluate((input: HTMLInputElement) => [input.selectionStart, input.selectionEnd])).toEqual([3, 3]);
  });

  test("full-width digits typed into 寬度, a number field, are kept as ASCII digits and sent", async ({ page }) => {
    const form = page.locator("form.generate-panel__form");
    await form.getByTestId("toggle-custom-size").click();
    const width = form.getByTestId("size-width");
    await width.click();
    await width.fill("");
    await width.pressSequentially("１０２４");
    await expect(width).toHaveValue("1024");
    await form.locator('.generate-panel__footer button[type="submit"]').click();
    await expect.poll(() => posted.length).toBe(1);
    expect(posted[0]?.inputs?.["width"]).toBe(1024);
  });

  test("an input method's composition in 種子 stays as it is shown until it is committed, then becomes ASCII digits", async ({ page }) => {
    const form = page.locator("form.generate-panel__form");
    await form.getByTestId("toggle-settings").click();
    const seed = form.locator("#seed");
    await seed.click();
    // Chromium's own input method events, as a Chinese input method sends them.
    const cdp = await page.context().newCDPSession(page);
    await cdp.send("Input.imeSetComposition", { text: "１", selectionStart: 1, selectionEnd: 1 });
    await expect(seed).toHaveValue("１");
    await cdp.send("Input.imeSetComposition", { text: "１２", selectionStart: 2, selectionEnd: 2 });
    await expect(seed).toHaveValue("１２");
    await cdp.send("Input.insertText", { text: "１２" });
    await expect(seed).toHaveValue("12");
    await typeCount(form, "1");
    await form.locator('.generate-panel__footer button[type="submit"]').click();
    await expect.poll(() => posted.length).toBe(1);
    expect(posted[0]?.inputs?.["seed"]).toBe(12);
  });
});

/** Types into the field key by key, as a user does, so text the field cannot hold is typed as far as it goes. */
async function typeCount(form: Locator, value: string): Promise<void> {
  const field = form.locator("#batch-count");
  await field.fill("");
  await field.pressSequentially(value);
}

/** The form's own error is what Generate shows for text that is not a count, and the browser says nothing of it. */
test.describe(`a count that is not a number at ${desktop.width}x${desktop.height}`, () => {
  test.use({ viewport: desktop });

  test("shows the form's error, with Settings open and shut, replaces an older error, and posts nothing", async ({ page }) => {
    const form = page.locator("form.generate-panel__form");
    const generate = form.locator('.generate-panel__footer button[type="submit"]');
    const alert = form.locator('[role="alert"]');
    const message = "Images must be a whole number from 1 to 8.";
    const toggle = form.getByTestId("toggle-settings");
    await toggle.click();

    for (const value of ["1e", "e", "-", ".", "--", "three"]) {
      await typeCount(form, value);
      // The browser has nothing to say about the field: it is valid to it, so it does not stop the submit.
      expect(await form.locator("#batch-count").evaluate((field: HTMLInputElement) => field.validity.valid)).toBe(true);
      await generate.click();
      await expect(alert).toHaveText(message);
      expect(posted).toHaveLength(0);
    }

    // An older error of the form goes: the seed's, for a typed seed that is not a number, is replaced by this one.
    await form.locator("#seed").fill("not a seed");
    await form.locator("#batch-count").fill("2");
    await generate.click();
    await expect(alert).toContainText("Seed must be an integer");
    await form.locator("#seed").fill("5");
    await typeCount(form, "1e");
    await generate.click();
    await expect(alert).toHaveText(message);

    // With Settings shut Generate still answers, and with a count that is fixed it posts.
    await typeCount(form, "e");
    await toggle.click();
    await expect(toggle).toHaveAttribute("aria-expanded", "false");
    await generate.click();
    await expect(alert).toHaveText(message);
    expect(posted).toHaveLength(0);
    await toggle.click();
    await form.locator("#batch-count").fill("2");
    await generate.click();
    await expect.poll(() => posted.length).toBe(2);
    await expect(alert).toHaveCount(0);
  });
});

test.describe(`at ${phone.width}x${phone.height} in Traditional Chinese`, () => {
  test.use({ viewport: phone, hasTouch: true, isMobile: true, locale: "zh-TW" });

  test("the 張數 field sits in Settings beside Seed in the drawer, fits it, keeps Generate reachable, and a count of three posts three jobs", async ({ page }) => {
    const drawer = page.getByRole("dialog", { name: "建立圖片" });
    await page.getByTestId("open-create-drawer").tap();
    await expect(drawer).toBeVisible();
    const form = drawer.locator("form.generate-panel__form");
    await expect(form.getByTestId("toggle-settings")).toHaveAttribute("aria-expanded", "false");
    await expect(form.locator("#batch-count")).toBeHidden();
    await form.getByTestId("toggle-settings").tap();
    await expectFieldInSettings(page, form, phone);
    await expect(form.locator('label[for="batch-count"]')).toHaveText("張數");
    await form.locator("#batch-count").fill("3");
    await expect(form.getByTestId("toggle-settings")).toContainText("· ×3");
    await form.locator('.generate-panel__footer button[type="submit"]').tap();
    await expect.poll(() => posted.length).toBe(3);
    expect(new Set(posted.map((body) => body.inputs?.["seed"])).size).toBe(3);
    // The drawer closes once the whole batch has posted, and the gallery behind it holds three tiles.
    await expect(drawer).toHaveCount(0);
    await expect(page.locator("section.gallery-generating .gallery-tile")).toHaveCount(3);
    await page.waitForLoadState("networkidle");
    expect(posted).toHaveLength(3);
  });
});
