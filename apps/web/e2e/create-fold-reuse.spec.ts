import { expect, test } from "@playwright/test";
import type { components } from "../src/api/schema";
import { finishedJobs, jobWithImages, mockApi, openAllJobs } from "./fixtures";

type Schemas = components["schemas"];

// A long name, as a deployment's presets often have, so the Model field is judged on what it shows of it.
const PRESET_NAME = "Anime portrait detailed watercolour v2 long name 1216";

const preset: Schemas["PresetResponse"] = {
  name: PRESET_NAME,
  workflow: "anime",
  model: "anime-model.safetensors",
  license: "Example licence",
  source_url: "https://example.test/anime",
  style_tags: ["masterpiece"],
  negative_tags: ["low quality"],
  rating: { safe: { style: ["safe"], negative: ["nsfw"] }, sensitive: { style: ["sensitive"], negative: ["explicit"] } },
  params: { steps: 28, cfg: 5, width: 832, height: 1216, sampler: "euler" },
  size: { width: { default: 832, min: 64, max: 2048 }, height: { default: 1216, min: 64, max: 2048 } },
  inpaint: null,
  default: true,
};

/** A finished job as the api records what the form sends: the prompt and the preset's cfg, sampler, steps and size. */
const made: Schemas["Job"] = {
  ...jobWithImages("made-1", 1),
  preset: PRESET_NAME,
  workflow: "anime",
  inputs: {
    steps: 28, cfg: 5, width: 832, height: 1216, sampler: "euler",
    prompt: "1girl, smile, masterpiece", negative_prompt: "low quality", seed: 123,
  },
  settings: {
    version: 2, prompt: "1girl, smile", negative_prompt: "", style_tags: ["masterpiece"],
    negative_tags: ["low quality"], tag_groups: [], rating: null, characters: [],
  },
};

let unmocked: string[] = [];

test.afterEach(() => {
  expect(unmocked, "every request is a dev server asset or has a fixture").toEqual([]);
});

const viewports = [{ width: 1184, height: 800 }, { width: 1440, height: 900 }];
const locales = [{ locale: "en", label: "en" }, { locale: "zh-Hant", label: "zh-TW" }] as const;

for (const viewport of viewports) {
  for (const language of locales) {
    test.describe(`Create form fold after Reuse settings at ${viewport.width}x${viewport.height} in ${language.label}`, () => {
      test.use({ viewport });

      test("keeps Mode, Model, Characters with both slots and Prompt on the first screen, with the reuse caption whole in the Output block below", async ({ page, baseURL }) => {
        if (baseURL === undefined) throw new Error("The Playwright config must set baseURL");
        unmocked = await mockApi(page, new URL(baseURL).origin, { presets: [preset], finished: [made, ...finishedJobs(3)] });
        await page.addInitScript((value) => window.localStorage.setItem("waifu.locale", value), language.locale);
        await page.goto("/");
        await openAllJobs(page);
        await expect(page.getByRole("heading", { name: "Waifu Studio" })).toBeVisible();

        await page.locator('[data-tile-key="job:made-1"] .gallery-tile-action').click();
        const viewer = page.getByRole("dialog").filter({ has: page.getByRole("button", { name: /Reuse settings|沿用設定/ }) });
        await viewer.getByRole("button", { name: /Reuse settings|沿用設定/ }).first().click();
        await expect(viewer).toHaveCount(0);

        const fields = page.locator(".generate-panel__fields");
        const caption = page.getByTestId("reused-settings-caption");
        await expect(caption).toBeVisible();
        await expect(page.locator("#prompt")).toHaveValue("1girl, smile");
        const visible = await fields.boundingBox();
        expect(visible).not.toBeNull();
        expect(await fields.evaluate((element) => element.scrollTop)).toBe(0);

        for (const control of [
          page.getByTestId("mode-switch"),
          page.locator("#prompt").locator("xpath=ancestor::div[contains(@class, 'mantine-InputWrapper-root')]").first(),
          page.locator("#preset"),
          // The whole section: its header and both empty slots A and B.
          page.getByTestId("character-selection-row"),
          page.getByTestId("character-slot-B"),
        ]) {
          await expect(control).toBeVisible();
          const box = await control.boundingBox();
          expect(box).not.toBeNull();
          expect(box!.y).toBeGreaterThanOrEqual(visible!.y - 0.5);
          expect(box!.y + box!.height).toBeLessThanOrEqual(visible!.y + visible!.height + 0.5);
        }

        // Size and Content start below the first screen, where the empty slots and Prompt are; the caption follows them in Output.
        await caption.scrollIntoViewIfNeeded();
        // The whole caption shows: nothing of it is cut by a line clamp or its column.
        expect(await caption.evaluate((element) => element.scrollHeight - element.clientHeight), "the caption is cut").toBeLessThanOrEqual(1);
        expect(await caption.evaluate((element) => element.scrollWidth - element.clientWidth), "the caption is cut sideways").toBeLessThanOrEqual(1);
        const content = await page.getByTestId("content-level-control").boundingBox();
        const captionBox = await caption.boundingBox();
        expect(captionBox!.y, "the caption follows Content level in the Output block").toBeGreaterThanOrEqual(content!.y + content!.height - 0.5);
        const output = await page.getByTestId("output-block").boundingBox();
        expect(captionBox!.y + captionBox!.height).toBeLessThanOrEqual(output!.y + output!.height + 0.5);
      });
    });
  }
}

const drawerViewports = [{ width: 390, height: 844 }, { width: 320, height: 640 }];

for (const viewport of drawerViewports) {
  for (const language of locales) {
    test.describe(`Create drawer after Reuse settings at ${viewport.width}x${viewport.height} in ${language.label}`, () => {
      test.use({ viewport, hasTouch: true, isMobile: true });

      test("shows the whole reuse caption without sideways overflow", async ({ page, baseURL }) => {
        if (baseURL === undefined) throw new Error("The Playwright config must set baseURL");
        unmocked = await mockApi(page, new URL(baseURL).origin, { presets: [preset], finished: [made, ...finishedJobs(3)], createOpen: false });
        await page.addInitScript((value) => window.localStorage.setItem("waifu.locale", value), language.locale);
        await page.goto("/");
        await openAllJobs(page);
        await expect(page.getByRole("heading", { name: "Waifu Studio" })).toBeVisible();

        await page.locator('[data-tile-key="job:made-1"] .gallery-tile-action').tap();
        const viewer = page.getByRole("dialog", { name: /Image viewer|圖片檢視器/ });
        await viewer.getByRole("button", { name: /^(Details|詳細資料)$/ }).tap();
        const reuse = viewer.getByRole("button", { name: /Reuse settings|沿用設定/ });
        await reuse.scrollIntoViewIfNeeded();
        await reuse.tap();
        await expect(viewer).toHaveCount(0);

        const caption = page.getByTestId("reused-settings-caption");
        await caption.scrollIntoViewIfNeeded();
        await expect(caption).toBeVisible();
        expect(await caption.evaluate((element) => element.scrollHeight - element.clientHeight), "the caption is cut").toBeLessThanOrEqual(1);
        expect(await caption.evaluate((element) => element.scrollWidth - element.clientWidth), "the caption is cut sideways").toBeLessThanOrEqual(1);
        const box = await caption.boundingBox();
        expect(box).not.toBeNull();
        expect(box!.x).toBeGreaterThanOrEqual(0);
        expect(box!.x + box!.width).toBeLessThanOrEqual(viewport.width);
        expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(viewport.width);
      });
    });
  }
}
