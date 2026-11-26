import { expect, test, type Locator, type Page } from "@playwright/test";
import { mockApi, networkSettled } from "./fixtures";

// A fresh install: no model is deployed and the gallery holds nothing.
interface Setup {
  name: string;
  viewport: { width: number; height: number };
  panel: boolean;
  touch: boolean;
}

const setups: Setup[] = [
  { name: "1440x900", viewport: { width: 1440, height: 900 }, panel: true, touch: false },
  { name: "390x844", viewport: { width: 390, height: 844 }, panel: false, touch: true },
];
const GUIDE = "https://github.com/116lab/waifu-studio/blob/main/docs/adding-models.md";
const words = {
  en: {
    title: "No model is set up yet",
    body: `To make images, add a model by following ${GUIDE}, then restart the api.`,
    reason: "Generate is off until a model is set up.",
    allJobs: "All jobs",
    empty: "No jobs yet",
    favoritesGuidance: "No favorites yet.",
  },
  "zh-Hant": {
    title: "還沒有設定任何模型",
    body: `要開始生成圖片，請先依照 ${GUIDE} 加入模型，然後重新啟動 api 服務。`,
    reason: "設定好模型後才能生成。",
    allJobs: "全部工作",
    empty: "還沒有任何工作",
    favoritesGuidance: "還沒有收藏的圖片。",
  },
} as const;

let unmocked: string[] = [];

test.afterEach(() => {
  expect(unmocked, "every request is a dev server asset or has a fixture").toEqual([]);
});

interface Box { x: number; y: number; width: number; height: number }

async function box(locator: Locator): Promise<Box> {
  await expect(locator).toBeVisible();
  const found = await locator.boundingBox();
  if (found === null) throw new Error("not rendered");
  return found;
}

async function openFirstRun(page: Page, baseURL: string | undefined, setup: Setup, locale: keyof typeof words): Promise<Locator> {
  if (baseURL === undefined) throw new Error("The Playwright config must set baseURL");
  unmocked = await mockApi(page, new URL(baseURL).origin, { presets: [], finished: [], albums: [], createOpen: setup.panel });
  await page.addInitScript((value) => window.localStorage.setItem("waifu.locale", value), locale);
  await page.goto("/");
  if (!setup.panel) {
    const opener = page.getByTestId("open-create-drawer");
    if (setup.touch) await opener.tap();
    else await opener.click();
    await expect(page.getByTestId("create-drawer").getByRole("dialog")).toBeVisible();
  }
  await networkSettled(page);
  return page.locator(".generate-panel__form");
}

for (const setup of setups) {
  for (const locale of ["en", "zh-Hant"] as const) {
    test.describe(`first run, ${setup.name}, ${locale}`, () => {
      test.use({ viewport: setup.viewport, hasTouch: setup.touch, isMobile: setup.touch });

      test("the form shows one empty state that names the guide once, and the gallery opens on All jobs", async ({ page, baseURL }) => {
        const said = words[locale];
        const form = await openFirstRun(page, baseURL, setup, locale);
        const notice = form.getByTestId("no-model-notice");
        await expect(notice).toBeVisible();
        await expect(notice.locator(":scope > *")).toHaveText([said.title, said.body]);
        await expect(form.getByTestId("generate-disabled-reason")).toHaveText(said.reason);
        await expect(form.locator('button[type="submit"]')).toBeDisabled();
        // No retouch reason without a model, and the guide's file is named once in the whole page.
        await expect(form.getByTestId("mode-switch-reason")).toHaveCount(0);
        expect((await page.locator("body").innerText()).split("adding-models.md")).toHaveLength(2);

        // The long address wraps inside the form, and the page never scrolls sideways.
        const formBox = await box(form);
        const noticeBox = await box(notice);
        expect(noticeBox.x).toBeGreaterThanOrEqual(formBox.x - 1);
        expect(noticeBox.x + noticeBox.width).toBeLessThanOrEqual(formBox.x + formBox.width + 1);
        for (const line of await notice.locator(":scope > *").all()) {
          const fits = await line.evaluate((element) => element.scrollWidth <= element.clientWidth + 1);
          expect(fits).toBe(true);
        }
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);

        if (!setup.panel) {
          await page.keyboard.press("Escape");
          await expect(page.getByTestId("create-drawer").getByRole("dialog")).toBeHidden();
        }
        await expect(page.locator(".gallery-view-tab--all")).toHaveAttribute("aria-current", "true");
        await expect(page.locator(".gallery-view-tab--all")).toHaveText(said.allJobs);
        await expect(page.getByText(said.empty, { exact: true })).toBeVisible();
        await expect(page.getByText(said.favoritesGuidance)).toHaveCount(0);
      });
    });
  }
}
