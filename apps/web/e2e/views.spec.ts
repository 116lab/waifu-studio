import { expect, test, type Locator, type Page } from "@playwright/test";
import { albumWith, finishedJobs, mockApi, networkSettled, trashedJobs, viewTabs } from "./fixtures";

interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

const finished = finishedJobs(30);
// A name at the api's limit, 64 characters with no space to break at, and a long one that does break.
const unbroken = "W".repeat(64);
const spoken = "Portraits from the summer evening festival by the river, with lanterns";
const names = [spoken, unbroken, ...Array.from({ length: 28 }, (_, index) => `Album ${String(index + 3).padStart(2, "0")}`)];
const albums = names.map((name, index) => albumWith(`album-${index + 1}`, name, finished.slice(index % 6, (index % 6) + (index % 5))));

/** What the page says in each language: the tabs, the menu, the album words and the way back. */
const languages = [
  {
    locale: "en-US", tabs: ["Favorites", "All jobs", "Albums", "Unfiled"], more: "More views", trash: /^Trash \(3\)$/, newAlbum: "New album",
    breadcrumb: "Breadcrumb", root: "Albums", back: "Back to Favorites", count: (n: number) => (n === 1 ? "1 image" : `${n} images`),
    nameLabel: "Album name", save: "Save album", guidance: "No favorites yet.", recent: "Recent images", heart: /^Add image 1 of job done-30 to favorites$/,
  },
  {
    locale: "zh-TW", tabs: ["收藏", "全部工作", "相簿", "未加入相簿"], more: "其他檢視", trash: /^垃圾桶（3）$/, newAlbum: "新增相簿",
    breadcrumb: "路徑導覽", root: "相簿", back: "回到收藏", count: (n: number) => `${n} 張圖片`,
    nameLabel: "相簿名稱", save: "儲存相簿", guidance: "還沒有收藏的圖片。", recent: "最近的圖片", heart: /^將工作 done-30 的第 1 張圖片加入收藏$/,
  },
] as const;

const runs = [
  { name: "1440x900 with a mouse", viewport: { width: 1440, height: 900 }, touch: false, columns: 3 },
  { name: "390x844 by touch", viewport: { width: 390, height: 844 }, touch: true, columns: 2 },
] as const;

let unmocked: string[] = [];

async function box(locator: Locator): Promise<Box> {
  const value = await locator.boundingBox();
  if (value === null) throw new Error("not rendered");
  return value;
}

function overlaps(a: Box, b: Box): boolean {
  return a.x < b.x + b.width - 0.5 && b.x < a.x + a.width - 0.5 && a.y < b.y + b.height - 0.5 && b.y < a.y + a.height - 0.5;
}

/** The page never scrolls sideways. */
async function expectNoSidewaysScroll(page: Page, width: number): Promise<void> {
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
}

for (const language of languages) {
  for (const run of runs) {
    test.describe(`the views in ${language.locale} at ${run.name}`, () => {
      test.use({ viewport: run.viewport, hasTouch: run.touch, locale: language.locale });
      test.setTimeout(90_000);
      const press = (locator: Locator) => (run.touch ? locator.tap() : locator.click());
      const tab = (name: string) => viewTabs(page()).getByRole("button", { name, exact: true });
      let current: Page;
      const page = () => current;
      // The albums the fake api lists: a copy for each test, since creating one adds to it.
      let list: typeof albums = [];

      test.beforeEach(async ({ page: opened, baseURL }) => {
        current = opened;
        if (baseURL === undefined) throw new Error("The Playwright config must set baseURL");
        list = [...albums];
        unmocked = await mockApi(opened, new URL(baseURL).origin, { finished, trashed: trashedJobs(3), albums: list, favorites: [] });
        // Registered after the fixtures, so it answers first: a created album joins the list the api gives next.
        await opened.route(/\/albums$/, async (route) => {
          if (route.request().method() !== "POST") return route.fallback();
          const { name } = route.request().postDataJSON() as { name: string };
          const made = albumWith(`album-${list.length + 1}`, name, []);
          list.push(made);
          await route.fulfill({ status: 201, json: made.album });
        });
        await opened.goto("/");
        await expect(opened.getByRole("heading", { name: "Waifu Studio" })).toBeVisible();
        await networkSettled(opened);
      });

      test.afterEach(() => {
        expect(unmocked, "every request is a dev server asset or has a fixture").toEqual([]);
      });

      test("opens on Favorites, whose guidance and recent images fit with a heart on each, and a heart moves its image into Favorites", async ({ page: p }) => {
        // Favorites is the first tab and the current one; nothing else is.
        await expect(tab(language.tabs[0]!)).toHaveAttribute("aria-current", "true");
        for (const other of language.tabs.slice(1)) await expect(tab(other)).not.toHaveAttribute("aria-current", "true");
        await expect(p.getByText(language.guidance)).toBeVisible();
        const gallery = p.locator(".gallery-area");
        await expect(gallery.getByRole("heading", { name: language.recent })).toBeVisible();
        const tiles = gallery.locator(".gallery-favorites-empty .gallery-tile");
        await expect(tiles).toHaveCount(24);
        const grid = await box(gallery.locator(".gallery-favorites-empty .gallery-grid"));
        for (const index of [0, 1, 11, 23]) {
          const tile = await box(tiles.nth(index));
          expect(tile.x).toBeGreaterThanOrEqual(grid.x - 0.5);
          expect(tile.x + tile.width).toBeLessThanOrEqual(grid.x + grid.width + 0.5);
          // Each heart lies inside its tile and is at least 32 px, and 36 by touch.
          const heart = await box(tiles.nth(index).locator(".gallery-tile-heart"));
          expect(heart.width).toBeGreaterThanOrEqual(run.touch ? 36 : 32);
          expect(heart.x).toBeGreaterThanOrEqual(tile.x);
          expect(heart.x + heart.width).toBeLessThanOrEqual(tile.x + tile.width + 0.5);
          expect(heart.y + heart.height).toBeLessThanOrEqual(tile.y + tile.height + 0.5);
        }
        await expectNoSidewaysScroll(p, run.viewport.width);
        // The heart of the newest image: it is in Favorites at once, and the guidance has gone.
        await press(gallery.getByRole("button", { name: language.heart }));
        await expect(gallery.getByRole("region", { name: /^(Favorite images|收藏的圖片)$/ }).locator(".gallery-tile")).toHaveCount(1);
        await expect(p.getByText(language.guidance)).toHaveCount(0);
        await expectNoSidewaysScroll(p, run.viewport.width);
      });

      test("the tabs stand in one row, whole where they fit and scrolling inside their own row where they do not, with the menu beside them whole", async ({ page: p }) => {
        const row = await box(viewTabs(p));
        const tabBoxes: Box[] = [];
        for (const name of language.tabs) tabBoxes.push(await box(tab(name)));
        // One row: every tab starts where the one before ended, at the row's height.
        for (const [index, value] of tabBoxes.entries()) {
          expect(Math.abs(value.y - tabBoxes[0]!.y)).toBeLessThanOrEqual(1);
          if (index > 0) expect(value.x).toBeGreaterThanOrEqual(tabBoxes[index - 1]!.x + tabBoxes[index - 1]!.width - 0.5);
        }
        // Nothing is painted over the tabs while no notice shows: the lane for the notices is transparent and the tabs visible.
        const painted = await p.evaluate(() => ({
          lane: getComputedStyle(document.querySelector(".gallery-notices")!).backgroundColor,
          tabs: getComputedStyle(document.querySelector(".gallery-view-tabs")!).visibility,
        }));
        expect(painted).toEqual({ lane: "rgba(0, 0, 0, 0)", tabs: "visible" });
        // The menu is in view whole, and the page does not scroll sideways, whatever the tabs do.
        const more = p.getByRole("button", { name: language.more });
        const moreBox = await box(more);
        expect(moreBox.x + moreBox.width).toBeLessThanOrEqual(run.viewport.width + 0.5);
        expect(moreBox.x).toBeGreaterThanOrEqual(0);
        expect(moreBox.x).toBeGreaterThanOrEqual(row.x);
        await expectNoSidewaysScroll(p, run.viewport.width);
        if (!run.touch) {
          // At 1440 every tab is whole in the window.
          for (const value of tabBoxes) expect(value.x + value.width).toBeLessThanOrEqual(run.viewport.width);
        }
        // The labels are not cut off inside their tabs.
        for (const name of language.tabs) {
          const cut = await tab(name).evaluate((element) => element.scrollWidth > element.clientWidth + 1);
          expect(cut, `${name} is cut off`).toBe(false);
        }
        // Where the row cannot show every tab it fades at its end, so the user can tell that it scrolls; where it can, it does not.
        const fade = await p.evaluate(() => {
          const scroller = document.querySelector<HTMLElement>(".gallery-view-tabs__scroller")!;
          return {
            overflows: scroller.scrollWidth > scroller.clientWidth + 1,
            marked: scroller.hasAttribute("data-fade-end"),
            mask: getComputedStyle(scroller).maskImage,
          };
        });
        expect(fade.marked).toBe(fade.overflows);
        expect(fade.mask.includes("gradient")).toBe(fade.overflows);
        if (fade.overflows) {
          // The fade has something to draw on: a tab's label is cut by the row's end, with at least 8 px of it inside the fade's 28 px, so the
          // row does not read as complete. (A label that merely ends inside the fade, or an empty run of padding there, would show nothing.)
          const cut = await p.evaluate(() => {
            const scroller = document.querySelector<HTMLElement>(".gallery-view-tabs__scroller")!;
            const edge = scroller.getBoundingClientRect().right;
            return Array.from(scroller.querySelectorAll<HTMLElement>(".gallery-view-tab span")).map(label => {
              const { left, right } = label.getBoundingClientRect();
              return { text: label.textContent, left, right, edge, cut: left < edge - 8 && right > edge };
            }).filter(label => label.cut);
          });
          expect(cut.length, "a label is cut by the row's end under the fade").toBeGreaterThan(0);
          // A tab the keyboard reaches is scrolled wholly into the row, not left cut by its edge.
          await tab(language.tabs[0]!).focus();
          for (let step = 1; step < language.tabs.length; step++) {
            await p.keyboard.press("Tab");
            await expect(tab(language.tabs[step]!)).toBeFocused();
            const focused = await box(tab(language.tabs[step]!));
            const rowRight = await p.evaluate(() => document.querySelector(".gallery-view-tabs__scroller")!.getBoundingClientRect().right);
            expect(focused.x + focused.width, `${language.tabs[step]} is wholly in the row`).toBeLessThanOrEqual(rowRight + 0.5);
          }
          // On the last tab nothing follows, so the row has stopped fading at its end: it was scrolled past its end padding, clear of the fade.
          await expect(p.locator(".gallery-view-tabs__scroller")).not.toHaveAttribute("data-fade-end", /.*/);
          await expect(p.locator(".gallery-view-tabs__scroller")).toHaveAttribute("data-fade-start", /.*/);
        }
        // A tab chosen is wholly in view in its row, however far the row had to scroll.
        await press(tab(language.tabs[3]!));
        await expect(tab(language.tabs[3]!)).toHaveAttribute("aria-current", "true");
        const last = await box(tab(language.tabs[3]!));
        expect(last.x).toBeGreaterThanOrEqual(0);
        expect(last.x + last.width).toBeLessThanOrEqual(run.viewport.width + 0.5);
        await expectNoSidewaysScroll(p, run.viewport.width);
      });

      test("the Albums page lists thirty albums as cards, New album first, in a grid within the page, the long names ending in an ellipsis inside their cards", async ({ page: p }) => {
        await press(tab(language.tabs[2]!));
        const cards = p.locator(".gallery-album-card");
        await expect(cards).toHaveCount(31);
        const region = await box(p.locator(".gallery-album-cards"));
        expect(region.x + region.width).toBeLessThanOrEqual(run.viewport.width + 0.5);
        await expect(cards.first().locator(".gallery-album-card__name")).toHaveText(language.newAlbum);
        const boxes: Box[] = [];
        for (let index = 0; index < 31; index++) boxes.push(await box(cards.nth(index)));
        for (const [index, value] of boxes.entries()) {
          expect(value.x, `card ${index}`).toBeGreaterThanOrEqual(region.x - 0.5);
          expect(value.x + value.width, `card ${index}`).toBeLessThanOrEqual(region.x + region.width + 0.5);
        }
        // Equal widths, no overlap, and the grid's columns as many as the screen gives: 2 on a phone, at least 3 beside the form.
        const widths = new Set(boxes.map((value) => Math.round(value.width)));
        expect(widths.size).toBe(1);
        const columns = boxes.filter((value) => Math.abs(value.y - boxes[0]!.y) <= 1).length;
        if (run.touch) expect(columns).toBe(run.columns);
        else expect(columns).toBeGreaterThanOrEqual(run.columns);
        for (let a = 0; a < boxes.length; a++) for (let b = a + 1; b < boxes.length; b++) expect(overlaps(boxes[a]!, boxes[b]!), `cards ${a} and ${b} overlap`).toBe(false);
        // Each card's name ends in its card; the long ones are cut by an ellipsis and carry the whole name as their title.
        for (const [index, name] of names.entries()) {
          const label = cards.nth(index + 1).locator(".gallery-album-card__name");
          await expect(label).toHaveAttribute("title", name);
          const overflow = await label.evaluate((element) => ({ cut: element.scrollWidth > element.clientWidth, ellipsis: getComputedStyle(element).textOverflow }));
          if (name === unbroken || name === spoken) {
            expect(overflow.cut, `${name} is cut by the card`).toBe(true);
            expect(overflow.ellipsis).toBe("ellipsis");
          }
          const own = await box(label);
          expect(own.x + own.width).toBeLessThanOrEqual(boxes[index + 1]!.x + boxes[index + 1]!.width + 0.5);
        }
        // The count is its own line and whole; a card with images shows its cover.
        await expect(cards.nth(2).locator(".gallery-album-card__count")).toHaveText(language.count(albums[1]!.items.length));
        await expect(cards.nth(2).locator("img")).toHaveCount(albums[1]!.items.length > 0 ? 1 : 0);
        // The options button lies inside its card, 36 px or more.
        const options = await box(cards.nth(2).locator(".gallery-album-options"));
        expect(options.width).toBeGreaterThanOrEqual(36);
        expect(options.x + options.width).toBeLessThanOrEqual(boxes[2]!.x + boxes[2]!.width + 0.5);
        await expectNoSidewaysScroll(p, run.viewport.width);
        // The last card is reached by scrolling, and its menu opens whole inside the window.
        await cards.last().scrollIntoViewIfNeeded();
        await press(cards.last().locator(".gallery-album-options"));
        const menu = p.getByRole("menu");
        await expect(menu).toBeVisible();
        const menuBox = await box(menu);
        expect(menuBox.x).toBeGreaterThanOrEqual(0);
        expect(menuBox.x + menuBox.width).toBeLessThanOrEqual(run.viewport.width + 0.5);
        expect(menuBox.y + menuBox.height).toBeLessThanOrEqual(run.viewport.height + 0.5);
        await p.keyboard.press("Escape");
        await expectNoSidewaysScroll(p, run.viewport.width);
      });

      test("a card opens its album under an Albums › name breadcrumb that goes back to the cards", async ({ page: p }) => {
        await press(tab(language.tabs[2]!));
        // The album with the long, unbroken name and five images: opened, its breadcrumb keeps to one line inside the page.
        const index = names.findIndex((name) => name === unbroken);
        const card = p.locator(".gallery-album-card").nth(index + 1);
        const images = albums[index]!.items.length;
        await press(card.locator(".gallery-album-card__open"));
        const header = p.locator(".gallery-album-header");
        await expect(header).toBeVisible();
        const crumbs = p.getByRole("navigation", { name: language.breadcrumb });
        await expect(crumbs.getByRole("button", { name: language.root })).toBeVisible();
        await expect(crumbs.locator("[aria-current='page']")).toHaveText(unbroken);
        const headerBox = await box(header);
        expect(headerBox.x + headerBox.width).toBeLessThanOrEqual(run.viewport.width + 0.5);
        const crumbBox = await box(crumbs);
        expect(crumbBox.height).toBeLessThanOrEqual(48);
        const optionsBox = await box(header.getByRole("button", { name: new RegExp(unbroken) }));
        expect(optionsBox.x + optionsBox.width).toBeLessThanOrEqual(run.viewport.width + 0.5);
        expect(overlaps(optionsBox, crumbBox)).toBe(false);
        await expect(tab(language.tabs[2]!)).toHaveAttribute("aria-current", "true");
        await expect(p.getByRole("region", { name: /^(Album images|相簿圖片)$/ }).locator(".gallery-tile")).toHaveCount(images);
        await expect(p.locator(".gallery-album-cards")).toHaveCount(0);
        await expectNoSidewaysScroll(p, run.viewport.width);
        await press(crumbs.getByRole("button", { name: language.root }));
        await expect(p.locator(".gallery-album-card")).toHaveCount(31);
        await expect(p.locator(".gallery-album-header")).toHaveCount(0);
        await expect(tab(language.tabs[2]!)).toHaveAttribute("aria-current", "true");
        await expectNoSidewaysScroll(p, run.viewport.width);
      });

      /** What the page scrolls under: the bottom of the views band. */
      const bandBottom = async (p: Page) => (await box(p.locator(".gallery-views"))).y + (await box(p.locator(".gallery-views"))).height;
      /** A control is whole in the window and below the band, where the user can see it. */
      async function expectSeen(p: Page, locator: Locator, what: string): Promise<void> {
        const value = await box(locator);
        expect(value.y, `${what} is under the band`).toBeGreaterThanOrEqual((await bandBottom(p)) - 1);
        expect(value.y + value.height, `${what} is below the window`).toBeLessThanOrEqual(run.viewport.height + 1);
        expect(value.x).toBeGreaterThanOrEqual(0);
      }

      test("opening an album from the keyboard leaves focus on its name, going back leaves it on the card the user came from, in view, and Trash's way back leaves it on the tab", async ({ page: p }) => {
        await press(tab(language.tabs[2]!));
        const deep = names.length - 2;
        const card = p.locator(".gallery-album-card").nth(deep + 1);
        await card.scrollIntoViewIfNeeded();
        const open = card.locator(".gallery-album-card__open");
        await open.focus();
        await p.keyboard.press("Enter");
        const name = p.locator(".gallery-breadcrumb__name");
        await expect(name).toHaveText(names[deep]!);
        await expect(name).toBeFocused();
        await expectSeen(p, name, "the album's name");
        // Back by the keyboard: the pressed button is gone, and focus is on the card of the album, in view, though it is far down 30 cards.
        await p.locator(".gallery-breadcrumb__root").focus();
        await p.keyboard.press("Enter");
        await expect(p.locator(".gallery-album-card")).toHaveCount(31);
        const back = p.locator(".gallery-album-card").nth(deep + 1).locator(".gallery-album-card__open");
        await expect(back).toBeFocused();
        await expectSeen(p, back, "the card of the album");
        expect(await p.evaluate(() => document.activeElement === document.body)).toBe(false);
        // Trash from the Albums page, and its way back: focus is on the Albums tab, which is current again.
        await p.locator(".gallery-view-more").focus();
        await p.keyboard.press("Enter");
        await p.getByRole("menuitem").focus();
        await p.keyboard.press("Enter");
        const way = p.locator(".gallery-trash-back");
        await way.focus();
        await p.keyboard.press("Enter");
        await expect(tab(language.tabs[2]!)).toHaveAttribute("aria-current", "true");
        await expect(tab(language.tabs[2]!)).toBeFocused();
        // The tab is in the band itself, whole in the window.
        const albumsTab = await box(tab(language.tabs[2]!));
        expect(albumsTab.x).toBeGreaterThanOrEqual(0);
        expect(albumsTab.x + albumsTab.width).toBeLessThanOrEqual(run.viewport.width + 0.5);
        expect(albumsTab.y).toBeGreaterThanOrEqual(0);
      });

      test("an album card and the New album card keep their padding and the New album card its dashed box", async ({ page: p }) => {
        await press(tab(language.tabs[2]!));
        const cards = p.locator(".gallery-album-card");
        await expect(cards).toHaveCount(31);
        for (const index of [0, 1, 2]) {
          const own = await box(cards.nth(index));
          const label = await box(cards.nth(index).locator(".gallery-album-card__name"));
          // The name starts inside the card with room, and the card's image or placeholder too.
          expect(label.x - own.x, `card ${index} name's left padding`).toBeGreaterThanOrEqual(6);
          expect(own.x + own.width - (label.x + label.width), `card ${index} name's right padding`).toBeGreaterThanOrEqual(6);
          const cover = await box(cards.nth(index).locator(".gallery-album-card__cover"));
          expect(cover.x - own.x).toBeGreaterThanOrEqual(6);
          expect(cover.y - own.y).toBeGreaterThanOrEqual(6);
        }
        const count = await box(cards.nth(2).locator(".gallery-album-card__count"));
        expect(count.x - (await box(cards.nth(2))).x).toBeGreaterThanOrEqual(6);
        const dashed = await cards.first().evaluate((element) => {
          const style = getComputedStyle(element);
          return { width: style.borderTopWidth, style: style.borderTopStyle, padding: parseFloat(style.paddingLeft) };
        });
        expect(dashed.style).toBe("dashed");
        expect(dashed.width).toBe("1px");
        expect(dashed.padding).toBeGreaterThanOrEqual(6);
        const raised = await cards.first().evaluate((element) => getComputedStyle(element).backgroundColor);
        expect(raised).not.toBe("rgba(0, 0, 0, 0)");
      });

      test("a new album's card, appended after thirty, is brought into view and takes focus", async ({ page: p }) => {
        await press(tab(language.tabs[2]!));
        await expect(p.locator(".gallery-album-card")).toHaveCount(31);
        await press(p.locator("[data-album-new]"));
        const dialog = p.getByRole("dialog");
        await dialog.getByLabel(language.nameLabel).fill("Zeta");
        await press(dialog.getByRole("button", { name: language.save }));
        const created = p.locator(".gallery-album-card").last().locator(".gallery-album-card__open");
        await expect(p.locator(".gallery-album-card")).toHaveCount(32);
        await expect(created.locator(".gallery-album-card__name")).toHaveText("Zeta");
        await expect(created).toBeFocused();
        await expectSeen(p, created, "the new album's card");
        await expectNoSidewaysScroll(p, run.viewport.width);
      });

      test("Trash is reached from the menu beside the tabs, which opens whole inside the window, and its way back returns to the tab it came from", async ({ page: p }) => {
        await press(tab(language.tabs[1]!));
        await press(p.getByRole("button", { name: language.more }));
        const item = p.getByRole("menuitem", { name: language.trash });
        await expect(item).toBeVisible();
        const itemBox = await box(item);
        expect(itemBox.x).toBeGreaterThanOrEqual(0);
        expect(itemBox.x + itemBox.width).toBeLessThanOrEqual(run.viewport.width + 0.5);
        expect(itemBox.y + itemBox.height).toBeLessThanOrEqual(run.viewport.height + 0.5);
        await press(item);
        await expect(p.getByRole("region", { name: /^(Trash jobs grid|垃圾桶縮圖)$/ }).locator(".gallery-tile")).toHaveCount(3);
        for (const name of language.tabs) await expect(tab(name)).not.toHaveAttribute("aria-current", "true");
        await expectNoSidewaysScroll(p, run.viewport.width);
        const back = p.getByRole("button", { name: language.tabs[1] === "All jobs" ? "Back to All jobs" : "回到全部工作" });
        await expect(back).toBeVisible();
        const backBox = await box(back);
        expect(backBox.x + backBox.width).toBeLessThanOrEqual(run.viewport.width + 0.5);
        await press(back);
        await expect(tab(language.tabs[1]!)).toHaveAttribute("aria-current", "true");
        await expect(p.getByRole("region", { name: /^(All jobs grid|全部工作縮圖)$/ })).toBeVisible();
      });
    });
  }
}
