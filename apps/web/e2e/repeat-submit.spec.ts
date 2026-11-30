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
const TITLE = "Generate the same image again?";

let unmocked: string[] = [];
let posted: Schemas["CreateJobRequest"][] = [];

/**
 * Records each posted job as the api does, so `GET /jobs` lists it newest first and the next
 * fixed-seed submit can find it. Registered after the shared fixtures, so it answers first.
 */
async function recordJobs(page: Page): Promise<void> {
  const recorded: Schemas["Job"][] = [];
  await page.route("**/jobs**", async (route: Route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (request.method() === "POST" && url.pathname === "/jobs") {
      const body = request.postDataJSON() as Schemas["CreateJobRequest"];
      posted.push(body);
      const created = new Date(Date.UTC(2026, 10, 3, 10, 0, posted.length)).toISOString();
      const job: Schemas["Job"] = {
        id: `repeat-${posted.length}`, workflow: body.workflow, preset: body.preset ?? null, contract_version: 1,
        inputs: { ...body.inputs }, settings: body.settings ?? null, state: "succeeded", images: [], error: null,
        created_at: created, updated_at: created, trashed_at: null, purge_at: null,
      };
      recorded.unshift(job);
      await route.fulfill({ status: 201, json: job });
      return;
    }
    if (request.method() === "GET" && url.pathname === "/jobs" && url.searchParams.get("limit") === "5") {
      await route.fulfill({ status: 200, json: recorded });
      return;
    }
    await route.fallback();
  });
}

test.beforeEach(async ({ page, baseURL }) => {
  if (baseURL === undefined) throw new Error("The Playwright config must set baseURL");
  posted = [];
  unmocked = await mockApi(page, new URL(baseURL).origin);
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

async function expectDialogInView(page: Page, dialog: Locator, viewport: Viewport): Promise<void> {
  await expect(dialog).toBeVisible();
  await expectInsideViewport(dialog, viewport);
  await expectInsideViewport(dialog.getByRole("button", { name: "Cancel", exact: true }), viewport);
  await expectInsideViewport(dialog.getByRole("button", { name: "Generate anyway", exact: true }), viewport);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(viewport.width);
}

async function readBox(locator: Locator): Promise<Box> {
  const box = await locator.boundingBox();
  expect(box).not.toBeNull();
  return box!;
}

async function waitForMotionToFinish(locator: Locator): Promise<void> {
  await locator.evaluate(async (element) => {
    await Promise.all(element.getAnimations({ subtree: true }).map((animation) =>
      animation.finished.catch(() => undefined),
    ));
  });
}

/** The confirmation is gone and the browser has observed the POST queue return to idle. */
async function waitForPostQueueToDrain(page: Page, dialog: Locator): Promise<void> {
  await expect(dialog).toHaveCount(0);
  await page.waitForLoadState("networkidle");
}

function sameBox(first: Box, second: Box | null): boolean {
  return second !== null && ["x", "y", "width", "height"].every((key) =>
    Math.abs(first[key as keyof Box] - second[key as keyof Box]) <= 0.5,
  );
}

test.describe(`at ${desktop.width}x${desktop.height} by keyboard`, () => {
  test.use({ viewport: desktop });

  test("a completed submission leaves the form and Generate button in place", async ({ page }) => {
    const panel = page.locator(".generate-panel");
    const form = panel.locator("form.generate-panel__form");
    const button = form.locator('.generate-panel__footer button[type="submit"]');
    await expect(button).toBeEnabled();
    const initial = {
      panel: await readBox(panel),
      form: await readBox(form),
      footer: await readBox(form.locator(".generate-panel__footer")),
      button: await readBox(button),
    };

    await button.click();
    await expect.poll(() => posted.length).toBe(1);
    await expect(button).toBeEnabled();
    await expect(form.locator('[role="status"]')).toHaveCount(0);
    await expect.poll(async () =>
      sameBox(initial.panel, await panel.boundingBox())
      && sameBox(initial.form, await form.boundingBox())
      && sameBox(initial.footer, await form.locator(".generate-panel__footer").boundingBox())
      && sameBox(initial.button, await button.boundingBox()),
    ).toBe(true);
  });

  test("a fixed-seed repeat of the newest job asks inside the viewport; Escape and Cancel post nothing, Generate anyway posts once", async ({ page }) => {
    const generate = page.getByRole("button", { name: "Generate", exact: true });
    const dialog = page.getByRole("dialog", { name: TITLE });
    await page.getByTestId("toggle-settings").click();
    await page.locator("#seed").fill("77");
    await generate.focus();
    await page.keyboard.press("Enter");
    await expect.poll(() => posted.length).toBe(1);
    await expect(dialog).toHaveCount(0);

    // Generate is disabled while a job is sent, which drops its focus, so the next Enter starts from it again.
    await generate.focus();
    await page.keyboard.press("Enter");
    await expectDialogInView(page, dialog, desktop);
    await expect(dialog.getByRole("button", { name: "Cancel", exact: true })).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
    await expect(generate).toBeFocused();

    await page.keyboard.press("Enter");
    await expect(dialog.getByRole("button", { name: "Cancel", exact: true })).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(dialog).toHaveCount(0);
    await expect(generate).toBeFocused();
    expect(posted).toHaveLength(1);
    await expect(page.locator("#seed")).toHaveValue("77");

    await page.keyboard.press("Enter");
    await expect(dialog.getByRole("button", { name: "Cancel", exact: true })).toBeFocused();
    // Tab stays inside the dialog and reaches Generate anyway.
    await page.keyboard.press("Tab");
    await expect(dialog.getByRole("button", { name: "Generate anyway", exact: true })).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(dialog).toHaveCount(0);
    await expect.poll(() => posted.length).toBeGreaterThanOrEqual(2);
    expect(posted[1]).toEqual(posted[0]);
    await expect(generate).toBeEnabled();
    await waitForPostQueueToDrain(page, dialog);
    expect(posted).toHaveLength(2);
  });
});

test.describe(`at ${phone.width}x${phone.height} by touch`, () => {
  test.use({ viewport: phone, hasTouch: true, isMobile: true });

  test("a completed submission leaves the form and Generate button in place", async ({ page }) => {
    const drawer = page.getByRole("dialog", { name: "Create image" });
    await page.getByTestId("open-create-drawer").tap();
    await expect(drawer).toBeVisible();
    await waitForMotionToFinish(page.getByTestId("create-drawer"));
    const panel = drawer.locator(".generate-panel");
    const form = panel.locator("form.generate-panel__form");
    const button = form.locator('.generate-panel__footer button[type="submit"]');
    await expect(button).toBeEnabled();
    const initial = {
      panel: await readBox(panel),
      form: await readBox(form),
      footer: await readBox(form.locator(".generate-panel__footer")),
      button: await readBox(button),
    };

    await button.tap();
    await expect.poll(() => posted.length).toBe(1);
    await expect(drawer).toHaveCount(0);
    await page.getByTestId("open-create-drawer").tap();
    await expect(drawer).toBeVisible();
    await waitForMotionToFinish(page.getByTestId("create-drawer"));
    await expect(button).toBeEnabled();
    await expect(form.locator('[role="status"]')).toHaveCount(0);
    await expect.poll(async () =>
      sameBox(initial.panel, await panel.boundingBox())
      && sameBox(initial.form, await form.boundingBox())
      && sameBox(initial.footer, await form.locator(".generate-panel__footer").boundingBox())
      && sameBox(initial.button, await button.boundingBox()),
    ).toBe(true);
  });

  test("the confirmation lies inside the viewport, Cancel posts nothing and Generate anyway posts once", async ({ page }) => {
    const drawer = page.getByRole("dialog", { name: "Create image" });
    const generate = drawer.getByRole("button", { name: "Generate", exact: true });
    const dialog = page.getByRole("dialog", { name: TITLE });
    await page.getByTestId("open-create-drawer").tap();
    await expect(drawer).toBeVisible();
    await drawer.getByTestId("toggle-settings").tap();
    await drawer.locator("#seed").fill("77");
    await generate.tap();
    await expect.poll(() => posted.length).toBe(1);
    await expect(drawer).toHaveCount(0);

    await page.getByTestId("open-create-drawer").tap();
    await expect(drawer.locator("#seed")).toHaveValue("77");
    await generate.tap();
    await expectDialogInView(page, dialog, phone);
    await dialog.getByRole("button", { name: "Cancel", exact: true }).tap();
    await expect(dialog).toHaveCount(0);
    await expect(drawer).toBeVisible();
    await expect(generate).toBeFocused();
    expect(posted).toHaveLength(1);

    await generate.tap();
    await expectDialogInView(page, dialog, phone);
    await dialog.getByRole("button", { name: "Generate anyway", exact: true }).tap();
    await expect(dialog).toHaveCount(0);
    await expect.poll(() => posted.length).toBeGreaterThanOrEqual(2);
    expect(posted[1]).toEqual(posted[0]);
    await expect(drawer).toHaveCount(0);
    await waitForPostQueueToDrain(page, dialog);
    expect(posted).toHaveLength(2);
  });
});
