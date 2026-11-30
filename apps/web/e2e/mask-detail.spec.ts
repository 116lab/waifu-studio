import { expect, test, type Locator, type Page } from "@playwright/test";
import type { components } from "../src/api/schema";
import { mockApi, networkSettled, openAllJobs } from "./fixtures";

type Schemas = components["schemas"];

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
  inpaint: { workflow: "inpaint-anime", denoise: { default: 0.7, min: 0.05, max: 1 }, params: { steps: 28, cfg: 5 } },
  default: true,
  mask_detail: {
    workflow: "mask-detail-anime",
    denoise: { default: 0.5, min: 0.05, max: 1 },
    crop_factor: { default: 3, min: 1, max: 10 },
    guide_size: { default: 512, min: 64, max: 2048 },
    feather: { default: 5, min: 0, max: 100 },
    params: { steps: 28, cfg: 5 },
  },
};
// The job each post answers with; it has settled, so the queue does not poll for it.
const CREATED: Schemas["Job"] = {
  id: "mask-detail-1", workflow: "mask-detail-anime", preset: "anime", contract_version: 2, inputs: {}, settings: null,
  state: "succeeded", images: [], error: null, created_at: "2026-10-02T00:00:00Z", updated_at: "2026-10-02T00:00:00Z",
  trashed_at: null, purge_at: null,
};
// A 64×48 PNG to retouch, as base64.
const SOURCE = "iVBORw0KGgoAAAANSUhEUgAAAEAAAAAwCAIAAAAuKetIAAAAU0lEQVR4nO3PQQ3AIADAQEAhcpCIrIngcVnSU9DOe/b4s6UDXjWgNaA1oDWgNaA1oDWgNaA1oDWgNaA1oDWgNaA1oDWgNaA1oDWgNaA1oDWgNaB9eTkB8DLO5DMAAAAASUVORK5CYII=";

/** Chooses the PNG in a file input, as a person picking it would. */
async function chooseSource(input: Locator): Promise<void> {
  await input.evaluate((element, data) => {
    const bytes = Uint8Array.from(atob(data), (character) => character.charCodeAt(0));
    const transfer = new DataTransfer();
    transfer.items.add(new File([bytes], "source.png", { type: "image/png" }));
    (element as HTMLInputElement).files = transfer.files;
    element.dispatchEvent(new Event("change", { bubbles: true }));
  }, SOURCE);
}

const setups = [
  { name: "1440x900 with a mouse", use: { viewport: { width: 1440, height: 900 } }, touch: false },
  { name: "390x844 by touch", use: { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true }, touch: true },
];
const languages = [
  {
    locale: "en-US", createTitle: "Create image", retouch: "Retouch", paintMask: "Paint mask", invert: "Invert", done: "Done",
    generate: "Generate", option: "Enlarge and redraw the masked area", context: "Context", contextShown: "Context 3.1×",
    shown: ["Denoise 0.50", "Edge blend 5 px"], strength: "Strength value",
  },
  {
    locale: "zh-TW", createTitle: "建立圖片", retouch: "修圖", paintMask: "繪製遮罩", invert: "反轉", done: "完成",
    generate: "生成", option: "放大重畫遮罩區", context: "周邊範圍", contextShown: "周邊範圍 3.1×",
    shown: ["重繪幅度 0.50", "邊緣融合 5 px"], strength: "重繪幅度數值",
  },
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

async function openPanel(page: Page, touch: boolean, createTitle: string): Promise<Locator> {
  if (!touch) return page.locator("form").filter({ has: page.getByTestId("mode-switch") });
  await press(page.getByTestId("open-create-drawer"), touch);
  const drawer = page.getByRole("dialog", { name: createTitle });
  await expect(drawer).toBeVisible();
  return drawer;
}

for (const setup of setups) {
  for (const language of languages) {
    test.describe(`mask detail at ${setup.name} in ${language.locale}`, () => {
      test.use({ ...setup.use, locale: language.locale });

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
        await networkSettled(page);
      });

      test.afterEach(() => {
        expect(unmocked, "every request is a dev server asset or has a fixture").toEqual([]);
      });

      test("the option and its settings fit the Retouch block, work by keyboard and send a mask detail job", async ({ page }, testInfo) => {
        const panel = await openPanel(page, setup.touch, language.createTitle);
        await press(panel.getByTestId("mode-switch").getByText(language.retouch, { exact: true }), setup.touch);
        const block = panel.getByTestId("retouch-block");
        await expect(block).toBeVisible();
        await chooseSource(block.getByTestId("retouch-source-file"));
        await press(block.getByRole("button", { name: language.paintMask }), setup.touch);
        const editor = page.getByRole("dialog", { name: language.paintMask });
        await expect(editor).toBeVisible();
        await press(editor.getByRole("button", { name: language.invert, exact: true }), setup.touch);
        // Done exports the mask once the editor has counted it, through the browser's asynchronous toBlob.
        await expect(editor.getByText("100.0", { exact: false }).first()).toBeVisible();
        const done = editor.getByRole("button", { name: language.done, exact: true });
        await expect(done).toBeEnabled();
        await press(done, setup.touch);
        await expect(editor).toBeHidden({ timeout: 15_000 });
        await expect(block.getByTestId("mask-status")).toContainText("100.0");

        const option = block.getByTestId("mask-detail-block");
        await option.scrollIntoViewIfNeeded();
        const toggle = option.getByRole("switch", { name: language.option });
        await expect(toggle).not.toBeChecked();
        await expect(block.getByRole("textbox", { name: language.strength })).toBeVisible();
        await press(option.locator(".mantine-Switch-track"), setup.touch);
        await expect(toggle).toBeChecked();
        await expect(block.getByRole("textbox", { name: language.strength })).toHaveCount(0);
        const fields = option.getByTestId("mask-detail-fields");
        for (const text of language.shown) await expect(fields).toContainText(text);

        // The context setting moves one step by keyboard.
        const context = fields.getByRole("slider", { name: language.context });
        await context.focus();
        await page.keyboard.press("ArrowRight");
        await expect(fields).toContainText(language.contextShown);

        expect(await overflow(block)).toEqual([]);
        expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(setup.use.viewport.width);
        // Denoise, Context and Edge blend; the size the area is enlarged towards is the workflow's own.
        const thumbs = await fields.getByRole("slider").all();
        expect(thumbs).toHaveLength(3);
        for (const control of [option.locator(".mantine-Switch-track"), ...thumbs]) {
          const box = await control.boundingBox();
          expect(box).not.toBeNull();
          // A thumb is at least 24 px tall, a target a finger can take; the switch's track keeps Mantine's size.
          expect(box!.height).toBeGreaterThanOrEqual(thumbs.includes(control) ? 24 : 16);
          expect(box!.x + box!.width).toBeLessThanOrEqual(setup.use.viewport.width + 0.5);
        }
        await option.screenshot({ path: testInfo.outputPath(`mask-detail-${setup.name.split(" ")[0]}-${language.locale}.png`) });

        await press(panel.getByRole("button", { name: language.generate, exact: true }), setup.touch);
        await expect.poll(() => posted.length).toBe(1);
        expect(posted[0]).toMatchObject({
          workflow: "mask-detail-anime",
          preset: "anime",
          source: { kind: "upload" },
          mask: { kind: "upload" },
          inputs: { denoise: 0.5, crop_factor: 3.1, feather: 5, steps: 28, cfg: 5 },
          settings: { mode: "retouch" },
        });
        expect((posted[0] as { inputs: Record<string, unknown> }).inputs).not.toHaveProperty("guide_size");
      });
    });
  }
}
