import { expect, test, type Page, type Route } from "@playwright/test";
import type { components } from "../src/api/schema";
import { mockApi } from "./fixtures";

type Schemas = components["schemas"];
type Viewport = { width: number; height: number };
type Locale = "en" | "zh-Hant";

const viewports: Viewport[] = [
  { width: 1440, height: 900 },
  { width: 1024, height: 768 },
  { width: 390, height: 844 },
  { width: 320, height: 640 },
];
const placementViewports: Viewport[] = [
  { width: 1440, height: 900 },
  { width: 1180, height: 820 },
  { width: 1088, height: 768 },
  { width: 1087, height: 768 },
  { width: 1024, height: 768 },
  { width: 1023, height: 768 },
  { width: 769, height: 1024 },
  { width: 900, height: 700 },
  { width: 800, height: 1024 },
  { width: 768, height: 1024 },
  { width: 390, height: 844 },
  { width: 360, height: 640 },
  { width: 320, height: 640 },
];

/** The notice uses the bar's free middle from 960 px, except from 1024 px to 1087 px, where the bar also holds Create. */
function noticePlace(width: number): "title-replacing" | "free-middle" {
  return width < 960 || (width >= 1024 && width < 1088) ? "title-replacing" : "free-middle";
}

let unmocked: string[] = [];
let failedPolls = new Set<number>();
let postedJobs = 0;
const releasePolls = new Map<number, () => void>();

async function waitForMotionToFinish(page: Page): Promise<void> {
  await page.locator(".studio-create-drawer").evaluate(async element => {
    await Promise.all(element.getAnimations({ subtree: true }).map(animation =>
      animation.finished.catch(() => undefined),
    ));
  });
}

async function routeFailedJobs(page: Page): Promise<void> {
  failedPolls = new Set();
  postedJobs = 0;
  releasePolls.clear();
  const pollGates = new Map<number, Promise<void>>();
  await page.route("**/jobs**", async (route: Route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (request.method() === "POST" && url.pathname === "/jobs") {
      const index = postedJobs++;
      const id = `failure-notice-job-${index + 1}`;
      let release!: () => void;
      const gate = new Promise<void>(resolve => { release = resolve; });
      pollGates.set(index, gate);
      releasePolls.set(index, release);
      const body = request.postDataJSON() as Schemas["CreateJobRequest"];
      const createdAt = new Date(Date.UTC(2026, 10, 19, 0, 0, index)).toISOString();
      const job: Schemas["Job"] = {
        id, workflow: body.workflow, preset: body.preset ?? null, contract_version: 1,
        inputs: { ...body.inputs }, settings: body.settings ?? null, state: "queued", images: [], error: null,
        created_at: createdAt, updated_at: createdAt, trashed_at: null, purge_at: null,
      };
      await route.fulfill({ status: 201, json: job });
      return;
    }
    const match = url.pathname.match(/^\/jobs\/failure-notice-job-(\d+)$/);
    if (request.method() === "GET" && match !== null) {
      const index = Number(match[1]) - 1;
      await pollGates.get(index);
      failedPolls.add(index);
      const createdAt = new Date(Date.UTC(2026, 10, 19, 0, 0, index)).toISOString();
      const job: Schemas["Job"] = {
        id: `failure-notice-job-${index + 1}`, workflow: "txt2img", preset: null, contract_version: 1,
        inputs: { prompt: "notice placement" }, settings: null, state: "failed", images: [],
        error: `The prompt was rejected ${index + 1}.`, created_at: createdAt,
        updated_at: createdAt, trashed_at: null, purge_at: null,
      };
      await route.fulfill({ status: 200, json: job });
      return;
    }
    await route.fallback();
  });
}

async function openAtViewport(page: Page, viewport: Viewport): Promise<void> {
  await page.setViewportSize(viewport);
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "Waifu Studio" })).toBeVisible();
}

async function chooseLocale(page: Page, locale: Locale): Promise<void> {
  if (await page.locator("html").getAttribute("lang") === locale) return;
  const actions = page.locator(".studio-topbar__actions");
  if (await page.locator("header.studio-topbar").getAttribute("data-compact") === "true") {
    await actions.getByRole("button").last().click();
  } else {
    await actions.getByRole("button", { name: /^(Language:|語言：)/ }).click();
  }
  await page.getByRole("menuitemradio", { name: locale === "en" ? "English" : "繁體中文" }).click();
}

async function submitFailure(page: Page, index: number, release = true): Promise<void> {
  const form = page.locator("form.generate-panel__form").last();
  if (!(await form.isVisible())) {
    const openPanel = page.getByTestId("open-create-panel");
    if (await openPanel.isVisible()) {
      await openPanel.click();
    } else {
      await page.getByTestId("open-create-drawer").click();
      await expect(page.getByRole("dialog", { name: /Create image|建立圖片/ })).toBeVisible();
    }
  }
  await expect(form).toBeVisible();
  await form.locator("#prompt").fill("notice placement");
  await form.locator('.generate-panel__footer button[type="submit"]').click();
  await expect.poll(() => postedJobs).toBe(index + 1);
  await expect(page.getByRole("dialog", { name: "Create image" })).toHaveCount(0);
  if (!release) return;
  releasePolls.get(index)?.();
  await expect.poll(() => failedPolls.has(index)).toBe(true);
}

async function expectNoticeInsideStableBar(
  page: Page,
  viewport: Viewport,
  heightBefore: number,
  expectedMode: "free-middle" | "title-replacing",
  locale: Locale = "en",
): Promise<void> {
  const header = page.locator("header.studio-topbar");
  const notice = page.getByTestId("job-failure-notice");
  await expect(notice).toBeVisible();
  const [barBox, noticeBox] = await Promise.all([header.boundingBox(), notice.boundingBox()]);
  expect(barBox).not.toBeNull();
  expect(noticeBox).not.toBeNull();
  expect(noticeBox!.x).toBeGreaterThanOrEqual(barBox!.x);
  expect(noticeBox!.y).toBeGreaterThanOrEqual(barBox!.y);
  expect(noticeBox!.x + noticeBox!.width).toBeLessThanOrEqual(barBox!.x + barBox!.width);
  expect(noticeBox!.y + noticeBox!.height).toBeLessThanOrEqual(barBox!.y + barBox!.height);
  expect(barBox!.height).toBe(heightBefore);
  expect(noticeBox!.x).toBeGreaterThanOrEqual(0);
  expect(noticeBox!.y).toBeGreaterThanOrEqual(0);
  expect(noticeBox!.x + noticeBox!.width).toBeLessThanOrEqual(viewport.width + 0.5);
  expect(noticeBox!.y + noticeBox!.height).toBeLessThanOrEqual(viewport.height + 0.5);

  const hitTest = await page.evaluate(() => {
    const controls = [...document.querySelectorAll<HTMLElement>(".studio-topbar button")];
    const failures: string[] = [];
    for (const control of controls) {
      const style = getComputedStyle(control);
      const bounds = control.getBoundingClientRect();
      const visible = style.display !== "none" && style.visibility !== "hidden" && Number(style.opacity) > 0
        && bounds.width > 0 && bounds.height > 0
        && bounds.right > 0 && bounds.bottom > 0
        && bounds.left < innerWidth && bounds.top < innerHeight;
      if (!visible) continue;
      const x = bounds.x + bounds.width / 2;
      const y = bounds.y + bounds.height / 2;
      const point = document.elementFromPoint(x, y);
      if (point === null || !control.contains(point)) {
        failures.push(JSON.stringify({ label: control.getAttribute("aria-label") ?? control.textContent?.trim(),
          rect: { x: bounds.x, y: bounds.y, width: bounds.width, height: bounds.height },
          hit: point === null ? null : { tag: point.tagName, class: typeof point.className === "string" ? point.className : "" } }));
      }
    }
    const bar = document.querySelector<HTMLElement>("header.studio-topbar")!;
    const card = document.querySelector<HTMLElement>('[data-testid="job-failure-notice"]')!;
    const message = card.querySelector<HTMLElement>(".studio-job-failure-notice__message")!;
    const actions = card.querySelector<HTMLElement>(".studio-job-failure-notice__actions")!;
    const brand = bar.querySelector<HTMLElement>(".studio-topbar__brand")!;
    const actionRects = [...actions.querySelectorAll<HTMLElement>("button")].map(control => {
      const bounds = control.getBoundingClientRect();
      return { label: control.getAttribute("aria-label") ?? control.textContent?.trim(),
        x: bounds.x, y: bounds.y, width: bounds.width, height: bounds.height };
    });
    return { failures, bar: bar.getBoundingClientRect().toJSON(), notice: card.getBoundingClientRect().toJSON(),
      message: { text: message.textContent, width: message.getBoundingClientRect().width,
        clientWidth: message.clientWidth, scrollWidth: message.scrollWidth },
      mode: getComputedStyle(brand).display === "none" ? "title-replacing" : "free-middle", actionRects,
      actions: actions.getBoundingClientRect().toJSON(), cardStyle: { display: getComputedStyle(card).display,
        align: getComputedStyle(card).alignItems, padding: getComputedStyle(card).padding,
        height: getComputedStyle(card).height, margin: getComputedStyle(card).margin },
      actionStyle: { display: getComputedStyle(actions).display, align: getComputedStyle(actions).alignItems,
        margin: getComputedStyle(actions).margin } };
  });
  expect(hitTest.failures, JSON.stringify(hitTest)).toEqual([]);
  expect(hitTest.message.scrollWidth, JSON.stringify(hitTest.message)).toBeLessThanOrEqual(hitTest.message.clientWidth);
  expect(hitTest.mode).toBe(expectedMode);
  for (const action of hitTest.actionRects) {
    expect(action.x, JSON.stringify(action)).toBeGreaterThanOrEqual(noticeBox!.x);
    expect(action.x + action.width, JSON.stringify(action)).toBeLessThanOrEqual(noticeBox!.x + noticeBox!.width + 0.5);
    expect(action.y, JSON.stringify(action)).toBeGreaterThanOrEqual(noticeBox!.y);
    expect(action.y + action.height, JSON.stringify(action)).toBeLessThanOrEqual(noticeBox!.y + noticeBox!.height + 0.5);
  }
  const viewAction = hitTest.actionRects.find(action => action.label === (locale === "zh-Hant" ? "查看" : "View"));
  const closeAction = hitTest.actionRects.find(action => action.label === (locale === "zh-Hant" ? "關閉" : "Close"));
  expect(viewAction, JSON.stringify(hitTest.actionRects)).toBeDefined();
  expect(closeAction, JSON.stringify(hitTest.actionRects)).toBeDefined();
  if (viewport.width <= 768) {
    expect(viewAction!.width, JSON.stringify(viewAction)).toBeGreaterThanOrEqual(36);
    expect(viewAction!.height, JSON.stringify(viewAction)).toBeGreaterThanOrEqual(36);
    expect(closeAction!.width, JSON.stringify(closeAction)).toBeGreaterThanOrEqual(36);
    expect(closeAction!.height, JSON.stringify(closeAction)).toBeGreaterThanOrEqual(36);
  }
  console.log(`failure-notice ${viewport.width}x${viewport.height}: ${JSON.stringify(hitTest)}`);

  // Moving over the notice pauses its real eight-second timer while the rest of this case runs.
  await notice.hover();
}

async function expectQueueHeadingNotCovered(page: Page): Promise<void> {
  await page.getByTestId("queue-badge").click();
  const heading = page.locator(".studio-queue-popover__title");
  await expect(heading).toBeVisible();
  const canReachHeading = await heading.evaluate(element => {
    const bounds = element.getBoundingClientRect();
    const hit = document.elementFromPoint(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2);
    return hit !== null && element.contains(hit);
  });
  expect(canReachHeading).toBe(true);
  await expect(heading).toBeInViewport();
}

test.beforeEach(async ({ page, baseURL }) => {
  if (baseURL === undefined) throw new Error("The Playwright config must set baseURL");
  unmocked = await mockApi(page, new URL(baseURL).origin);
  await routeFailedJobs(page);
});

test.afterEach(() => {
  expect(unmocked, "every request is a dev server asset or has a fixture").toEqual([]);
});

test("keeps the complete failure notice usable across the width and locale matrix", async ({ page }) => {
  // About 90 s on a developer machine and over 180 s on a CI runner, for one pass over the whole matrix.
  test.setTimeout(480_000);
  for (const viewport of placementViewports) {
    for (const locale of ["en", "zh-Hant"] as const) {
      await openAtViewport(page, viewport);
      await chooseLocale(page, locale);
      const before = await page.locator("header.studio-topbar").boundingBox();
      expect(before).not.toBeNull();
      await submitFailure(page, postedJobs);

      const notice = page.getByTestId("job-failure-notice");
      await expect(notice).toBeVisible();
      await expect(notice).toContainText(locale === "en" ? "1 job failed" : "1 個工作失敗");
      await expectNoticeInsideStableBar(page, viewport, before!.height,
        noticePlace(viewport.width), locale);
      await expectQueueHeadingNotCovered(page);
    }
  }

  for (const locale of ["en", "zh-Hant"] as const) {
    const phone = placementViewports.find(viewport => viewport.width === 320)!;
    const tablet = placementViewports.find(viewport => viewport.width === 768)!;
    await openAtViewport(page, phone);
    await chooseLocale(page, locale);
    const phoneBefore = await page.locator("header.studio-topbar").boundingBox();
    expect(phoneBefore).not.toBeNull();
    await page.setViewportSize(tablet);
    await expect(page.locator("header.studio-topbar")).not.toHaveAttribute("data-compact", "true");
    const tabletBefore = await page.locator("header.studio-topbar").boundingBox();
    expect(tabletBefore).not.toBeNull();
    await page.setViewportSize(placementViewports[0]!);
    await expect(page.getByTestId("open-create-panel")).toBeVisible();

    const firstIndex = postedJobs;
    for (let offset = 0; offset < 12; offset += 1) {
      await submitFailure(page, firstIndex + offset, false);
    }
    for (let offset = 0; offset < 12; offset += 1) releasePolls.get(firstIndex + offset)?.();
    await expect.poll(() => Array.from({ length: 12 }, (_, index) => failedPolls.has(firstIndex + index))
      .filter(Boolean).length).toBe(12);

    const notice = page.getByTestId("job-failure-notice");
    await expect(notice).toContainText(locale === "en" ? "12 jobs failed" : "12 個工作失敗");
    await page.setViewportSize(tablet);
    await expect(page.locator("header.studio-topbar")).not.toHaveAttribute("data-compact", "true");
    await expectNoticeInsideStableBar(page, tablet, tabletBefore!.height, "title-replacing", locale);
    await page.setViewportSize(phone);
    await expect(page.locator("header.studio-topbar")).toHaveAttribute("data-compact", "true");
    await expectNoticeInsideStableBar(page, phone, phoneBefore!.height, "title-replacing", locale);
  }
});

test("defers the notice while the Models drawer covers the bar and starts its timer when it closes", async ({ page }) => {
  test.setTimeout(20_000);
  await page.route("**/models", route => route.fulfill({
    status: 200,
    json: { helper: "reachable", busy: false, models: [] },
  }));
  await openAtViewport(page, viewports[0]!);
  await submitFailure(page, 0);

  const notice = page.getByTestId("job-failure-notice");
  await page.getByRole("button", { name: "Models", exact: true }).click();
  const models = page.getByRole("dialog", { name: "Models" });
  await expect(models).toBeVisible();
  await expect(notice).toHaveCount(0);
  await expect(page.getByTestId("job-failure-announcer")).toHaveText("");

  await models.getByRole("button", { name: "Close" }).click();
  await expect(models).toHaveCount(0);
  await expect(notice).toContainText("1 job failed");
  await expect(notice).toHaveCount(0, { timeout: 10_000 });
});

for (const viewport of viewports) {
  test(`defers a new failure notice while the viewer covers the bar at ${viewport.width}x${viewport.height}`, async ({ page }) => {
    await openAtViewport(page, viewport);
    await submitFailure(page, 0, false);
    await submitFailure(page, 1, false);

    releasePolls.get(0)?.();
    await expect.poll(() => failedPolls.has(0)).toBe(true);
    const notice = page.getByTestId("job-failure-notice");
    await expect(notice).toBeVisible();
    await notice.getByRole("button", { name: "View" }).click();
    const viewer = page.getByRole("dialog", { name: /Image viewer/ });
    await expect(viewer).toContainText("The prompt was rejected 1.");

    releasePolls.get(1)?.();
    await expect.poll(() => failedPolls.has(1)).toBe(true);
    await expect(page.getByTestId("job-failure-notice")).toHaveCount(0);
    await expect(page.getByTestId("job-failure-announcer")).toHaveText("");
    await viewer.locator('button[aria-label="Close"]').click();
    const bar = page.locator("header.studio-topbar");
    const boxAfterViewer = await bar.boundingBox();
    if (boxAfterViewer === null || boxAfterViewer.y < 0 || boxAfterViewer.y + boxAfterViewer.height > viewport.height) {
      await expect(page.getByTestId("job-failure-notice")).toHaveCount(0);
      await page.evaluate(() => window.scrollTo(0, 0));
    }
    await expect(page.getByTestId("job-failure-notice")).toContainText("1 job failed");
    await expectNoticeInsideStableBar(page, viewport, (await bar.boundingBox())!.height,
      noticePlace(viewport.width));
  });
}

for (const viewport of [viewports[2]!, viewports[3]!]) {
  test(`defers a failure notice while the phone Create drawer is open at ${viewport.width}px`, async ({ page }) => {
    await openAtViewport(page, viewport);
    await page.getByTestId("open-create-drawer").click();
    const drawer = page.getByRole("dialog", { name: "Create image" });
    await expect(drawer).toBeVisible();
    const form = drawer.locator("form.generate-panel__form");
    await form.locator("#prompt").fill("notice placement");
    await form.locator('.generate-panel__footer button[type="submit"]').click();
    await expect.poll(() => postedJobs).toBe(1);
    await expect(drawer).toHaveCount(0);
    await page.getByTestId("open-create-drawer").click();
    await expect(drawer).toBeVisible();
    releasePolls.get(0)?.();
    await expect.poll(() => failedPolls.has(0)).toBe(true);
    await expect(page.getByTestId("job-failure-notice")).toHaveCount(0);

    await drawer.getByRole("button", { name: "Close" }).click();
    await waitForMotionToFinish(page);
    await expect(page.getByTestId("job-failure-notice")).toContainText("1 job failed");
    await expectNoticeInsideStableBar(page, viewport, (await page.locator("header.studio-topbar").boundingBox())!.height,
      "title-replacing");
  });
}
