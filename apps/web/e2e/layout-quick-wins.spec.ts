import { expect, test, type Locator, type Page } from "@playwright/test";
import { activeJobs, categoryContrastTagGroups, finishedJobs, mockApi, openAllJobs } from "./fixtures";

type Viewport = { width: number; height: number };
type Box = { x: number; y: number; width: number; height: number };

let unmocked: string[] = [];

test.beforeEach(async ({ page, baseURL }) => {
  if (baseURL === undefined) throw new Error("The Playwright config must set baseURL");
  const needsCategoryContrastFixtures = test.info().titlePath.some((title) => title.startsWith("dark text contrast"));
  unmocked = await mockApi(page, new URL(baseURL).origin, {
    active: activeJobs(3),
    finished: finishedJobs(3),
    ...(needsCategoryContrastFixtures ? { tagGroups: categoryContrastTagGroups } : {}),
  });
  await page.goto("/");
  await openAllJobs(page);
  await expect(page.getByRole("heading", { name: "Waifu Studio" })).toBeVisible();
  await page.waitForLoadState("networkidle");
});

test.afterEach(() => {
  expect(unmocked, "every request is a dev server asset or has a fixture").toEqual([]);
});

async function box(locator: Locator): Promise<Box> {
  const result = await locator.boundingBox();
  if (result === null) throw new Error("control has no layout box");
  return result;
}

async function expectHeightAtLeast(locator: Locator, height = 36): Promise<void> {
  const bounds = await box(locator);
  const label = await locator.getAttribute("aria-label") ?? await locator.textContent() ?? "";
  expect(bounds.height, label).toBeGreaterThanOrEqual(height);
}

async function expectInside(locator: Locator, viewport: Viewport): Promise<void> {
  const bounds = await box(locator);
  expect(bounds.x).toBeGreaterThanOrEqual(0);
  expect(bounds.y).toBeGreaterThanOrEqual(0);
  expect(bounds.x + bounds.width).toBeLessThanOrEqual(viewport.width + 0.5);
  expect(bounds.y + bounds.height).toBeLessThanOrEqual(viewport.height + 0.5);
}

async function expectOneLine(locator: Locator): Promise<void> {
  const layout = await locator.evaluate((element) => {
    const range = document.createRange();
    const text = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
    const tops = new Set<number>();
    while (text.nextNode()) {
      if (!(text.currentNode.textContent ?? "").trim()) continue;
      range.selectNodeContents(text.currentNode);
      for (const rect of range.getClientRects()) if (rect.width > 0) tops.add(Math.round(rect.top));
    }
    return tops.size;
  });
  if (layout > 0) expect(layout, await locator.innerText()).toBe(1);
}

async function expectNoHorizontalOverflow(page: Page, viewport: Viewport): Promise<void> {
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(viewport.width);
}

async function contrast(locator: Locator): Promise<{ ratio: number; foreground: string; background: string }> {
  return locator.evaluate((element) => {
    const channels = (value: string): [number, number, number, number] => {
      const parts = value.match(/[\d.]+/g)?.map(Number) ?? [];
      return [parts[0] ?? 0, parts[1] ?? 0, parts[2] ?? 0, parts[3] ?? 1];
    };
    const ancestors: Element[] = [];
    for (let node: Element | null = element; node !== null; node = node.parentElement) ancestors.push(node);
    let background = [255, 255, 255];
    for (let index = ancestors.length - 1; index >= 0; index -= 1) {
      const [red, green, blue, alpha] = channels(getComputedStyle(ancestors[index]!).backgroundColor);
      background = [red, green, blue].map((channel, channelIndex) =>
        channel * alpha + background[channelIndex]! * (1 - alpha));
    }
    const foreground = channels(getComputedStyle(element).color).slice(0, 3);
    const luminance = (rgb: number[]) => rgb.map((channel) => channel / 255).map((channel) =>
      channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4)
      .reduce((sum, channel, index) => sum + channel * [0.2126, 0.7152, 0.0722][index]!, 0);
    const [light, dark] = [luminance(foreground), luminance(background)].sort((left, right) => right - left);
    return {
      ratio: (light + 0.05) / (dark + 0.05),
      foreground: `rgb(${foreground.join(", ")})`,
      background: `rgb(${background.map(Math.round).join(", ")})`,
    };
  });
}

async function expectReadable(label: string, locator: Locator): Promise<void> {
  await expect(locator).toBeVisible();
  const measured = await contrast(locator);
  expect(measured.ratio, `${label}: ${measured.foreground} on ${measured.background}`).toBeGreaterThanOrEqual(4.5);
}

async function openCreateDrawer(page: Page): Promise<Locator> {
  const viewport = page.viewportSize();
  if (viewport !== null && viewport.width >= 1024) return page.locator('[data-layout-column="form"]');
  const drawer = page.getByRole("dialog", { name: /Create image|建立圖片/ });
  if (!(await drawer.isVisible())) await page.getByTestId("open-create-drawer").click();
  await expect(drawer).toBeVisible();
  let previous: Box | null = null;
  await expect.poll(async () => {
    const bounds = await drawer.boundingBox();
    if (bounds === null) return false;
    const stable = previous !== null
      && Math.abs(bounds.x - previous.x) < 0.5
      && Math.abs(bounds.y - previous.y) < 0.5
      && Math.abs(bounds.width - previous.width) < 0.5
      && Math.abs(bounds.height - previous.height) < 0.5;
    previous = bounds;
    return stable;
  }).toBe(true);
  return drawer;
}

for (const viewport of [
  { width: 1440, height: 900 },
  { width: 390, height: 844 },
]) {
  const phone = viewport.width < 600;
  test.describe(`dark text contrast at ${viewport.width}x${viewport.height}`, () => {
    test.use({ viewport, locale: "en-US", ...(phone ? { hasTouch: true, isMobile: true } : {}) });

    test("dimmed text, viewer links, outline badges and required marks reach 4.5:1", async ({ page }) => {
      const tileState = page.locator(".gallery-grid .gallery-tile-caption .mantine-Text-root").last();
      await expectReadable("job tile caption", tileState);

      await page.locator(".gallery-view-tab--favorites").click();
      const pageHint = page.getByText("Select the heart on an image you like to keep it here. Your most recent images are below.", { exact: true });
      await expectReadable("page guidance", pageHint);
      await openAllJobs(page);

      await page.locator(".gallery-grid .gallery-tile-action").first().click();
      const viewer = page.getByRole("dialog", { name: "Image viewer" });
      await expect(viewer).toBeVisible();
      if (phone) await viewer.getByRole("button", { name: "Info", exact: true }).click();
      const presetLink = viewer.locator(".gallery-viewer__search").first();
      await expectReadable(phone ? "viewer preset link on phone sheet" : "viewer preset link on desktop", presetLink);
      await page.keyboard.press("Escape");
      await expect(viewer).toBeHidden();

      const drawer = await openCreateDrawer(page);
      const required = drawer.locator(".mantine-InputWrapper-required").first();
      await expectReadable("required asterisk", required);

      await drawer.getByTestId("btn-open-character-drawer").click();
      const characterDrawer = page.getByRole("dialog").filter({ has: page.getByTestId("btn-create-character") });
      await expect(characterDrawer).toBeVisible();
      const modelBadge = characterDrawer.getByText("Model: none", { exact: true });
      await expectReadable("Model: none violet outline badge", modelBadge);
      const characterBadges = characterDrawer.locator('.mantine-Badge-root[data-variant="outline"]');
      await expect(characterBadges).toHaveCount(3);
      for (const badge of await characterBadges.all()) {
        await expectReadable(`character outline badge ${await badge.innerText()}`, badge);
      }
      await characterDrawer.getByTestId("btn-edit-character-character-1").click();
      const characterEditor = page.getByRole("dialog", { name: "Edit character card" });
      await expect(characterEditor).toBeVisible();
      const paletteOutline = characterEditor.locator('button[data-testid^="tag-btn-"][data-variant="outline"]').first();
      await expectReadable("Moe Palette outline button", paletteOutline);
      await characterEditor.locator(".mantine-Modal-close").click();
      await expect(characterEditor).toBeHidden();
      await characterDrawer.locator(".mantine-Drawer-close").click();
      await expect(characterDrawer).toBeHidden();

      await drawer.getByTestId("btn-toggle-tag-groups").click();
      const tagGroupsDrawer = page.getByRole("dialog", { name: "Tag groups" });
      await expect(tagGroupsDrawer).toBeVisible();
      const groupToggle = tagGroupsDrawer.locator('[data-testid^="prompt-entry-group-toggle-"]').first();
      await expect(groupToggle).toBeVisible();
      await groupToggle.click();
      const categoryBadges = tagGroupsDrawer.getByTestId("tag-group-category-badge");
      await expect(categoryBadges).toHaveCount(categoryContrastTagGroups.length);
      const measuredColors = await categoryBadges.evaluateAll((badges) =>
        badges.map((badge) => badge.getAttribute("data-category-color")).sort());
      expect(measuredColors).toEqual([
        "blue", "cyan", "grape", "gray", "green", "indigo", "lime", "orange", "pink", "teal", "violet", "yellow",
      ]);
      for (const group of categoryContrastTagGroups) {
        const button = tagGroupsDrawer.getByTestId(`tag-group-${group.id}`);
        await expect(button).toBeVisible();
        await expectReadable(`${group.category} outline badge unselected`, button.getByTestId("tag-group-category-badge"));
      }
      for (const group of categoryContrastTagGroups) {
        const button = tagGroupsDrawer.getByTestId(`tag-group-${group.id}`);
        await button.click();
        await expect(button).toHaveAttribute("aria-pressed", "true");
        await expectReadable(`${group.category} outline badge selected`, button.getByTestId("tag-group-category-badge"));
      }
      const search = tagGroupsDrawer.getByTestId("tag-group-search");
      for (const group of categoryContrastTagGroups) {
        await search.fill(group.name);
        const option = page.getByTestId(`tag-group-search-option-${group.id}`);
        await expect(option).toBeVisible();
        await expect(option).toHaveAttribute("data-category-highlighted", "");
        await expectReadable(
          `${group.category} outline badge in highlighted search result`,
          option.getByTestId("tag-group-search-category"),
        );
      }
      await search.fill("");
      const categoryBadge = tagGroupsDrawer.locator('.mantine-Badge-root[data-variant="outline"]')
        .filter({ hasText: "Lighting" }).first();
      await expectReadable("Lighting category outline badge in the selector", categoryBadge);
      await tagGroupsDrawer.getByTestId("btn-manage-tag-groups").click();
      const manageDialog = page.getByRole("dialog", { name: /Manage tag groups|管理標籤群組/ });
      await expect(manageDialog).toBeVisible();
      const groupBadges = manageDialog.getByTestId("tag-group-item-group-1")
        .locator('.mantine-Badge-root[data-variant="outline"]');
      await expect(groupBadges).toHaveCount(2);
      for (const badge of await groupBadges.all()) {
        await expectReadable(`tag group outline badge ${await badge.innerText()}`, badge);
      }
    });
  });
}

const locales = [
  { locale: "en-US", name: "English" },
  { locale: "zh-TW", name: "Traditional Chinese" },
] as const;

for (const viewport of [
  { width: 768, height: 1024 },
  { width: 1023, height: 768 },
  { width: 390, height: 844 },
]) {
  const phone = viewport.width < 600;
  for (const language of locales) {
    test.describe(`touch targets at ${viewport.width}x${viewport.height} in ${language.name}`, () => {
      test.use({
        viewport,
        locale: language.locale,
        hasTouch: true,
        ...(phone ? { isMobile: true } : {}),
      });

      test("Create drawers, the queue popover and viewer controls are at least 36 px without overflow", async ({ page }) => {
        expect(await page.evaluate(() => matchMedia("(hover: none), (pointer: coarse)").matches)).toBe(true);
        const drawer = await openCreateDrawer(page);
        await expectInside(drawer, viewport);
        const formTargets = [
          drawer.locator(".mantine-Drawer-close").first(),
          drawer.getByTestId("size-chip").first(),
          drawer.getByTestId("btn-open-character-drawer"),
          drawer.getByTestId("btn-toggle-tag-groups"),
        ];
        for (const target of formTargets) {
          await expectHeightAtLeast(target);
          await expectOneLine(target);
        }
        await expectNoHorizontalOverflow(page, viewport);

        await drawer.getByTestId("btn-open-character-drawer").click();
        const characterDrawer = page.getByRole("dialog").filter({ has: page.getByTestId("btn-create-character") });
        await expect(characterDrawer).toBeVisible();
        const characterClose = characterDrawer.locator(".mantine-Drawer-close");
        const addDraft = characterDrawer.getByTestId("btn-add-draft-character");
        await expectHeightAtLeast(characterClose);
        await expectHeightAtLeast(addDraft);
        await expectOneLine(addDraft);
        await characterDrawer.getByTestId("character-toggle-character-1").click();
        await characterClose.click();
        await expect(characterDrawer).toBeHidden();
        // With a card in slot A, slot B offers an unsaved character.
        const slotDraft = drawer.getByTestId("character-add-draft-B");
        await expectHeightAtLeast(slotDraft);
        await expectOneLine(slotDraft);
        await slotDraft.click();
        const characterEditor = page.getByRole("dialog").filter({ has: page.getByTestId("btn-apply-draft") });
        await expect(characterEditor).toBeVisible();
        const editorClose = characterEditor.locator(".mantine-Modal-close");
        await expectHeightAtLeast(editorClose);
        await editorClose.click();
        await expect(characterEditor).toBeHidden();
        await expect(drawer).toBeVisible();

        await drawer.getByTestId("btn-toggle-tag-groups").click();
        const tagGroupsDrawer = page.getByRole("dialog", { name: /Tag groups|標籤組/ });
        await expect(tagGroupsDrawer).toBeVisible();
        const tagGroupsClose = tagGroupsDrawer.locator(".mantine-Drawer-close");
        await expectHeightAtLeast(tagGroupsClose);
        await tagGroupsClose.click();
        await expect(tagGroupsDrawer).toBeHidden();
        await expect(drawer).toBeVisible();
        await expectNoHorizontalOverflow(page, viewport);
        await drawer.locator(".mantine-Drawer-close").first().click();
        await expect(drawer).toBeHidden();

        const badge = page.getByTestId("queue-badge");
        await badge.tap();
        const popover = page.getByRole("dialog", { name: /Active jobs|進行中的工作/ });
        await expect(popover).toBeVisible();
        await expectInside(popover, viewport);
        const batchCancel = popover.locator(".studio-queue-popover__head button").first();
        const rowCancel = popover.locator("[data-popover-row] button").first();
        const checkbox = popover.locator(".mantine-Checkbox-input").first();
        for (const target of [batchCancel, rowCancel]) {
          await expectHeightAtLeast(target);
          await expectOneLine(target);
        }
        await expectHeightAtLeast(checkbox);
        await expectNoHorizontalOverflow(page, viewport);
        await page.keyboard.press("Escape");
        await expect(popover).toBeHidden();

        await page.locator(".gallery-grid .gallery-tile-action").first().click();
        const viewer = page.getByRole("dialog", { name: /Image viewer|圖片檢視器/ });
        await expect(viewer).toBeVisible();
        await expectHeightAtLeast(viewer.locator(".mantine-Modal-close"));
        const viewerControls = viewer.locator(
          ".gallery-viewer__actions .mantine-Button-root, .gallery-viewer__nav .mantine-Button-root",
        );
        await expect(viewerControls).toHaveCount(7);
        for (const target of await viewerControls.all()) {
          await expectHeightAtLeast(target);
          await expectOneLine(target);
        }
        await page.keyboard.press("Escape");
        await expect(viewer).toBeHidden();
        await expectNoHorizontalOverflow(page, viewport);
      });
    });
  }
}

test.describe("desktop mouse targets at 1440x900", () => {
  test.use({ viewport: { width: 1440, height: 900 }, locale: "en-US" });

  test("compact controls keep their mouse sizes", async ({ page }) => {
    const size = page.getByTestId("size-chip").first();
    const add = page.getByTestId("btn-open-character-drawer");
    const tagGroups = page.getByTestId("btn-toggle-tag-groups");
    expect((await box(size)).height).toBe(26);
    // Add is a 28 px secondary button (see the Create form layout spec), Tag groups a 36 px row like the other collapsible rows.
    expect((await box(add)).height).toBe(28);
    expect((await box(tagGroups)).height).toBe(36);

    // With a card in slot A, slot B offers an unsaved character.
    await add.click();
    const characterDrawer = page.getByRole("dialog").filter({ has: page.getByTestId("btn-create-character") });
    await characterDrawer.getByTestId("character-toggle-character-1").click();
    await characterDrawer.locator(".mantine-Drawer-close").click();
    await expect(characterDrawer).toBeHidden();
    expect((await box(page.getByTestId("character-add-draft-B"))).height).toBe(22);

    await page.getByTestId("queue-badge").click();
    const popover = page.getByRole("dialog", { name: "Active jobs" });
    await expect(popover).toBeVisible();
    expect((await box(popover.locator(".studio-queue-popover__head button").first())).height).toBe(30);
    expect((await box(popover.locator("[data-popover-row] button").first())).height).toBe(30);
    expect((await box(popover.locator(".mantine-Checkbox-input").first())).height).toBe(24);
    await page.keyboard.press("Escape");

    await page.locator(".gallery-grid .gallery-tile-action").first().click();
    const viewer = page.getByRole("dialog", { name: "Image viewer" });
    await expect(viewer).toBeVisible();
    expect((await box(viewer.locator(".mantine-Modal-close"))).height).toBe(28);
    for (const control of await viewer.locator(".gallery-viewer__actions .mantine-Button-root, .gallery-viewer__nav .mantine-Button-root").all()) {
      expect((await box(control)).height).toBe(30);
    }
  });
});

for (const viewport of [
  { width: 320, height: 568 },
  { width: 360, height: 740 },
  { width: 390, height: 844 },
]) {
  for (const language of locales) {
    test.describe(`generating badge at ${viewport.width}x${viewport.height} in ${language.name}`, () => {
      test.use({ viewport, locale: language.locale, hasTouch: true, isMobile: true });

      test("queued and running state labels are not clipped", async ({ page }) => {
        const labels = page.locator(".gallery-generating .gallery-tile-drawn");
        await expect(labels).toHaveCount(3);
        const measurements = await labels.evaluateAll((elements) => elements.map((element) => {
          const badge = element.closest<HTMLElement>(".mantine-Badge-root")!;
          const tileImage = element.closest<HTMLElement>(".gallery-tile-image")!;
          const labelBox = badge.querySelector<HTMLElement>(".mantine-Badge-label")!;
          const before = getComputedStyle(element, "::before");
          const state = element.getAttribute("data-label") ?? "";
          const probe = document.createElement("span");
          probe.textContent = state;
          probe.style.font = before.font;
          probe.style.letterSpacing = before.letterSpacing;
          probe.style.textTransform = before.textTransform;
          probe.style.whiteSpace = "nowrap";
          probe.style.position = "fixed";
          probe.style.left = "-10000px";
          probe.style.visibility = "hidden";
          document.body.append(probe);
          const textWidth = probe.getBoundingClientRect().width;
          probe.remove();
          return {
            state,
            scrollWidth: labelBox.scrollWidth,
            clientWidth: labelBox.clientWidth,
            textWidth,
            labelBoxWidth: labelBox.getBoundingClientRect().width,
            tileWidth: tileImage.getBoundingClientRect().width,
            badgeWidth: badge.getBoundingClientRect().width,
          };
        }));
        const expectedStates = language.locale === "en-US"
          ? ["queued", "queued", "running"]
          : ["排隊中", "排隊中", "生成中"];
        expect(measurements.map(({ state }) => state).sort()).toEqual(expectedStates.sort());
        expect(measurements.filter(({ scrollWidth, clientWidth }) => scrollWidth > clientWidth)).toEqual([]);
        expect(measurements.filter(({ textWidth, labelBoxWidth }) => textWidth > labelBoxWidth)).toEqual([]);
        expect(measurements.map(({ state, tileWidth, badgeWidth }) => ({ state, margin: tileWidth - badgeWidth }))
          .filter(({ margin }) => margin < 3)).toEqual([]);
      });
    });
  }
}
