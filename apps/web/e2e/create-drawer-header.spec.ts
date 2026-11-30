import { expect, test, type Locator, type Page } from "@playwright/test";
import type { components } from "../src/api/schema";
import { mockApi, openAllJobs } from "./fixtures";

type Schemas = components["schemas"];

function preset(name: string): Schemas["PresetResponse"] {
  return {
    name,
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
    default: true,
  };
}

type Box = { left: number; right: number; top: number; bottom: number; height: number };

async function box(locator: Locator): Promise<Box> {
  return locator.evaluate((element) => {
    const { left, right, top, bottom, height } = element.getBoundingClientRect();
    return { left, right, top, bottom, height };
  });
}

function inside(inner: Box, outer: Box): boolean {
  return inner.left >= outer.left - 0.5 && inner.right <= outer.right + 0.5 && inner.top >= outer.top - 0.5 && inner.bottom <= outer.bottom + 0.5;
}

async function sidewaysScroll(page: Page): Promise<number> {
  return page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
}

let unmocked: string[] = [];

async function load(page: Page, baseURL: string | undefined, presets?: Schemas["PresetResponse"][]): Promise<void> {
  if (baseURL === undefined) throw new Error("The Playwright config must set baseURL");
  unmocked = await mockApi(page, new URL(baseURL).origin);
  if (presets !== undefined) await page.route("**/presets", (route) => route.fulfill({ status: 200, json: presets }));
  await page.goto("/");
  await openAllJobs(page);
  await expect(page.getByRole("heading", { name: "Waifu Studio" })).toBeVisible();
  await page.waitForLoadState("networkidle");
}

test.afterEach(() => {
  expect(unmocked, "every request is a dev server asset or has a fixture").toEqual([]);
});

test.describe("the Create panel's header at 1440x900 with a mouse", () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  test("has no preset button, the panel's preset field holding the preset", async ({ page, baseURL }) => {
    await load(page, baseURL);
    await expect(page.locator("[data-layout-column=form] #preset")).toHaveValue("anime");
    await expect(page.getByTestId("drawer-preset")).toHaveCount(0);
    expect(await sidewaysScroll(page)).toBeLessThanOrEqual(0);
  });
});

const drawers = [
  { name: "900x700 with a mouse", viewport: { width: 900, height: 700 }, touch: false },
  { name: "390x844 by touch", viewport: { width: 390, height: 844 }, touch: true },
];

for (const setup of drawers) {
  for (const language of [
    { locale: "en-US", title: "Create image", close: "Close" },
    { locale: "zh-TW", title: "建立圖片", close: "關閉" },
  ]) {
    test.describe(`the Create drawer's header at ${setup.name} in ${language.locale}`, () => {
      test.use({ viewport: setup.viewport, locale: language.locale, ...(setup.touch ? { hasTouch: true, isMobile: true } : {}) });

      test("holds only the title, on one line, and Close, with the preset field on the form's first screen", async ({ page, baseURL }) => {
        await load(page, baseURL, [preset("anime"), { ...preset("real"), default: false }]);
        const opener = page.getByTestId("open-create-drawer");
        if (setup.touch) await opener.tap(); else await opener.click();
        const drawer = page.getByRole("dialog", { name: language.title, exact: true });
        await expect(drawer).toBeVisible();
        // Slid all the way in: its bottom on the window's bottom edge and its right on the right edge.
        await expect.poll(async () => {
          const found = await box(drawer);
          return [Math.round(found.bottom), Math.round(found.right)];
        }).toEqual([setup.viewport.height, setup.viewport.width]);

        const close = drawer.getByRole("button", { name: language.close, exact: true });
        // Opening focuses Close.
        await expect(close).toBeFocused();
        const header = drawer.locator(".mantine-Drawer-header");
        const parts = await header.evaluate((element) => Array.from(element.children, (child) =>
          child.matches(".mantine-Drawer-title") ? "title" : child.matches(".mantine-Drawer-close") ? "close" : child.outerHTML.slice(0, 60)));
        expect(parts).toEqual(["title", "close"]);
        await expect(header.getByRole("button")).toHaveCount(1);
        await expect(page.getByTestId("drawer-preset")).toHaveCount(0);
        const headerBox = await box(header);
        expect(headerBox.height).toBeLessThanOrEqual(60.5);
        const title = drawer.locator(".mantine-Drawer-title");
        await expect(title).toHaveText(language.title);
        const lines = await title.evaluate((element) => {
          const range = document.createRange();
          range.selectNodeContents(element);
          return new Set(Array.from(range.getClientRects(), (rect) => Math.round(rect.top))).size;
        });
        expect(lines).toBe(1);

        // The preset is changed in the field under Mode, on the first screen of the drawer's fields.
        const fields = await box(drawer.locator(".generate-panel__fields"));
        const field = drawer.locator("#preset");
        await expect(field).toHaveValue("anime");
        const viewport = { left: 0, top: 0, right: setup.viewport.width, bottom: setup.viewport.height, height: setup.viewport.height };
        expect(inside(await box(field), fields) && inside(await box(field), viewport), "the preset field is on the first screen").toBe(true);
        expect(await sidewaysScroll(page)).toBeLessThanOrEqual(0);

        if (setup.touch) await close.tap(); else await close.click();
        await expect(drawer).toBeHidden();
      });
    });
  }
}

/** One sample of what a tap on the Preset field could move, taken on every animation frame. */
type Frame = { pageWidth: number; drawerTop: number; close: Box; list: Box | null };

/** Samples a fixed number of animation frames, starting now, so the result does not depend on how fast frames come. */
async function sampleFrames(page: Page, count: number): Promise<Frame[]> {
  return page.evaluate((frames) => new Promise<Frame[]>((resolve) => {
    const rect = (element: Element) => {
      const { left, right, top, bottom, height } = element.getBoundingClientRect();
      return { left, right, top, bottom, height };
    };
    const samples: Frame[] = [];
    const step = () => {
      const dialog = document.querySelector("[data-testid=create-drawer] [role=dialog]")!;
      const field = document.querySelector("#preset")!;
      const list = document.getElementById(field.getAttribute("aria-controls") ?? "")?.closest(".mantine-Popover-dropdown");
      samples.push({
        pageWidth: document.documentElement.scrollWidth,
        drawerTop: dialog.getBoundingClientRect().top,
        close: rect(dialog.querySelector(".mantine-Drawer-close")!),
        list: list && getComputedStyle(list).display !== "none" ? rect(list) : null,
      });
      if (samples.length < frames) requestAnimationFrame(step);
      else resolve(samples);
    };
    requestAnimationFrame(step);
  }), count);
}

test.describe("the Create drawer's Preset list at 390x844 by touch", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

  test("opens against the viewport: in every frame after a tap the page stays 390 px wide, the drawer still and Close on screen", async ({ page, baseURL }) => {
    await load(page, baseURL, [preset("anime"), { ...preset("real"), default: false }]);
    await page.getByTestId("open-create-drawer").tap();
    const drawer = page.getByRole("dialog", { name: "Create image", exact: true });
    await expect.poll(async () => Math.round((await box(drawer)).bottom)).toBe(844);
    const drawerTop = (await box(drawer)).top;
    const viewport = { left: 0, top: 0, right: 390, bottom: 844, height: 844 };
    // 120 frames, two seconds at 60 Hz, from just before the tap.
    const sampling = sampleFrames(page, 120);
    await drawer.locator("#preset").tap();
    const frames = await sampling;
    const moved = frames.flatMap((frame, index) => [
      ...(frame.pageWidth > 390 ? [`frame ${index}: page ${frame.pageWidth} px wide`] : []),
      ...(Math.abs(frame.drawerTop - drawerTop) > 0.5 ? [`frame ${index}: drawer top at ${frame.drawerTop}`] : []),
      ...(inside(frame.close, viewport) ? [] : [`frame ${index}: Close at x ${frame.close.left}–${frame.close.right}`]),
      ...(frame.list !== null && !inside(frame.list, viewport) ? [`frame ${index}: list at x ${frame.list.left}–${frame.list.right}`] : []),
    ]);
    expect(moved.slice(0, 6)).toEqual([]);
    // Once drawn the list stays drawn: placed in the page it was shown and hidden in turn.
    const first = frames.findIndex((frame) => frame.list !== null);
    const hidden = frames.slice(Math.max(first, 0)).flatMap((frame, index) => frame.list === null ? [first + index] : []);
    expect(first, "the list is drawn").toBeGreaterThanOrEqual(0);
    expect(hidden.slice(0, 6), "frames where the drawn list was hidden again").toEqual([]);
    const listbox = page.locator(`[id="${await drawer.locator("#preset").getAttribute("aria-controls")}"]`);
    await expect(listbox.locator('[role="option"][value="real"]')).toBeVisible();
    expect(await sidewaysScroll(page)).toBeLessThanOrEqual(0);
  });
});
