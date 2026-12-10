import { expect, test, type Locator } from "@playwright/test";
import type { components } from "../src/api/schema";
import { finishedJobs, mockApi, networkSettled, openAllJobs } from "./fixtures";
import { ANALYSIS, PAGE_FIXTURES } from "./reverse-tags.fixture";

type Schemas = components["schemas"];

// The owner's D6 rule: below 48em, without hover or with a coarse pointer, every control is a 36 px target. Each surface the
// walkthrough measured short is opened by touch at both sizes and every control in it is measured.
const IMAGE = decodeURIComponent(new URL("../../../docs/images/studio-phone.png", import.meta.url).pathname);
const phone = { width: 390, height: 844 };
const tablet = { width: 1024, height: 768 };
const TARGET = 36;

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
const OPEN = "done-3 succeeded, anime · 1girl, smile, view details";
const createdAt = "2026-10-01T00:00:00Z";
const tagGroups: Schemas["TagGroup"][] = [
  ["group-mood", "My favourite quiet mood", "my favourite mood"],
  ["group-street", "Evening festival street", "scene"],
].map(([id, name, category]) => ({
  id: id!, name: name!, kind: "style", category: category!, group: "", description: "", tags: ["paper lanterns"], created_at: createdAt, updated_at: createdAt,
}));
const modelRows = [
  { filename: "verified-model.safetensors", kind: "checkpoint", state: "verified" },
  { filename: "missing-model.safetensors", kind: "lora", state: "missing", needed: true },
  { filename: "downloading.safetensors", kind: "vae", state: "downloading", operation: "download", bytes_done: 1024 ** 3, total: 7 * 1024 ** 3 },
].map((row) => ({
  size: 7 * 1024 ** 3, license: "CreativeML Open RAIL++-M License", source_url: "https://models.example.test/source",
  needed: false, needs_token: false, downloadable: true, bytes_done: null, total: null, reason: null, ...row,
}));

/**
 * The controls in `root` that a finger could miss, by name and size: a visible control shorter than 36 px, or narrower
 * than that unless it is a link or a menu item, which are as wide as their words or their menu. The number steppers are
 * judged on their width alone, since two of them share a field. A chip's label is its target; its input has no size.
 */
async function shortControls(root: Locator, selector = "button, a[href], [role=tab], [role=checkbox], [role=menuitem], .mantine-SegmentedControl-label, .mantine-Chip-label, .mantine-NumberInput-control"): Promise<string[]> {
  return root.evaluate((element, [query, target]) => {
    const problems: string[] = [];
    for (const control of Array.from(element.querySelectorAll<HTMLElement>(query as string))) {
      const style = getComputedStyle(control);
      const box = control.getBoundingClientRect();
      if (box.width === 0 || box.height === 0 || style.visibility === "hidden") continue;
      const width = Math.round(box.width);
      const height = Math.round(box.height);
      const name = (control.textContent ?? control.getAttribute("aria-label") ?? "").trim().slice(0, 30);
      if (control.classList.contains("mantine-NumberInput-control")) {
        if (width < (target as number)) problems.push(`stepper is ${width}×${height}`);
        continue;
      }
      const wordWide = control.matches("a[href], [role=menuitem]");
      if (height < (target as number) || (!wordWide && width < (target as number))) problems.push(`${control.tagName.toLowerCase()} "${name}" is ${width}×${height}`);
    }
    return problems;
  }, [selector, TARGET] as const);
}

let unmocked: string[] = [];

test.afterEach(() => {
  expect(unmocked, "every request is a dev server asset or has a fixture").toEqual([]);
});

for (const viewport of [phone, tablet]) {
  test.describe(`touch targets by touch at ${viewport.width}x${viewport.height}`, () => {
    test.use({ viewport, hasTouch: true, isMobile: true });

    test.describe("the viewer, the mask editor, the Extend dialog and the Undo notice", () => {
      test.beforeEach(async ({ page, baseURL }) => {
        if (baseURL === undefined) throw new Error("The Playwright config must set baseURL");
        unmocked = await mockApi(page, new URL(baseURL).origin, { finished: finishedJobs(3) });
        await page.route(/\/presets(\?.*)?$/, (route) => route.fulfill({ json: [PRESET] }));
        // Moving to the trash is answered as the api answers it.
        await page.route(/\/jobs\/[^/]+\/trash$/, (route) => route.fulfill({ status: 200, json: { ...finishedJobs(3)[0]!, trashed_at: "2026-11-15T00:00:00Z" } }));
        await page.route("**/jobs/batch", async (route) => {
          const request = route.request().postDataJSON() as { action: string; ids: string[] };
          await route.fulfill({ status: 200, json: { results: request.ids.map((id) => ({ id, status: "ok", job: { ...finishedJobs(3)[0]!, id, trashed_at: "2026-11-15T00:00:00Z" } })) } });
        });
        await page.goto("/");
        await openAllJobs(page);
        await expect(page.getByRole("heading", { name: "Waifu Studio" })).toBeVisible();
        await networkSettled(page);
      });

      test("the Undo notice's Undo and Close", async ({ page }) => {
        const grid = page.getByRole("region", { name: "All jobs grid" });
        await grid.getByRole("button", { name: "More actions for job done-3" }).click();
        await page.getByRole("menu").getByRole("menuitem", { name: /^Move (job )?to trash/ }).click();
        const toast = page.locator(".undo-toast");
        await expect(toast).toContainText("1 job moved to the trash");
        expect(await shortControls(toast, "button")).toEqual([]);
      });

      test("the viewer's details controls", async ({ page }) => {
        await page.getByRole("button", { name: OPEN, exact: true }).click();
        const viewer = page.getByRole("dialog", { name: "Image viewer" });
        const handle = viewer.getByRole("button", { name: "Details", exact: true });
        await expect(viewer.getByRole("button", { name: "Retouch image 1" })).toBeVisible();
        if (await handle.isVisible()) await handle.click();
        await expect(viewer.getByRole("button", { name: "Reuse settings" }).first()).toBeVisible();
        const details = viewer.locator(".gallery-viewer__sheet-body, [aria-label=Details]").last();
        // The tags and the preset in the settings are links inside running text, which the target rule leaves at their line height.
        const controls = "button:not(.gallery-viewer__search), a[href], [role=tab], [role=checkbox], .mantine-Chip-label";
        // The album chips are the details' targets too: the fixtures hold albums, so there are some to measure.
        expect(await details.locator(".mantine-Chip-label").count()).toBeGreaterThan(0);
        expect(await shortControls(details, controls)).toEqual([]);
      });

      test("the mask editor and the Extend dialog", async ({ page }) => {
        await page.getByRole("button", { name: OPEN, exact: true }).click();
        const viewer = page.getByRole("dialog", { name: "Image viewer" });
        const handle = viewer.getByRole("button", { name: "Details", exact: true });
        if (await handle.isVisible() && await handle.getAttribute("aria-expanded") === "false") await handle.click();
        await viewer.getByRole("button", { name: "Retouch image 1" }).click();
        // The question Retouch asks first: its three buttons are as large as the other dialogs'.
        const question = page.getByRole("dialog", { name: "How do you want to retouch this image?" });
        await expect(question).toBeVisible();
        expect(await shortControls(question)).toEqual([]);
        await question.getByRole("button", { name: "Paint mask", exact: true }).click();
        const editor = page.getByRole("dialog", { name: "Paint mask" });
        await expect(editor).toBeVisible();
        expect(await shortControls(editor)).toEqual([]);
        const slider = editor.locator(".retouch-editor__slider").first();
        expect(Math.round((await slider.boundingBox())!.height)).toBeGreaterThanOrEqual(TARGET);
        await editor.getByRole("button", { name: "Cancel", exact: true }).click();
        await expect(editor).toBeHidden();

        // Retouch from the viewer shows the form: beside the gallery, or in the Create drawer on a phone.
        const block = page.getByTestId("retouch-block");
        await expect(block).toBeVisible();
        await block.getByTestId("extend-image").click();
        const extend = page.getByRole("dialog", { name: "Extend image" });
        await expect(extend.getByTestId("extend-size")).toContainText("832");
        expect(await shortControls(extend)).toEqual([]);
        const steppers = extend.locator(".mantine-NumberInput-control");
        expect(await steppers.count()).toBeGreaterThan(0);
        for (const stepper of await steppers.all()) {
          const stepperBox = (await stepper.boundingBox())!;
          expect(Math.round(stepperBox.width)).toBeGreaterThanOrEqual(TARGET);
          expect(Math.round(stepperBox.height)).toBeGreaterThanOrEqual(24);
        }
      });
    });

    test.describe("Reverse tags, the tag-group dialogs and the Models drawer", () => {
      test("Reverse tags", async ({ page, baseURL }) => {
        if (baseURL === undefined) throw new Error("The Playwright config must set baseURL");
        unmocked = await mockApi(page, new URL(baseURL).origin, PAGE_FIXTURES);
        await page.route("**/tags/analyze", (route) => route.fulfill({ status: 200, json: ANALYSIS }));
        await page.goto("/");
        await openAllJobs(page);
        await expect(page.getByRole("heading", { name: "Waifu Studio" })).toBeVisible();
        await page.waitForLoadState("networkidle");
        const bar = page.locator("header.studio-topbar");
        const direct = bar.getByRole("button", { name: "Reverse tags" });
        if (await direct.isVisible()) await direct.click();
        else {
          await bar.getByRole("button", { name: "More" }).click();
          await page.getByRole("menuitem", { name: "Reverse tags" }).click();
        }
        const drawer = page.getByRole("dialog", { name: "Reverse tags" });
        await expect(drawer).toBeVisible();
        const chooser = page.waitForEvent("filechooser");
        await drawer.getByRole("button", { name: "Choose image" }).click();
        await (await chooser).setFiles(IMAGE);
        await expect(drawer.getByRole("button", { name: /Copy tags/ })).toBeVisible();
        expect(await shortControls(drawer)).toEqual([]);
      });

      test("the Move dialog", async ({ page, baseURL }) => {
        if (baseURL === undefined) throw new Error("The Playwright config must set baseURL");
        unmocked = await mockApi(page, new URL(baseURL).origin, { tagGroups });
        await page.goto("/");
        await openAllJobs(page);
        await expect(page.getByRole("heading", { name: "Waifu Studio" })).toBeVisible();
        await networkSettled(page);
        const create = page.getByTestId("open-create-drawer");
        if (await create.isVisible()) await create.click();
        await page.getByTestId("btn-toggle-tag-groups").click();
        await page.getByTestId("btn-manage-tag-groups").click();
        await page.getByTestId("btn-manage-categories").click();
        const categories = page.getByRole("dialog", { name: "Manage categories" });
        expect(await shortControls(categories)).toEqual([]);
        await categories.getByTestId("btn-move-category-my favourite mood").click();
        const move = page.getByRole("dialog", { name: "Move groups to another category" });
        await expect(move).toBeVisible();
        expect(await shortControls(move)).toEqual([]);
      });

      test("the Models drawer", async ({ page, baseURL }) => {
        if (baseURL === undefined) throw new Error("The Playwright config must set baseURL");
        unmocked = await mockApi(page, new URL(baseURL).origin);
        await page.route("**/models", (route) => route.fulfill({ json: { helper: "reachable", busy: false, models: modelRows } }));
        await page.goto("/");
        await openAllJobs(page);
        await expect(page.getByRole("heading", { name: "Waifu Studio" })).toBeVisible();
        await page.waitForLoadState("networkidle");
        const direct = page.getByRole("banner").getByRole("button", { name: "Models", exact: true });
        if (await direct.isVisible()) await direct.click();
        else {
          await page.getByRole("banner").getByRole("button", { name: "More" }).click();
          await page.getByRole("menuitem", { name: "Models" }).click();
        }
        const drawer = page.getByRole("dialog", { name: "Models" });
        await expect(drawer.getByText("verified-model.safetensors").first()).toBeVisible();
        const links = drawer.getByRole("link", { name: "Source" });
        expect(await links.count()).toBeGreaterThan(0);
        for (const link of await links.all()) expect(Math.round((await link.boundingBox())!.height)).toBeGreaterThanOrEqual(TARGET);
        expect(await shortControls(drawer)).toEqual([]);
      });
    });
  });
}

test.describe("the phone gallery's column switch and narrow tiles", () => {
  test.use({ viewport: phone, hasTouch: true, isMobile: true });

  test("the 2, 3 and 4 buttons are 36 px, and a tile's controls at 4 columns are no smaller than 32 px at 390 px", async ({ page, baseURL }) => {
    if (baseURL === undefined) throw new Error("The Playwright config must set baseURL");
    unmocked = await mockApi(page, new URL(baseURL).origin, { finished: finishedJobs(12) });
    await page.goto("/");
    await openAllJobs(page);
    await expect(page.getByRole("heading", { name: "Waifu Studio" })).toBeVisible();
    await networkSettled(page);
    const columns = page.getByRole("radiogroup", { name: /Columns/ });
    expect(await shortControls(columns, ".mantine-SegmentedControl-label")).toEqual([]);
    await columns.getByText("4", { exact: true }).click();
    const tile = page.getByRole("region", { name: "All jobs grid" }).locator(".gallery-tile").first();
    for (const control of await tile.locator(":scope > :is(.gallery-tile-menu, .gallery-tile-album)").all()) {
      const box = (await control.boundingBox())!;
      expect(Math.round(box.width)).toBeGreaterThanOrEqual(32);
      expect(Math.round(box.height)).toBeGreaterThanOrEqual(32);
    }
  });
});
