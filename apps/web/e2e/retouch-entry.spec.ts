import { expect, test, type Locator, type Page } from "@playwright/test";
import type { components } from "../src/api/schema";
import { finishedJobs, mockApi, networkSettled, openAllJobs } from "./fixtures";

type Schemas = components["schemas"];

// The viewer's Retouch asks whether to paint a mask or extend before it opens either (owner D8).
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
};

const SETUPS = [
  {
    name: "1440x900 with a mouse, in English",
    locale: "en-US",
    viewport: { width: 1440, height: 900 },
    touch: false,
    open: "done-3 succeeded, anime · 1girl, smile, view details",
    retouch: "Retouch image 1",
    title: "Retouch this image",
    cancel: "Cancel",
    extend: "Extend…",
    paint: "Paint mask",
    extendDialog: "Extend image",
    editor: "Paint mask",
    selected: "Selected image",
  },
  {
    name: "390x844 by touch, in Traditional Chinese",
    locale: "zh-TW",
    viewport: { width: 390, height: 844 },
    touch: true,
    open: "done-3 已完成，anime · 1girl, smile，檢視詳細資料",
    retouch: "修圖（第 1 張）",
    title: "修圖這張圖片",
    cancel: "取消",
    extend: "擴圖…",
    paint: "繪製遮罩",
    extendDialog: "擴圖",
    editor: "繪製遮罩",
    selected: "已選擇圖片",
  },
] as const;

let unmocked: string[] = [];

test.afterEach(() => {
  expect(unmocked, "every request is a dev server asset or has a fixture").toEqual([]);
});

async function inViewport(locator: Locator, viewport: { width: number; height: number }): Promise<void> {
  const box = await locator.boundingBox();
  if (box === null) throw new Error("not rendered");
  expect(box.x).toBeGreaterThanOrEqual(-0.5);
  expect(box.y).toBeGreaterThanOrEqual(-0.5);
  expect(box.x + box.width).toBeLessThanOrEqual(viewport.width + 0.5);
  expect(box.y + box.height).toBeLessThanOrEqual(viewport.height + 0.5);
}

for (const setup of SETUPS) {
  test.describe(setup.name, () => {
    test.use({ viewport: setup.viewport, locale: setup.locale, hasTouch: setup.touch, isMobile: setup.touch });

    async function press(locator: Locator): Promise<void> {
      if (setup.touch) await locator.tap();
      else await locator.click();
    }

    async function askFromViewer(page: Page, baseURL: string | undefined): Promise<Locator> {
      if (baseURL === undefined) throw new Error("The Playwright config must set baseURL");
      unmocked = await mockApi(page, new URL(baseURL).origin, { finished: finishedJobs(3) });
      await page.route(/\/presets(\?.*)?$/, (route) => route.fulfill({ json: [PRESET] }));
      await page.goto("/");
      await openAllJobs(page);
      await networkSettled(page);
      await press(page.getByRole("button", { name: setup.open, exact: true }));
      const viewer = page.getByRole("dialog", { name: /Image viewer|圖片檢視器/ });
      await press(viewer.getByRole("button", { name: setup.retouch }));
      const question = page.getByRole("dialog", { name: setup.title });
      await expect(question).toBeVisible();
      return question;
    }

    test("asks above the form and inside the viewport, with nothing else open, and the three buttons by their order", async ({ page, baseURL }) => {
      const question = await askFromViewer(page, baseURL);
      await inViewport(question, setup.viewport);
      await expect(page.getByRole("dialog", { name: setup.editor, exact: true })).toHaveCount(0);
      await expect(page.getByRole("dialog", { name: setup.extendDialog, exact: true })).toHaveCount(0);
      const buttons = question.locator("button:not(.mantine-Modal-close)");
      await expect(buttons).toHaveText([setup.cancel, setup.extend, setup.paint]);
      for (const button of await buttons.all()) {
        const box = (await button.boundingBox())!;
        if (setup.touch) expect(Math.round(box.height)).toBeGreaterThanOrEqual(36);
      }
      await expect(question.getByRole("button", { name: setup.paint, exact: true })).toBeFocused();
      // The form is already in Retouch mode with the image as its source, under the question.
      await expect(page.getByTestId("retouch-source-name")).toHaveText(setup.selected);
    });

    test("Extend… opens the Extend dialog, and the mask editor does not open", async ({ page, baseURL }) => {
      const question = await askFromViewer(page, baseURL);
      await press(question.getByRole("button", { name: setup.extend, exact: true }));
      const extend = page.getByRole("dialog", { name: setup.extendDialog, exact: true });
      await expect(extend).toBeVisible();
      await expect(question).toBeHidden();
      await expect(page.getByRole("dialog", { name: setup.editor, exact: true })).toHaveCount(0);
      await page.keyboard.press("Escape");
      await expect(extend).toBeHidden();
      await expect(page.getByTestId("extend-image")).toBeFocused();
    });

    test("Paint mask opens the mask editor, and closing it leaves focus on the form's Paint mask", async ({ page, baseURL }) => {
      const question = await askFromViewer(page, baseURL);
      await press(question.getByRole("button", { name: setup.paint, exact: true }));
      const editor = page.getByRole("dialog", { name: setup.editor, exact: true });
      await expect(editor).toBeVisible();
      await expect(question).toBeHidden();
      await page.keyboard.press("Escape");
      await expect(editor).toBeHidden();
      await expect(page.getByTestId("paint-mask")).toBeFocused();
    });

    test("Cancel returns to the form with the source kept and focus on Paint mask, and opens nothing", async ({ page, baseURL }) => {
      const question = await askFromViewer(page, baseURL);
      await press(question.getByRole("button", { name: setup.cancel, exact: true }));
      await expect(question).toBeHidden();
      await expect(page.getByTestId("retouch-source-name")).toHaveText(setup.selected);
      await expect(page.getByTestId("paint-mask")).toBeFocused();
      await expect(page.getByRole("dialog", { name: setup.editor, exact: true })).toHaveCount(0);
      await expect(page.getByRole("dialog", { name: setup.extendDialog, exact: true })).toHaveCount(0);
    });

    test("Escape is Cancel", async ({ page, baseURL }) => {
      const question = await askFromViewer(page, baseURL);
      await page.keyboard.press("Escape");
      await expect(question).toBeHidden();
      await expect(page.getByTestId("retouch-source-name")).toHaveText(setup.selected);
      await expect(page.getByTestId("paint-mask")).toBeFocused();
      await expect(page.getByRole("dialog", { name: setup.editor, exact: true })).toHaveCount(0);
    });
  });
}
