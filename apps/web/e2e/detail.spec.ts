import { expect, test, type Locator, type Page } from "@playwright/test";
import type { components } from "../src/api/schema";
import { mockApi, networkSettled, openAllJobs } from "./fixtures";

type Schemas = components["schemas"];

const DETECTOR = "bbox/a-rather-long-user-detector-file-name-v2.pt";
const PRESET: Schemas["PresetResponse"] = {
  name: "anime",
  workflow: "anime",
  model: "anime-model.safetensors",
  license: "Example licence",
  source_url: "https://example.test/anime",
  style_tags: ["masterpiece"],
  negative_tags: ["low quality"],
  rating: {},
  params: { steps: 28, cfg: 5, width: 832, height: 1216 },
  size: { width: { default: 832, min: 64, max: 2048 }, height: { default: 1216, min: 64, max: 2048 } },
  inpaint: null,
  default: true,
  detail: {
    workflow: "detail-anime",
    denoise: { default: 0.4, min: 0.05, max: 1 },
    threshold: { default: 0.5, min: 0.05, max: 1 },
    detector: null,
    detectors: [DETECTOR, "segm/masks.pt"],
    params: { steps: 28, cfg: 5 },
  },
};
// The job each post answers with; it has settled, so the queue does not poll for it.
const CREATED: Schemas["Job"] = {
  id: "detail-1", workflow: "detail-anime", preset: "anime", contract_version: 2, inputs: {}, settings: null,
  state: "succeeded", images: [], error: null, created_at: "2026-10-02T00:00:00Z", updated_at: "2026-10-02T00:00:00Z",
  trashed_at: null, purge_at: null,
};
const TILE = "job-3 succeeded, anime · 1girl, smile, view details";

const setups = [
  { name: "1440x900 with a mouse", use: { viewport: { width: 1440, height: 900 } }, touch: false },
  { name: "390x844 by touch", use: { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true }, touch: true },
];

let unmocked: string[] = [];
let posted: unknown[] = [];

async function press(locator: Locator, touch: boolean): Promise<void> {
  if (touch) await locator.tap();
  else await locator.click();
}

/** Parts of a region that reach past its own box or the viewport, and whether it scrolls sideways. */
async function overflow(region: Locator): Promise<string[]> {
  return region.evaluate((element) => {
    const bounds = element.getBoundingClientRect();
    const problems: string[] = [];
    if (element.scrollWidth > element.clientWidth + 0.5) problems.push(`scrolls sideways: ${element.scrollWidth} > ${element.clientWidth}`);
    if (bounds.left < -0.5 || bounds.right > window.innerWidth + 0.5) problems.push(`leaves the viewport: ${bounds.left}–${bounds.right}`);
    for (const part of Array.from(element.querySelectorAll<HTMLElement>("button, input, label, p, .mantine-Slider-root"))) {
      const box = part.getBoundingClientRect();
      if (box.width === 0 && box.height === 0) continue;
      if (box.left < bounds.left - 0.5 || box.right > bounds.right + 0.5) {
        problems.push(`${part.tagName.toLowerCase()} "${(part.textContent ?? part.getAttribute("aria-label") ?? "").slice(0, 30)}" spans ${box.left}–${box.right}`);
      }
    }
    return problems;
  });
}

async function openPanel(page: Page, touch: boolean): Promise<Locator> {
  if (!touch) return page.locator("form").filter({ has: page.getByTestId("detail-block") });
  await press(page.getByTestId("open-create-drawer"), touch);
  const drawer = page.getByRole("dialog", { name: "Create image" });
  await expect(drawer).toBeVisible();
  return drawer;
}

for (const setup of setups) {
  test.describe(`detail at ${setup.name}`, () => {
    test.use(setup.use);

    test.beforeEach(async ({ page, baseURL }) => {
      if (baseURL === undefined) throw new Error("The Playwright config must set baseURL");
      posted = [];
      unmocked = await mockApi(page, new URL(baseURL).origin);
      // Registered after the fixtures' route, so they answer first.
      await page.route("**/presets", (route) => route.fulfill({ status: 200, json: [PRESET] }));
      await page.route("**/jobs", async (route) => {
        if (route.request().method() !== "POST") return route.fallback();
        posted.push(route.request().postDataJSON());
        await route.fulfill({ status: 201, json: CREATED });
      });
      await page.goto("/");
      await openAllJobs(page);
      await expect(page.getByRole("heading", { name: "Waifu Studio" })).toBeVisible();
      await networkSettled(page);
    });

    test.afterEach(() => {
      expect(unmocked, "every request is a dev server asset or has a fixture").toEqual([]);
    });

    test("the Detail switch and its settings fit the panel and generate with detail", async ({ page }, testInfo) => {
      const panel = await openPanel(page, setup.touch);
      const block = panel.getByTestId("detail-block");
      await block.scrollIntoViewIfNeeded();
      const toggle = block.getByRole("switch", { name: "Detail" });
      await expect(toggle).not.toBeChecked();
      await press(block.locator(".mantine-Switch-track"), setup.touch);
      await expect(toggle).toBeChecked();
      await block.getByRole("combobox", { name: "Detector" }).selectOption(DETECTOR);
      await expect(block.getByRole("combobox", { name: "Detector" })).toHaveValue(DETECTOR);

      expect(await overflow(block)).toEqual([]);
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(setup.use.viewport.width);
      for (const control of [block.locator(".mantine-Switch-track"), block.getByRole("combobox", { name: "Detector" })]) {
        const box = await control.boundingBox();
        expect(box).not.toBeNull();
        expect(box!.height).toBeGreaterThanOrEqual(setup.touch ? 20 : 16);
      }
      await block.screenshot({ path: testInfo.outputPath(`detail-switch-${setup.name.split(" ")[0]}.png`) });

      await press(panel.getByRole("button", { name: "Generate", exact: true }), setup.touch);
      await expect.poll(() => posted.length).toBe(1);
      expect(posted[0]).toMatchObject({ workflow: "anime", preset: "anime", detail: [{ detector: DETECTOR, denoise: 0.4, threshold: 0.5 }] });
    });

    test("the detail steps lay out in the panel and can be added, reordered and removed", async ({ page }, testInfo) => {
      const panel = await openPanel(page, setup.touch);
      const block = panel.getByTestId("detail-block");
      await block.scrollIntoViewIfNeeded();
      await press(block.locator(".mantine-Switch-track"), setup.touch);
      const step = (number: number) => block.getByRole("group", { name: `Detail ${number}`, exact: true });
      await step(1).getByRole("combobox", { name: "Detector" }).selectOption(DETECTOR);
      const add = block.getByRole("button", { name: "Add detail" });
      await press(add, setup.touch);
      await press(add, setup.touch);
      await expect(block.getByTestId("detail-step")).toHaveCount(3);
      await step(2).getByRole("combobox", { name: "Detector" }).selectOption("segm/masks.pt");
      await step(3).getByRole("combobox", { name: "Detector" }).selectOption(DETECTOR);

      await press(block.getByRole("button", { name: "Move detail 2 up" }), setup.touch);
      await expect(step(1).getByRole("combobox", { name: "Detector" })).toHaveValue("segm/masks.pt");
      await expect(step(2).getByRole("combobox", { name: "Detector" })).toHaveValue(DETECTOR);
      await press(block.getByRole("button", { name: "Remove detail 3" }), setup.touch);
      await expect(block.getByTestId("detail-step")).toHaveCount(2);

      expect(await overflow(block)).toEqual([]);
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(setup.use.viewport.width);
      // Each step's buttons sit in its own box, one row, large enough to tap.
      for (const number of [1, 2]) {
        const box = await step(number).boundingBox();
        expect(box).not.toBeNull();
        for (const name of [`Move detail ${number} up`, `Move detail ${number} down`, `Remove detail ${number}`]) {
          const control = await block.getByRole("button", { name }).boundingBox();
          expect(control).not.toBeNull();
          expect(control!.height).toBeGreaterThanOrEqual(setup.touch ? 32 : 24);
          expect(control!.x + control!.width).toBeLessThanOrEqual(box!.x + box!.width + 0.5);
        }
      }
      await block.screenshot({ path: testInfo.outputPath(`detail-steps-${setup.name.split(" ")[0]}.png`) });

      await press(panel.getByRole("button", { name: "Generate", exact: true }), setup.touch);
      await expect.poll(() => posted.length).toBe(1);
      expect(posted[0]).toMatchObject({
        detail: [
          { detector: "segm/masks.pt", denoise: 0.4, threshold: 0.5 },
          { detector: DETECTOR, denoise: 0.4, threshold: 0.5 },
        ],
      });
    });

    test("the viewer's Detail action and its form fit the screen and submit a detail job", async ({ page }, testInfo) => {
      await press(page.getByRole("button", { name: TILE, exact: true }), setup.touch);
      const viewer = page.getByRole("dialog", { name: "Image viewer" });
      await expect(viewer).toBeVisible();
      if (setup.touch) await press(viewer.getByRole("button", { name: "Details" }), setup.touch);
      const action = viewer.getByRole("button", { name: "Detail image 1" });
      await action.scrollIntoViewIfNeeded();
      await expect(action).toBeEnabled();
      const actionBox = await action.boundingBox();
      expect(actionBox).not.toBeNull();
      expect(actionBox!.x + actionBox!.width).toBeLessThanOrEqual(setup.use.viewport.width + 0.5);
      expect(actionBox!.height).toBeGreaterThanOrEqual(30);

      await press(action, setup.touch);
      const form = page.getByRole("dialog", { name: "Detail image 1" });
      await expect(form).toBeVisible();
      const content = form.getByTestId("detail-dialog");
      expect(await overflow(content)).toEqual([]);
      const formBox = await form.boundingBox();
      expect(formBox).not.toBeNull();
      expect(formBox!.x).toBeGreaterThanOrEqual(-0.5);
      expect(formBox!.x + formBox!.width).toBeLessThanOrEqual(setup.use.viewport.width + 0.5);
      await form.getByRole("combobox", { name: "Detector" }).selectOption("segm/masks.pt");
      // A second step fits the form as the first does.
      await press(form.getByRole("button", { name: "Add detail" }), setup.touch);
      await form.getByRole("group", { name: "Detail 2", exact: true }).getByRole("combobox", { name: "Detector" }).selectOption(DETECTOR);
      expect(await overflow(content)).toEqual([]);
      await form.screenshot({ path: testInfo.outputPath(`detail-form-${setup.name.split(" ")[0]}.png`) });

      await press(form.getByRole("button", { name: "Detail", exact: true }), setup.touch);
      await expect.poll(() => posted.length).toBe(1);
      expect(posted[0]).toMatchObject({
        workflow: "detail-anime",
        preset: "anime",
        source: { kind: "image", job_id: "job-3", index: 0 },
        inputs: { prompt: "1girl, smile" },
        detail: [{ detector: "segm/masks.pt", denoise: 0.4, threshold: 0.5 }, { detector: DETECTOR, denoise: 0.4, threshold: 0.5 }],
        settings: { mode: "detail" },
      });
      await expect(form).toBeHidden();
      await expect(viewer).toBeHidden();
    });

    test("the viewer's Detail form takes the focus, keeps it while open, and Escape closes only it and gives the focus back to Detail", async ({ page }) => {
      await press(page.getByRole("button", { name: TILE, exact: true }), setup.touch);
      const viewer = page.getByRole("dialog", { name: "Image viewer" });
      await expect(viewer).toBeVisible();
      if (setup.touch) await press(viewer.getByRole("button", { name: "Details" }), setup.touch);
      const action = viewer.getByRole("button", { name: "Detail image 1" });
      await action.scrollIntoViewIfNeeded();
      await expect(action).toBeEnabled();

      for (let round = 0; round < 2; round += 1) {
        await press(action, setup.touch);
        const form = page.getByRole("dialog", { name: "Detail image 1" });
        await expect(form).toBeVisible();
        // The focus moves into the form when it opens.
        await expect.poll(() => form.evaluate((element) => element.contains(document.activeElement))).toBe(true);
        // Tab and Shift+Tab keep it there, past both ends of the form.
        const stops = await form.evaluate((element) => element.querySelectorAll("button, input, select, textarea, [tabindex]:not([tabindex='-1'])").length);
        for (let step = 0; step < stops + 2; step += 1) {
          await page.keyboard.press("Tab");
          expect(await form.evaluate((element) => element.contains(document.activeElement)), `Tab ${step + 1}`).toBe(true);
        }
        for (let step = 0; step < stops + 2; step += 1) {
          await page.keyboard.press("Shift+Tab");
          expect(await form.evaluate((element) => element.contains(document.activeElement)), `Shift+Tab ${step + 1}`).toBe(true);
        }
        // One Escape closes the form alone; the viewer stays, with the focus back on the Detail action.
        await page.keyboard.press("Escape");
        await expect(form).toBeHidden();
        await expect(viewer).toBeVisible();
        await expect(action).toBeFocused();
      }
      // The next Escape is the viewer's.
      await page.keyboard.press("Escape");
      await expect(viewer).toBeHidden();
      expect(posted).toEqual([]);
    });
  });
}
