import { expect, test, type Locator, type Page } from "@playwright/test";
import { mockApi, openAllJobs } from "./fixtures";

interface Box { x: number; y: number; width: number; height: number }
interface Viewport { width: number; height: number }

// Long file names, one without a place to break, and each state that shows extra text or actions.
const LONGEST = "studio-anime-checkpoint-with-a-very-long-release-name-v3.5-fp16-pruned-official-build.safetensors";
const LONG_URL_LICENCE = "See https://models.example.test/licences/creativeml-open-rail-m/version-1.0/full-text-and-use-restrictions-for-this-checkpoint";
const modelRows = [
  { filename: LONGEST, kind: "checkpoint", state: "missing", needed: true, needs_token: true },
  { filename: "Detail Tweaker for summer festival portraits by the river at dusk.safetensors", kind: "lora", state: "wrong_size", downloadable: false },
  { filename: "vae-fp16-fix-with-an-unusually-long-descriptive-name.safetensors", kind: "vae", state: "downloading", operation: "download", bytes_done: 3 * 1024 ** 3, total: 7 * 1024 ** 3 },
  { filename: "4x-sharp-upscaler-for-anime-line-art-and-soft-backgrounds.pth", kind: "upscaler", state: "downloading", operation: "verify", bytes_done: 1024 ** 3, total: 2 * 1024 ** 3 },
  { filename: "broken-download.safetensors", kind: "other", state: "failed", reason: "not_enough_space" },
  { filename: "verified-model.safetensors", kind: "checkpoint", state: "verified" },
  // The kinds and states the rows above lack, so every one the catalogs name has a row.
  { filename: "tagger-model.onnx", kind: "tagger", state: "partial" },
  { filename: "detector-model.pt", kind: "detector", state: "unverified" },
  // A licence of free text with a URL no column is wide enough for, in the table or on a card.
  { filename: "url-licence.safetensors", kind: "lora", state: "present", license: LONG_URL_LICENCE },
  // A kind the catalogs do not know is shown as the api sent it.
  { filename: "new-kind.safetensors", kind: "brand_new_kind_value", state: "unknown" },
].map((row) => ({
  size: 7 * 1024 ** 3,
  license: "CreativeML Open RAIL++-M License",
  source_url: "https://models.example.test/source",
  needed: false,
  needs_token: false,
  downloadable: true,
  bytes_done: null,
  total: null,
  reason: null,
  ...row,
}));

let unmocked: string[] = [];

test.beforeEach(async ({ page, baseURL }) => {
  if (baseURL === undefined) throw new Error("The Playwright config must set baseURL");
  unmocked = await mockApi(page, new URL(baseURL).origin);
  // Registered after the fixtures' route, so it answers first.
  await page.route("**/models", (route) => route.fulfill({ json: { helper: "reachable", busy: false, models: modelRows } }));
  await page.goto("/");
  await openAllJobs(page);
  await expect(page.getByRole("heading", { name: "Waifu Studio" })).toBeVisible();
  await page.waitForLoadState("networkidle");
});

test.afterEach(() => {
  expect(unmocked, "every request is a dev server asset or has a fixture").toEqual([]);
});

async function box(locator: Locator): Promise<Box> {
  const value = await locator.boundingBox();
  if (value === null) throw new Error("not rendered");
  return value;
}

/** Brought into view by scrolling the drawer, the element lies wholly inside the viewport. */
async function expectInsideViewport(locator: Locator, viewport: Viewport, name: string): Promise<void> {
  await locator.evaluate((element) => element.scrollIntoView({ block: "center", inline: "nearest" }));
  const { x, y, width, height } = await box(locator);
  expect(x, `${name}: left`).toBeGreaterThanOrEqual(-0.5);
  expect(y, `${name}: top`).toBeGreaterThanOrEqual(-0.5);
  expect(x + width, `${name}: right`).toBeLessThanOrEqual(viewport.width + 0.5);
  expect(y + height, `${name}: bottom`).toBeLessThanOrEqual(viewport.height + 0.5);
}

/** Neither the page, the drawer nor the list of models scrolls sideways. */
async function expectNoSidewaysScroll(page: Page, drawer: Locator, list: Locator, viewport: Viewport): Promise<void> {
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(viewport.width);
  for (const region of [drawer, drawer.locator(".mantine-Drawer-body"), list, ...await list.locator("table").all()]) {
    const { scrollWidth, clientWidth } = await region.evaluate((element: HTMLElement) => ({ scrollWidth: element.scrollWidth, clientWidth: element.clientWidth }));
    expect(scrollWidth).toBeLessThanOrEqual(clientWidth);
  }
}

/**
 * The words of every licence in the list that a line break splits: a word broken across lines has a
 * box on each line. A licence may break at its spaces and hyphens only; the file names are left out.
 */
async function splitLicenceWords(list: Locator): Promise<string[]> {
  return list.evaluate((root: HTMLElement) => {
    const split: string[] = [];
    const cells = Array.from(root.querySelectorAll<HTMLElement>("td, dd")).filter((cell) => cell.textContent?.startsWith("CreativeML"));
    for (const cell of cells) {
      const walker = document.createTreeWalker(cell, NodeFilter.SHOW_TEXT);
      for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
        const text = node.textContent ?? "";
        for (const match of text.matchAll(/[^\s-]+/g)) {
          const range = document.createRange();
          range.setStart(node, match.index!);
          range.setEnd(node, match.index! + match[0].length);
          const lines = new Set(Array.from(range.getClientRects(), (rect) => Math.round(rect.top)));
          if (lines.size > 1) split.push(match[0]);
        }
      }
    }
    return split;
  });
}

/**
 * The words of every Kind and State cell, and card value, that a line break splits: a word is a run of
 * Latin letters, digits and underscores, and a known value must stay whole. A token that is wider than any
 * column may break, as the env-var name in a token hint and an unknown kind do, and CJK text may break
 * between characters, so neither is counted.
 */
async function splitKindAndStateWords(list: Locator): Promise<string[]> {
  return list.evaluate((root: HTMLElement) => {
    const split: string[] = [];
    const tableCells = Array.from(root.querySelectorAll<HTMLElement>("tbody tr")).flatMap((row) => [row.children[1], row.children[4]] as HTMLElement[]);
    const cardValues = Array.from(root.querySelectorAll<HTMLElement>("dl")).flatMap((values) => Array.from(values.querySelectorAll<HTMLElement>("dd")).slice(0, 2));
    for (const cell of [...tableCells, ...cardValues]) {
      const walker = document.createTreeWalker(cell, NodeFilter.SHOW_TEXT);
      for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
        for (const match of (node.textContent ?? "").matchAll(/[A-Za-z][A-Za-z0-9_]*/g)) {
          if (match[0].startsWith("WAIFU_MODELS") || match[0] === "brand_new_kind_value") continue;
          const range = document.createRange();
          range.setStart(node, match.index!);
          range.setEnd(node, match.index! + match[0].length);
          if (new Set(Array.from(range.getClientRects(), (rect) => Math.round(rect.top))).size > 1) split.push(match[0]);
        }
      }
    }
    return split;
  });
}

/**
 * The URL licence stays inside its cell or card, which stays inside the drawer: the token breaks to fit
 * rather than widening the table or the card.
 */
async function expectUrlLicenceContained(list: Locator, drawer: Locator): Promise<void> {
  const cell = list.locator("td, dd").filter({ hasText: "full-text-and-use-restrictions" }).first();
  const { scrollWidth, clientWidth } = await cell.evaluate((element: HTMLElement) => ({ scrollWidth: element.scrollWidth, clientWidth: element.clientWidth }));
  expect(scrollWidth, "the URL is wider than its cell").toBeLessThanOrEqual(clientWidth);
  const inner = await box(cell);
  const outer = await box(drawer);
  expect(inner.x + inner.width, "the cell ends inside the drawer").toBeLessThanOrEqual(outer.x + outer.width + 0.5);
  // The URL spans more than one line, as a token that does not fit must.
  const lines = await cell.evaluate((element: HTMLElement) => Math.round(element.getBoundingClientRect().height / Number.parseFloat(getComputedStyle(element).lineHeight || "16")));
  expect(lines).toBeGreaterThan(1);
}

/**
 * Every cell of the list keeps what it holds inside it: each piece of text, and each badge, bar and
 * button, ends within its cell, so none runs under the cell beside it, the actions included. A card's
 * values are its cells. Returns what does not.
 */
async function overflowingCells(list: Locator): Promise<string[]> {
  return list.evaluate((root: HTMLElement) => {
    const problems: string[] = [];
    for (const cell of Array.from(root.querySelectorAll<HTMLElement>("td, dd"))) {
      const bounds = cell.getBoundingClientRect();
      const check = (what: string, rect: DOMRect) => {
        if (rect.width > 0 && rect.right > bounds.right + 0.5) problems.push(`${what} ends at ${Math.round(rect.right)}, past its cell at ${Math.round(bounds.right)}: ${cell.textContent?.slice(0, 40)}`);
      };
      const walker = document.createTreeWalker(cell, NodeFilter.SHOW_TEXT);
      for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
        if (!node.textContent?.trim()) continue;
        const range = document.createRange();
        range.selectNodeContents(node);
        for (const rect of Array.from(range.getClientRects())) check(`“${node.textContent!.trim().slice(0, 30)}”`, rect);
      }
      for (const element of Array.from(cell.querySelectorAll<HTMLElement>("button, [role=progressbar], .mantine-Badge-root, a"))) check(element.tagName.toLowerCase(), element.getBoundingClientRect());
      if (cell.scrollWidth > cell.clientWidth) problems.push(`the cell scrolls: ${cell.textContent?.slice(0, 40)}`);
    }
    return problems;
  });
}

/** Every row's state and actions, by the names the table and the cards share. */
function rowControls(drawer: Locator): { name: string; locator: Locator }[] {
  const controls: { name: string; locator: Locator }[] = [];
  for (const row of modelRows) {
    if (row.downloadable) controls.push({ name: `Download ${row.filename}`, locator: drawer.getByRole("button", { name: `Download ${row.filename}`, exact: true }) });
    controls.push({ name: `Verify ${row.filename}`, locator: drawer.getByRole("button", { name: `Verify ${row.filename}`, exact: true }) });
  }
  controls.push({ name: "Cancel (keep partial)", locator: drawer.getByRole("button", { name: `Cancel (keep partial) ${modelRows[2]!.filename}` }) });
  controls.push({ name: "Cancel and discard partial", locator: drawer.getByRole("button", { name: `Cancel and discard partial ${modelRows[2]!.filename}` }) });
  controls.push({ name: "Cancel verification", locator: drawer.getByRole("button", { name: `Cancel verification ${modelRows[3]!.filename}` }) });
  return controls;
}

for (const viewport of [{ width: 1440, height: 900 }, { width: 1024, height: 768 }, { width: 1000, height: 768 }]) test.describe(`the Models drawer with a mouse at ${viewport.width}x${viewport.height}`, () => {
  test.use({ viewport });

  test("shows the whole table, State and Actions included, with no sideways scroll", async ({ page }) => {
    await page.getByRole("banner").getByRole("button", { name: "Models", exact: true }).click();
    const drawer = page.getByRole("dialog", { name: "Models" });
    const list = drawer.getByRole("region", { name: "Locked models" });
    await expect(list.locator("tbody tr")).toHaveCount(modelRows.length);
    await expect(list.locator("[data-model-card]")).toHaveCount(0);
    await expect(list.locator("th")).toHaveText(["Filename", "Kind", "Size", "Licence", "State", "Actions"]);
    await expectNoSidewaysScroll(page, drawer, list, viewport);
    // A licence wraps at its spaces and hyphens, never inside a word.
    expect(await splitLicenceWords(list)).toEqual([]);
    await expectUrlLicenceContained(list, drawer);
    expect(await overflowingCells(list)).toEqual([]);
    expect(await splitKindAndStateWords(list)).toEqual([]);
    const drawerBox = await box(drawer);
    for (const header of await list.locator("th").all()) {
      const cell = await box(header);
      expect(cell.x + cell.width).toBeLessThanOrEqual(drawerBox.x + drawerBox.width + 0.5);
    }
    for (const control of rowControls(drawer)) await expectInsideViewport(control.locator, viewport, control.name);
    for (const row of modelRows) await expectInsideViewport(list.locator("tbody tr").filter({ hasText: row.filename }).locator(".mantine-Badge-root").first(), viewport, `${row.filename} state`);
  });

  test("holds Refresh in the header, in view before any scrolling, and asks before it deletes a partial download", async ({ page }) => {
    const cancels: string[] = [];
    await page.route("**/models/cancel*", async (route) => {
      cancels.push(new URL(route.request().url()).search);
      await route.fulfill({ status: 202, json: { cancelled: true } });
    });
    await page.getByRole("banner").getByRole("button", { name: "Models", exact: true }).click();
    const drawer = page.getByRole("dialog", { name: "Models" });
    const refresh = drawer.getByRole("button", { name: "Refresh", exact: true });
    await expect(drawer.locator("tbody tr")).toHaveCount(modelRows.length);
    await expect(refresh).toHaveCount(1);
    // In the header, above the token field and the table, with the drawer not scrolled.
    expect(await drawer.locator(".mantine-Drawer-body").evaluate((element) => element.scrollTop)).toBe(0);
    const header = await box(drawer.locator(".mantine-Drawer-header"));
    const refreshBox = await box(refresh);
    expect(refreshBox.y).toBeGreaterThanOrEqual(header.y - 0.5);
    expect(refreshBox.y + refreshBox.height).toBeLessThanOrEqual(header.y + header.height + 0.5);
    expect(refreshBox.y + refreshBox.height).toBeLessThanOrEqual(viewport.height);
    expect(refreshBox.x + refreshBox.width).toBeLessThanOrEqual((await box(drawer.getByRole("button", { name: "Close", exact: true }))).x + 0.5);

    await drawer.getByLabel("Admin token").fill("x".repeat(24));
    const discard = drawer.getByRole("button", { name: `Cancel and discard partial ${modelRows[2]!.filename}` });
    await discard.click();
    const asked = page.getByRole("dialog", { name: "Delete the downloaded part?" });
    await expect(asked).toBeVisible();
    await expect(asked).toContainText(modelRows[2]!.filename);
    await expect(asked.getByRole("button", { name: "Keep downloading" })).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(asked).toBeHidden();
    await expect(drawer).toBeVisible();
    expect(cancels).toEqual([]);
    await discard.click();
    await asked.getByRole("button", { name: "Cancel and discard partial", exact: true }).click();
    await expect(asked).toBeHidden();
    await expect.poll(() => cancels).toEqual(["?discard=true"]);
  });
});

test.describe("the Models drawer by touch at 390x844", () => {
  const viewport = { width: 390, height: 844 };
  test.use({ viewport, hasTouch: true, isMobile: true });

  test("lists each lock row as a card whose name, state and actions lie inside the viewport, with no sideways scroll", async ({ page }) => {
    await page.getByRole("button", { name: "More", exact: true }).tap();
    await page.getByRole("menuitem", { name: "Models" }).tap();
    const drawer = page.getByRole("dialog", { name: "Models" });
    const list = drawer.getByRole("region", { name: "Locked models" });
    const cards = list.locator("[data-model-card]");
    await expect(cards).toHaveCount(modelRows.length);
    await expect(list.locator("table")).toHaveCount(0);
    await drawer.getByLabel("Admin token").fill("x".repeat(24));
    await expectNoSidewaysScroll(page, drawer, list, viewport);
    expect(await splitLicenceWords(list)).toEqual([]);
    await expectUrlLicenceContained(list, drawer);
    expect(await overflowingCells(list)).toEqual([]);
    expect(await splitKindAndStateWords(list)).toEqual([]);
    for (const [index, row] of modelRows.entries()) {
      const card = cards.nth(index);
      await expect(card).toHaveAccessibleName(row.filename);
      await expect(card.locator("dt")).toHaveText(["Kind", "State", "Size", "Licence"]);
      await expectInsideViewport(card, viewport, `${row.filename} card`);
      await expectInsideViewport(card.locator(".mantine-Badge-root").first(), viewport, `${row.filename} state`);
      await expectInsideViewport(card.getByRole("link", { name: "Source" }), viewport, `${row.filename} source`);
    }
    await expect(cards.first().getByText("needed", { exact: true })).toBeVisible();
    for (const progress of await list.getByRole("progressbar").all()) await expectInsideViewport(progress, viewport, "progress");
    await expect(list.getByRole("progressbar")).toHaveCount(2);
    for (const control of rowControls(drawer)) await expectInsideViewport(control.locator, viewport, control.name);
    await expect(drawer.getByRole("button", { name: `Download ${LONGEST}` })).toBeEnabled();
    // The cards' buttons are touch targets of at least 36 px, as elsewhere below 48em.
    for (const control of rowControls(drawer)) expect((await box(control.locator)).height, control.name).toBeGreaterThanOrEqual(36);
  });

  test("offers Retry for a failed load as a touch target inside the viewport, which keeps focus while it asks again", async ({ page }) => {
    // Registered after the beforeEach route, so it answers first.
    await page.route("**/models", (route) => route.fulfill({ status: 503, json: { detail: "unavailable" } }));
    await page.getByRole("button", { name: "More", exact: true }).tap();
    await page.getByRole("menuitem", { name: "Models" }).tap();
    const drawer = page.getByRole("dialog", { name: "Models" });
    await expect(drawer.getByRole("alert").filter({ hasText: "Unable to read the model list." })).toBeVisible();
    const retry = drawer.getByRole("button", { name: "Retry", exact: true });
    await expectInsideViewport(retry, viewport, "Retry");
    expect((await box(retry)).height).toBeGreaterThanOrEqual(36);
    // From the keyboard: focus stays on Retry through a retry that fails again, inside the drawer.
    await retry.focus();
    await page.keyboard.press("Enter");
    await expect(retry).toBeFocused();
    await expect(retry).not.toHaveAttribute("aria-disabled", "true");
    await expect(retry).toBeFocused();
    expect(await retry.evaluate((element) => element.closest('[role="dialog"]') !== null)).toBe(true);
  });

  test("shows Refresh in the header before any scrolling, as a touch target", async ({ page }) => {
    await page.getByRole("button", { name: "More", exact: true }).tap();
    await page.getByRole("menuitem", { name: "Models" }).tap();
    const drawer = page.getByRole("dialog", { name: "Models" });
    const refresh = drawer.getByRole("button", { name: "Refresh", exact: true });
    await expect(drawer.locator("[data-model-card]")).toHaveCount(modelRows.length);
    expect(await drawer.locator(".mantine-Drawer-body").evaluate((element) => element.scrollTop)).toBe(0);
    const { x, y, width, height } = await box(refresh);
    expect(x).toBeGreaterThanOrEqual(0);
    expect(x + width).toBeLessThanOrEqual(viewport.width);
    expect(y + height).toBeLessThanOrEqual(viewport.height);
    expect(height).toBeGreaterThanOrEqual(36);
    expect(y + height).toBeLessThanOrEqual((await box(drawer.locator("[data-model-card]").first())).y);
  });
});

// The same cells in Traditional Chinese, whose token hint is longer: 「輔助程式需要下載權杖（WAIFU_MODELS_DOWNLOAD_TOKEN）」.
for (const run of [
  { viewport: { width: 1440, height: 900 }, touch: false },
  { viewport: { width: 1024, height: 768 }, touch: false },
  { viewport: { width: 1000, height: 768 }, touch: false },
  { viewport: { width: 390, height: 844 }, touch: true },
]) {
  test.describe(`the Models drawer in Traditional Chinese at ${run.viewport.width}x${run.viewport.height}`, () => {
    test.use({ viewport: run.viewport, locale: "zh-TW", hasTouch: run.touch, isMobile: run.touch });

    test("keeps every cell's text and buttons inside the cell, the token hint included", async ({ page }) => {
      if (run.touch) {
        await page.getByRole("button", { name: "更多", exact: true }).tap();
        await page.getByRole("menuitem", { name: "模型" }).tap();
      } else {
        await page.getByRole("banner").getByRole("button", { name: "模型", exact: true }).click();
      }
      const drawer = page.getByRole("dialog", { name: "模型" });
      const list = drawer.getByRole("region", { name: "已鎖定的模型" });
      await expect(list).toContainText("WAIFU_MODELS_DOWNLOAD_TOKEN");
      await drawer.getByLabel("管理員權杖").fill("x".repeat(24));
      await expectNoSidewaysScroll(page, drawer, list, run.viewport);
      expect(await overflowingCells(list)).toEqual([]);
    expect(await splitKindAndStateWords(list)).toEqual([]);
      await expectUrlLicenceContained(list, drawer);
    });
  });
}
