import { expect, test, type Locator } from "@playwright/test";
import { mockApi, openAllJobs } from "./fixtures";

const locales = [
  { locale: "en-US", kindName: "Type", labels: ["All", "Create", "Retouch", "Extend", "Detail"] },
  { locale: "zh-TW", kindName: "類型", labels: ["全部", "生成", "修圖", "擴圖", "細修"] },
];

const viewports = [
  { name: "390x844 phone sheet", use: { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true }, touch: true, rows: [5], measureThreshold: true },
  { name: "320x568 narrow phone sheet", use: { viewport: { width: 320, height: 568 }, hasTouch: true, isMobile: true }, touch: true, rows: [3, 2], measureThreshold: false },
  { name: "1440x900 desktop popover", use: { viewport: { width: 1440, height: 900 } }, touch: false, rows: [3, 2], measureThreshold: false },
];

type Layout = { rows: number[]; secondRowCentre: number; groupCentre: number };

async function layout(group: Locator): Promise<Layout> {
  return group.evaluate((root) => {
    const controls = Array.from(root.querySelectorAll<HTMLElement>(".mantine-SegmentedControl-control"));
    const rows: { top: number; count: number; left: number; right: number }[] = [];
    for (const control of controls) {
      const box = control.getBoundingClientRect();
      let row = rows.find((candidate) => Math.abs(candidate.top - box.top) <= 1);
      if (row === undefined) {
        row = { top: box.top, count: 0, left: box.left, right: box.right };
        rows.push(row);
      }
      row.count += 1;
      row.left = Math.min(row.left, box.left);
      row.right = Math.max(row.right, box.right);
    }
    rows.sort((left, right) => left.top - right.top);
    const groupBox = root.getBoundingClientRect();
    return {
      rows: rows.map((row) => row.count),
      secondRowCentre: rows[1] === undefined ? Number.NaN : (rows[1].left + rows[1].right) / 2,
      groupCentre: (groupBox.left + groupBox.right) / 2,
    };
  });
}

async function cutLabels(group: Locator): Promise<string[]> {
  return group.evaluate((root) => {
    const problems: string[] = [];
    const rootBox = root.getBoundingClientRect();
    if (root.scrollWidth > root.clientWidth + 0.5) problems.push(`group scrolls: ${root.scrollWidth} > ${root.clientWidth}`);
    for (const option of Array.from(root.querySelectorAll<HTMLElement>(".mantine-SegmentedControl-control"))) {
      const optionBox = option.getBoundingClientRect();
      const label = option.querySelector<HTMLElement>("label")!;
      const name = label.textContent ?? "";
      if (optionBox.left < rootBox.left - 0.5 || optionBox.right > rootBox.right + 0.5) problems.push(`"${name}" leaves its group`);
      if (label.scrollWidth > label.clientWidth + 0.5) problems.push(`"${name}" is cut`);
      const range = document.createRange();
      range.selectNodeContents(label);
      const text = range.getBoundingClientRect();
      if (text.width === 0 || text.left < optionBox.left - 0.5 || text.right > optionBox.right + 0.5
        || text.top < optionBox.top - 0.5 || text.bottom > optionBox.bottom + 0.5) problems.push(`"${name}" text is outside its option`);
    }
    return problems;
  });
}

async function indicatorMatches(group: Locator, index: number): Promise<boolean> {
  const indicator = await group.locator(".mantine-SegmentedControl-indicator").boundingBox();
  const option = await group.locator(".mantine-SegmentedControl-control").nth(index).boundingBox();
  return indicator !== null && option !== null
    && Math.abs(indicator.x - option.x) <= 1 && Math.abs(indicator.y - option.y) <= 1
    && Math.abs(indicator.width - option.width) <= 1;
}

for (const language of locales) {
  for (const viewport of viewports) {
    test.describe(`the Kind filter grid in ${language.locale} at ${viewport.name}`, () => {
      test.use({ ...viewport.use, locale: language.locale });

      test("uses one row only when all labels fit, otherwise a centered 3 + 2 radio group", async ({ page, baseURL }) => {
        if (baseURL === undefined) throw new Error("The Playwright config must set baseURL");
        const unmocked = await mockApi(page, new URL(baseURL).origin);
        await page.goto("/");
        await openAllJobs(page);
        await expect(page.getByRole("heading", { name: "Waifu Studio" })).toBeVisible();
        await page.waitForLoadState("networkidle");

        const filters = page.locator(".gallery-toolbar .gallery-toolbar-filters");
        if (viewport.touch) await filters.tap();
        else await filters.click();
        const panel = viewport.touch ? page.locator(".gallery-filters-sheet [role=dialog]") : page.locator(".gallery-filters-panel");
        await expect(panel).toBeVisible();
        const group = panel.locator(".gallery-filters-kind");
        const container = panel.locator(".gallery-filters-kind-container");
        await expect(group).toBeVisible();
        await expect(container).toHaveCount(1);
        await expect(panel.getByRole("radiogroup", { name: language.kindName })).toHaveCount(1);
        await expect(group.locator("label")).toHaveText(language.labels);

        const measured = await layout(group);
        expect(measured.rows).toEqual(viewport.rows);
        if (viewport.rows.length === 2) {
          expect(Math.abs(measured.secondRowCentre - measured.groupCentre)).toBeLessThanOrEqual(1);
        }
        expect(await cutLabels(group)).toEqual([]);
        expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(page.viewportSize()!.width);
        await expect.poll(() => indicatorMatches(group, 0)).toBe(true);

        if (viewport.measureThreshold) {
          const originalWidth = await container.evaluate((element) => (element as HTMLElement).style.width);
          await container.evaluate((element) => { (element as HTMLElement).style.width = "352px"; });
          await expect.poll(async () => (await layout(group)).rows).toEqual([5]);
          expect(await container.evaluate((element) => (element as HTMLElement).getBoundingClientRect().width)).toBe(352);
          expect(await cutLabels(group)).toEqual([]);

          await container.evaluate((element) => { (element as HTMLElement).style.width = "351px"; });
          await expect.poll(async () => (await layout(group)).rows).toEqual([3, 2]);
          const narrowMeasured = await layout(group);
          expect(Math.abs(narrowMeasured.secondRowCentre - narrowMeasured.groupCentre)).toBeLessThanOrEqual(1);
          expect(await cutLabels(group)).toEqual([]);
          await container.evaluate((element, width) => { (element as HTMLElement).style.width = width; }, originalWidth);
          await expect.poll(async () => (await layout(group)).rows).toEqual(viewport.rows);
        }

        const detailRequest = page.waitForRequest((request) => {
          const url = new URL(request.url());
          return url.pathname === "/jobs" && url.searchParams.get("kind") === "detail";
        });
        const detailLabel = group.getByText(language.labels[4]!, { exact: true });
        if (viewport.touch) await detailLabel.tap();
        else await detailLabel.click();
        await detailRequest;
        const radios = group.locator('input[type="radio"]');
        await expect(radios.nth(4)).toBeChecked();
        await expect.poll(() => indicatorMatches(group, 4)).toBe(true);
        expect(await cutLabels(group)).toEqual([]);

        await radios.nth(0).focus();
        for (const index of [1, 2, 3, 4]) {
          await page.keyboard.press("ArrowRight");
          await expect(radios.nth(index)).toBeChecked();
        }
        await expect.poll(() => indicatorMatches(group, 4)).toBe(true);
        expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(page.viewportSize()!.width);
        expect(unmocked).toEqual([]);
      });
    });
  }
}
