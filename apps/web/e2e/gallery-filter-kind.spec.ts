import { expect, test, type Locator, type Page } from "@playwright/test";
import { mockApi, openAllJobs } from "./fixtures";

const locales = [
  { locale: "en-US", detail: "Detail", chip: "Type: Detail", labels: ["All", "Create", "Retouch", "Extend", "Detail"] },
  { locale: "zh-TW", detail: "細修", chip: "類型：細修", labels: ["全部", "生成", "修圖", "擴圖", "細修"] },
];

const setups = [
  { name: "1440x900 with a mouse", use: { viewport: { width: 1440, height: 900 } }, touch: false },
  { name: "1024x768 with a mouse", use: { viewport: { width: 1024, height: 768 } }, touch: false },
  { name: "390x844 by touch", use: { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true }, touch: true },
];

let unmocked: string[] = [];

async function press(locator: Locator, touch: boolean): Promise<void> {
  if (touch) await locator.tap();
  else await locator.click();
}

/** Each option whose label, or whose label's text measured as a range, reaches past the option or is cut. */
async function cutLabels(group: Locator): Promise<string[]> {
  return group.evaluate((root) => {
    const problems: string[] = [];
    const rootBox = root.getBoundingClientRect();
    if (root.scrollWidth > root.clientWidth + 0.5) problems.push(`the group scrolls sideways: ${root.scrollWidth} > ${root.clientWidth}`);
    for (const option of Array.from(root.querySelectorAll<HTMLElement>(".mantine-SegmentedControl-control"))) {
      const optionBox = option.getBoundingClientRect();
      const label = option.querySelector<HTMLElement>("label")!;
      const name = label.textContent ?? "";
      if (optionBox.left < rootBox.left - 0.5 || optionBox.right > rootBox.right + 0.5) problems.push(`"${name}" leaves the group`);
      if (label.scrollWidth > label.clientWidth + 0.5) problems.push(`"${name}" is cut: ${label.scrollWidth} > ${label.clientWidth}`);
      const range = document.createRange();
      range.selectNodeContents(label);
      const text = range.getBoundingClientRect();
      if (text.width === 0) problems.push(`"${name}" has no text box`);
      if (text.left < optionBox.left - 0.5 || text.right > optionBox.right + 0.5 || text.top < optionBox.top - 0.5 || text.bottom > optionBox.bottom + 0.5) {
        problems.push(`"${name}" text spans x ${text.left}–${text.right}, y ${text.top}–${text.bottom} in its option x ${optionBox.left}–${optionBox.right}, y ${optionBox.top}–${optionBox.bottom}`);
      }
    }
    return problems;
  });
}

async function sidewaysScroll(page: Page): Promise<number> {
  return page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
}

for (const language of locales) {
  for (const setup of setups) {
    test.describe(`the Filters panel's Type options in ${language.locale} at ${setup.name}`, () => {
      test.use({ ...setup.use, locale: language.locale });

      test.beforeEach(async ({ page, baseURL }) => {
        if (baseURL === undefined) throw new Error("The Playwright config must set baseURL");
        unmocked = await mockApi(page, new URL(baseURL).origin);
        await page.goto("/");
        await openAllJobs(page);
        await expect(page.getByRole("heading", { name: "Waifu Studio" })).toBeVisible();
        await page.waitForLoadState("networkidle");
      });

      test.afterEach(() => {
        expect(unmocked, "every request is a dev server asset or has a fixture").toEqual([]);
      });

      test("every option's label is whole inside its option, and choosing one still searches by it", async ({ page }) => {
        const viewport = page.viewportSize()!;
        await press(page.locator(".gallery-toolbar .gallery-toolbar-filters"), setup.touch);
        const panel = setup.touch ? page.locator(".gallery-filters-sheet .mantine-Drawer-content") : page.locator(".gallery-filters-panel");
        await expect(panel).toBeVisible();
        const group = panel.locator(".gallery-filters-kind");
        await expect(group).toBeVisible();
        await expect(group.locator("label")).toHaveText(language.labels);
        expect(await cutLabels(group)).toEqual([]);
        const groupBox = (await group.boundingBox())!;
        expect(groupBox.x).toBeGreaterThanOrEqual(-0.5);
        expect(groupBox.x + groupBox.width).toBeLessThanOrEqual(viewport.width + 0.5);
        expect(await panel.evaluate((element) => element.scrollWidth - element.clientWidth)).toBeLessThanOrEqual(0);
        expect(await sidewaysScroll(page)).toBeLessThanOrEqual(0);

        const request = page.waitForRequest((value) => new URL(value.url()).pathname === "/jobs" && new URL(value.url()).searchParams.get("kind") === "detail");
        await press(group.getByText(language.detail, { exact: true }), setup.touch);
        await request;
        await expect(group.locator('input[type="radio"][value="detail"]')).toBeChecked();
        await expect(page.locator(".gallery-filter-chip", { hasText: language.chip })).toHaveCount(1);
        // The moving highlight follows the chosen option onto whichever line it is on.
        await expect.poll(async () => {
          const indicator = await group.locator(".mantine-SegmentedControl-indicator").boundingBox();
          const option = await group.locator(".mantine-SegmentedControl-control").last().boundingBox();
          return indicator !== null && option !== null && Math.abs(indicator.x - option.x) <= 1 && Math.abs(indicator.y - option.y) <= 1
            && Math.abs(indicator.width - option.width) <= 1;
        }).toBe(true);
        expect(await cutLabels(group)).toEqual([]);
        expect(await sidewaysScroll(page)).toBeLessThanOrEqual(0);
      });
    });
  }
}
