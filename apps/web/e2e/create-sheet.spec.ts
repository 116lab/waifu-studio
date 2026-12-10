import { expect, test, type Locator, type Page } from "@playwright/test";
import type { components } from "../src/api/schema";
import { activeJobs, finishedJobs, jobWithImages, mockApi, networkSettled, openAllJobs } from "./fixtures";

type Schemas = components["schemas"];

interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

interface Size {
  width: number;
  height: number;
}

// From 64em (1024 px) the Create form is a panel in a column beside the gallery, from 48em to 64em a drawer from the
// right and below 48em the bottom drawer. The panel is 440 px wide from 1184 px, 360 px at 1024 px.
const PANEL_WIDTH = 440;
const GAP = 20;
const PAGE_PADDING = 32;
const desktop: Size[] = [
  { width: 1920, height: 1080 },
  { width: 1440, height: 900 },
  { width: 1184, height: 800 },
];
const languages = [
  { locale: "en-US", generate: "Generate", create: "Create", close: "Close", title: "Create image", viewer: "Image viewer", retouch: /Retouch image/, paintMask: "Paint mask", trash: /^Move (job )?to trash/ },
  { locale: "zh-TW", generate: "生成", create: "建立", close: "關閉", title: "建立圖片", viewer: "圖片檢視器", retouch: /修圖/, paintMask: "繪製遮罩", trash: /移到垃圾桶/ },
] as const;
type Language = (typeof languages)[number];

async function withCpuThrottle(page: Page, rate: number, run: () => Promise<void>): Promise<void> {
  const session = await page.context().newCDPSession(page);
  try {
    await session.send("Emulation.setCPUThrottlingRate", { rate });
    await run();
  } finally {
    await session.send("Emulation.setCPUThrottlingRate", { rate: 1 });
    await session.detach();
  }
}

/** A finished job as the api records what the form sends for these settings with the fixtures' anime preset. */
const MADE: ReturnType<typeof jobWithImages> = {
  ...jobWithImages("made-1", 1),
  created_at: "2026-11-06T00:00:00Z",
  updated_at: "2026-11-06T00:00:00Z",
  inputs: {
    steps: 28, cfg: 5, width: 832, height: 1216, sampler: "euler",
    prompt: "1girl, smile, masterpiece, best quality", negative_prompt: "low quality", seed: 123,
  },
  settings: {
    version: 2 as const, prompt: "1girl, smile", negative_prompt: "", style_tags: ["masterpiece", "best quality"],
    negative_tags: ["low quality"], tag_groups: [], rating: null, characters: [],
  },
};

let unmocked: string[] = [];

test.afterEach(() => {
  expect(unmocked, "every request is a dev server asset or has a fixture").toEqual([]);
});

/** Opens the app on 30 finished jobs, All jobs, with the panel remembered as given: `"unset"` is a viewer who never chose. */
async function openApp(page: Page, baseURL: string | undefined, createOpen: boolean | "unset", extra: ReturnType<typeof jobWithImages>[] = [], before?: (page: Page) => Promise<void>, active: ReturnType<typeof activeJobs> = []): Promise<void> {
  if (baseURL === undefined) throw new Error("The Playwright config must set baseURL");
  const finished = [...extra, ...finishedJobs(30)];
  unmocked = await mockApi(page, new URL(baseURL).origin, { finished, createOpen, active });
  // Moving a job to the trash is a batch of one.
  await page.route("**/jobs/batch", async (route) => {
    const request = route.request().postDataJSON() as { action: string; ids: string[] };
    const results = request.ids.map((id) => ({ id, status: "ok", job: { ...finished.find((value) => value.id === id)!, trashed_at: request.action === "trash" ? "2026-11-15T00:00:00Z" : null } }));
    await route.fulfill({ status: 200, json: { results } });
  });
  await before?.(page);
  await page.goto("/");
  await openAllJobs(page);
  await expect(page.getByRole("heading", { name: "Waifu Studio" })).toBeVisible();
  await expect(page.locator(".gallery-grid .gallery-tile").first()).toBeVisible();
  await networkSettled(page);
}

/** Whether what is on top at the centre of the part of `locator` inside the window is the locator's own, not something over it. */
async function topmostAtCentre(locator: Locator): Promise<boolean> {
  return locator.evaluate((element) => {
    const found = element.getBoundingClientRect();
    const left = Math.max(found.left, 0);
    const right = Math.min(found.right, window.innerWidth);
    const top = Math.max(found.top, 0);
    const bottom = Math.min(found.bottom, window.innerHeight);
    return element.contains(document.elementFromPoint((left + right) / 2, (top + bottom) / 2));
  });
}

/** A preset with a retouch workflow, to reach the mask editor from the form. */
const RETOUCH_PRESET = {
  name: "anime", workflow: "anime", model: "anime-model.safetensors", license: "Example licence", source_url: "https://example.test/anime",
  style_tags: ["masterpiece"], negative_tags: ["low quality"], rating: {},
  params: { steps: 28, cfg: 5, width: 832, height: 1216 },
  size: { width: { default: 832, min: 64, max: 2048 }, height: { default: 1216, min: 64, max: 2048 } },
  inpaint: { workflow: "inpaint-anime", denoise: { default: 0.7, min: 0.05, max: 1 }, params: { steps: 28, cfg: 5 } },
  default: true,
};
// A 64×48 PNG to retouch, as base64.
const SOURCE = "iVBORw0KGgoAAAANSUhEUgAAAEAAAAAwCAIAAAAuKetIAAAAU0lEQVR4nO3PQQ3AIADAQEAhcpCIrIngcVnSU9DOe/b4s6UDXjWgNaA1oDWgNaA1oDWgNaA1oDWgNaA1oDWgNaA1oDWgNaA1oDWgNaA1oDWgNaB9eTkB8DLO5DMAAAAASUVORK5CYII=";

async function box(locator: Locator): Promise<Box> {
  const value = await locator.boundingBox();
  if (value === null) throw new Error("not rendered");
  return value;
}

const right = (value: Box) => value.x + value.width;
const bottom = (value: Box) => value.y + value.height;

function createButton(page: Page): Locator {
  return page.getByTestId("open-create-panel");
}

function panel(page: Page): Locator {
  return page.locator('[data-layout-column="form"]');
}

function closeButton(page: Page, language: Language): Locator {
  return panel(page).getByRole("button", { name: language.close, exact: true });
}

async function trashFirstTile(page: Page, language: Language): Promise<void> {
  const tile = page.locator(".gallery-grid .gallery-tile").first();
  await tile.hover();
  await tile.locator(".gallery-tile-menu").click();
  await page.getByRole("menuitem").filter({ hasText: language.trash }).click();
  await expect(page.locator(".undo-toast")).toBeVisible();
}

/** Records Generate requests and answers them as queued jobs. Registered last, so it answers before the fixtures. */
async function recordSubmittedJobs(page: Page, posted: Schemas["CreateJobRequest"][]): Promise<void> {
  const createdJobs = new Map<string, Schemas["Job"]>();
  await page.route("**/jobs**", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const existing = createdJobs.get(url.pathname.replace(/^\/jobs\//, ""));
    if (request.method() === "GET" && existing !== undefined) {
      await route.fulfill({ status: 200, json: existing });
      return;
    }
    if (request.method() === "POST" && url.pathname === "/jobs") {
      const body = request.postDataJSON() as Schemas["CreateJobRequest"];
      posted.push(body);
      const createdAt = new Date(Date.UTC(2026, 10, 17, 10, 0, posted.length)).toISOString();
      const job: Schemas["Job"] = {
        id: `panel-submit-${posted.length}`, workflow: body.workflow, preset: body.preset ?? null, contract_version: 1,
        inputs: { ...body.inputs }, settings: body.settings ?? null, state: "queued", images: [], error: null,
        created_at: createdAt, updated_at: createdAt, trashed_at: null, purge_at: null,
      };
      createdJobs.set(job.id, job);
      await route.fulfill({ status: 201, json: job });
      return;
    }
    await route.fallback();
  });
}

/** The toast's, the notices', the band's and the panel's boxes on each animation frame until `stop` is called. A closed panel has no width. */
async function watchNotices(page: Page): Promise<() => Promise<Array<{ toast: Box | null; notices: Box | null; band: Box | null; panel: Box }>>> {
  await page.evaluate(() => {
    const frames: unknown[] = [];
    let running = true;
    const rect = (element: Element | null) => {
      const found = element?.getBoundingClientRect();
      return found === undefined ? null : { x: found.x, y: found.y, width: found.width, height: found.height };
    };
    const tick = () => {
      frames.push({
        toast: rect(document.querySelector(".undo-toast")),
        notices: rect(document.querySelector(".gallery-notices")),
        band: rect(document.querySelector(".gallery-views")),
        panel: rect(document.querySelector('[data-layout-column="form"]')),
      });
      if (running) requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
    Object.assign(window, { __noticeFrames: frames, __stopNotices: () => { running = false; } });
  });
  return () => page.evaluate(() => {
    const scope = window as unknown as { __noticeFrames: never[]; __stopNotices: () => void };
    scope.__stopNotices();
    return scope.__noticeFrames;
  });
}

/** A box that has stopped moving, as a drawer is once its slide has ended. */
async function settledBox(locator: Locator): Promise<Box> {
  let last = JSON.stringify(await box(locator));
  for (let attempt = 0; attempt < 40; attempt += 1) {
    await locator.page().waitForTimeout(100);
    const next = JSON.stringify(await box(locator));
    if (next === last) return JSON.parse(next) as Box;
    last = next;
  }
  throw new Error("the box kept moving");
}

/** While a toast shows, it and the notices lane stand clear of the panel in every frame, whether the panel was open at load or opens while it shows. */
async function expectToastClearOfPanel(page: Page, baseURL: string | undefined, state: "open at load" | "opened while it shows", size: Size, language: Language): Promise<void> {
  await openApp(page, baseURL, state === "open at load" ? true : "unset");
  await trashFirstTile(page, language);
  const stop = await watchNotices(page);
  if (state === "opened while it shows") await createButton(page).click();
  await expect(panel(page)).toBeVisible();
  const left = (await box(panel(page))).x;
  await page.waitForTimeout(500);
  expect(await page.locator(".undo-toast").count(), "the toast is still showing").toBe(1);
  const frames = await stop();
  expect(frames.length).toBeGreaterThan(10);
  // Where the room left of the panel is under 52rem the notices have a row of their own under the tabs.
  const room = frames.at(-1)!.band!.width;
  await expect(page.locator(".gallery-notices")).toHaveAttribute("data-place", room < 832 ? "row" : "band");
  expect(right(frames.at(-1)!.toast!), "the toast once the panel is in place").toBeLessThanOrEqual(left + 0.5);
  for (const [index, frame] of frames.entries()) {
    expect(frame.toast, `frame ${index}`).not.toBeNull();
    // Whatever of the panel is on screen in this frame, the toast and the lane it stands in are clear of it.
    if (frame.panel.width > 0) {
      expect(right(frame.toast!), `the toast in frame ${index}`).toBeLessThanOrEqual(frame.panel.x + 0.5);
      expect(right(frame.notices!), `the notices in frame ${index}`).toBeLessThanOrEqual(frame.panel.x + 0.5);
    }
    // Inside the band, whole, and inside the window.
    expect(frame.toast!.x).toBeGreaterThanOrEqual(frame.band!.x - 0.5);
    expect(right(frame.toast!)).toBeLessThanOrEqual(right(frame.band!) + 0.5);
    expect(frame.toast!.y).toBeGreaterThanOrEqual(frame.band!.y - 0.5);
    expect(bottom(frame.toast!)).toBeLessThanOrEqual(bottom(frame.band!) + 0.5);
    expect(right(frame.toast!)).toBeLessThanOrEqual(size.width);
  }
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(size.width);
}

for (const size of desktop) {
  for (const language of languages) {
    test.describe(`at ${size.width}x${size.height} in ${language.locale}`, () => {
      test.use({ viewport: size, locale: language.locale });

      test("the top bar holds a prominent Create button among its buttons without crowding them", async ({ page, baseURL }) => {
        await openApp(page, baseURL, "unset");
        const create = createButton(page);
        await expect(create).toBeVisible();
        await expect(create).toHaveText(language.create);
        // Filled, where the bar's other buttons are light or subtle: an opaque background, not theirs.
        const background = (locator: Locator) => locator.evaluate((element) => getComputedStyle(element).backgroundColor);
        expect(await background(create)).toMatch(/^rgb\(/);
        expect(await background(create)).not.toBe(await background(page.locator("header.studio-topbar button").last()));
        expect((await box(create)).height).toBeGreaterThanOrEqual(36);
        const boxes = await page.locator("header.studio-topbar button:visible").evaluateAll((buttons) =>
          buttons.map((button) => {
            const found = button.getBoundingClientRect();
            return { name: button.getAttribute("aria-label") ?? button.textContent?.trim() ?? "", x: found.x, y: found.y, width: found.width, height: found.height };
          }),
        );
        for (const [index, first] of boxes.entries()) {
          expect(right(first), first.name).toBeLessThanOrEqual(size.width + 0.5);
          for (const second of boxes.slice(index + 1)) {
            const apart = right(first) <= second.x + 0.5 || right(second) <= first.x + 0.5 || bottom(first) <= second.y + 0.5 || bottom(second) <= first.y + 0.5;
            expect(apart, `${first.name} and ${second.name}`).toBe(true);
          }
        }
        const title = await box(page.getByRole("heading", { name: "Waifu Studio" }));
        expect(right(title)).toBeLessThanOrEqual(Math.min(...boxes.map((button) => button.x)) + 0.5);
      });

      test("open, the panel is a region 440 px wide at the right under the top bar, and the gallery has the rest with no overlay and no overflow", async ({ page, baseURL }) => {
        await openApp(page, baseURL, true);
        const form = await box(panel(page));
        const gallery = await box(page.locator('[data-layout-column="gallery"]'));
        const bar = await box(page.locator("header.studio-topbar"));
        expect(form.width).toBeCloseTo(PANEL_WIDTH, 0);
        expect(right(form)).toBeCloseTo(size.width - PAGE_PADDING, 0);
        expect(form.y).toBeGreaterThanOrEqual(bottom(bar));
        expect(bottom(form)).toBeLessThanOrEqual(size.height + 0.5);
        expect(gallery.x).toBeCloseTo(PAGE_PADDING, 0);
        expect(right(gallery)).toBeLessThanOrEqual(form.x - GAP + 1);
        expect(gallery.width).toBeCloseTo(size.width - 2 * PAGE_PADDING - GAP - PANEL_WIDTH, 0);
        // A labelled region, not a dialog, and nothing dims or inerts the page.
        await expect(page.getByRole("region", { name: language.title })).toBeVisible();
        await expect(page.getByRole("dialog")).toHaveCount(0);
        await expect(page.locator(".mantine-Drawer-overlay")).toHaveCount(0);
        await expect(page.locator("main.studio-layout")).not.toHaveAttribute("inert", /.*/);
        expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(size.width);
        expect(await page.evaluate(() => document.documentElement.scrollHeight)).toBeLessThanOrEqual(size.height);
        const column = page.locator('[data-layout-column="gallery"]');
        expect(await column.evaluate((element) => element.scrollWidth - element.clientWidth)).toBeLessThanOrEqual(0);
        // The tabs, the menu beside them and the first tile lie inside the narrower gallery.
        for (const part of [".gallery-view-tab--favorites", ".gallery-view-tab--all", ".gallery-view-tab--albums", ".gallery-view-tab--unfiled", ".gallery-view-more", ".gallery-grid .gallery-tile >> nth=0"]) {
          const found = await box(page.locator(part).first());
          expect(found.x, part).toBeGreaterThanOrEqual(gallery.x - 0.5);
          expect(right(found), part).toBeLessThanOrEqual(right(gallery) + 0.5);
        }
        // Generate is on screen and takes the press where it shows, and Close is in the header.
        const generate = page.getByRole("button", { name: language.generate, exact: true });
        const generateBox = await box(generate);
        expect(generateBox.x).toBeGreaterThanOrEqual(form.x);
        expect(right(generateBox)).toBeLessThanOrEqual(right(form) + 0.5);
        expect(bottom(generateBox)).toBeLessThanOrEqual(size.height);
        expect(await topmostAtCentre(generate)).toBe(true);
        await expect(closeButton(page, language)).toBeVisible();
        expect(await topmostAtCentre(closeButton(page, language))).toBe(true);
      });

      test("closed, the gallery has the whole width and the form is not on screen until Create opens the panel with focus on the prompt", async ({ page, baseURL }) => {
        await openApp(page, baseURL, "unset");
        const gallery = await box(page.locator('[data-layout-column="gallery"]'));
        expect(gallery.x).toBeCloseTo(PAGE_PADDING, 0);
        expect(right(gallery)).toBeCloseTo(size.width - PAGE_PADDING, 0);
        await expect(panel(page)).toBeHidden();
        await expect(page.getByRole("button", { name: language.generate, exact: true })).toBeHidden();
        expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(size.width);

        await createButton(page).click();
        await expect(panel(page)).toBeVisible();
        await expect(page.locator("#prompt")).toBeFocused();
        const opened = await box(panel(page));
        expect(opened.width).toBeCloseTo(PANEL_WIDTH, 0);
        expect(right(opened)).toBeCloseTo(size.width - PAGE_PADDING, 0);
        const bar = await box(page.locator("header.studio-topbar"));
        expect(opened.y).toBeGreaterThanOrEqual(bottom(bar));
        const narrowed = await box(page.locator('[data-layout-column="gallery"]'));
        expect(narrowed.width).toBeCloseTo(size.width - 2 * PAGE_PADDING - GAP - PANEL_WIDTH, 0);
        expect(right(narrowed)).toBeLessThanOrEqual(opened.x - GAP + 1);
        expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(size.width);
        const generate = await box(page.getByRole("button", { name: language.generate, exact: true }));
        expect(bottom(generate)).toBeLessThanOrEqual(size.height);
        expect(await panel(page).evaluate((element) => element.scrollWidth - element.clientWidth)).toBeLessThanOrEqual(0);

        // Create pressed again keeps it open and takes focus back to the prompt.
        await page.locator("#prompt").blur();
        await createButton(page).click();
        await expect(panel(page)).toBeVisible();
        await expect(page.locator("#prompt")).toBeFocused();
      });

      test("the panel closes by its Close button and by Escape inside it, and gives focus back to Create; the gallery and the page leave it open", async ({ page, baseURL }) => {
        await openApp(page, baseURL, "unset");
        const create = createButton(page);
        await create.click();
        await expect(panel(page)).toBeVisible();
        await closeButton(page, language).click();
        await expect(panel(page)).toBeHidden();
        await expect(create).toBeFocused();

        await create.click();
        await expect(panel(page)).toBeVisible();
        await page.keyboard.press("Escape");
        await expect(panel(page)).toBeHidden();
        await expect(create).toBeFocused();

        // Escape from the page, from the top bar and from the gallery, and a press on the gallery, leave it open.
        await create.click();
        await expect(panel(page)).toBeVisible();
        await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
        await page.keyboard.press("Escape");
        await create.focus();
        await page.keyboard.press("Escape");
        // The empty end of the views band: the gallery's heading is not drawn where the gallery is this narrow.
        await page.locator(".gallery-views").click({ position: { x: size.width - PAGE_PADDING - PANEL_WIDTH - GAP - 60, y: 10 } });
        await page.keyboard.press("Escape");
        await page.mouse.click(100, 500);
        await page.keyboard.press("Escape");
        await expect(panel(page)).toBeVisible();
      });

      test("the gallery stays usable beside the open panel: not inert, not dimmed, and a tile opens the viewer while the panel stays", async ({ page, baseURL }) => {
        await openApp(page, baseURL, true);
        await expect(page.locator("main.studio-layout")).not.toHaveAttribute("inert", /.*/);
        await expect(page.locator(".mantine-Drawer-overlay")).toHaveCount(0);
        const tile = page.locator(".gallery-grid .gallery-tile-action").first();
        expect(await topmostAtCentre(tile)).toBe(true);
        await tile.click();
        await expect(page.getByRole("dialog", { name: language.viewer })).toBeVisible();
        await page.keyboard.press("Escape");
        await expect(page.getByRole("dialog", { name: language.viewer })).toBeHidden();
        await expect(panel(page)).toBeVisible();
        // The gallery scrolls with the panel open.
        const gallery = page.locator(".studio-gallery-column");
        const galleryBox = await box(gallery);
        await gallery.evaluate((element) => { element.scrollTop = 0; });
        await page.mouse.move(galleryBox.x + 80, galleryBox.y + galleryBox.height / 2);
        await page.mouse.wheel(0, 300);
        await expect.poll(() => gallery.evaluate((element) => element.scrollTop)).toBeGreaterThan(0);
      });

      test("the panel takes no focus trap: Tab reaches it from the top bar and leaves it again, and Escape in a drawer opened from it closes that drawer alone", async ({ page, baseURL }) => {
        await openApp(page, baseURL, true);
        const form = panel(page);
        await createButton(page).focus();
        let enteredPanel = false;
        for (let press = 0; press < 300 && !enteredPanel; press += 1) {
          await page.keyboard.press("Tab");
          enteredPanel = await form.evaluate((element) => element.contains(document.activeElement));
        }
        expect(enteredPanel).toBe(true);
        let leftPanel = false;
        for (let press = 0; press < 300 && !leftPanel; press += 1) {
          await page.keyboard.press("Shift+Tab");
          leftPanel = await form.evaluate((element) => !element.contains(document.activeElement));
        }
        expect(leftPanel).toBe(true);
        await form.getByTestId("btn-open-character-drawer").click();
        const characters = page.getByRole("dialog").filter({ hasNot: page.locator('[data-testid="btn-open-character-drawer"]') }).last();
        await expect(characters).toBeVisible();
        await page.keyboard.press("Escape");
        await expect(characters).toBeHidden();
        await expect(form).toBeVisible();
      });

      test("what the panel opens stands above it: the characters drawer, the tags drawer, the preset list and the preset information popover are on top at their centres", async ({ page, baseURL }) => {
        await openApp(page, baseURL, true);
        const form = panel(page);
        for (const [opener, drawer] of [["btn-open-character-drawer", "character-drawer"], ["btn-toggle-tag-groups", "tags-drawer"]] as const) {
          await form.getByTestId(opener).click();
          const opened = page.locator(`[data-testid="${drawer}"] [role="dialog"]`);
          await expect(opened).toBeVisible();
          expect(await topmostAtCentre(opened), `the ${drawer} is under the panel`).toBe(true);
          // Focus is on something the viewer can see.
          expect(await opened.evaluate((element) => element.contains(document.activeElement))).toBe(true);
          await page.keyboard.press("Escape");
          await expect(opened).toBeHidden();
          await expect(form).toBeVisible();
        }
        const preset = form.locator("#preset");
        await preset.click();
        const list = page.getByRole("listbox");
        await expect(list).toBeVisible();
        expect(await topmostAtCentre(list), "the preset list is under the panel").toBe(true);
        await page.keyboard.press("Escape");
        await expect(list).toBeHidden();
        await form.getByTestId("preset-info-button").click();
        const popover = page.getByTestId("preset-info-popover");
        await expect(popover).toBeVisible();
        expect(await topmostAtCentre(popover), "the preset information popover is under the panel").toBe(true);
      });

      test("the mask editor opened from the retouch form stands above the panel, and closing it leaves the panel open", async ({ page, baseURL }) => {
        await openApp(page, baseURL, true, [], async (target) => {
          await target.route("**/presets", (route) => route.fulfill({ status: 200, json: [RETOUCH_PRESET] }));
        });
        const form = panel(page);
        await form.getByTestId("mode-switch").getByText(/^(Retouch|修圖)$/).click();
        const block = form.getByTestId("retouch-block");
        await expect(block).toBeVisible();
        await block.getByTestId("retouch-source-file").evaluate((element, data) => {
          const bytes = Uint8Array.from(atob(data), (character) => character.charCodeAt(0));
          const transfer = new DataTransfer();
          transfer.items.add(new File([bytes], "source.png", { type: "image/png" }));
          (element as HTMLInputElement).files = transfer.files;
          element.dispatchEvent(new Event("change", { bubbles: true }));
        }, SOURCE);
        const paintMask = block.getByRole("button", { name: /^(Paint mask|繪製遮罩)$/ });
        await paintMask.click();
        const editor = page.getByRole("dialog", { name: /^(Paint mask|繪製遮罩)$/ });
        await expect(editor).toBeVisible();
        expect(await topmostAtCentre(editor), "the mask editor is under the panel").toBe(true);
        await page.keyboard.press("Escape");
        await expect(editor).toBeHidden();
        await expect(paintMask).toBeFocused();
        await expect(form).toBeVisible();

        await paintMask.click();
        await expect(editor).toBeVisible();
        await editor.getByRole("button", { name: language.close, exact: true }).click();
        await expect(editor).toBeHidden();
        await expect(paintMask).toBeFocused();
      });

      test("Retouch from the viewer opens the closed panel under the question, Paint mask opens the mask editor, and Escape from the editor leaves the panel open with focus on Paint mask", async ({ page, baseURL }, testInfo) => {
        testInfo.setTimeout(60_000);
        await withCpuThrottle(page, 6, async () => {
          await openApp(page, baseURL, "unset", [MADE], async (target) => {
            await target.route("**/presets", (route) => route.fulfill({ status: 200, json: [RETOUCH_PRESET] }));
          });
          const tile = page.locator('[data-tile-key="job:made-1"] .gallery-tile-action');
          await tile.click();
          const viewer = page.getByRole("dialog", { name: language.viewer });
          await viewer.getByRole("button", { name: language.retouch }).click();
          await expect(panel(page)).toBeVisible();
          await page.getByTestId("retouch-entry-paint").click();
          const editor = page.getByRole("dialog", { name: language.paintMask });
          await expect(editor).toBeVisible();
          await expect.poll(() => editor.evaluate((element) => element.contains(document.activeElement))).toBe(true);
          await page.keyboard.press("Escape");
          await expect(editor).toBeHidden();
          await expect(panel(page)).toBeVisible();
          await expect(panel(page).getByTestId("paint-mask")).toBeFocused();
        });
      });

      test("Escape in the open preset list and in the preset information popover closes that alone, and the next Escape closes the panel", async ({ page, baseURL }) => {
        await openApp(page, baseURL, true);
        const form = panel(page);
        const preset = form.locator("#preset");
        await preset.click();
        await expect(preset).toHaveAttribute("aria-expanded", "true");
        await page.keyboard.press("Escape");
        await expect(preset).toHaveAttribute("aria-expanded", "false");
        await expect(form).toBeVisible();
        const info = form.getByTestId("preset-info-button");
        await info.click();
        const popover = page.getByTestId("preset-info-popover");
        await expect(popover).toBeVisible();
        await page.keyboard.press("Escape");
        await expect(popover).toBeHidden();
        await expect(form).toBeVisible();
        await page.keyboard.press("Escape");
        await expect(form).toBeHidden();
        await expect(createButton(page)).toBeFocused();
      });

      test("the top bar is in use beside the open panel: its buttons take presses, and the queue popover opens above the panel", async ({ page, baseURL }) => {
        await openApp(page, baseURL, true);
        const form = panel(page);
        const covered = await page.locator("header.studio-topbar button:visible").evaluateAll((buttons) =>
          buttons.filter((button) => {
            const found = button.getBoundingClientRect();
            return !button.contains(document.elementFromPoint(found.x + found.width / 2, found.y + found.height / 2));
          }).map((button) => button.getAttribute("aria-label") ?? button.textContent?.trim()));
        expect(covered, "buttons of the top bar that something covers").toEqual([]);
        await page.getByTestId("queue-badge").click();
        const popover = page.getByTestId("queue-popover");
        await expect(popover).toBeVisible();
        expect(await topmostAtCentre(popover), "the popover is the topmost thing at its centre").toBe(true);
        await expect(form).toBeVisible();
        // Escape belongs to the popover; the panel stays.
        await page.keyboard.press("Escape");
        await expect(popover).toBeHidden();
        await expect(form).toBeVisible();
      });

      test("the queue popover list scrolls while the panel is open", async ({ page, baseURL }) => {
        await openApp(page, baseURL, true, [], undefined, activeJobs(14));
        await page.getByTestId("queue-badge").click();
        const popover = page.getByTestId("queue-popover");
        const list = popover.locator(".studio-queue-popover__list");
        await expect(list).toBeVisible();
        await list.evaluate((element) => { element.scrollTop = 0; });
        await list.hover();
        const pageScroll = await page.evaluate(() => document.scrollingElement?.scrollTop ?? 0);
        await page.mouse.wheel(0, 300);
        await expect.poll(() => list.evaluate((element) => element.scrollTop)).toBeGreaterThan(0);
        expect(await page.evaluate(() => document.scrollingElement?.scrollTop ?? 0)).toBe(pageScroll);
      });

      test("a Regenerate whose request the api refuses opens the panel with the error, where a Regenerate that went through leaves it closed", async ({ page, baseURL }) => {
        await openApp(page, baseURL, "unset", [MADE]);
        const tile = page.locator('[data-tile-key="job:made-1"]');
        const regenerate = async () => {
          await tile.hover();
          await tile.locator(".gallery-tile-menu").click();
          await page.getByRole("menuitem", { name: /^Regenerate$|^重新生成$/ }).click();
        };
        let accept = true;
        let posts = 0;
        let created: object | null = null;
        // Registered after the fixtures, so it answers first: a job that is accepted stays queued, and the api refuses the next.
        await page.route("**/jobs**", async (route) => {
          const request = route.request();
          const path = new URL(request.url()).pathname;
          if (request.method() === "POST" && path === "/jobs") {
            posts += 1;
            if (!accept) return route.fulfill({ status: 503, json: { detail: "queue is full" } });
            const body = request.postDataJSON() as { workflow: string; preset: string; inputs: object };
            const now = new Date().toISOString();
            created = { id: "regenerated-1", workflow: body.workflow, preset: body.preset, contract_version: 1, inputs: body.inputs, settings: null, state: "queued", images: [], error: null, created_at: now, updated_at: now, trashed_at: null, purge_at: null };
            return route.fulfill({ status: 201, json: created });
          }
          if (request.method() === "GET" && path === "/jobs/regenerated-1" && created !== null) return route.fulfill({ status: 200, json: created });
          return route.fallback();
        });
        await regenerate();
        await expect.poll(() => posts).toBe(1);
        await expect(page.getByTestId("queue-badge")).toHaveText("1");
        await page.waitForTimeout(500);
        await expect(panel(page)).toBeHidden();
        accept = false;
        await regenerate();
        await expect.poll(() => posts).toBe(2);
        await expect(panel(page)).toBeVisible();
        await expect(panel(page)).toContainText("queue is full");
      });

      test("a successful Regenerate leaves open a panel the viewer opened while its POST was pending", async ({ page, baseURL }) => {
        await openApp(page, baseURL, "unset", [MADE]);
        let notifyPostStarted!: () => void;
        const postStarted = new Promise<void>((resolve) => { notifyPostStarted = resolve; });
        let releasePost!: () => void;
        const postGate = new Promise<void>((resolve) => { releasePost = resolve; });
        let created: object | null = null;
        let polls = 0;
        await page.route("**/jobs**", async (route) => {
          const request = route.request();
          const path = new URL(request.url()).pathname;
          if (request.method() === "GET" && path === "/jobs/regenerated-delayed" && created !== null) {
            polls += 1;
            return route.fulfill({ status: 200, json: created });
          }
          if (request.method() !== "POST" || path !== "/jobs") return route.fallback();
          notifyPostStarted();
          const body = request.postDataJSON() as { workflow: string; preset: string; inputs: object };
          await postGate;
          const now = new Date().toISOString();
          created = { id: "regenerated-delayed", workflow: body.workflow, preset: body.preset, contract_version: 1, inputs: body.inputs, settings: null, state: "queued", images: [], error: null, created_at: now, updated_at: now, trashed_at: null, purge_at: null };
          return route.fulfill({ status: 201, json: created });
        });
        const tile = page.locator('[data-tile-key="job:made-1"]');
        await tile.hover();
        await tile.locator(".gallery-tile-menu").click();
        await page.getByRole("menuitem", { name: /^Regenerate$|^重新生成$/ }).click();
        await postStarted;

        await createButton(page).click();
        await expect(panel(page)).toBeVisible();
        const prompt = panel(page).locator("#prompt");
        await prompt.fill("keep typing while Regenerate waits");
        releasePost();
        await expect.poll(() => created).not.toBeNull();
        await expect.poll(() => polls).toBeGreaterThan(0);
        await expect(page.getByTestId("queue-badge")).toHaveText("1");
        await expect(panel(page)).toBeVisible();
        await expect(prompt).toHaveValue("keep typing while Regenerate waits");
      });

      test("a Regenerate with an empty recorded prompt opens the panel and focuses the invalid field", async ({ page, baseURL }) => {
        const emptyPrompt = {
          ...MADE,
          inputs: { ...MADE.inputs, prompt: "" },
          settings: {
            version: 2 as const,
            prompt: "",
            negative_prompt: "",
            style_tags: ["masterpiece", "best quality"],
            negative_tags: ["low quality"],
            tag_groups: [],
            rating: null,
            characters: [],
          },
        };
        await openApp(page, baseURL, "unset", [emptyPrompt]);
        const tile = page.locator('[data-tile-key="job:made-1"]');
        await tile.hover();
        await tile.locator(".gallery-tile-menu").click();
        await page.getByRole("menuitem", { name: /^Regenerate$|^重新生成$/ }).click();
        await expect(panel(page)).toBeVisible();
        await expect(panel(page).locator("#prompt")).toBeFocused();
      });

      test("what was typed, the choice and focus survive closing, opening and a reload; the choice is remembered", async ({ page, baseURL }) => {
        await openApp(page, baseURL, "unset");
        await createButton(page).click();
        await page.locator("#prompt").fill("a little witch");
        await closeButton(page, language).click();
        await expect(panel(page)).toBeHidden();
        await createButton(page).click();
        await expect(page.locator("#prompt")).toHaveValue("a little witch");
        await expect(page.locator("#prompt")).toBeFocused();
        await page.reload();
        await expect(panel(page)).toBeVisible();
        await closeButton(page, language).click();
        await page.reload();
        await expect(panel(page)).toBeHidden();
        await expect(createButton(page)).toBeVisible();
      });

      for (const state of ["open at load", "opened while it shows"] as const) {
        test(`${state}, a toast and the notices band stay clear of the panel, in every frame`, async ({ page, baseURL }) => {
          await expectToastClearOfPanel(page, baseURL, state, size, language);
        });
      }
    });
  }
}

test.describe("the desktop Create panel by keyboard at 1440x900", () => {
  test.use({ viewport: { width: 1440, height: 900 }, locale: "en-US" });

  test("Enter submits again from the open panel and restores focus to Generate", async ({ page, baseURL }) => {
    const posted: Schemas["CreateJobRequest"][] = [];
    await openApp(page, baseURL, "unset", [], async (target) => recordSubmittedJobs(target, posted));
    const language = languages[0];
    await createButton(page).click();
    await expect(panel(page)).toBeVisible();
    await panel(page).locator("#prompt").fill("a little witch");
    const generate = panel(page).getByRole("button", { name: language.generate, exact: true });
    await generate.focus();
    await page.keyboard.press("Enter");
    await expect.poll(() => posted.length).toBe(1);
    await expect(generate).toBeEnabled();

    await page.keyboard.press("Enter");
    await expect.poll(() => posted.length).toBe(2);
    await expect(panel(page)).toBeVisible();
    await expect(panel(page).locator("#prompt")).toHaveValue("a little witch");
    await expect(generate).toBeFocused();
  });

  test("a successful submit keeps focus on Generate, with the panel open", async ({ page, baseURL }) => {
    const posted: Schemas["CreateJobRequest"][] = [];
    await openApp(page, baseURL, true, [], async (target) => recordSubmittedJobs(target, posted));
    const prompt = page.locator("#prompt");
    await prompt.fill("a little witch");
    const generate = page.getByRole("button", { name: "Generate", exact: true });
    await generate.focus();
    await page.keyboard.press("Enter");
    await expect.poll(() => posted.length).toBe(1);
    await expect(generate).toBeEnabled();
    await expect(generate).toBeFocused();
    await expect(panel(page)).toBeVisible();
  });
});

test.describe("the desktop panel by touch emulation at 1440x900", () => {
  test.use({ viewport: { width: 1440, height: 900 }, hasTouch: true, locale: "en-US" });

  test("a tap opens the panel, a tap on the gallery leaves it open, and a tap on Close closes it with focus back on Create", async ({ page, baseURL }) => {
    await openApp(page, baseURL, "unset");
    const create = createButton(page);
    await create.tap();
    await expect(panel(page)).toBeVisible();
    await page.locator(".gallery-toolbar-title").tap();
    await expect(panel(page)).toBeVisible();
    await closeButton(page, languages[0]).tap();
    await expect(panel(page)).toBeHidden();
    await expect(create).toBeFocused();
  });
});

/** The panel's width at `width` px: half the window less 152 px, between 360 and 440. */
const panelWidthAt = (width: number) => Math.min(440, Math.max(360, width / 2 - 152));

/** Whether each control of the form lies inside `container` and the form's fields do not scroll sideways. */
async function expectFormFits(container: Locator): Promise<void> {
  const limit = await box(container);
  const outside = await container.evaluate((element) => {
    const bounds = element.getBoundingClientRect();
    return Array.from(element.querySelectorAll<HTMLElement>("#prompt, #preset, [data-testid='size-control'], [data-testid='content-level-control'], form button[type='submit']"))
      .map((control) => ({ name: control.id || control.getAttribute("data-testid") || control.textContent, rect: control.getBoundingClientRect() }))
      .filter(({ rect }) => rect.width > 0 && (rect.left < bounds.left - 0.5 || rect.right > bounds.right + 0.5)).map(({ name }) => name);
  });
  expect(outside, `controls outside the ${limit.width} px container`).toEqual([]);
  const sideways = await container.evaluate((element) => Array.from(element.querySelectorAll<HTMLElement>(".generate-panel__fields, .generate-panel"))
    .map((part) => part.scrollWidth - part.clientWidth));
  expect(Math.max(0, ...sideways)).toBeLessThanOrEqual(1);
}

const tierLanguage = languages[0];

// From 64em the panel docks, 360 px wide at 1024, with the gallery keeping the rest.
for (const size of [{ width: 1024, height: 768 }, { width: 1100, height: 800 }, { width: 1180, height: 800 }]) {
  test.describe(`at ${size.width}x${size.height}, the panel tier`, () => {
    test.use({ viewport: size, locale: "en-US" });

    test("docks the panel beside the gallery with the top bar's Create, and the form fits it", async ({ page, baseURL }) => {
      await openApp(page, baseURL, true);
      await expect(createButton(page)).toBeVisible();
      await expect(page.getByTestId("open-create-drawer")).toHaveCount(0);
      const form = await box(panel(page));
      const gallery = await box(page.locator('[data-layout-column="gallery"]'));
      expect(form.width).toBeCloseTo(panelWidthAt(size.width), 0);
      expect(right(form)).toBeCloseTo(size.width - PAGE_PADDING, 0);
      expect(gallery.width).toBeGreaterThanOrEqual(560);
      expect(right(gallery)).toBeLessThanOrEqual(form.x - GAP + 1);
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(size.width);
      await expectFormFits(panel(page));
      const generate = page.getByRole("button", { name: "Generate", exact: true });
      await expect(generate).toBeVisible();
      expect(bottom(await box(generate))).toBeLessThanOrEqual(size.height);
      // The gallery's toolbar may wrap once here; the views band is its tabs in one row and the notices row kept under them.
      const toolbar = await box(page.locator(".gallery-toolbar"));
      const views = await box(page.locator(".gallery-views"));
      expect(toolbar.height, "the toolbar wraps more than once").toBeLessThanOrEqual(92);
      expect(views.height, "the tabs wrap").toBeLessThanOrEqual(80);
      // Close and Escape, and the focus's return to Create, as at the wider widths.
      await closeButton(page, tierLanguage).click();
      await expect(panel(page)).toBeHidden();
      await expect(createButton(page)).toBeFocused();
      await createButton(page).click();
      await expect(page.locator("#prompt")).toBeFocused();
      await page.keyboard.press("Escape");
      await expect(panel(page)).toBeHidden();
      await expect(createButton(page)).toBeFocused();
    });

    if (size.width === 1024) {
      for (const state of ["open at load", "opened while it shows"] as const) {
        test(`${state}, a toast and the notices band stay clear of the panel, in every frame`, async ({ page, baseURL }) => {
          await expectToastClearOfPanel(page, baseURL, state, size, tierLanguage);
        });
      }
    }
  });
}

// From 48em to 64em the fixed Create button opens a drawer from the right, 400 px wide, as tall as the window.
for (const size of [{ width: 1023, height: 768 }, { width: 900, height: 700 }, { width: 768, height: 1024 }]) {
  test.describe(`at ${size.width}x${size.height}, the tablet tier`, () => {
    test.use({ viewport: size, locale: "en-US" });

    test("opens the form in a 400 px drawer from the right over the top bar, with the gallery beside it", async ({ page, baseURL }) => {
      await openApp(page, baseURL, true);
      const create = page.getByTestId("open-create-drawer");
      await expect(create).toBeVisible();
      await expect(create).toHaveCSS("position", "fixed");
      await expect(createButton(page)).toHaveCount(0);
      await expect(panel(page)).toHaveCount(0);
      await create.click();
      const drawer = page.getByRole("dialog", { name: tierLanguage.title });
      await expect(drawer).toBeVisible();
      await expect(drawer).toHaveAttribute("aria-modal", "true");
      const opened = await settledBox(drawer);
      expect(opened.width).toBeCloseTo(400, 0);
      expect(right(opened)).toBeCloseTo(size.width, 0);
      expect(opened.y).toBeCloseTo(0, 0);
      expect(opened.height).toBeCloseTo(size.height, 0);
      // The gallery's first tile is left of the drawer, in view.
      const tile = await box(page.locator(".gallery-grid .gallery-tile").first());
      expect(right(tile)).toBeLessThanOrEqual(opened.x + 0.5);
      expect(tile.width).toBeGreaterThan(0);
      await expectFormFits(drawer);
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(size.width);
      // Generate is at the bottom of the drawer and on screen, the fields scrolling above it.
      const generate = drawer.getByRole("button", { name: "Generate", exact: true });
      await expect(generate).toBeVisible();
      expect(bottom(await box(generate))).toBeLessThanOrEqual(size.height);
      // The focus is trapped in the drawer.
      for (let press = 0; press < 6; press += 1) {
        await page.keyboard.press("Tab");
        expect(await drawer.evaluate((element) => element.contains(document.activeElement))).toBe(true);
      }
      // Escape closes it and gives focus back to the button that opened it; so does Close.
      await page.keyboard.press("Escape");
      await expect(drawer).toBeHidden();
      await expect(create).toBeFocused();
      await create.click();
      await expect(drawer).toBeVisible();
      await drawer.getByRole("button", { name: "Close", exact: true }).click();
      await expect(drawer).toBeHidden();
      await expect(create).toBeFocused();
    });
  });
}

// 1023 px is the last tablet width and 1024 px the first panel one; 767 px the last phone width and 768 px the first tablet one.
test.describe("the tier lines", () => {
  test.use({ locale: "en-US" });

  for (const [width, tier] of [[1024, "panel"], [1023, "tablet"], [768, "tablet"], [767, "phone"]] as const) {
    test(`${width} px is the ${tier} tier`, async ({ page, baseURL }) => {
      await page.setViewportSize({ width, height: 800 });
      await openApp(page, baseURL, true);
      if (tier === "panel") {
        await expect(panel(page)).toBeVisible();
        await expect(page.getByTestId("create-drawer")).toHaveCount(0);
        return;
      }
      await expect(panel(page)).toHaveCount(0);
      await page.getByTestId("open-create-drawer").click();
      const drawer = page.getByRole("dialog", { name: tierLanguage.title });
      await expect(drawer).toBeVisible();
      const opened = await settledBox(drawer);
      if (tier === "tablet") expect(opened.width).toBeCloseTo(400, 0);
      else expect(opened.width).toBeCloseTo(width, 0);
    });
  }
});

/** Marks the prompt element so a later check can tell the same element from a rebuilt one. */
async function markPrompt(page: Page): Promise<void> {
  await page.evaluate(() => { (window as unknown as { __prompt: Element | null }).__prompt = document.querySelector("#prompt"); });
}

async function promptIsMarked(page: Page): Promise<boolean> {
  return page.evaluate(() => {
    const marked = (window as unknown as { __prompt: Element | null }).__prompt;
    return marked !== null && marked.isConnected && marked === document.querySelector("#prompt");
  });
}

test.describe("crossing the Create tiers", () => {
  test.use({ viewport: { width: 1440, height: 900 }, locale: "en-US" });

  test("1440 to 900 to 390 to 1440 keeps the typed prompt in the same form; a drawer is not carried to the panel", async ({ page, baseURL }) => {
    await openApp(page, baseURL, true);
    const prompt = page.locator("#prompt");
    await prompt.fill("typed before crossing down");
    await markPrompt(page);
    const drawerButton = page.getByTestId("open-create-drawer");

    await page.setViewportSize({ width: 900, height: 700 });
    await expect(panel(page)).toHaveCount(0);
    await expect(drawerButton).toBeVisible();
    await expect(drawerButton).toHaveAttribute("aria-expanded", "false");
    await expect(page.getByRole("dialog", { name: tierLanguage.title })).toBeHidden();
    await drawerButton.click();
    const drawer = page.getByRole("dialog", { name: tierLanguage.title });
    await expect(drawer).toBeVisible();
    await expect(drawer.locator("#prompt")).toHaveValue("typed before crossing down");
    expect(await promptIsMarked(page)).toBe(true);

    // Across 48em the same drawer stays open, now from the bottom.
    await page.setViewportSize({ width: 390, height: 844 });
    await expect(drawerButton).toHaveAttribute("aria-expanded", "true");
    await expect(drawer.locator("#prompt")).toHaveValue("typed before crossing down");
    expect(await promptIsMarked(page)).toBe(true);
    await drawer.locator("#prompt").fill("typed on the phone");

    await page.setViewportSize({ width: 1440, height: 900 });
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await expect(page.locator("main.studio-layout")).not.toHaveAttribute("inert", /.*/);
    await expect(panel(page)).toBeVisible();
    await expect(panel(page).locator("#prompt")).toHaveValue("typed on the phone");
    expect(await promptIsMarked(page)).toBe(true);

    // And back down: the drawer starts closed, the form is the same.
    await page.setViewportSize({ width: 800, height: 900 });
    await expect(drawerButton).toHaveAttribute("aria-expanded", "false");
    await drawerButton.click();
    await expect(page.getByRole("dialog", { name: tierLanguage.title }).locator("#prompt")).toHaveValue("typed on the phone");
    expect(await promptIsMarked(page)).toBe(true);
  });

  test("widening from the phone drawer leaves the panel as the viewer last chose it, closed here, with the typed value kept", async ({ page, baseURL }) => {
    await openApp(page, baseURL, "unset");
    await page.setViewportSize({ width: 390, height: 844 });
    await page.getByTestId("open-create-drawer").click();
    const form = page.getByRole("dialog", { name: tierLanguage.title });
    await expect(form).toBeVisible();
    await form.locator("#prompt").fill("typed on the phone");
    await markPrompt(page);
    await page.setViewportSize({ width: 1440, height: 900 });
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await expect(panel(page)).toBeHidden();
    await expect(createButton(page)).toBeVisible();
    await createButton(page).click();
    await expect(panel(page)).toBeVisible();
    await expect(panel(page).locator("#prompt")).toHaveValue("typed on the phone");
    expect(await promptIsMarked(page)).toBe(true);
  });
});

/** What the viewer has set in the gallery: All jobs, a search, four selected, and the viewer open on a tile. */
async function setUpGallery(page: Page): Promise<void> {
  const search = page.locator('[role="searchbox"]');
  // The search's reload replaces the tiles; selecting waits for it, or a checkbox is clicked on a tile that is then rebuilt.
  const searched = page.waitForResponse((response) => new URL(response.url()).searchParams.get("q") === "smile");
  await search.fill("smile");
  await searched;
  await networkSettled(page);
  await page.getByRole("button", { name: "Select", exact: true }).click();
  const grid = page.locator(".gallery-grid").first();
  for (let index = 0; index < 4; index += 1) await grid.locator(".gallery-tile").nth(index).locator(".gallery-tile-checkbox").click();
  await expect(page.locator(".gallery-selection-bar")).toContainText("4 selected");
  const tile = grid.locator(".gallery-tile").nth(5);
  await tile.hover();
  await tile.locator(".gallery-tile-menu").click();
  await page.getByRole("menuitem", { name: "Open", exact: true }).click();
  await expect(page.getByRole("dialog", { name: "Image viewer" })).toBeVisible();
  await page.evaluate(() => { (window as unknown as { __grid: Element | null }).__grid = document.querySelector(".gallery-grid"); });
}

async function expectGalleryKept(page: Page, where: string): Promise<void> {
  const same = await page.evaluate(() => {
    const marked = (window as unknown as { __grid: Element | null }).__grid;
    return marked !== null && marked.isConnected && marked === document.querySelector(".gallery-grid");
  });
  expect(same, `the gallery's grid is the same element ${where}`).toBe(true);
  await expect(page.locator(".gallery-view-tab--all")).toHaveAttribute("aria-current", "true");
  await expect(page.locator('[role="searchbox"]')).toHaveValue("smile");
  await expect(page.locator(".gallery-selection-bar")).toContainText("4 selected");
  await expect(page.getByRole("dialog", { name: "Image viewer" })).toBeVisible();
}

// Rotating a tablet, and a window that is dragged across 64em, keep what the viewer set in the gallery: the view, the search,
// the selection and the open viewer.
test.describe("the gallery across 64em", () => {
  test.use({ locale: "en-US" });

  for (const [wide, narrow] of [
    [{ width: 1024, height: 768 }, { width: 768, height: 1024 }],
    [{ width: 1100, height: 800 }, { width: 1000, height: 800 }],
  ] as const) {
    test(`keeps its view, search, selection and open viewer from ${wide.width}x${wide.height} to ${narrow.width}x${narrow.height} and back`, async ({ page, baseURL }) => {
      await page.setViewportSize(wide);
      await openApp(page, baseURL, true);
      await setUpGallery(page);
      await page.setViewportSize(narrow);
      await expect(panel(page)).toHaveCount(0);
      await expectGalleryKept(page, "below 64em");
      await page.setViewportSize(wide);
      await expect(panel(page)).toBeVisible();
      await expectGalleryKept(page, "from 64em");
    });
  }
});

async function tileOffsetUnderBand(page: Page, key: string): Promise<number> {
  return page.evaluate((tileKey) => {
    const band = document.querySelector(".gallery-views")!.getBoundingClientRect().bottom;
    const tile = Array.from(document.querySelectorAll<HTMLElement>("[data-tile-key]")).find((element) => element.dataset.tileKey === tileKey);
    return tile === undefined ? Number.NaN : tile.getBoundingClientRect().top - band;
  }, key);
}

/** Scrolls whatever scrolls the gallery at this width, the column from 64em and the window below it, until the tile's top is at the views band's bottom. */
async function scrollTileToBand(page: Page, key: string): Promise<void> {
  await page.evaluate((tileKey) => {
    const column = document.querySelector<HTMLElement>('[data-layout-column="gallery"]')!;
    const band = document.querySelector(".gallery-views")!.getBoundingClientRect().bottom;
    const tile = Array.from(document.querySelectorAll<HTMLElement>("[data-tile-key]")).find((element) => element.dataset.tileKey === tileKey)!;
    const delta = tile.getBoundingClientRect().top - band;
    if (getComputedStyle(column).overflowY === "auto") column.scrollTop += delta;
    else window.scrollBy(0, delta);
  }, key);
}

// The gallery keeps its place across 64em: the tile that was at the top of what is visible, below the band, is within 120 px of it.
test.describe("the gallery's place across 64em", () => {
  test.use({ locale: "en-US" });

  for (const [wide, narrow] of [
    [{ width: 1024, height: 768 }, { width: 768, height: 1024 }],
    [{ width: 1100, height: 800 }, { width: 1000, height: 800 }],
  ] as const) {
    test(`keeps the tile in view from ${wide.width}x${wide.height} to ${narrow.width}x${narrow.height} and back`, async ({ page, baseURL }) => {
      await page.setViewportSize(wide);
      await openApp(page, baseURL, true);
      // A tile well down the list, scrolled to the top of the gallery's visible part.
      const key = (await page.locator("[data-tile-key]").nth(12).getAttribute("data-tile-key"))!;
      // Tiles far down are laid out as they come near, so the first scroll may fall short; it is repeated until the tile is there.
      await expect.poll(async () => { await scrollTileToBand(page, key); return tileOffsetUnderBand(page, key); }).toBeCloseTo(0, 0);
      for (const size of [narrow, wide, narrow]) {
        await page.setViewportSize(size);
        await expect.poll(() => tileOffsetUnderBand(page, key), { message: `the tile at ${size.width}x${size.height}` }).toBeGreaterThanOrEqual(-2);
        await expect.poll(() => tileOffsetUnderBand(page, key)).toBeLessThanOrEqual(120);
        // Still there after the layout has had its frames, not only at the moment it came.
        await page.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(() => resolve())))));
        const settled = await tileOffsetUnderBand(page, key);
        expect(settled).toBeGreaterThanOrEqual(-2);
        expect(settled).toBeLessThanOrEqual(120);
      }
    });
  }
});

// The notices row is kept under the tabs, so a toast that comes does not move the grid.
test.describe("the grid stays put while a toast comes", () => {
  test.use({ locale: "en-US" });

  for (const size of [{ width: 1184, height: 800 }, { width: 1024, height: 768 }, { width: 768, height: 1024 }]) {
    test(`at ${size.width}x${size.height} with the Create form open where it docks`, async ({ page, baseURL }) => {
      await page.setViewportSize(size);
      await openApp(page, baseURL, true);
      await expect(page.locator(".gallery-notices")).toHaveAttribute("data-place", "row");
      const before = (await box(page.locator(".gallery-grid").first())).y;
      const firstTile = (await box(page.locator(".gallery-grid .gallery-tile").first())).y;
      await page.evaluate(() => {
        const ys: number[] = [];
        let running = true;
        const tick = () => {
          ys.push(document.querySelector(".gallery-grid")!.getBoundingClientRect().y);
          if (running) requestAnimationFrame(tick);
        };
        requestAnimationFrame(tick);
        Object.assign(window, { __gridYs: ys, __stopGridYs: () => { running = false; } });
      });
      await trashFirstTile(page, tierLanguage);
      await page.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
      const frames = await page.evaluate(() => {
        const scope = window as unknown as { __gridYs: number[]; __stopGridYs: () => void };
        scope.__stopGridYs();
        return scope.__gridYs;
      });
      expect(frames.length).toBeGreaterThan(2);
      for (const [index, y] of frames.entries()) expect(y, `the grid in frame ${index}`).toBeCloseTo(before, 0);
      expect((await box(page.locator(".gallery-grid .gallery-tile").first())).y).toBeCloseTo(firstTile, 0);
    });
  }
});

// Focus that was in the form stays on a control the viewer can see when the window crosses 64em.
test.describe("focus across 64em", () => {
  test.use({ viewport: { width: 1440, height: 900 }, locale: "en-US" });

  test("a field in the open panel goes to the button that opens the drawer, and a field in the drawer to the same field in an open panel", async ({ page, baseURL }) => {
    await openApp(page, baseURL, true);
    await page.locator("#prompt").focus();
    await page.setViewportSize({ width: 900, height: 700 });
    await expect(page.getByTestId("open-create-drawer")).toBeFocused();
    await page.getByTestId("open-create-drawer").click();
    const drawer = page.getByRole("dialog", { name: tierLanguage.title });
    await expect(drawer).toBeVisible();
    await drawer.locator("#prompt").focus();
    await page.setViewportSize({ width: 1440, height: 900 });
    await expect(panel(page).locator("#prompt")).toBeFocused();
  });

  test("a field in the drawer goes to Create in the top bar when the panel is closed, and focus is never on the body", async ({ page, baseURL }) => {
    await openApp(page, baseURL, "unset");
    await page.setViewportSize({ width: 900, height: 700 });
    await page.getByTestId("open-create-drawer").click();
    const drawer = page.getByRole("dialog", { name: tierLanguage.title });
    await expect(drawer).toBeVisible();
    await drawer.locator("#prompt").focus();
    await page.setViewportSize({ width: 1440, height: 900 });
    await expect(createButton(page)).toBeFocused();
    expect(await page.evaluate(() => document.activeElement === document.body)).toBe(false);
  });

  test("the drawer's Close button goes to Create in the top bar when the window widens", async ({ page, baseURL }) => {
    await openApp(page, baseURL, true);
    await page.setViewportSize({ width: 900, height: 700 });
    await page.getByTestId("open-create-drawer").click();
    const drawer = page.getByRole("dialog", { name: tierLanguage.title });
    await expect(drawer).toBeVisible();
    await expect(drawer.getByRole("button", { name: "Close", exact: true })).toBeFocused();
    await page.setViewportSize({ width: 1440, height: 900 });
    await expect(createButton(page)).toBeFocused();
  });
});

// A rotation round trip between 1024×768 and 768×1024, with focus on each control a viewer may have it on, never leaves focus on
// the body: a field goes to the other tier's Create button, as a Create button does, and Create in the top bar takes it back.
test.describe("focus across a tablet's rotation", () => {
  test.use({ locale: "en-US" });
  const wide = { width: 1024, height: 768 };
  const narrow = { width: 768, height: 1024 };
  const onBody = (page: Page) => page.evaluate(() => document.activeElement === document.body);

  test("a field in the open panel goes to the fixed Create button and from it to Create in the top bar", async ({ page, baseURL }) => {
    await page.setViewportSize(wide);
    await openApp(page, baseURL, true);
    await page.locator("#prompt").focus();
    await page.setViewportSize(narrow);
    await expect(page.getByTestId("open-create-drawer")).toBeFocused();
    await page.setViewportSize(wide);
    await expect(createButton(page)).toBeFocused();
    expect(await onBody(page)).toBe(false);
  });

  test("Create in the top bar goes to the fixed Create button", async ({ page, baseURL }) => {
    await page.setViewportSize(wide);
    await openApp(page, baseURL, true);
    await createButton(page).focus();
    await expect(createButton(page)).toBeFocused();
    await page.setViewportSize(narrow);
    await expect(page.getByTestId("open-create-drawer")).toBeFocused();
    expect(await onBody(page)).toBe(false);
  });

  test("the fixed Create button goes to Create in the top bar", async ({ page, baseURL }) => {
    await page.setViewportSize(narrow);
    await openApp(page, baseURL, true);
    await page.getByTestId("open-create-drawer").focus();
    await expect(page.getByTestId("open-create-drawer")).toBeFocused();
    await page.setViewportSize(wide);
    await expect(createButton(page)).toBeFocused();
    expect(await onBody(page)).toBe(false);
  });
});

// Escape in an overlay the Create drawer opened closes that overlay alone; the next one closes the drawer.
for (const size of [{ width: 900, height: 700 }, { width: 390, height: 844 }]) {
  test.describe(`Escape in what the Create drawer opens at ${size.width}x${size.height}`, () => {
    test.use({ viewport: size, locale: "en-US" });

    async function openDrawer(page: Page): Promise<Locator> {
      await page.getByTestId("open-create-drawer").click();
      const drawer = page.getByRole("dialog", { name: tierLanguage.title });
      await expect(drawer).toBeVisible();
      return drawer;
    }

    async function expectDrawerHasFocus(page: Page, drawer: Locator): Promise<void> {
      await expect.poll(() => drawer.evaluate((element) => element.contains(document.activeElement))).toBe(true);
    }

    test("the characters drawer, the tags drawer and the preset information popover close alone, and the next Escape closes the drawer with focus back on Create", async ({ page, baseURL }) => {
      await openApp(page, baseURL, true);
      const drawer = await openDrawer(page);
      for (const [opener, inner] of [["btn-open-character-drawer", "character-drawer"], ["btn-toggle-tag-groups", "tags-drawer"]] as const) {
        await drawer.getByTestId(opener).click();
        const opened = page.locator(`[data-testid="${inner}"] [role="dialog"]`);
        await expect(opened).toBeVisible();
        await page.keyboard.press("Escape");
        await expect(opened).toBeHidden();
        await expect(drawer).toBeVisible();
        await expectDrawerHasFocus(page, drawer);
      }
      const info = drawer.getByTestId("preset-info-button");
      await info.click();
      const popover = page.getByTestId("preset-info-popover");
      await expect(popover).toBeVisible();
      await page.keyboard.press("Escape");
      await expect(popover).toBeHidden();
      await expect(drawer).toBeVisible();
      await expectDrawerHasFocus(page, drawer);
      await page.keyboard.press("Escape");
      await expect(drawer).toBeHidden();
      await expect(page.getByTestId("open-create-drawer")).toBeFocused();
    });

    test("Escape with focus on the page body closes the drawer", async ({ page, baseURL }) => {
      await openApp(page, baseURL, true);
      const drawer = await openDrawer(page);
      await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
      expect(await page.evaluate(() => document.activeElement === document.body)).toBe(true);
      await page.keyboard.press("Escape");
      await expect(drawer).toBeHidden();
    });

    test("the mask editor closes alone and the drawer stays", async ({ page, baseURL }) => {
      await openApp(page, baseURL, true, [], async (target) => {
        await target.route("**/presets", (route) => route.fulfill({ status: 200, json: [RETOUCH_PRESET] }));
      });
      const drawer = await openDrawer(page);
      await drawer.getByTestId("mode-switch").getByText(/^(Retouch|修圖)$/).click();
      const block = drawer.getByTestId("retouch-block");
      await expect(block).toBeVisible();
      await block.getByTestId("retouch-source-file").evaluate((element, data) => {
        const bytes = Uint8Array.from(atob(data), (character) => character.charCodeAt(0));
        const transfer = new DataTransfer();
        transfer.items.add(new File([bytes], "source.png", { type: "image/png" }));
        (element as HTMLInputElement).files = transfer.files;
        element.dispatchEvent(new Event("change", { bubbles: true }));
      }, SOURCE);
      const paintMask = block.getByRole("button", { name: /^(Paint mask|繪製遮罩)$/ });
      await paintMask.click();
      const editor = page.getByRole("dialog", { name: /^(Paint mask|繪製遮罩)$/ });
      await expect(editor).toBeVisible();
      await page.keyboard.press("Escape");
      await expect(editor).toBeHidden();
      await expect(drawer).toBeVisible();
      await expect(paintMask).toBeFocused();
      await page.keyboard.press("Escape");
      await expect(drawer).toBeHidden();
    });
  });
}

// At 1184 px with the 440 px panel open the gallery is 660 px wide: its toolbar is one row and its views band one row of tabs
// with the notices row kept under it, which puts the first tile at y 264.
for (const language of languages) {
  test.describe(`the gallery header at 1184x800 in ${language.locale}`, () => {
    test.use({ viewport: { width: 1184, height: 800 }, locale: language.locale });

    test("is one row for the toolbar and one for the tabs, with the notices row kept under them and the first tile at y 264", async ({ page, baseURL }) => {
      await openApp(page, baseURL, true);
      const gallery = await box(page.locator('[data-layout-column="gallery"]'));
      expect(gallery.width).toBeCloseTo(660, 0);
      const toolbar = await box(page.locator(".gallery-toolbar"));
      const views = await box(page.locator(".gallery-views"));
      const tile = await box(page.locator(".gallery-grid .gallery-tile").first());
      expect(toolbar.height).toBeLessThanOrEqual(44);
      // The tabs' row (44 px) and the notices row (40 px) kept under it, less the 8 px they overlap.
      expect(views.height).toBeLessThanOrEqual(80);
      const notices = await box(page.locator(".gallery-notices"));
      expect(notices.height).toBeGreaterThanOrEqual(40);
      expect(tile.y).toBeLessThanOrEqual(270);
      // Nothing is gone: the heading and the slider's caption stay for a screen reader, and the controls are on screen.
      await expect(page.getByRole("heading", { name: language.locale === "en-US" ? "Gallery" : "圖庫" })).toHaveCount(1);
      await expect(page.getByRole("slider")).toBeVisible();
      for (const part of [".gallery-toolbar-search", ".gallery-toolbar-refresh", ".gallery-toolbar-select"]) {
        const found = await box(page.locator(part).first());
        expect(found.y, part).toBeGreaterThanOrEqual(toolbar.y - 0.5);
        expect(bottom(found), part).toBeLessThanOrEqual(bottom(toolbar) + 0.5);
        expect(right(found), part).toBeLessThanOrEqual(right(toolbar) + 0.5);
      }
    });
  });
}

test("Escape in the System drawer returns focus to its bar button while the Create panel stays open", async ({ page, baseURL }) => {
  await openApp(page, baseURL, true, [], async (target) => {
    await target.route("**/status", (route) => route.fulfill({ status: 503, json: { detail: "unavailable" } }));
  });
  const system = page.getByRole("button", { name: "System", exact: true });
  await system.click();
  const drawer = page.getByRole("dialog", { name: "System status" });
  await expect(drawer).toBeVisible();
  await expect.poll(() => drawer.evaluate((element) => element.contains(document.activeElement))).toBe(true);
  await page.keyboard.press("Escape");
  await expect(drawer).toBeHidden();
  await expect(panel(page)).toBeVisible();
  await expect(system).toBeFocused();
});

test("all three bar drawers return focus to their opener with sixfold CPU throttling", async ({ page, baseURL }) => {
  // About 13 s on a developer machine and over 30 s on a CI runner, so the default 30 s is too tight.
  test.setTimeout(120_000);
  await withCpuThrottle(page, 6, async () => {
    await openApp(page, baseURL, true, [], async (target) => {
      await target.route("**/status", (route) => route.fulfill({ status: 503, json: { detail: "unavailable" } }));
      await target.route("**/models", (route) => route.fulfill({ json: { helper: "reachable", busy: false, models: [] } }));
    });
    const drawers = [
      { trigger: "open-system", name: "System status" },
      { trigger: "open-models", name: "Models" },
      { trigger: "open-reverse-tags", name: "Reverse tags" },
    ];
    for (const { trigger, name } of drawers) {
      const opener = page.getByTestId(trigger);
      await opener.click();
      const drawer = page.getByRole("dialog", { name });
      await expect(drawer).toBeVisible();
      await expect.poll(() => drawer.evaluate((element) => element.contains(document.activeElement))).toBe(true);
      await page.keyboard.press("Escape");
      await expect(drawer).toBeHidden();
      await expect(panel(page)).toBeVisible();
      await expect(opener).toBeFocused();
    }
  });
});

// A phone, by touch, keeps the bottom drawer: no panel, and nothing in the bar.
for (const language of languages) {
  test.describe(`at 390x844 by touch in ${language.locale}`, () => {
    test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, locale: language.locale });

    test("keeps the bottom drawer unchanged, even for a viewer who left the panel open on a desktop", async ({ page, baseURL }) => {
      await openApp(page, baseURL, true);
      const create = page.getByTestId("open-create-drawer");
      await expect(create).toBeVisible();
      await expect(create).toHaveCSS("position", "fixed");
      await expect(createButton(page)).toHaveCount(0);
      await expect(panel(page)).toHaveCount(0);
      const button = await box(create);
      expect(right(button)).toBeCloseTo(390 - 16, 0);
      expect(bottom(button)).toBeCloseTo(844 - 16, 0);
      await create.tap();
      const drawer = page.getByRole("dialog", { name: language.title });
      await expect(drawer).toBeVisible();
      const opened = await settledBox(drawer);
      expect(opened.x).toBeCloseTo(0, 0);
      expect(opened.width).toBeCloseTo(390, 0);
      expect(bottom(opened)).toBeCloseTo(844, 0);
      expect(opened.height).toBeCloseTo(844 * 0.92, 0);
      await expect(drawer.getByRole("button", { name: language.close, exact: true })).toBeFocused();
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
    });
  });
}
