import { expect, test, type Locator, type Page } from "@playwright/test";
import { NO_MATCH, finishedJobs, mockApi, openAllJobs } from "./fixtures";

// A prompt longer than any tile is wide, so every tile's line is cut with an ellipsis.
const LONG_PROMPT = "masterpiece, best quality, 1girl, silver hair, very long hair, white shirt, red ribbon, sitting on a bench under cherry blossoms in spring, smiling, looking at viewer";
const LONG_TAG = "extremely_long_unbroken_tag_name_that_has_no_spaces_to_wrap_at_all_anywhere";
const group = (id: string, name: string, tags: string[]) => ({ id, name, kind: "style" as const, tags });

// Twelve jobs of one image, so four phone columns hold three full rows. The newest records a
// full side by side recipe whose values are long, to fill the viewer's details.
const finished = finishedJobs(12).map((job, index) => index > 0 ? { ...job, inputs: { prompt: LONG_PROMPT } } : {
  ...job,
  inputs: {
    model: "anime-model-with-a-long-file-name.safetensors", seed: 1234567890, steps: 28, cfg: 5.5, width: 832, height: 1216,
    prompt: `${LONG_PROMPT}, ${LONG_TAG}`, negative_prompt: `lowres, blurry, ${LONG_TAG}`,
    regions: { layout: "side_by_side", parts: [`silver hair, ${LONG_TAG}`, "black hair"] },
    loras: [{ name: "detail-tweaker-xl-with-a-long-name", strength_model: 0.8, strength_clip: 1 }],
  },
  settings: {
    version: 2 as const, layout: "side_by_side" as const, prompt: LONG_PROMPT, negative_prompt: "lowres", style_tags: [], negative_tags: [],
    tag_groups: [group("g-1", "Lighting and sky", ["blue sky", "clouds", "sunset", LONG_TAG]), group("g-2", "Camera", ["from side", "cowboy shot"]),
      // A tag that the fixtures' keyword search matches nowhere.
      group("g-4", "Unmatched", [NO_MATCH])],
    rating: "safe" as const,
    characters: [
      { id: "c-1", name: "Silver", tags: "1girl, silver hair", weight: 1.2, extra: `smile, ${LONG_TAG}`, tag_groups: [group("g-3", "White shirt", ["white shirt", "red ribbon", LONG_TAG])] },
      { id: "c-2", name: "Kuro", tags: "1girl, black hair", weight: 0.9, extra: "angry" },
    ],
  },
});

let unmocked: string[] = [];
let jobQueries: URLSearchParams[] = [];

interface Box { x: number; y: number; width: number; height: number }

async function box(locator: Locator): Promise<Box> {
  const value = await locator.boundingBox();
  if (value === null) throw new Error("not rendered");
  return value;
}

function overlaps(a: Box, b: Box): boolean {
  return a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;
}

function inside(inner: Box, outer: Box): boolean {
  return inner.x >= outer.x - 0.5 && inner.y >= outer.y - 0.5
    && inner.x + inner.width <= outer.x + outer.width + 0.5 && inner.y + inner.height <= outer.y + outer.height + 0.5;
}

test.beforeEach(async ({ page, baseURL }) => {
  if (baseURL === undefined) throw new Error("The Playwright config must set baseURL");
  unmocked = await mockApi(page, new URL(baseURL).origin, { finished });
  jobQueries = [];
  page.on("request", (request) => {
    const url = new URL(request.url());
    if (request.method() === "GET" && url.pathname === "/jobs") jobQueries.push(url.searchParams);
  });
  await page.goto("/");
  await openAllJobs(page);
  await expect(page.getByRole("heading", { name: "Waifu Studio" })).toBeVisible();
  await expect(page.getByRole("region", { name: "All jobs grid" }).locator(".gallery-tile")).toHaveCount(12);
  await page.waitForLoadState("networkidle");
});

test.afterEach(() => {
  expect(unmocked, "every request is a dev server asset or has a fixture").toEqual([]);
});

async function press(locator: Locator, touch: boolean): Promise<void> {
  if (touch) await locator.tap();
  else await locator.click();
}

/**
 * Every tile's prompt line, where shown, lies inside its open button, one line cut with an ellipsis,
 * clear of the checkbox and More actions, and the tiles of a row are as wide and as tall as each other.
 */
async function expectLinesFit(page: Page, shown: boolean): Promise<void> {
  const tiles = page.getByRole("region", { name: "All jobs grid" }).locator(".gallery-tile");
  const rows = new Map<number, Box[]>();
  for (let index = 0; index < await tiles.count(); index++) {
    const tile = tiles.nth(index);
    const action = await box(tile.locator(".gallery-tile-action"));
    const line = tile.locator(".gallery-tile-prompt");
    if (!shown) {
      await expect(line).toBeHidden();
    } else {
      await expect(line).toBeVisible();
      const lineBox = await box(line);
      expect(inside(lineBox, action), `tile ${index}: the line lies inside the tile`).toBe(true);
      const style = await line.evaluate((element) => {
        const computed = getComputedStyle(element);
        return { overflow: computed.textOverflow, wrap: computed.whiteSpace, cut: element.scrollWidth > element.clientWidth, lineHeight: parseFloat(computed.lineHeight) };
      });
      expect(style, `tile ${index}: one line cut with an ellipsis`).toMatchObject({ overflow: "ellipsis", wrap: "nowrap", cut: true });
      expect(lineBox.height).toBeLessThanOrEqual(style.lineHeight + 1);
      // The caption's state, above the line, stays where it was.
      const caption = await box(tile.locator(".gallery-tile-caption"));
      expect(caption.y + caption.height).toBeLessThanOrEqual(lineBox.y + 0.5);
      for (const control of [".gallery-tile-checkbox", ".gallery-tile-menu"]) {
        expect(overlaps(lineBox, await box(tile.locator(control))), `tile ${index}: the line is clear of ${control}`).toBe(false);
      }
    }
    const row = rows.get(Math.round(action.y)) ?? [];
    row.push(action);
    rows.set(Math.round(action.y), row);
  }
  for (const row of rows.values()) {
    for (const tile of row) {
      expect(Math.abs(tile.width - row[0]!.width)).toBeLessThan(1);
      expect(Math.abs(tile.height - row[0]!.height)).toBeLessThan(1);
    }
  }
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(page.viewportSize()!.width);
}

test.describe("the tiles' prompt line at 1440x900 with a mouse", () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  test("shows one line under each caption, cut with an ellipsis inside the tile", async ({ page }) => {
    await page.getByRole("region", { name: "All jobs grid" }).locator(".gallery-tile").first().hover();
    await expectLinesFit(page, true);
  });
});

test.describe("the tiles' prompt line at 390x844 by touch", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

  test("fits 2 and 3 phone columns and is left out of 4, without pushing the controls or breaking the grid", async ({ page }) => {
    await page.getByRole("button", { name: "Select", exact: true }).tap();
    for (const columns of [2, 3, 4]) {
      await page.getByRole("radiogroup", { name: "Columns" }).getByText(String(columns), { exact: true }).tap();
      const grid = page.getByRole("region", { name: "All jobs grid" });
      await expect(grid).toHaveAttribute("data-columns", String(columns));
      const width = (await box(grid.locator(".gallery-tile").first())).width;
      // Below 100 px a tile has no room for the line, which is the case with 4 columns only.
      expect(width < 100, `a tile is ${width} px wide with ${columns} columns`).toBe(columns === 4);
      await expectLinesFit(page, columns !== 4);
    }
  });
});

const runs = [
  { name: "1440x900 with a mouse", use: { viewport: { width: 1440, height: 900 } }, touch: false },
  { name: "390x844 by touch", use: { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true }, touch: true },
];

for (const run of runs) {
  test.describe(`the viewer's settings at ${run.name}`, () => {
    test.use(run.use);

    test("the longer settings wrap inside the details, which scroll to Copy settings and the actions", async ({ page }) => {
      await press(page.getByRole("region", { name: "All jobs grid" }).locator(".gallery-tile-action").first(), run.touch);
      const viewer = page.getByRole("dialog", { name: "Image viewer" });
      if (run.touch) await viewer.getByRole("button", { name: "Details" }).tap();
      const parameters = viewer.getByLabel("Generation parameters");
      await expect(parameters).toContainText("Weight for Silver: 1.2");
      const panel = run.touch ? viewer.locator(".gallery-viewer__sheet") : viewer.locator('[aria-label="Details"]');
      const panelBox = await box(panel);
      // Nothing in the details is wider than the panel: long values wrap.
      expect(await parameters.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
      const rows = parameters.locator(":scope > *");
      for (let index = 0; index < await rows.count(); index++) {
        const row = await box(rows.nth(index));
        expect(row.x, `row ${index}`).toBeGreaterThanOrEqual(panelBox.x - 0.5);
        expect(row.x + row.width, `row ${index}`).toBeLessThanOrEqual(panelBox.x + panelBox.width + 0.5);
      }
      const copy = viewer.getByRole("button", { name: "Copy settings" });
      await expect(copy).toBeInViewport();
      // The details scroll inside their panel to the last action, which stays inside it.
      const reuse = viewer.getByRole("button", { name: "Reuse settings" });
      await reuse.scrollIntoViewIfNeeded();
      expect(inside(await box(reuse), await box(panel))).toBe(true);
      await expect(reuse).toBeInViewport();
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(page.viewportSize()!.width);
    });

    test("a click on the preset closes the viewer and searches for that preset, with focus in the search box by mouse and on the results by touch", async ({ page }) => {
      await page.getByRole("searchbox", { name: "Search prompts and tags" }).fill("cat");
      await page.getByRole("searchbox", { name: "Search prompts and tags" }).press("Enter");
      await expect.poll(() => jobQueries.at(-1)?.get("q")).toBe("cat");
      await press(page.getByRole("region", { name: "All jobs grid" }).locator(".gallery-tile-action").first(), run.touch);
      const viewer = page.getByRole("dialog", { name: "Image viewer" });
      if (run.touch) await viewer.getByRole("button", { name: "Details" }).tap();
      const preset = viewer.getByRole("button", { name: "anime, search jobs with this preset" });
      await expect(preset).toBeInViewport();
      await press(preset, run.touch);
      await expect(viewer).toBeHidden();
      await expect.poll(() => jobQueries.at(-1)?.toString()).toBe("limit=24&preset=anime");
      // A touch screen would raise its keyboard over the results in the search box, so the results take focus.
      if (run.touch) await expect(page.getByRole("region", { name: "All jobs grid" })).toBeFocused();
      else await expect(page.getByRole("searchbox", { name: "Search prompts and tags" })).toBeFocused();
      await expect(page.getByRole("searchbox", { name: "Search prompts and tags" })).toHaveValue("");
      await expect(page.getByRole("button", { name: "Remove filter Preset: anime" })).toBeVisible();
    });
  });
}

test.describe("a tag's keyword search at 1440x900 with a mouse", () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  test("a click on a group's tag closes the viewer and searches by keyword for it in place of the preset searched before", async ({ page }) => {
    await page.getByRole("searchbox", { name: "Search prompts and tags" }).fill("cat");
    await page.getByRole("searchbox", { name: "Search prompts and tags" }).press("Enter");
    await expect.poll(() => jobQueries.at(-1)?.get("q")).toBe("cat");
    const grid = page.getByRole("region", { name: "All jobs grid" });
    await grid.locator(".gallery-tile-action").first().click();
    const viewer = page.getByRole("dialog", { name: "Image viewer" });
    await viewer.getByRole("button", { name: "anime, search jobs with this preset" }).click();
    await expect.poll(() => jobQueries.at(-1)?.toString()).toBe("limit=24&preset=anime");
    await grid.locator(".gallery-tile-action").first().click();
    // The tag is a link inside its group's line, which stays within the details.
    const tag = viewer.getByRole("button", { name: "blue sky, search by keyword", exact: true });
    await expect(tag).toHaveText("blue sky");
    await expect(tag).toBeInViewport();
    expect(inside(await box(tag), await box(viewer.locator('[aria-label="Details"]')))).toBe(true);
    // A tag too long for the panel wraps, and every line of it starts at its left edge, not centred.
    const long = viewer.getByRole("button", { name: `${LONG_TAG}, search by keyword`, exact: true }).first();
    const wrap = await long.evaluate((element) => {
      const range = document.createRange();
      range.selectNodeContents(element);
      const left = element.getBoundingClientRect().left + parseFloat(getComputedStyle(element).paddingLeft);
      const lines = Array.from(range.getClientRects());
      return { align: getComputedStyle(element).textAlign, lines: lines.length, offsets: lines.map(line => Math.round(line.left - left)) };
    });
    expect(wrap.align).toBe("left");
    expect(wrap.lines).toBeGreaterThan(1);
    expect(wrap.offsets.every(offset => Math.abs(offset) <= 1), `line offsets ${wrap.offsets.join(", ")}`).toBe(true);
    await tag.click();
    await expect(viewer).toBeHidden();
    await expect.poll(() => jobQueries.at(-1)?.toString()).toBe("limit=24&q=blue+sky");
    const searchBox = page.getByRole("searchbox", { name: "Search prompts and tags" });
    await expect(searchBox).toBeFocused();
    await expect(searchBox).toHaveValue("blue sky");
    await expect(page.getByRole("button", { name: "Remove filter Preset: anime" })).toHaveCount(0);
  });
});

test.describe("a tag's keyword search that finds nothing at 390x844 by touch", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

  test("announces that nothing matches and leaves focus on Clear filters, without the on-screen keyboard's search box", async ({ page }) => {
    await page.getByRole("region", { name: "All jobs grid" }).locator(".gallery-tile-action").first().tap();
    const viewer = page.getByRole("dialog", { name: "Image viewer" });
    await viewer.getByRole("button", { name: "Details" }).tap();
    const tag = viewer.getByRole("button", { name: `${NO_MATCH}, search by keyword`, exact: true });
    await tag.scrollIntoViewIfNeeded();
    await tag.tap();
    await expect(viewer).toBeHidden();
    await expect.poll(() => jobQueries.at(-1)?.toString()).toBe(`limit=24&q=${NO_MATCH}`);
    // One status, kept in the gallery, says it once; the no-match state shows the same words to the eye.
    await expect(page.getByRole("status").filter({ hasText: "No images match these filters." })).toHaveCount(1);
    await expect(page.locator(".gallery-no-match-status")).toHaveText("No images match these filters.");
    await expect(page.locator(".gallery-main p", { hasText: "No images match these filters." })).toBeVisible();
    const clear = page.getByRole("button", { name: "Clear filters" });
    await expect(clear).toBeFocused();
    await expect(clear).toBeInViewport();
    await expect(page.getByRole("searchbox", { name: "Search prompts and tags" })).not.toBeFocused();
  });
});
