import { expect, test, type Locator, type Page } from "@playwright/test";
import { finishedJobs, mockApi, networkSettled, openAllJobs } from "./fixtures";

declare const process: { env: Record<string, string | undefined> };

const FIRST_LOAD_JS_BUDGET_BYTES = 980_000;

const DETAIL_PRESET = {
  name: "anime",
  workflow: "anime",
  model: "anime-model.safetensors",
  license: "Example licence",
  source_url: "https://example.test/anime",
  style_tags: [],
  negative_tags: [],
  rating: {},
  params: { steps: 28, cfg: 5, width: 832, height: 1216, sampler: "euler" },
  size: { width: { default: 832, min: 64, max: 2048 }, height: { default: 1216, min: 64, max: 2048 } },
  inpaint: null,
  detail: {
    workflow: "detail-flow",
    denoise: { default: 0.4, min: 0.05, max: 1 },
    threshold: { default: 0.5, min: 0.05, max: 1 },
    detector: "bbox/boxes.pt",
    detectors: ["bbox/boxes.pt"],
    params: { steps: 28, cfg: 5 },
  },
  default: true,
};

const RETOUCH_PRESET = {
  name: "anime", workflow: "anime", model: "anime-model.safetensors", license: "Example licence", source_url: "https://example.test/anime",
  style_tags: ["masterpiece"], negative_tags: ["low quality"], rating: {},
  params: { steps: 28, cfg: 5, width: 832, height: 1216 },
  size: { width: { default: 832, min: 64, max: 2048 }, height: { default: 1216, min: 64, max: 2048 } },
  inpaint: { workflow: "inpaint-anime", denoise: { default: 0.7, min: 0.05, max: 1 }, params: { steps: 28, cfg: 5 } },
  default: true,
};

const SOURCE_PNG = "iVBORw0KGgoAAAANSUhEUgAAAEAAAAAwCAIAAAAuKetIAAAAU0lEQVR4nO3PQQ3AIADAQEAhcpCIrIngcVnSU9DOe/b4s6UDXjWgNaA1oDWgNaA1oDWgNaA1oDWgNaA1oDWgNaA1oDWgNaA1oDWgNaA1oDWgNaB9eTkB8DLO5DMAAAAASUVORK5CYII=";

type ViewerPlacementOptions = {
  viewport?: { width: number; height: number };
  language?: "en" | "zh-Hant";
  expandedPhoneSheet?: boolean;
};

async function failDetailChunk(page: Page, baseURL: string, options: ViewerPlacementOptions = {}): Promise<{
  tile: Locator;
  viewer: Locator;
  notice: Locator;
  unmocked: string[];
}> {
  const viewport = options.viewport ?? { width: 1440, height: 900 };
  await page.setViewportSize(viewport);
  if (options.language !== undefined) {
    await page.addInitScript((language) => window.localStorage.setItem("waifu.locale", language), options.language);
  }
  const unmocked = await mockApi(page, new URL(baseURL).origin, { createOpen: false, finished: finishedJobs(5) });
  await page.route("**/presets", (route) => route.fulfill({ json: [DETAIL_PRESET] }));
  let blockedRequest = false;
  const detailChunk = /\/(?:src\/components\/detail\/DetailDialog\.tsx(?:\?.*)?|assets\/DetailDialog-[^/]+\.js(?:\?.*)?)$/;
  page.on("request", (request) => {
    if (detailChunk.test(new URL(request.url()).pathname + new URL(request.url()).search)) blockedRequest = true;
  });
  await page.route(detailChunk, (route) => route.abort());
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "Waifu Studio" })).toBeVisible();
  await networkSettled(page);
  await openAllJobs(page);
  await networkSettled(page);

  const tile = page.locator('[data-tile-key="job:done-5"] .gallery-tile-action');
  await tile.click();
  const viewer = page.getByRole("dialog").filter({ has: page.locator(".gallery-viewer__content") });
  await expect(viewer).toBeVisible();
  if (viewport.width < 768) await viewer.locator(".gallery-viewer__handle").click();
  const detailButton = options.language === "zh-Hant"
    ? viewer.getByRole("button", { name: /細修/ }).first()
    : viewer.getByRole("button", { name: "Detail image 1", exact: true });
  await detailButton.click();
  await expect.poll(() => blockedRequest).toBe(true);

  const notice = page.getByTestId("app-updated-notice");
  await expect(notice).toBeVisible();
  await expect(notice.getByRole("button").first()).toBeFocused();
  if (viewport.width < 768 && options.expandedPhoneSheet === false) {
    await viewer.locator(".gallery-viewer__handle").click();
  }
  return { tile, viewer, notice, unmocked };
}

test("gallery-only load avoids secondary surface modules and Models opens on demand", async ({ page, baseURL }) => {
  test.skip(process.env.WAIFU_E2E_PREVIEW_DIR !== undefined, "checks Vite development module requests");
  const requests: string[] = [];
  page.on("request", (request) => {
    if (request.resourceType() === "script") requests.push(request.url());
  });

  const unmocked = await mockApi(page, new URL(baseURL!).origin, { createOpen: false });
  await page.route("**/models", (route) => route.fulfill({ json: { helper: "reachable", busy: false, models: [] } }));
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "Waifu Studio" })).toBeVisible();
  await networkSettled(page);

  const initialScripts = requests.join("\n");
  expect(initialScripts).not.toMatch(/\/src\/components\/(?:retouch\/(?:MaskEditor|ExtendDialog)|detail\/DetailDialog|palette\/MoePalette|tools\/(?:ModelsPanel|SystemStatus|ReverseTagsDrawer)|character\/CharacterDrawer|tags\/TagGroupSelector|viewer\/GalleryImageViewer)\.tsx/);

  await page.getByRole("button", { name: "Models", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Models" })).toBeVisible();
  await expect.poll(() => requests.some((url) => url.includes("/src/components/tools/ModelsPanel.tsx"))).toBe(true);
  expect(requests.join("\n")).not.toContain("/src/components/tools/SystemStatus.tsx");
  const modelsDrawer = page.getByRole("dialog", { name: "Models" });
  await expect(modelsDrawer).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(modelsDrawer).toBeHidden();

  const create = page.getByTestId("open-create-drawer");
  if (await create.isVisible()) await create.click();
  else await page.getByTestId("open-create-panel").click();
  await expect(page.locator("form.generate-panel__form")).toBeVisible();
  await page.getByTestId("btn-open-character-drawer").click();
  const characterDrawer = page.getByRole("dialog").filter({ has: page.getByTestId("btn-create-character") });
  await expect(characterDrawer).toBeVisible();
  await expect.poll(() => requests.some((url) => url.includes("/src/components/character/CharacterDrawer.tsx"))).toBe(true);
  await expect.poll(() => requests.some((url) => url.includes("/src/components/palette/MoePalette.tsx"))).toBe(true);
  expect(unmocked).toEqual([]);
});

for (const viewport of [
  { width: 1440, height: 900 },
  { width: 390, height: 844 },
]) {
test("keeps Reload inside the viewer focus trap when Detail fails at " + viewport.width + "x" + viewport.height, async ({ page, baseURL }) => {
  if (baseURL === undefined) throw new Error("The Playwright config must set baseURL");
  await page.setViewportSize(viewport);
  const unmocked = await mockApi(page, new URL(baseURL).origin, {
    createOpen: false,
    finished: finishedJobs(3),
  });
  await page.route("**/presets", (route) => route.fulfill({ json: [DETAIL_PRESET] }));
  let blockedRequest = false;
  const detailChunk = /\/(?:src\/components\/detail\/DetailDialog\.tsx(?:\?.*)?|assets\/DetailDialog-[^/]+\.js(?:\?.*)?)$/;
  page.on("request", (request) => {
    const url = new URL(request.url());
    if (detailChunk.test(url.pathname + url.search)) blockedRequest = true;
  });
  await page.route(detailChunk, (route) => route.abort());
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "Waifu Studio" })).toBeVisible();
  await networkSettled(page);
  await page.locator(".gallery-grid .gallery-tile-action").first().click();

  const viewer = page.getByRole("dialog", { name: "Image viewer" });
  await expect(viewer).toBeVisible();
  if (viewport.width < 600) await viewer.getByRole("button", { name: "Details", exact: true }).click();
  await viewer.getByRole("button", { name: "Detail image 1", exact: true }).click();
  await expect.poll(() => blockedRequest).toBe(true);

  const notice = page.getByTestId("app-updated-notice");
  const reload = notice.getByRole("button", { name: "Reload", exact: true });
  const close = notice.getByRole("button", { name: "Close", exact: true });
  await expect(notice).toBeVisible();
  await expect(viewer.getByTestId("app-updated-notice")).toBeVisible();
  await expect(reload).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(close).toBeFocused();
  if (viewport.width < 600) {
    const sheet = viewer.locator(".gallery-viewer__sheet");
    const download = sheet.locator("a[download]");
    const moveToTrash = sheet.getByRole("button", { name: /trash/i });
    await expect(download).toBeVisible();
    await expect(moveToTrash).toBeVisible();
    const placement = await notice.evaluate((element) => {
      const viewerDialog = element.closest<HTMLElement>(".gallery-viewer");
      const sheetElement = viewerDialog?.querySelector<HTMLElement>(".gallery-viewer__sheet");
      if (viewerDialog === null || viewerDialog === undefined || sheetElement === null || sheetElement === undefined) {
        throw new Error("The failed Detail notice must remain inside the expanded viewer sheet");
      }
      const bounds = element.getBoundingClientRect();
      const controls = Array.from(sheetElement.querySelectorAll<HTMLElement>(
        "button, a[href], input:not([type='hidden']), select, textarea, [role='button'], [tabindex]:not([tabindex='-1'])",
      )).flatMap((control) => {
        const style = getComputedStyle(control);
        if (style.display === "none" || style.visibility === "hidden" || control.getClientRects().length === 0) return [];
        const rect = control.getBoundingClientRect();
        if (rect.width === 0 || rect.height === 0) return [];
        return [{
          name: control.getAttribute("aria-label") ?? control.textContent?.trim().slice(0, 50) ?? control.tagName,
          overlaps: rect.right > bounds.left && rect.left < bounds.right
            && rect.bottom > bounds.top && rect.top < bounds.bottom,
          x: Math.round(rect.x), y: Math.round(rect.y), width: Math.round(rect.width), height: Math.round(rect.height),
        }];
      });
      const text = element.querySelector<HTMLElement>(".mantine-Text-root");
      if (text === null) throw new Error("The update notice text must be measurable");
      const textBounds = text.getBoundingClientRect();
      return {
        host: (element.parentElement as HTMLElement | null)?.dataset.host,
        notice: { x: Math.round(bounds.x), y: Math.round(bounds.y), width: Math.round(bounds.width), height: Math.round(bounds.height) },
        controls,
        textCenter: { x: textBounds.x + textBounds.width / 2, y: textBounds.y + textBounds.height / 2 },
      };
    });
    console.log(`LAZY_VIEWER_SHEET_PLACEMENT viewport=${viewport.width}x${viewport.height} notice=${JSON.stringify(placement.notice)} controls=${JSON.stringify(placement.controls)}`);
    expect(placement.host).toBe("viewer");
    expect(placement.controls.filter((control) => control.overlaps)).toEqual([]);
    const textHit = await page.evaluate(({ x, y }) => {
      const alert = document.querySelector<HTMLElement>("[data-testid='app-updated-notice']");
      const hit = document.elementFromPoint(x, y);
      return alert !== null && hit !== null && alert.contains(hit);
    }, placement.textCenter);
    expect(textHit).toBe(true);
    await notice.locator(".mantine-Text-root").click();
    await close.focus();
  }
  await page.keyboard.press("Shift+Tab");
  await expect(reload).toBeFocused();
  for (let index = 0; index < 25; index += 1) {
    await page.keyboard.press("Tab");
    await expect.poll(() => viewer.evaluate((element) => element.contains(document.activeElement))).toBe(true);
  }

  const navigation = page.waitForNavigation();
  await reload.focus();
  await page.keyboard.press("Enter");
  await navigation;
  await expect(page.getByRole("heading", { name: "Waifu Studio" })).toBeVisible();
  expect(unmocked).toEqual([]);
});
}

const viewerPlacementCases: Array<ViewerPlacementOptions & { name: string; viewport: { width: number; height: number } }> = [
  { name: "English desktop details", viewport: { width: 1024, height: 768 }, language: "en" },
  { name: "English tablet details", viewport: { width: 768, height: 1024 }, language: "en" },
  { name: "English phone sheet expanded", viewport: { width: 390, height: 844 }, language: "en", expandedPhoneSheet: true },
  { name: "English phone sheet collapsed", viewport: { width: 390, height: 844 }, language: "en", expandedPhoneSheet: false },
  { name: "Traditional Chinese phone sheet expanded", viewport: { width: 390, height: 844 }, language: "zh-Hant", expandedPhoneSheet: true },
  { name: "Traditional Chinese phone sheet collapsed", viewport: { width: 390, height: 844 }, language: "zh-Hant", expandedPhoneSheet: false },
  { name: "short phone sheet expanded", viewport: { width: 360, height: 640 }, language: "en", expandedPhoneSheet: true },
  { name: "short tablet sheet expanded", viewport: { width: 720, height: 450 }, language: "en", expandedPhoneSheet: true },
];

for (const placementCase of viewerPlacementCases) {
  test("places the viewer update notice clear of visible controls at " + placementCase.viewport.width + "x"
    + placementCase.viewport.height + " (" + placementCase.name + ")", async ({ page, baseURL }) => {
    if (baseURL === undefined) throw new Error("The Playwright config must set baseURL");
    const { viewer, notice, unmocked } = await failDetailChunk(page, baseURL, placementCase);
    if (placementCase.viewport.width < 768) {
      const sheet = viewer.locator(".gallery-viewer__sheet");
      await expect(sheet).toHaveAttribute("data-expanded", placementCase.expandedPhoneSheet ? "true" : "false");
      await expect(viewer.locator(".gallery-viewer__handle")).toBeVisible();
    }
    await expect(viewer.locator(".mantine-Modal-close")).toBeVisible();

    const placement = await notice.evaluate((element) => {
      const wrapper = element.closest<HTMLElement>(".lazy-surface-notice");
      const viewerDialog = wrapper?.closest<HTMLElement>(".gallery-viewer");
      if (wrapper === null || wrapper === undefined || viewerDialog === null || viewerDialog === undefined) {
        throw new Error("The Detail failure notice must remain inside the viewer");
      }
      const bounds = wrapper.getBoundingClientRect();
      const controls = Array.from(viewerDialog.querySelectorAll<HTMLElement>(
        "button, a[href], input:not([type='hidden']), select, textarea, [role='button'], [role='tab']",
      )).flatMap((control) => {
        if (control.closest(".lazy-surface-notice, [hidden], [inert], [aria-hidden='true']") !== null) return [];
        const style = getComputedStyle(control);
        if (style.display === "none" || style.visibility === "hidden" || control.getClientRects().length === 0) return [];
        const rect = control.getBoundingClientRect();
        if (rect.width === 0 || rect.height === 0) return [];
        return [{
          name: control.getAttribute("aria-label") ?? control.getAttribute("data-testid") ?? control.textContent?.trim().slice(0, 50) ?? control.tagName,
          x: Math.round(rect.x), y: Math.round(rect.y), width: Math.round(rect.width), height: Math.round(rect.height),
          overlaps: rect.right > bounds.left && rect.left < bounds.right && rect.bottom > bounds.top && rect.top < bounds.bottom,
        }];
      });
      return {
        host: wrapper.dataset.host,
        notice: { x: Math.round(bounds.x), y: Math.round(bounds.y), width: Math.round(bounds.width), height: Math.round(bounds.height) },
        controls,
      };
    });
    console.log(`LAZY_VIEWER_NOTICE viewport=${placementCase.viewport.width}x${placementCase.viewport.height} locale=${placementCase.language} sheet=${placementCase.expandedPhoneSheet ?? "desktop"} notice=${JSON.stringify(placement.notice)} controls=${JSON.stringify(placement.controls)}`);
    expect(placement.host).toBe("viewer");
    expect(placement.controls.filter((control) => control.overlaps)).toEqual([]);
    expect(unmocked).toEqual([]);
  });
}

test("Escape after Detail failure restores each viewer's own tile after opening the next viewer", async ({ page, baseURL }) => {
  if (baseURL === undefined) throw new Error("The Playwright config must set baseURL");
  const { tile, viewer, notice, unmocked } = await failDetailChunk(page, baseURL);
  await expect(notice.getByRole("button", { name: "Reload", exact: true })).toBeFocused();

  await page.keyboard.press("Escape");
  await expect(viewer).toBeHidden();
  const firstTileFocused = await tile.evaluate((element) => element === document.activeElement);

  const nextTile = page.locator('[data-tile-key="job:done-4"] .gallery-tile-action');
  await nextTile.click();
  await expect(viewer).toBeVisible();
  await expect(viewer.getByTestId("app-updated-notice")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(viewer).toBeHidden();

  expect(firstTileFocused).toBe(true);
  await expect(nextTile).toBeFocused();
  expect(unmocked).toEqual([]);
});

test("Escape after moving focus back into a viewer with a failed Detail restores its tile", async ({ page, baseURL }) => {
  if (baseURL === undefined) throw new Error("The Playwright config must set baseURL");
  const { tile, viewer, unmocked } = await failDetailChunk(page, baseURL);
  const nextImage = viewer.getByRole("button", { name: "Next image", exact: true });
  let reachedNextImage = await nextImage.evaluate((element) => element === document.activeElement);
  for (let index = 0; index < 100 && !reachedNextImage; index += 1) {
    await page.keyboard.press("Tab");
    reachedNextImage = await nextImage.evaluate((element) => element === document.activeElement);
  }
  expect(reachedNextImage).toBe(true);

  await page.keyboard.press("Escape");
  await expect(viewer).toBeHidden();
  await expect(tile).toBeFocused();
  expect(unmocked).toEqual([]);
});

test("a failed viewer chunk resets the gallery so another tile and its undo toast still work", async ({ page, baseURL }) => {
  test.skip(process.env.WAIFU_E2E_PREVIEW_DIR !== undefined, "blocks Vite development module requests");
  if (baseURL === undefined) throw new Error("The Playwright config must set baseURL");
  const finished = finishedJobs(3);
  const unmocked = await mockApi(page, new URL(baseURL).origin, { createOpen: false, finished });
  await page.route("**/jobs/batch", (route) => {
    const request = route.request().postDataJSON() as { action: string; ids: string[] };
    return route.fulfill({ status: 200, json: { results: request.ids.map((id) => {
      const job = finished.find((candidate) => candidate.id === id)!;
      return { id, status: "ok", job: { ...job, trashed_at: "2026-11-18T00:00:00Z" } };
    }) } });
  });
  const blockedRequests: string[] = [];
  page.on("request", (request) => {
    if (request.url().includes("/src/components/viewer/GalleryImageViewer.tsx")) blockedRequests.push(request.url());
  });
  await page.route(/\/src\/components\/viewer\/GalleryImageViewer\.tsx(?:\?.*)?$/, (route) => route.abort());
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "Waifu Studio" })).toBeVisible();
  await networkSettled(page);
  await openAllJobs(page);
  await networkSettled(page);

  const tiles = page.locator("[data-tile-key]");
  const notice = page.getByTestId("app-updated-notice");
  await tiles.nth(0).locator(".gallery-tile-action").click();
  await expect(notice).toBeVisible();
  await expect.poll(() => blockedRequests.length).toBeGreaterThan(0);
  await notice.getByRole("button", { name: "Close", exact: true }).click();
  await expect(notice).toBeHidden();

  await tiles.nth(1).locator(".gallery-tile-action").click();
  await expect(notice).toBeVisible();
  await notice.getByRole("button", { name: "Close", exact: true }).click();
  const tileMenu = tiles.nth(2).locator(".gallery-tile-menu");
  await tiles.nth(2).hover();
  await tileMenu.click();
  await page.getByRole("menuitem", { name: /^Move (job )?to trash/ }).click();
  await expect(page.locator(".undo-toast")).toContainText("moved to the trash");
  expect(unmocked).toEqual([]);
});

for (const viewport of [
  { width: 1440, height: 900 },
  { width: 390, height: 844 },
]) {
  test("opens a viewer inside an existing notice and keeps its own focus at " + viewport.width + "x" + viewport.height, async ({ page, baseURL }) => {
    test.skip(process.env.WAIFU_E2E_PREVIEW_DIR !== undefined, "blocks Vite development module requests");
    if (baseURL === undefined) throw new Error("The Playwright config must set baseURL");
    await page.setViewportSize(viewport);
    const unmocked = await mockApi(page, new URL(baseURL).origin, { createOpen: false, finished: finishedJobs(3) });
    await page.route(/\/src\/components\/tools\/ModelsPanel\.tsx(?:\?.*)?$/, (route) => route.abort());
    await page.goto("/");
    await expect(page.getByRole("heading", { name: "Waifu Studio" })).toBeVisible();
    await networkSettled(page);

    if (viewport.width < 600) {
      await page.getByRole("button", { name: "More", exact: true }).click();
      await page.getByRole("menuitem", { name: "Models", exact: true }).click();
    } else {
      await page.getByTestId("open-models").click();
    }
    const notice = page.getByTestId("app-updated-notice");
    await expect(notice).toBeVisible();

    const tile = page.locator(".gallery-grid .gallery-tile-action").first();
    await tile.click();
    const viewer = page.getByRole("dialog", { name: "Image viewer" });
    await expect(viewer).toBeVisible();
    await expect(viewer.getByTestId("app-updated-notice")).toBeVisible();
    await expect.poll(() => viewer.evaluate((element) => element.contains(document.activeElement))).toBe(true);
    for (let index = 0; index < 25; index += 1) {
      await page.keyboard.press("Tab");
      await expect.poll(() => viewer.evaluate((element) => element.contains(document.activeElement))).toBe(true);
    }
    await page.keyboard.press("Escape");
    await expect(viewer).toBeHidden();
    await expect(tile).toBeFocused();
    expect(unmocked).toEqual([]);
  });
}

test("Close on an app-updated notice restores the Create drawer opener", async ({ page, baseURL }) => {
    test.skip(process.env.WAIFU_E2E_PREVIEW_DIR !== undefined, "blocks Vite development module requests");
    if (baseURL === undefined) throw new Error("The Playwright config must set baseURL");
    await page.setViewportSize({ width: 390, height: 844 });
    const unmocked = await mockApi(page, new URL(baseURL).origin, { createOpen: false });
    await page.route(/\/src\/components\/character\/CharacterDrawer\.tsx(?:\?.*)?$/, (route) => route.abort());
    await page.goto("/");
    await expect(page.getByRole("heading", { name: "Waifu Studio" })).toBeVisible();
    await networkSettled(page);
    const create = page.getByTestId("open-create-drawer");
    await create.click();
    await expect(page.locator("form.generate-panel__form")).toBeVisible();
    const opener = page.getByTestId("btn-open-character-drawer");
    await opener.click();
    const notice = page.getByTestId("app-updated-notice");
    const createDialog = page.getByRole("dialog").filter({ has: page.locator("form.generate-panel__form") });
    await expect(notice).toBeVisible();
    await expect(createDialog.getByTestId("app-updated-notice")).toBeVisible();
    await expect(notice.getByRole("button", { name: "Reload", exact: true })).toBeFocused();
    await notice.getByRole("button", { name: "Close", exact: true }).click();
    await expect(notice).toBeHidden();
    await expect(createDialog).toBeVisible();
    await expect(opener).toBeFocused();
    expect(unmocked).toEqual([]);
  });

test("Close on an app-updated notice restores body focus when body had focus", async ({ page, baseURL }) => {
  test.skip(process.env.WAIFU_E2E_PREVIEW_DIR !== undefined, "blocks Vite development module requests");
  if (baseURL === undefined) throw new Error("The Playwright config must set baseURL");
  const unmocked = await mockApi(page, new URL(baseURL).origin, { createOpen: false });
  let beginBlocked!: () => void;
  let releaseBlocked!: () => void;
  const blocked = new Promise<void>((resolve) => { beginBlocked = resolve; });
  const resume = new Promise<void>((resolve) => { releaseBlocked = resolve; });
  await page.route(/\/src\/components\/tools\/ModelsPanel\.tsx(?:\?.*)?$/, async (route) => {
    beginBlocked();
    await resume;
    await route.abort();
  });
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "Waifu Studio" })).toBeVisible();
  await networkSettled(page);
  await page.getByTestId("open-models").click();
  await blocked;
  await page.evaluate(() => {
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
    document.body.tabIndex = -1;
    document.body.focus();
  });
  releaseBlocked();
  const notice = page.getByTestId("app-updated-notice");
  await expect(notice).toBeVisible();
  await expect(notice.getByRole("button", { name: "Reload", exact: true })).toBeFocused();
  await notice.getByRole("button", { name: "Close", exact: true }).click();
  await expect.poll(() => page.evaluate(() => document.activeElement === document.body)).toBe(true);
  expect(unmocked).toEqual([]);
});

test("closing Create after Extend fails on phone returns focus to the Create opener", async ({ page, baseURL }) => {
  if (baseURL === undefined) throw new Error("The Playwright config must set baseURL");
  await page.setViewportSize({ width: 390, height: 844 });
  const unmocked = await mockApi(page, new URL(baseURL).origin, { createOpen: false });
  await page.route("**/presets", (route) => route.fulfill({ json: [RETOUCH_PRESET] }));
  let blockedRequest = false;
  const extendChunk = /\/(?:src\/components\/retouch\/ExtendDialog\.tsx(?:\?.*)?|assets\/ExtendDialog-[^/]+\.js(?:\?.*)?)$/;
  page.on("request", (request) => {
    if (extendChunk.test(new URL(request.url()).pathname + new URL(request.url()).search)) blockedRequest = true;
  });
  await page.route(extendChunk, (route) => route.abort());
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "Waifu Studio" })).toBeVisible();
  await networkSettled(page);

  const create = page.getByTestId("open-create-drawer");
  await create.click();
  const form = page.locator("form.generate-panel__form");
  await expect(form).toBeVisible();
  await form.getByTestId("mode-switch").getByText("Retouch", { exact: true }).click();
  await form.getByTestId("retouch-source-file").evaluate((element, data) => {
    const bytes = Uint8Array.from(atob(data), (character) => character.charCodeAt(0));
    const transfer = new DataTransfer();
    transfer.items.add(new File([bytes], "source.png", { type: "image/png" }));
    (element as HTMLInputElement).files = transfer.files;
    element.dispatchEvent(new Event("change", { bubbles: true }));
  }, SOURCE_PNG);
  const extend = form.getByTestId("extend-image");
  await expect(extend).toBeEnabled();
  await extend.click();
  await expect.poll(() => blockedRequest).toBe(true);

  const notice = page.getByTestId("app-updated-notice");
  const createDialog = page.getByRole("dialog").filter({ has: form });
  await expect(notice).toBeVisible();
  await expect(createDialog.getByTestId("app-updated-notice")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(createDialog).toBeHidden();
  await expect(create).toBeFocused();
  const close = notice.getByRole("button", { name: "Close", exact: true });
  let reachedClose = await close.evaluate((button) => button === document.activeElement);
  for (let index = 0; index < 300 && !reachedClose; index += 1) {
    await page.keyboard.press("Tab");
    reachedClose = await close.evaluate((button) => button === document.activeElement);
  }
  expect(reachedClose).toBe(true);
  await expect(close).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(notice).toBeHidden();
  await expect(create).toBeFocused();
  expect(unmocked).toEqual([]);
});

for (const viewport of [
  { width: 1440, height: 900 },
  { width: 390, height: 844 },
]) {
  test("keeps the tag-group chunk failure notice visible and keyboard reachable at " + viewport.width + "x" + viewport.height, async ({ page, baseURL }) => {
    if (baseURL === undefined) throw new Error("The Playwright config must set baseURL");
    await page.setViewportSize(viewport);
    const unmocked = await mockApi(page, new URL(baseURL).origin, { createOpen: false });
    let blockedRequest = false;
    const tagSelectorChunk = /(?:\/src\/components\/tags\/TagGroupSelector\.tsx(?:\?.*)?|\/assets\/TagGroupSelector-[^/]+\.js(?:\?.*)?)$/;
    page.on("request", (request) => {
      if (tagSelectorChunk.test(new URL(request.url()).pathname + new URL(request.url()).search)) blockedRequest = true;
    });
    await page.route(tagSelectorChunk, (route) => route.abort());
    await page.goto("/");
    await expect(page.getByRole("heading", { name: "Waifu Studio" })).toBeVisible();
    await networkSettled(page);
    await openAllJobs(page);
    await networkSettled(page);

    const create = page.getByTestId(viewport.width < 600 ? "open-create-drawer" : "open-create-panel");
    await create.click();
    const form = page.locator("form.generate-panel__form");
    await expect(form).toBeVisible();
    const tagGroupsDrawer = page.getByRole("dialog", { name: "Tag groups" });
    await form.getByTestId("btn-toggle-tag-groups").click();

    const notice = page.getByTestId("app-updated-notice");
    const reload = notice.getByRole("button", { name: "Reload", exact: true });
    const close = notice.getByRole("button", { name: "Close", exact: true });
    await expect.poll(() => blockedRequest).toBe(true);
    await expect(notice).toBeVisible();
    await expect(tagGroupsDrawer).toBeHidden();
    let reachedReload = await reload.evaluate((button) => button === document.activeElement);
    for (let index = 0; index < 300 && !reachedReload; index += 1) {
      await page.keyboard.press("Tab");
      reachedReload = await reload.evaluate((button) => button === document.activeElement);
    }
    expect(reachedReload).toBe(true);
    await page.keyboard.press("Tab");
    await expect(close).toBeFocused();
    await page.keyboard.press("Shift+Tab");
    await expect(reload).toBeFocused();
    if (viewport.width < 600) {
      const createDrawer = page.getByRole("dialog").filter({ has: form });
      await expect(createDrawer.getByTestId("app-updated-notice")).toBeVisible();
    }
    expect(unmocked).toEqual([]);
  });
}

test("Close after a phone tag-group chunk failure restores focus to the Tag groups toggle", async ({ page, baseURL }) => {
  if (baseURL === undefined) throw new Error("The Playwright config must set baseURL");
  await page.setViewportSize({ width: 390, height: 844 });
  const unmocked = await mockApi(page, new URL(baseURL).origin, { createOpen: false });
  let blockedRequest = false;
  const tagSelectorChunk = /\/(?:src\/components\/tags\/TagGroupSelector\.tsx(?:\?.*)?|assets\/TagGroupSelector-[^/]+\.js(?:\?.*)?)$/;
  page.on("request", (request) => {
    if (tagSelectorChunk.test(new URL(request.url()).pathname + new URL(request.url()).search)) blockedRequest = true;
  });
  await page.route(tagSelectorChunk, (route) => route.abort());
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "Waifu Studio" })).toBeVisible();
  await networkSettled(page);
  await openAllJobs(page);
  await networkSettled(page);

  await page.getByTestId("open-create-drawer").click();
  const form = page.locator("form.generate-panel__form");
  await expect(form).toBeVisible();
  const toggle = form.getByTestId("btn-toggle-tag-groups");
  await toggle.click();
  await expect.poll(() => blockedRequest).toBe(true);
  const notice = page.getByTestId("app-updated-notice");
  await expect(notice).toBeVisible();
  await expect(page.getByRole("dialog", { name: "Tag groups" })).toBeHidden();
  await notice.getByRole("button", { name: "Close", exact: true }).click();
  await expect(notice).toBeHidden();
  await expect(toggle).toBeFocused();
  expect(unmocked).toEqual([]);
});

for (const viewport of [
  { width: 1440, height: 900 },
  { width: 1024, height: 768 },
  { width: 1023, height: 768 },
  { width: 768, height: 1024 },
  { width: 390, height: 844 },
]) {
  for (const createOpen of [false, true]) {
    for (const selectOne of [false, true]) {
      if (selectOne && !(viewport.width === 1440 || (viewport.width === 390 && !createOpen))) continue;
    test("places the update notice clear of controls at " + viewport.width + "x" + viewport.height
      + " with Create " + (createOpen ? "open" : "closed") + " and selection " + (selectOne ? "shown" : "hidden"), async ({ page, baseURL }) => {
      if (baseURL === undefined) throw new Error("The Playwright config must set baseURL");
      await page.setViewportSize(viewport);
      const finished = finishedJobs(5);
      const unmocked = await mockApi(page, new URL(baseURL).origin, { createOpen: false, finished });
      await page.route("**/jobs/batch", (route) => {
        const request = route.request().postDataJSON() as { ids: string[] };
        return route.fulfill({ status: 200, json: { results: request.ids.map((id) => {
          const job = finished.find((candidate) => candidate.id === id)!;
          return { id, status: "ok", job: { ...job, trashed_at: "2026-11-18T00:00:00Z" } };
        }) } });
      });
      let blockedRequest = false;
      const viewerChunk = /\/(?:src\/components\/viewer\/GalleryImageViewer\.tsx(?:\?.*)?|assets\/GalleryImageViewer-[^/]+\.js(?:\?.*)?)$/;
      page.on("request", (request) => {
        const url = new URL(request.url());
        if (viewerChunk.test(url.pathname + url.search)) blockedRequest = true;
      });
      await page.route(viewerChunk, (route) => route.abort());
      await page.goto("/");
      await expect(page.getByRole("heading", { name: "Waifu Studio" })).toBeVisible();
      await networkSettled(page);
      await openAllJobs(page);
      await networkSettled(page);

      const toastTile = page.locator('[data-tile-key="job:done-5"]');
      await toastTile.hover();
      await toastTile.locator(".gallery-tile-menu").click();
      await page.getByRole("menuitem", { name: /^Move (job )?to trash/ }).click();
      await expect(page.locator(".undo-toast")).toBeVisible();
      if (selectOne && viewport.width === 390) {
        await page.locator(".undo-toast").getByRole("button", { name: "Close", exact: true }).click();
        await expect(page.locator(".undo-toast")).toBeHidden();
      }

      await page.locator(".gallery-grid .gallery-tile-action").first().click();

      const notice = page.getByTestId("app-updated-notice");
      await expect.poll(() => blockedRequest).toBe(true);
      await expect(notice).toBeVisible();
      if (selectOne) {
        await page.getByRole("button", { name: "Select", exact: true }).click();
        await page.locator(".gallery-grid .gallery-tile-checkbox").first().click();
        await expect(page.locator(".gallery-selection-bar")).toBeVisible();
      }
      if (createOpen) {
        const create = page.getByTestId(viewport.width < 1024 ? "open-create-drawer" : "open-create-panel");
        await create.click();
        await expect(page.locator("form.generate-panel__form")).toBeVisible();
        await expect(notice).toBeVisible();
        if (viewport.width < 1024) {
          // The bottom drawer of a phone is 92% of the window's height; a tablet's drawer from the right is all of it.
          const createDialog = page.getByRole("dialog").filter({ has: page.locator("form.generate-panel__form") });
          await expect.poll(() => createDialog.evaluate((element) => element.getBoundingClientRect().top))
            .toBeCloseTo(viewport.width < 768 ? viewport.height * 0.08 : 0, 0);
          // And a drawer from the right has slid in: its right edge is the window's.
          if (viewport.width >= 768) await expect.poll(() => createDialog.evaluate((element) => element.getBoundingClientRect().right)).toBeCloseTo(viewport.width, 0);
        }
      }

      await expect.poll(() => notice.evaluate((element) => {
        const bounds = element.getBoundingClientRect();
        const modal = element.closest<HTMLElement>("[role='dialog'][aria-modal='true']");
        const scope = modal ?? document.querySelector<HTMLElement>(".studio-shell");
        if (scope === null) return false;
        const bar = scope.querySelector<HTMLElement>(".gallery-selection-bar");
        if (bar !== null) {
          const barBounds = bar.getBoundingClientRect();
          if (bounds.bottom > barBounds.top && bounds.top < barBounds.bottom) return false;
        }
        const footLane = scope.querySelector<HTMLElement>('.gallery-notices[data-place="foot"]');
        if (footLane !== null && Array.from(footLane.children).some((child) => child instanceof HTMLElement
          && child.getClientRects().length > 0) && bounds.bottom > footLane.getBoundingClientRect().top) return false;
        return true;
      })).toBe(true);

      if (createOpen && viewport.width < 1024) {
        // In the drawer, whole: a tablet's drawer from the right is 400 px wide, narrower than the notice would be on its own.
        await expect.poll(() => notice.evaluate((element) => {
          const dialog = element.closest("[role='dialog']")!.getBoundingClientRect();
          const bounds = element.getBoundingClientRect();
          return bounds.left >= dialog.left - 0.5 && bounds.right <= dialog.right + 0.5;
        })).toBe(true);
      }

      const placement = await notice.evaluate((element) => {
        const bounds = element.getBoundingClientRect();
        const modal = element.closest<HTMLElement>("[role='dialog'][aria-modal='true']");
        const scope = modal ?? document.querySelector<HTMLElement>(".studio-shell");
        if (scope === null) throw new Error("The active notice host must be measurable");
        const controls = Array.from(scope.querySelectorAll<HTMLElement>(
          "button, a[href], input:not([type='hidden']), select, textarea, [role='button'], [role='tab'], [tabindex]:not([tabindex='-1'])",
        ));
        const overlaps = controls.flatMap((control) => {
          if (element.contains(control) || control.closest(".gallery-grid") !== null
            || (modal !== null && control.closest(".mantine-Drawer-header, .mantine-Modal-header, .generate-panel__footer") === null)
            || control.matches(":disabled, [aria-disabled='true']")
            || control.closest("[hidden], [inert], [aria-hidden='true']") !== null) return [];
          const style = getComputedStyle(control);
          if (style.display === "none" || style.visibility === "hidden" || control.getClientRects().length === 0) return [];
          const rect = control.getBoundingClientRect();
          if (rect.right <= bounds.left || rect.left >= bounds.right || rect.bottom <= bounds.top || rect.top >= bounds.bottom) return [];
          return [{
            name: control.getAttribute("aria-label") ?? control.getAttribute("data-testid") ?? control.textContent?.trim().slice(0, 50) ?? control.tagName,
            x: Math.round(rect.x), y: Math.round(rect.y), width: Math.round(rect.width), height: Math.round(rect.height),
          }];
        });
        const text = element.querySelector<HTMLElement>(".mantine-Text-root");
        if (text === null) throw new Error("The update notice text must be measurable");
        const box = (target: HTMLElement | null) => {
          if (target === null || target.getClientRects().length === 0) return null;
          const rect = target.getBoundingClientRect();
          if (rect.height === 0 || rect.width === 0) return null;
          return { x: Math.round(rect.x), y: Math.round(rect.y), width: Math.round(rect.width), height: Math.round(rect.height) };
        };
        const bar = scope.querySelector<HTMLElement>(".gallery-selection-bar");
        const footLane = scope.querySelector<HTMLElement>('.gallery-notices[data-place="foot"]');
        return {
          host: modal === null ? "page" : "modal",
          box: { x: Math.round(bounds.x), y: Math.round(bounds.y), width: Math.round(bounds.width), height: Math.round(bounds.height) },
          selectionBar: box(bar),
          phoneToastLane: footLane !== null && Array.from(footLane.children).some((child) => child instanceof HTMLElement
            && child.getClientRects().length > 0) ? box(footLane) : null,
          selectionBarClear: bar === null || bounds.bottom <= bar.getBoundingClientRect().top || bounds.top >= bar.getBoundingClientRect().bottom,
          phoneToastLaneClear: footLane === null || !Array.from(footLane.children).some((child) => child instanceof HTMLElement
            && child.getClientRects().length > 0) || bounds.bottom <= footLane.getBoundingClientRect().top,
          overlaps,
          textCenter: (() => {
            const rect = text.getBoundingClientRect();
            return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
          })(),
        };
      });
      console.log(`LAZY_NOTICE_PLACEMENT viewport=${viewport.width}x${viewport.height} create=${createOpen ? "open" : "closed"} selection=${selectOne ? "shown" : "hidden"} host=${placement.host} box=${JSON.stringify(placement.box)} selectionBar=${JSON.stringify(placement.selectionBar)} phoneToastLane=${JSON.stringify(placement.phoneToastLane)} overlaps=${JSON.stringify(placement.overlaps)}`);
      expect(placement.overlaps).toEqual([]);
      if (selectOne) {
        expect(placement.selectionBar).not.toBeNull();
        expect(placement.selectionBarClear).toBe(true);
      }
      expect(placement.phoneToastLaneClear).toBe(true);

      const textHit = await page.evaluate(({ x, y }) => {
        const notice = document.querySelector<HTMLElement>("[data-testid='app-updated-notice']");
        const hit = document.elementFromPoint(x, y);
        return notice !== null && hit !== null && notice.contains(hit);
      }, placement.textCenter);
      expect(textHit).toBe(true);

      const columnsBefore = await page.evaluate(() => localStorage.getItem("waifu.gallery.columns"));
      const text = notice.locator(".mantine-Text-root");
      await text.click();
      await expect.poll(() => page.evaluate(() => ({
        focusMovedToUnderlyingControl: (() => {
          const active = document.activeElement;
          const notice = document.querySelector<HTMLElement>("[data-testid='app-updated-notice']");
          if (!(active instanceof HTMLElement) || notice === null || notice.contains(active)
            || !active.matches("button, a[href], input, select, textarea, [role='button'], [role='tab'], [tabindex]:not([tabindex='-1'])")) return false;
          const activeBounds = active.getBoundingClientRect();
          const noticeBounds = notice.getBoundingClientRect();
          return activeBounds.right > noticeBounds.left && activeBounds.left < noticeBounds.right
            && activeBounds.bottom > noticeBounds.top && activeBounds.top < noticeBounds.bottom;
        })(),
        columns: localStorage.getItem("waifu.gallery.columns"),
      }))).toEqual({ focusMovedToUnderlyingControl: false, columns: columnsBefore });
      expect(unmocked).toEqual([]);
    });
    }
  }
}

for (const viewport of [
  { width: 1440, height: 900 },
  { width: 390, height: 844 },
]) {
  for (const surface of [
    { name: "viewer", module: "viewer/GalleryImageViewer", trigger: "viewer" as const },
    { name: "Models", module: "tools/ModelsPanel", trigger: "models" as const },
  ]) {
    test("keeps a failed " + surface.name + " chunk notice visible at " + viewport.width + "x" + viewport.height, async ({ page, baseURL }) => {
      test.skip(process.env.WAIFU_E2E_PREVIEW_DIR !== undefined, "blocks Vite development module requests");
      if (baseURL === undefined) throw new Error("The Playwright config must set baseURL");
      await page.setViewportSize(viewport);
      const modulePath = surface.module;
      const blockedRequests: string[] = [];
      page.on("request", (request) => {
        if (request.url().includes("/src/components/" + modulePath + ".tsx")) blockedRequests.push(request.url());
      });
      const unmocked = await mockApi(page, new URL(baseURL).origin, {
        createOpen: false,
        finished: finishedJobs(3),
      });
      await page.route(
        new RegExp("/src/components/" + modulePath + "\\.tsx(?:\\?.*)?$"),
        (route) => route.abort(),
      );
      await page.goto("/");
      await expect(page.getByRole("heading", { name: "Waifu Studio" })).toBeVisible();
      await networkSettled(page);

      if (surface.trigger === "viewer") {
        await page.locator(".gallery-grid .gallery-tile-action").first().click();
      } else if (viewport.width < 600) {
        await page.getByRole("button", { name: "More", exact: true }).click();
        await page.getByRole("menuitem", { name: "Models", exact: true }).click();
      } else {
        await page.getByTestId("open-models").click();
      }

      const notice = page.getByTestId("app-updated-notice");
      await expect(notice).toBeVisible();
      await expect.poll(() => blockedRequests.length).toBeGreaterThan(0);
      await expect(notice.getByRole("button", { name: "Reload", exact: true })).toBeVisible();
      await expect.poll(() => notice.evaluate((element) => element.getBoundingClientRect().y)).toBeGreaterThanOrEqual(0);
      const noticeBox = await notice.boundingBox();
      expect(noticeBox).not.toBeNull();
      expect(noticeBox!.y + noticeBox!.height).toBeLessThanOrEqual(viewport.height);

      const create = page.getByTestId(viewport.width < 600 ? "open-create-drawer" : "open-create-panel");
      const createBox = await create.boundingBox();
      expect(createBox).not.toBeNull();
      expect(
        noticeBox!.x < createBox!.x + createBox!.width
        && createBox!.x < noticeBox!.x + noticeBox!.width
        && noticeBox!.y < createBox!.y + createBox!.height
        && createBox!.y < noticeBox!.y + noticeBox!.height,
      ).toBe(false);
      await create.click();
      await expect(page.locator("form.generate-panel__form")).toBeVisible();
      await expect(notice).toBeVisible();
      if (viewport.width < 600) {
        const createDialog = page.getByRole("dialog").filter({ has: page.locator("form.generate-panel__form") });
        await expect.poll(() => createDialog.evaluate((element) => element.getBoundingClientRect().top))
          .toBeCloseTo(viewport.height * 0.08, 0);
      }
      await expect.poll(() => notice.evaluate((element) => element.getBoundingClientRect().bottom)).toBeLessThanOrEqual(viewport.height);
      const reloadHit = await notice.evaluate((element) => {
        const reload = element.querySelector<HTMLButtonElement>("button");
        const wrapper = element.closest<HTMLElement>(".lazy-surface-notice");
        if (reload === null || wrapper === null) return null;
        const box = reload.getBoundingClientRect();
        const hit = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2);
        return getComputedStyle(wrapper).zIndex === "1000"
          && [wrapper, element, reload].every((target) => getComputedStyle(target).pointerEvents !== "none")
          && hit !== null
          && reload.contains(hit);
      });
      expect(reloadHit).toBe(true);
      expect(unmocked).toEqual([]);
    });
  }
}

test("production gallery-only first-load JavaScript stays within its measured budget", async ({ page, baseURL }) => {
  test.skip(process.env.WAIFU_E2E_PREVIEW_DIR === undefined, "measures production build responses through Vite preview");
  const responseSizes: Promise<number>[] = [];
  page.on("response", (response) => {
    if (response.request().resourceType() === "script" && response.url().startsWith(baseURL ?? "")) {
      responseSizes.push(response.body().then((body) => body.byteLength));
    }
  });

  const unmocked = await mockApi(page, new URL(baseURL!).origin, { createOpen: false });
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "Waifu Studio" })).toBeVisible();
  await networkSettled(page);

  const bytes = (await Promise.all(responseSizes)).reduce((total, size) => total + size, 0);
  console.log(`GALLERY_FIRST_LOAD_JS bytes=${bytes} (${(bytes / 1024).toFixed(1)} KiB), responses=${responseSizes.length}, budget=${FIRST_LOAD_JS_BUDGET_BYTES}`);
  expect(bytes).toBeLessThanOrEqual(FIRST_LOAD_JS_BUDGET_BYTES);
  expect(unmocked).toEqual([]);
});
