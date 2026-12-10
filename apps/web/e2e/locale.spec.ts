import { expect, test, type Locator, type Page } from "@playwright/test";
import { albumWith, finishedJobs, mockApi, networkSettled, NO_MATCH, openAlbum, openAlbums, openAllJobs, openTrash, trashedJobs, viewTab, viewTabs } from "./fixtures";

interface Viewport {
  width: number;
  height: number;
}

// The desktop layout and the phone layout, where Chinese labels have the least room.
const viewports: Viewport[] = [
  { width: 1440, height: 900 },
  { width: 390, height: 844 },
];

const albumName = "Portraits from the summer evening festival";
const finished = finishedJobs(24);

let unmocked: string[] = [];

// A Taiwan browser language: the page starts in Traditional Chinese without a stored choice.
test.use({ locale: "zh-TW" });

test.beforeEach(async ({ page, baseURL }) => {
  if (baseURL === undefined) throw new Error("The Playwright config must set baseURL");
  unmocked = await mockApi(page, new URL(baseURL).origin, {
    finished,
    trashed: trashedJobs(3),
    albums: [albumWith("album-long", albumName, finished), albumWith("album-short", "Sketches", [])],
  });
  await page.goto("/");
  await openAllJobs(page);
  await expect(page.getByRole("heading", { name: "Waifu Studio" })).toBeVisible();
  await expect(page.getByRole("button", { name: "載入更多" })).toBeVisible();
  await networkSettled(page);
  expect(await page.evaluate(() => document.documentElement.lang)).toBe("zh-Hant");
});

test.afterEach(() => {
  expect(unmocked, "every request is a dev server asset or has a fixture").toEqual([]);
});

/**
 * Finds Chinese characters inside `scope` that are cut off or that overlap other Chinese text.
 * Each visible Chinese character is measured on its own, so a user's long Latin album name may end
 * at a button's edge while the built-in words beside it must stay whole. A character whose box
 * leaves an ancestor that clips (overflow hidden or clip, as a button's label does) is cut off; the
 * walk stops at the first ancestor that scrolls, because what it hides can be scrolled into view.
 * Two characters of different text nodes whose boxes intersect overlap. Only the part of a character
 * that the scrolling ancestors clipping it show is compared: those on its containing-block chain, so
 * none for a fixed box, and for an absolutely positioned one only those from its containing block up.
 * Text in a box of 1 px or less, a label kept for assistive technology only, is not shown and is skipped.
 */
async function labelProblems(scope: Locator): Promise<string[]> {
  return scope.evaluate((root: HTMLElement) => {
    const chinese = /[㐀-鿿]/;
    const problems = new Set<string>();
    const scrolls = (element: HTMLElement) => {
      const style = getComputedStyle(element);
      return [style.overflowX, style.overflowY].some((value) => value === "auto" || value === "scroll");
    };
    // The scrolling ancestors that clip what `start` holds in its own flow: an ancestor clips a box only
    // when it contains that box's containing block, so the walk follows the containing blocks up,
    // by `offsetParent` past an absolutely positioned box, and stops at a fixed one.
    const clippingScrollers = (start: HTMLElement): HTMLElement[] => {
      const found = scrolls(start) ? [start] : [];
      for (let element: HTMLElement | null = start; element !== null;) {
        const position: string = getComputedStyle(element).position;
        if (position === "fixed") break;
        const next: Element | null = position === "absolute" ? element.offsetParent : element.parentElement;
        element = next instanceof HTMLElement ? next : null;
        if (element !== null && scrolls(element)) found.push(element);
      }
      return found;
    };
    const boxes: { node: Text; text: string; rect: { left: number; top: number; right: number; bottom: number } }[] = [];
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    while (walker.nextNode()) {
      const node = walker.currentNode as Text;
      const content = node.textContent ?? "";
      const text = content.trim();
      const parent = node.parentElement;
      if (!chinese.test(text) || parent === null || !parent.checkVisibility({ visibilityProperty: true })) continue;
      // A label kept for assistive technology only sits in a 1 px clipped box; it is not shown.
      const shown = parent.getBoundingClientRect();
      if (shown.width <= 1 && shown.height <= 1) continue;
      for (let offset = 0; offset < content.length; offset++) {
        if (!chinese.test(content[offset]!)) continue;
        const range = document.createRange();
        range.setStart(node, offset);
        range.setEnd(node, offset + 1);
        const rect = range.getBoundingClientRect();
        if (rect.width === 0 || rect.height === 0) continue;
        // A scrolling ancestor that clips the character shows only the part inside it, so only that part
        // can overlap anything; a character scrolled wholly out of one overlaps nothing.
        const visible = { left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom };
        for (const scroller of clippingScrollers(parent)) {
          const bounds = scroller.getBoundingClientRect();
          visible.left = Math.max(visible.left, bounds.left);
          visible.top = Math.max(visible.top, bounds.top);
          visible.right = Math.min(visible.right, bounds.right);
          visible.bottom = Math.min(visible.bottom, bounds.bottom);
        }
        if (visible.right > visible.left && visible.bottom > visible.top) boxes.push({ node, text, rect: visible });
        for (let ancestor: HTMLElement | null = parent; ancestor !== null; ancestor = ancestor.parentElement) {
          const style = getComputedStyle(ancestor);
          if ([style.overflowX, style.overflowY].some((value) => value === "auto" || value === "scroll")) break;
          const clipsX = ["hidden", "clip"].includes(style.overflowX);
          const clipsY = ["hidden", "clip"].includes(style.overflowY);
          if (!clipsX && !clipsY) continue;
          const bounds = ancestor.getBoundingClientRect();
          const cutX = clipsX && (rect.left < bounds.left - 1 || rect.right > bounds.right + 1);
          const cutY = clipsY && (rect.top < bounds.top - 1 || rect.bottom > bounds.bottom + 1);
          if (cutX || cutY) {
            problems.add(`“${text}” is cut off by ${ancestor.className || ancestor.tagName}`);
            break;
          }
        }
      }
    }
    for (let first = 0; first < boxes.length; first++) {
      for (let second = first + 1; second < boxes.length; second++) {
        if (boxes[first]!.node === boxes[second]!.node) continue;
        const a = boxes[first]!.rect;
        const b = boxes[second]!.rect;
        const overlapX = Math.min(a.right, b.right) - Math.max(a.left, b.left);
        const overlapY = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
        if (overlapX > 1 && overlapY > 1) problems.add(`“${boxes[first]!.text}” overlaps “${boxes[second]!.text}”`);
      }
    }
    return [...problems];
  });
}

async function expectInsideViewport(locator: Locator, viewport: Viewport): Promise<void> {
  const value = await locator.boundingBox();
  if (value === null) throw new Error("not rendered");
  expect(value.x).toBeGreaterThanOrEqual(0);
  expect(value.y).toBeGreaterThanOrEqual(0);
  expect(value.x + value.width).toBeLessThanOrEqual(viewport.width + 0.5);
  expect(value.y + value.height).toBeLessThanOrEqual(viewport.height + 0.5);
}

// Model lock rows with long file names, every kind, and each state that shows extra text.
const modelRows = [
  { filename: "anime-illustration-xl-v3.5-official-release.safetensors", kind: "checkpoint", state: "missing", needed: true, needs_token: true, downloadable: true },
  { filename: "vae-fp16-fix.safetensors", kind: "vae", state: "downloading", operation: "download", bytes_done: 3 * 1024 ** 3, total: 7 * 1024 ** 3 },
  { filename: "4x-sharp-upscaler.pth", kind: "upscaler", state: "downloading", operation: "verify", bytes_done: 1024 ** 3, total: 2 * 1024 ** 3 },
  { filename: "broken-download.safetensors", kind: "other", state: "failed", reason: "not_enough_space" },
  { filename: "Detail Tweaker for summer festival portraits.safetensors", kind: "lora", state: "wrong_size", downloadable: false },
  { filename: "verified-model.safetensors", kind: "checkpoint", state: "verified" },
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

// A status with the backend down, unknown values and missing files, so every remedy shows.
const brokenStatus = {
  backend: { backend_version: null, pytorch_version: null, queue: null, reachable: false, devices: [] },
  deployment: {
    default: "anime-illustration",
    presets: [{
      name: "anime-illustration",
      model: "anime-illustration-xl-v3.5-official-release.safetensors",
      model_present: false,
      loras: [
        { name: "Detail Tweaker for summer festival portraits.safetensors", present: false },
        { name: "soft-light.safetensors", present: null },
      ],
    }],
  },
};

const reachableStatus = {
  backend: {
    backend_version: "0.3.40",
    pytorch_version: "2.6.0+cu124",
    queue: { running: 1, pending: 12 },
    reachable: true,
    devices: [{ name: "cuda:0 NVIDIA GeForce RTX 4090 : cudaMallocAsync", vram_free: 20 * 1024 ** 3, vram_total: 24 * 1024 ** 3 }],
  },
  deployment: {
    default: "anime-illustration",
    presets: [{ name: "anime-illustration", model: "anime-illustration-xl.safetensors", model_present: true, loras: [{ name: "soft-light.safetensors", present: true }] }],
  },
};

async function mockModelsAndStatus(page: Page, status: unknown): Promise<void> {
  await page.route("**/models", (route) => route.fulfill({ json: { helper: "stale", busy: false, models: modelRows } }));
  await page.route("**/models/*/download", (route) => route.fulfill({ status: 403, json: { detail: "forbidden", code: "forbidden" } }));
  await page.route("**/status", (route) => route.fulfill({ json: status }));
}

function drawerContent(page: Page, title: string): Locator {
  return page.getByRole("dialog", { name: title });
}

/**
 * Scrolls a drawer back to its top: the drawer's header stays in place as its body scrolls, so
 * text scrolled under the header would read as overlapping it.
 */
async function scrollToTop(drawer: Locator): Promise<void> {
  await drawer.evaluate((element: HTMLElement) => {
    element.scrollTop = 0;
  });
}

/**
 * Neither the page nor the drawer scrolls sideways. The drawer clips and scrolls its own content,
 * so a too-wide line widens the drawer's scroll area, not the page.
 */
async function expectNoSidewaysScroll(page: Page, drawer: Locator, viewport: Viewport): Promise<void> {
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(viewport.width);
  const { scrollWidth, clientWidth } = await drawer.evaluate((element: HTMLElement) => ({
    scrollWidth: element.scrollWidth,
    clientWidth: element.clientWidth,
  }));
  expect(scrollWidth).toBeLessThanOrEqual(clientWidth);
}

async function openFromTopBar(page: Page, name: string): Promise<void> {
  const direct = page.getByRole("banner").getByRole("button", { name, exact: true });
  if (await direct.isVisible()) {
    await direct.click();
    return;
  }
  // Below 48em Models and System are in the More menu.
  await page.getByRole("button", { name: "更多", exact: true }).click();
  await page.getByRole("menuitem", { name }).click();
}

const createdAt = "2026-10-01T00:00:00Z";

// Cards with long names and tags, one bound to the long-named album, and one without settings.
const characterCards = [
  {
    id: "card-long", name: "Rikka Takanashi from the summer evening festival", prompt_tags:
      "silver hair, very long hair, twin drills, heterochromia, blue eyes, red eyes, cat ears, choker, mole under eye",
    seed: 1234567890, preset: "anime-illustration", album_id: "album-long", created_at: createdAt, updated_at: createdAt,
  },
  { id: "card-plain", name: "Aoi", prompt_tags: "", seed: null, preset: null, album_id: null, created_at: createdAt, updated_at: createdAt },
];

// Groups in standard and custom categories, a Chinese description, pack groups with rules, and pack errors.
const tagGroupRows = [
  ["group-street", "Evening festival street with paper lanterns", "style", "scene", "Festival", "只在夜景使用，白天會偏暗。"],
  ["group-mood", "My favourite quiet mood", "style", "my favourite mood", "", ""],
  ["group-ink", "Ink wash", "style", "art_style", "", ""],
  ["group-blur", "Blur and artifact fix", "negative", "quality", "", ""],
].map(([id, name, kind, category, group, description]) => ({
  id, name, kind, category, group, description, tags: ["paper lanterns", "night market"], created_at: createdAt, updated_at: createdAt,
}));
const packModules = {
  modules: [
    ["coat", "Long wool coat with fur trim", "outfit", "Outer layers for winter festivals", "one"],
    ["scarf", "Knitted scarf", "outfit", "Outer layers for winter festivals", "one"],
    ["low", "Low angle", "composition", "Camera angles", "many"],
    ["run", "Running through the crowd", "action", "Motion", null],
  ].map(([id, name, category, group, pick]) => ({
    id: `pack:festival:${id}`, name, label: "", group_label: "", description: "", kind: "style", category, group, pick,
    pack: "festival", pack_title: "Festival outfits and motion", tags: [`${name} tag`.toLowerCase()], source: "pack",
  })),
  errors: [
    { path: "packs/broken-festival-pack.json", message: "unknown field 'lanterns'" },
    { path: "packs/old.json", message: "invalid group" },
  ],
  error_count: 5,
};

/** Answers the cards, groups and packs above, and reloads, because the form loads cards as it starts. */
async function mockCharactersAndTagGroups(page: Page): Promise<void> {
  await page.route(/\/characters(\?.*)?$/, (route) => route.fulfill({ json: characterCards }));
  await page.route(/\/tag-groups(\?.*)?$/, (route) => route.fulfill({ json: tagGroupRows }));
  await page.route(/\/prompt-modules(\?.*)?$/, (route) => route.fulfill({ json: packModules }));
  await page.reload();
  // The page opens on Favorites again.
  await openAllJobs(page);
  await expect(page.getByRole("heading", { name: "Waifu Studio" })).toBeVisible();
  await networkSettled(page);
}

// A preset with every optional part, so the form shows its image input, content control, LoRA line and Retouch.
const fullPreset = {
  name: "anime-illustration-xl-summer-festival",
  workflow: "anime",
  model: "anime-illustration-xl-v3.5-official-release.safetensors",
  license: "CreativeML Open RAIL++-M License",
  source_url: "https://example.test/anime",
  style_tags: ["masterpiece", "best quality", "paper lanterns"],
  negative_tags: ["low quality", "extra fingers"],
  rating: {
    safe: { style: ["general"], negative: ["nsfw", "explicit"] },
    sensitive: { style: ["sensitive"], negative: ["explicit"] },
  },
  loras: [{
    name: "Detail Tweaker for summer festival portraits.safetensors",
    license: "CreativeML Open RAIL-M",
    source_url: "https://example.test/lora",
    strength_model: 0.8,
    strength_clip: 0.6,
  }],
  params: { steps: 28, cfg: 5, width: 832, height: 1216 },
  size: { width: { default: 832, min: 64, max: 2048 }, height: { default: 1216, min: 64, max: 2048 } },
  img2img: { workflow: "anime-img2img", denoise: { default: 0.65, min: 0.2, max: 0.9 }, params: { steps: 28 } },
  inpaint: { workflow: "anime-inpaint", denoise: { default: 0.65, min: 0.2, max: 0.8 }, params: { steps: 28 } },
  default: true,
};

/** Answers the preset above; the reload in mockCharactersAndTagGroups makes the form read it. */
async function mockFullPreset(page: Page): Promise<void> {
  await page.route(/\/presets(\?.*)?$/, (route) => route.fulfill({ json: [fullPreset] }));
}

/** The long-named card in slot A and a nameless unsaved character in slot B. */
async function fillBothSlots(page: Page): Promise<void> {
  await page.getByTestId("btn-open-character-drawer").click();
  const drawer = dialogWith(page, "btn-create-character");
  await drawer.getByTestId("character-toggle-card-long").click();
  await drawer.getByRole("button", { name: "關閉", exact: true }).first().click();
  await expect(drawer).toBeHidden();
  await page.getByTestId("character-add-draft-B").click();
  await page.getByTestId("btn-apply-draft").click();
  await expect(page.getByTestId("character-draft-edit-B")).toHaveText("未儲存的角色");
}

/** The generate form: beside the gallery at 1440 px, inside the Create drawer on a phone. */
async function openForm(page: Page): Promise<void> {
  const create = page.getByTestId("open-create-drawer");
  if (await create.isVisible()) await create.click();
}

/** A dialog holding the element with this test id. */
function dialogWith(page: Page, testId: string): Locator {
  return page.getByRole("dialog").filter({ has: page.getByTestId(testId) }).last();
}

/** The dialog's own box does not scroll sideways, and neither does the page. */
async function expectNoSidewaysOverflow(page: Page, dialog: Locator, viewport: Viewport): Promise<void> {
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(viewport.width);
  const { scrollWidth, clientWidth } = await dialog.evaluate((element: HTMLElement) => ({
    scrollWidth: element.scrollWidth,
    clientWidth: element.clientWidth,
  }));
  expect(scrollWidth).toBeLessThanOrEqual(clientWidth);
}

/**
 * Measures each part on its own after scrolling it into view, so a part the dialog scrolled under
 * its sticky header is not read as overlapping the title.
 */
async function partProblems(parts: Locator): Promise<string[]> {
  const problems: string[] = [];
  for (const part of await parts.all()) {
    await part.scrollIntoViewIfNeeded();
    problems.push(...await labelProblems(part));
  }
  return problems;
}

function gallery(page: Page): Locator {
  return page.locator(".gallery-area");
}

function selectionBar(page: Page): Locator {
  return page.getByRole("group", { name: "選取動作" });
}

/** The Albums page, once its tab has opened it. */
function albumList(page: Page): Locator {
  return page.locator(".gallery-album-page");
}

for (const viewport of viewports) {
  test.describe(`Traditional Chinese at ${viewport.width}x${viewport.height}`, () => {
    test.use({ viewport });

    test("the gallery's toolbar, album list and tiles show no cut-off or overlapping labels", async ({ page }) => {
      await expect(gallery(page).getByRole("heading", { name: "圖庫" })).toBeVisible();
      await expect(viewTab(page, "全部工作")).toBeVisible();
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(viewport.width);
      expect(await labelProblems(gallery(page))).toEqual([]);
      await page.getByRole("button", { name: "選取", exact: true }).click();
      await expect(page.getByRole("button", { name: "結束選取" })).toBeVisible();
      expect(await labelProblems(gallery(page).locator(".gallery-toolbar"))).toEqual([]);
    });

    test("the gallery search, its Filters panel, the chips and the Unfiled view show no cut-off or overlapping labels", async ({ page }) => {
      const toolbar = gallery(page).locator(".gallery-toolbar");
      await expect(toolbar.getByRole("searchbox", { name: "搜尋提示詞與標籤" })).toBeVisible();
      await toolbar.locator(".gallery-toolbar-filters").click();
      const panel = viewport.width < 768 ? page.locator(".gallery-filters-sheet .mantine-Drawer-content") : page.locator(".gallery-filters-panel");
      await expect(panel).toBeVisible();
      await expectInsideViewport(panel, viewport);
      await panel.getByLabel("提示詞", { exact: true }).fill("1girl");
      await panel.getByLabel("提示詞", { exact: true }).press("Enter");
      await panel.getByText("擴圖", { exact: true }).click();
      await panel.getByLabel("內容分級", { exact: true }).selectOption("unrestricted");
      await panel.getByLabel("開始日期", { exact: true }).fill("2026-02-30");
      await panel.getByLabel("開始日期", { exact: true }).press("Enter");
      await expect(panel.getByRole("alert")).toHaveText("請以 YYYY-MM-DD 格式輸入 1970 年（含）以後的日期。");
      await expectNoSidewaysOverflow(page, panel, viewport);
      expect(await partProblems(panel.locator("label, .mantine-SegmentedControl-root, [role='alert'], .mantine-Text-root, button"))).toEqual([]);
      await page.keyboard.press("Escape");
      await expect(panel).toBeHidden();
      const chips = gallery(page).getByRole("group", { name: "已套用的篩選條件" });
      await expect(chips.locator(".gallery-filter-chip")).toHaveCount(3);
      expect(await labelProblems(chips)).toEqual([]);
      expect(await labelProblems(toolbar)).toEqual([]);
      await chips.getByRole("button", { name: "全部清除" }).click();
      await viewTab(page, "未加入相簿").click();
      await expect(gallery(page).getByRole("region", { name: "未加入相簿的圖片" }).locator(".gallery-tile")).toHaveCount(24);
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(viewport.width);
      expect(await labelProblems(viewTabs(page))).toEqual([]);
      await toolbar.getByRole("searchbox", { name: "搜尋提示詞與標籤" }).fill(NO_MATCH);
      await toolbar.getByRole("searchbox", { name: "搜尋提示詞與標籤" }).press("Enter");
      await expect(gallery(page).locator("p", { hasText: "沒有符合篩選條件的圖片。" })).toBeVisible();
      await expect(gallery(page).getByRole("status").filter({ hasText: "沒有符合篩選條件的圖片。" })).toHaveCount(1);
      expect(await labelProblems(gallery(page).locator(".gallery-main"))).toEqual([]);
    });

    test("the selection bar and the Add to album picker show no cut-off or overlapping labels", async ({ page }) => {
      await page.getByRole("button", { name: "選取", exact: true }).click();
      await page.getByRole("button", { name: "done-24 已完成，anime · 1girl, smile，檢視詳細資料", exact: true }).click();
      const bar = selectionBar(page);
      await expect(bar).toContainText("已選取 1 項");
      await expectInsideViewport(bar, viewport);
      expect(await labelProblems(bar)).toEqual([]);
      await bar.getByRole("button", { name: "加入相簿…" }).click();
      const menu = page.getByRole("dialog", { name: "加入相簿" });
      await expect(menu).toBeVisible();
      await expectInsideViewport(menu, viewport);
      expect(await labelProblems(menu)).toEqual([]);
    });

    test("an album's selection bar, with the album's long name, shows no cut-off or overlapping labels", async ({ page }) => {
      await openAlbum(page, albumName);
      await page.getByRole("button", { name: "選取", exact: true }).click();
      await page.getByRole("button", { name: "檢視工作 done-24 的第 1 張圖片", exact: true }).click();
      const bar = selectionBar(page);
      await expect(bar.getByRole("button", { name: `移出「${albumName}」` })).toBeVisible();
      await expectInsideViewport(bar, viewport);
      expect(await labelProblems(bar)).toEqual([]);
      expect(await labelProblems(gallery(page))).toEqual([]);
    });

    test("the album options menu and the rename dialog show no cut-off or overlapping labels", async ({ page }) => {
      await openAlbums(page);
      await albumList(page).getByRole("button", { name: "「Sketches」的相簿選項" }).click();
      const menu = page.getByRole("menu", { name: "「Sketches」的相簿選項" });
      await expect(menu).toBeVisible();
      await expectInsideViewport(menu, viewport);
      await expect(menu.getByRole("menuitem")).toHaveText(["重新命名", "刪除相簿"]);
      expect(await labelProblems(menu)).toEqual([]);
      await menu.getByRole("menuitem", { name: "重新命名" }).click();
      const dialog = page.getByRole("dialog", { name: "重新命名相簿" });
      await expect(dialog.getByLabel("相簿名稱")).toHaveValue("Sketches");
      await expectInsideViewport(dialog, viewport);
      expect(await labelProblems(dialog)).toEqual([]);
    });

    test("the Trash view and its delete confirmation show no cut-off or overlapping labels", async ({ page }) => {
      await openTrash(page);
      await expect(gallery(page)).toContainText("工作會在垃圾桶保留 30 天");
      expect(await labelProblems(gallery(page))).toEqual([]);
      await page.getByRole("button", { name: "清空垃圾桶" }).click();
      const dialog = page.getByRole("dialog", { name: "要清空垃圾桶嗎？" });
      await expect(dialog.getByRole("button", { name: "永久刪除 3 個工作" })).toBeVisible();
      await expectInsideViewport(dialog, viewport);
      expect(await labelProblems(dialog)).toEqual([]);
    });

    test("the image viewer's header, controls and details show no cut-off or overlapping labels", async ({ page }) => {
      await page.getByRole("button", { name: "done-24 已完成，anime · 1girl, smile，檢視詳細資料", exact: true }).click();
      const viewer = page.getByRole("dialog", { name: "圖片檢視器" });
      await expect(viewer.getByRole("img", { name: "工作 done-24 生成的第 1 張圖片" })).toBeVisible();
      const handle = viewer.getByRole("button", { name: "詳細資料", exact: true });
      if (await handle.isVisible()) {
        expect(await labelProblems(viewer)).toEqual([]);
        await handle.click();
        await expect(handle).toHaveAttribute("aria-expanded", "true");
      }
      await expect(viewer.getByText("設定", { exact: true })).toBeVisible();
      for (const name of ["100%", "資訊", "關閉", "沿用設定", "移到垃圾桶"]) {
        const control = viewer.getByLabel("圖片檢視器內容").getByRole("button", { name, exact: true });
        // On a phone the lower actions are reached by scrolling the details sheet.
        await control.scrollIntoViewIfNeeded();
        await expectInsideViewport(control, viewport);
      }
      expect(await labelProblems(viewer)).toEqual([]);
      // Zoomed to 100%, the button reads 符合視窗 and the header still fits.
      await viewer.getByLabel("圖片檢視器內容").getByRole("button", { name: "100%", exact: true }).click();
      const fit = viewer.getByLabel("圖片檢視器內容").getByRole("button", { name: "符合視窗", exact: true });
      await expectInsideViewport(fit, viewport);
      expect(await viewer.getByRole("group", { name: "圖片畫布" }).evaluate((canvas) => document.getElementById(canvas.getAttribute("aria-describedby") ?? "")?.textContent)).toBe("縮放 100%");
      expect(await labelProblems(viewer)).toEqual([]);
    });

    test("the Models drawer's token prompt, helper notice, table and action error show no cut-off or overlapping labels", async ({ page }) => {
      await mockModelsAndStatus(page, reachableStatus);
      await openFromTopBar(page, "模型");
      const drawer = drawerContent(page, "模型");
      await expect(drawer.getByRole("region", { name: "已鎖定的模型" })).toBeVisible();
      await expect(drawer).toContainText("輔助程式與 api 服務讀取的模型鎖定檔不同。");
      await expect(drawer).toContainText("驗證中");
      await expectInsideViewport(drawer.getByRole("button", { name: "清除權杖" }), viewport);
      await expectNoSidewaysScroll(page, drawer, viewport);
      expect(await labelProblems(drawer)).toEqual([]);

      // Download needs a reachable helper.
      await page.route("**/models", (route) => route.fulfill({ json: { helper: "reachable", busy: false, models: modelRows } }));
      await drawer.getByRole("button", { name: "重新整理" }).click();
      await expect(drawer).not.toContainText("輔助程式與 api 服務讀取的模型鎖定檔不同。");
      await drawer.getByLabel("管理員權杖").fill("x".repeat(24));
      await drawer.getByRole("button", { name: `下載 ${modelRows[0]!.filename}` }).click();
      const error = drawer.getByRole("alert").filter({ hasText: "操作失敗" });
      await expect(error).toContainText("管理員權杖遭拒，或這個頁面的主機或來源網址不在允許清單中。");
      await expectInsideViewport(error.getByRole("button", { name: "關閉模型錯誤訊息" }), viewport);
      await scrollToTop(drawer);
      expect(await labelProblems(drawer)).toEqual([]);
    });

    test("the System status drawer with a reachable backend shows no cut-off or overlapping labels", async ({ page }) => {
      await mockModelsAndStatus(page, reachableStatus);
      await openFromTopBar(page, "系統");
      const drawer = drawerContent(page, "系統狀態");
      await expect(drawer).toContainText("佇列：生成中 1 個工作，排隊中 12 個工作");
      await expect(drawer).toContainText("可用 20.0 / 24.0 GiB");
      await expectNoSidewaysScroll(page, drawer, viewport);
      await drawer.getByRole("button", { name: "重新整理" }).scrollIntoViewIfNeeded();
      await expectInsideViewport(drawer.getByRole("button", { name: "重新整理" }), viewport);
      await scrollToTop(drawer);
      expect(await labelProblems(drawer)).toEqual([]);
    });

    test("the System status drawer with missing files and their remedies shows no cut-off or overlapping labels", async ({ page }) => {
      await mockModelsAndStatus(page, brokenStatus);
      await openFromTopBar(page, "系統");
      const drawer = drawerContent(page, "系統狀態");
      await expect(drawer).toContainText("ComfyUI 無法連線");
      await expect(drawer.getByRole("button", { name: "開啟「模型」來下載" })).toHaveCount(2);
      await expect(drawer).toContainText("將缺少的模型下載到主機的 models 資料夾：");
      for (const name of ["開啟「模型」來下載", "複製 docker compose ps", "重新整理"]) {
        const control = drawer.getByRole("button", { name, exact: true }).first();
        await control.scrollIntoViewIfNeeded();
        await expectInsideViewport(control, viewport);
      }
      await expectNoSidewaysScroll(page, drawer, viewport);
      await scrollToTop(drawer);
      expect(await labelProblems(drawer)).toEqual([]);
    });

    test("the character drawer, its editor and every palette tab show no cut-off or overlapping labels", async ({ page }) => {
      await mockCharactersAndTagGroups(page);
      await openForm(page);
      await page.getByTestId("btn-open-character-drawer").click();
      const drawer = dialogWith(page, "btn-create-character");
      await expect(drawer.getByTestId("btn-create-character")).toHaveText("新增角色");
      await drawer.getByTestId("character-toggle-card-long").click();
      await expect(drawer.getByTestId("character-selection-count")).toHaveText("已選取 1 個");
      await expect(drawer.getByTestId("character-card-card-long")).toContainText(`相簿：${albumName}`);
      await expect(drawer.getByTestId("character-card-card-plain")).toContainText("種子：隨機");
      await expectNoSidewaysOverflow(page, drawer, viewport);
      expect(await labelProblems(drawer)).toEqual([]);
      // The long Latin name wraps inside its own box instead of running under the Selected badge.
      const toggle = drawer.getByTestId("character-toggle-card-long");
      const name = toggle.locator("p").first();
      await expect(name).toHaveText(characterCards[0]!.name);
      const { scrollWidth, clientWidth } = await name.evaluate((element: HTMLElement) => ({
        scrollWidth: element.scrollWidth,
        clientWidth: element.clientWidth,
      }));
      expect(scrollWidth, "the card name overflows its box").toBeLessThanOrEqual(clientWidth);
      const nameBox = (await name.boundingBox())!;
      const badgeBox = (await toggle.locator(".mantine-Badge-root").first().boundingBox())!;
      expect(nameBox.x + nameBox.width, "the card name reaches under the Selected badge").toBeLessThanOrEqual(badgeBox.x + 0.5);

      await drawer.getByTestId("btn-edit-character-card-long").click();
      const editor = page.getByRole("dialog", { name: "編輯角色卡" });
      await expect(editor.getByTestId("moe-palette")).toBeVisible();
      await expectInsideViewport(editor, viewport);
      await expectNoSidewaysOverflow(page, editor, viewport);
      expect(await labelProblems(editor)).toEqual([]);
      const palette = editor.getByTestId("moe-palette");
      for (const group of ["hair", "face", "character"]) {
        await palette.getByTestId(`group-${group}`).click();
        expect(await partProblems(palette.locator('[data-testid="group-control"], [role="tablist"]'))).toEqual([]);
        for (const tab of await palette.getByRole("tab").all()) {
          await tab.click();
          const panel = palette.getByRole("tabpanel");
          await panel.getByTestId("expand-all").click();
          // Each option shows its translated label with the tag it writes beside it.
          await expect(panel.locator('[data-testid^="tag-original-"]').first()).toBeVisible();
          await expectNoSidewaysOverflow(page, editor, viewport);
          expect(await partProblems(panel.locator(":scope > .mantine-Stack-root > *"))).toEqual([]);
        }
      }
      await expect(palette.getByTestId("tag-btn-eyewear-on-head")).toHaveText("眼鏡架在頭上 eyewear on head");
      for (const name of ["取消", "儲存變更"]) {
        const control = editor.getByRole("button", { name, exact: true });
        await control.scrollIntoViewIfNeeded();
        await expectInsideViewport(control, viewport);
      }
    });

    test("the Tags drawer and its management dialogs show no cut-off or overlapping labels", async ({ page }) => {
      await mockCharactersAndTagGroups(page);
      await openForm(page);
      await page.getByTestId("btn-toggle-tag-groups").click();
      const drawer = dialogWith(page, "tag-group-selector");
      await expect(drawer.getByTestId("prompt-pack-warning")).toContainText("部分提示詞包無法載入（5 個錯誤）");
      await drawer.locator('[data-group-name="Festival"] button').first().click();
      await drawer.getByTestId("tag-group-group-street").click();
      await drawer.locator('[data-group-name="Outer layers for winter festivals"] button').first().click();
      await drawer.getByTestId("tag-group-pack:festival:coat").click();
      await expect(drawer.getByTestId("tag-group-tab-style")).toHaveText("風格（7）· 已選取 2 個");
      await expect(drawer.getByTestId("selected-prompt-entries")).toContainText("Festival：Evening festival street with paper lanterns");
      await expectNoSidewaysOverflow(page, drawer, viewport);
      await scrollToTop(drawer);
      expect(await labelProblems(drawer)).toEqual([]);
      expect(await partProblems(drawer.getByRole("tabpanel").locator('[data-testid^="prompt-category-"]:not([data-testid^="prompt-category-toggle-"])'))).toEqual([]);

      await drawer.getByTestId("btn-manage-tag-groups").click();
      const manage = page.getByRole("dialog", { name: "⚙️ 管理標籤組" });
      await expect(manage.getByTestId("tag-group-item-group-blur")).toContainText("負面畫質");
      await expectInsideViewport(manage, viewport);
      await expectNoSidewaysOverflow(page, manage, viewport);
      expect(await labelProblems(manage)).toEqual([]);
      expect(await partProblems(manage.locator('[data-testid^="tag-group-item-"]'))).toEqual([]);

      await manage.getByTestId("btn-change-category-group-mood").click();
      const menu = page.getByRole("menu");
      await expect(menu.getByRole("menuitem", { name: "人體結構" })).toBeVisible();
      await expectInsideViewport(menu, viewport);
      expect(await labelProblems(menu)).toEqual([]);
      await page.keyboard.press("Escape");

      await manage.getByTestId("btn-manage-categories").click();
      const categories = page.getByRole("dialog", { name: "管理分類" });
      await expect(categories.getByTestId("btn-move-category-my favourite mood")).toHaveText("移動標籤組…");
      await expectInsideViewport(categories, viewport);
      await expectNoSidewaysOverflow(page, categories, viewport);
      expect(await partProblems(categories.locator(".mantine-Modal-body > .mantine-Stack-root > *"))).toEqual([]);

      await categories.getByTestId("btn-move-category-my favourite mood").click();
      const move = page.getByRole("dialog", { name: "將標籤組移到其他分類" });
      await move.getByTestId("input-move-category-target").fill("場景");
      await expect(move.getByTestId("move-category-preview")).toHaveText(
        "1 個標籤組將移到 場景。這會與現有的分類合併。移動後的標籤組會開啟「一次只選一個」。",
      );
      await expectInsideViewport(move, viewport);
      expect(await labelProblems(move)).toEqual([]);
    });

    test("the create form, its preset information and the tag groups drawer's header show no cut-off or overlapping labels", async ({ page }) => {
      await mockFullPreset(page);
      await mockCharactersAndTagGroups(page);
      await openForm(page);
      const form = page.locator("form.generate-panel__form");
      await expect(form.locator("#preset")).toHaveValue(fullPreset.name);
      await fillBothSlots(page);
      for (const toggle of ["toggle-style-tags", "toggle-negative-block", "toggle-image-input", "toggle-settings", "toggle-custom-size"]) {
        await form.getByTestId(toggle).click();
      }
      await expect(form.getByTestId("character-layout-hint")).toContainText("兩個角色共用一個提示詞");
      await expect(form.getByTestId("rating-caption")).toHaveText("正面：general；負面：nsfw, explicit；只會加入標籤，不會過濾內容");
      await expect(form.getByTestId("toggle-settings")).toHaveText("設定種子：隨機 · 28 步");
      await expect(form.getByRole("button", { name: "生成", exact: true })).toBeVisible();
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(viewport.width);
      expect(await partProblems(form.locator(".generate-panel__fields > *, .generate-panel__footer"))).toEqual([]);

      await form.getByTestId("preset-info-button").click();
      const info = page.getByTestId("preset-info-popover");
      await expect(info).toContainText("模型授權：CreativeML Open RAIL++-M License · 模型卡");
      await expectInsideViewport(info, viewport);
      expect(await labelProblems(info)).toEqual([]);
      // Escape would also close the Create drawer on a phone.
      await form.getByTestId("preset-info-button").click();
      await expect(info).toBeHidden();

      await form.getByTestId("btn-toggle-tag-groups").click();
      const drawer = dialogWith(page, "tag-target");
      await expect(drawer.getByTestId("tag-target")).toContainText("共用提示詞");
      await expect(drawer.getByTestId("tag-target")).toContainText("B：未儲存的角色");
      await expectNoSidewaysOverflow(page, drawer, viewport);
      await scrollToTop(drawer);
      expect(await labelProblems(drawer.locator(".mantine-Drawer-header"))).toEqual([]);
      expect(await labelProblems(drawer.getByTestId("tag-target"))).toEqual([]);
      expect(await labelProblems(drawer.getByTestId("tag-target-hint"))).toEqual([]);
    });

    test("the Retouch block, the mask editor and the Extend dialog show no cut-off or overlapping labels", async ({ page }) => {
      await mockFullPreset(page);
      await mockCharactersAndTagGroups(page);
      await page.getByRole("button", { name: "done-24 已完成，anime · 1girl, smile，檢視詳細資料", exact: true }).click();
      const viewer = page.getByRole("dialog", { name: "圖片檢視器" });
      // On a phone the actions are in the details sheet.
      const details = viewer.getByRole("button", { name: "詳細資料", exact: true });
      if (await details.isVisible()) await details.click();
      await viewer.getByRole("button", { name: "修圖（第 1 張）" }).click();

      const question = page.getByRole("dialog", { name: "要怎麼修這張圖片？" });
      await expect(question).toContainText("在要重畫的範圍上繪製遮罩，或往某一側擴圖。");
      await expectInsideViewport(question, viewport);
      expect(await labelProblems(question)).toEqual([]);
      for (const name of ["取消", "擴圖…", "繪製遮罩"]) await expectInsideViewport(question.getByRole("button", { name, exact: true }), viewport);
      await question.getByRole("button", { name: "繪製遮罩", exact: true }).click();

      const editor = page.getByRole("dialog", { name: "繪製遮罩" });
      await expect(editor.getByText("832 × 1216px · 已塗 0.0%")).toBeVisible();
      await expect(editor.getByRole("status")).toHaveText("請先塗抹要修改的區域。");
      await expectInsideViewport(editor, viewport);
      expect(await partProblems(editor.locator(".retouch-editor__toolbar > *"))).toEqual([]);
      expect(await labelProblems(editor.locator(".mantine-Modal-header"))).toEqual([]);
      for (const name of ["取消", "完成"]) await expectInsideViewport(editor.getByRole("button", { name, exact: true }), viewport);
      expect(await labelProblems(editor.locator(".retouch-editor > :last-child"))).toEqual([]);
      await editor.getByRole("button", { name: "取消", exact: true }).click();
      await expect(editor).toBeHidden();

      // Retouch from the viewer already shows the form: beside the gallery, or in the Create drawer on a phone.
      const block = page.getByTestId("retouch-block");
      await expect(block.getByTestId("mask-status")).toHaveText("尚無遮罩");
      await expect(page.getByTestId("generate-disabled-reason")).toHaveText("請繪製遮罩。");
      expect(await partProblems(block.locator(":scope > .mantine-Stack-root > *"))).toEqual([]);

      await block.getByTestId("extend-image").click();
      const extend = page.getByRole("dialog", { name: "擴圖" });
      await expect(extend.getByTestId("extend-size")).toHaveText("目前 832 × 1216 → 1040 × 1216（1.3 MP）");
      await expectInsideViewport(extend, viewport);
      await expectNoSidewaysOverflow(page, extend, viewport);
      expect(await partProblems(extend.locator(".retouch-extend > *"))).toEqual([]);
      for (const name of ["取消", "套用"]) await expectInsideViewport(extend.getByRole("button", { name, exact: true }), viewport);
    });
  });
}

// The check's own rule for what a scrolling box hides, on pages made for it: a header line above a
// scrolling box, and a line inside the box that the box clips, or that escapes it.
test.describe("the label check's clipping by scrolling boxes", () => {
  const layout = (inner: string) => `<!doctype html><html lang="zh-Hant"><body style="margin:0;font:16px/20px sans-serif">
    <div id="case" style="position:relative;width:240px"><div style="height:20px">標題文字</div>
    <div id="scroller" style="height:40px;overflow:auto">${inner}<div style="height:200px"></div></div></div></body></html>`;

  test("compares only the part of a line a scroller that contains it shows, and all of a line that escapes it", async ({ page }) => {
    // Scrolled 10 px, a line in the box lies half above its top edge, under the header line, where
    // the box hides it: no overlap.
    await page.setContent(layout("<div>種子：未提供</div>"));
    await page.evaluate(() => { document.getElementById("scroller")!.scrollTop = 10; });
    expect(await labelProblems(page.locator("#case"))).toEqual([]);
    // A line positioned against the header's container, outside the box, is drawn over the header.
    await page.setContent(layout('<span style="position:absolute;top:0;left:0">浮動文字</span>'));
    await page.evaluate(() => { document.getElementById("scroller")!.scrollTop = 10; });
    expect(await labelProblems(page.locator("#case"))).toEqual(["“標題文字” overlaps “浮動文字”"]);
    // So is a fixed line at the top of the window.
    await page.setContent(layout('<span style="position:fixed;top:0;left:0">固定文字</span>'));
    await page.evaluate(() => { document.getElementById("scroller")!.scrollTop = 10; });
    expect(await labelProblems(page.locator("#case"))).toEqual(["“標題文字” overlaps “固定文字”"]);
  });
});
