import { expect, test, type Locator, type Page } from "@playwright/test";
import { mockApi, openAllJobs } from "./fixtures";
import { ANALYSIS, COPIED, PAGE_FIXTURES } from "./reverse-tags.fixture";

// A real 390×844 PNG from the repository, so the preview is tall and narrow.
const IMAGE = decodeURIComponent(new URL("../../../docs/images/studio-phone.png", import.meta.url).pathname);

const setups = [
  { name: "1440x900 with a mouse", use: { viewport: { width: 1440, height: 900 } }, touch: false },
  { name: "390x844 by touch", use: { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true }, touch: true },
];

let unmocked: string[] = [];

async function press(locator: Locator, touch: boolean): Promise<void> {
  if (touch) await locator.tap();
  else await locator.click();
}

async function openTool(page: Page, touch: boolean): Promise<Locator> {
  const bar = page.locator("header.studio-topbar");
  if (touch) {
    await press(bar.getByRole("button", { name: "More" }), touch);
    await press(page.getByRole("menuitem", { name: "Reverse tags" }), touch);
  } else {
    await press(bar.getByRole("button", { name: "Reverse tags" }), touch);
  }
  const drawer = page.getByRole("dialog", { name: "Reverse tags" });
  await expect(drawer).toBeVisible();
  return drawer;
}

async function choose(page: Page, drawer: Locator, touch: boolean): Promise<void> {
  const chooser = page.waitForEvent("filechooser");
  await press(drawer.getByRole("button", { name: "Choose image" }), touch);
  await (await chooser).setFiles(IMAGE);
}

/** Boxes of the drawer's parts that reach past its content box or the viewport. */
async function overflow(drawer: Locator): Promise<string[]> {
  return drawer.evaluate((content) => {
    const bounds = content.getBoundingClientRect();
    const problems: string[] = [];
    if (content.scrollWidth > content.clientWidth) problems.push(`content scrolls sideways: ${content.scrollWidth} > ${content.clientWidth}`);
    if (bounds.left < 0 || bounds.right > window.innerWidth + 0.5) problems.push(`drawer leaves the viewport: ${bounds.left}–${bounds.right}`);
    for (const element of Array.from(content.querySelectorAll<HTMLElement>("li, li *, img, button, [role=status], [role=alert]"))) {
      const box = element.getBoundingClientRect();
      if (box.width === 0 && box.height === 0) continue;
      if (box.left < bounds.left - 0.5 || box.right > bounds.right + 0.5) {
        problems.push(`${element.tagName.toLowerCase()} "${(element.textContent ?? "").slice(0, 30)}" spans ${box.left}–${box.right}`);
      }
    }
    return problems;
  });
}

for (const setup of setups) {
  test.describe(`reverse tags at ${setup.name}`, () => {
    test.use(setup.use);

    let analyses: unknown[] = [];
    let answer: { status: number; body: unknown } = { status: 200, body: ANALYSIS };
    let release: () => void = () => undefined;

    test.beforeEach(async ({ page, baseURL }) => {
      if (baseURL === undefined) throw new Error("The Playwright config must set baseURL");
      analyses = [];
      answer = { status: 200, body: ANALYSIS };
      const held = new Promise<void>((resolve) => { release = resolve; });
      unmocked = await mockApi(page, new URL(baseURL).origin, PAGE_FIXTURES);
      // Routes added later win, so this answers the analysis that mockApi has no fixture for.
      await page.route("**/tags/analyze", async (route) => {
        analyses.push(route.request().postDataJSON());
        await held;
        await route.fulfill({ status: answer.status, json: answer.body });
      });
      await page.addInitScript(() => {
        const copied: string[] = [];
        Object.assign(window, { copiedTexts: copied });
        Object.defineProperty(navigator, "clipboard", {
          configurable: true,
          value: { writeText: async (text: string) => { copied.push(text); } },
        });
      });
      await page.goto("/");
      await openAllJobs(page);
      await expect(page.getByRole("heading", { name: "Waifu Studio" })).toBeVisible();
      await page.waitForLoadState("networkidle");
    });

    test.afterEach(() => {
      expect(unmocked, "every request is a dev server asset or has a fixture").toEqual([]);
    });

    test("the tool opens, analyzes an image and copies its tags without overflow", async ({ page }) => {
      const drawer = await openTool(page, setup.touch);
      await choose(page, drawer, setup.touch);

      await expect(drawer.getByRole("status")).toHaveText("Analyzing…");
      await expect(drawer.getByRole("img", { name: "Image being analyzed" })).toBeVisible();
      // The status shows as the request is sent, which may be before the route has recorded it.
      await expect.poll(() => analyses.length).toBe(1);
      expect(analyses[0]).toMatchObject({ source: { kind: "upload" } });
      release();

      const result = drawer.getByTestId("reverse-tags-result");
      await expect(result).toBeVisible();
      await expect(drawer.getByRole("status")).toHaveText("Found 33 tags");
      await expect(result.getByRole("heading", { level: 3 })).toHaveText(["Character tags", "General tags", "Rating"]);
      await expect(result.locator("li").first()).toContainText("sample character97%");
      expect(await overflow(drawer)).toEqual([]);
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(setup.use.viewport.width);

      const copyAll = drawer.getByRole("button", { name: "Copy tags" });
      await press(copyAll, setup.touch);
      await expect(drawer.getByRole("status")).toHaveText("Copied the tags");
      const copyOne = drawer.getByRole("button", { name: "Copy long hair" });
      await copyOne.scrollIntoViewIfNeeded();
      await press(copyOne, setup.touch);
      await expect(drawer.getByRole("status")).toHaveText("Copied long hair");
      expect(await page.evaluate(() => (window as unknown as { copiedTexts: string[] }).copiedTexts)).toEqual([COPIED, "long hair"]);

      for (const button of [copyAll, copyOne]) {
        const box = await button.boundingBox();
        expect(box?.height ?? 0).toBeGreaterThanOrEqual(36);
        expect(box?.width ?? 0).toBeGreaterThanOrEqual(36);
      }
      await press(drawer.getByRole("button", { name: "Close" }), setup.touch);
      await expect(drawer).toBeHidden();
    });

    test("Add to Prompt puts the tags in the form's Prompt and Add to Negative in its Negative prompt, and the tool stays open", async ({ page }) => {
      const drawer = await openTool(page, setup.touch);
      await choose(page, drawer, setup.touch);
      release();
      await expect(drawer.getByTestId("reverse-tags-result")).toBeVisible();

      const addToPrompt = drawer.getByRole("button", { name: "Add to Prompt" });
      const addToNegative = drawer.getByRole("button", { name: "Add to Negative" });
      await press(addToPrompt, setup.touch);
      await expect(drawer.getByRole("status")).toHaveText("Added the tags to Prompt");
      await press(addToNegative, setup.touch);
      await expect(drawer.getByRole("status")).toHaveText("Added the tags to Negative prompt");
      // The tool is neither closed nor covered, so its result stays to be copied as well.
      await expect(drawer).toBeVisible();
      await expect(drawer.getByTestId("reverse-tags-result")).toBeVisible();
      expect(await overflow(drawer)).toEqual([]);
      for (const button of [addToPrompt, addToNegative]) {
        const box = await button.boundingBox();
        expect(box?.height ?? 0).toBeGreaterThanOrEqual(36);
      }

      await press(drawer.getByRole("button", { name: "Close" }), setup.touch);
      await expect(drawer).toBeHidden();
      // From 64em the panel is open by the fixture; below it the Create button opens the drawer that holds the same form.
      if (setup.touch) await press(page.getByTestId("open-create-drawer"), setup.touch);
      const prompt = page.locator("#prompt");
      await expect(prompt).toBeVisible();
      const typed = await prompt.inputValue();
      expect(typed.endsWith(COPIED), typed).toBe(true);
      const negativeBlock = page.getByTestId("toggle-negative-block");
      await expect(negativeBlock).toHaveAttribute("aria-expanded", "true");
      expect(await page.locator("#negative-prompt").inputValue()).toBe(COPIED);
    });

    test("without a tagger the tool says where to add one, inside the drawer", async ({ page }) => {
      answer = { status: 503, body: { detail: "no tagger model is locked", code: "tagger_unavailable" } };
      release();
      const drawer = await openTool(page, setup.touch);
      await choose(page, drawer, setup.touch);

      const notice = drawer.getByTestId("reverse-tags-unavailable");
      await expect(notice).toContainText("No tagger model");
      await expect(notice).toContainText("README section “Reverse tags (WD14 tagger)”");
      await expect(notice).toContainText("no tagger model is locked");
      expect(await overflow(drawer)).toEqual([]);
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(setup.use.viewport.width);
    });
  });
}
