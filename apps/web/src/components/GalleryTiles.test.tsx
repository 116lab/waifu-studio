import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Album, AlbumItem, Job } from "../api/client";
import { makeAlbumItem, makeJob, makeJobImage } from "../test-factories";
import { AppProviders } from "../theme";
import GalleryArea from "./GalleryArea";
import { GALLERY_TILE_SIZE_KEY } from "./galleryThumbnails";
import { LocaleSwitch, namesNotStartingWithVisibleText } from "./localeTestKit";
import { withJobBatches } from "./jobBatchTestKit";
import { openTrash, openView } from "./galleryNavTestKit";

Object.defineProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT", { configurable: true, value: true });

const ALBUM = "Keep";
const KEEP: Album = { id: "a1", name: ALBUM, created_at: "2026-01-01", updated_at: "2026-01-01", item_count: 2, cover: null };

let root: Root | undefined;
let container: HTMLDivElement | undefined;

function response(body: unknown, status = 200): Response {
  return { ok: status >= 200 && status < 300, status, json: async () => body } as Response;
}

async function flush(): Promise<void> {
  for (let index = 0; index < 30; index++) await Promise.resolve();
}

function job(id: string, second: number, overrides: Partial<Job> = {}): Job {
  return makeJob({
    id, created_at: new Date(Date.UTC(2026, 0, 1, 0, 0, second)).toISOString(),
    images: [makeJobImage(0, { url: `/jobs/${id}/images/0` })], ...overrides,
  });
}

// All jobs: a succeeded job, a failed one, a succeeded one without an image and a running one.
const LIVE: Job[] = [
  job("j4", 4),
  job("j3", 3, { state: "failed", images: [] }),
  job("j2", 2, { images: [] }),
  job("j1", 1, { state: "running", images: [] }),
];
const UNFILED: Job[] = [job("u1", 5, { images: [makeJobImage(0, { url: "/jobs/u1/images/0" }), makeJobImage(1, { url: "/jobs/u1/images/1" })], unfiled_indexes: [0, 1] })];
const ITEMS: AlbumItem[] = [makeAlbumItem({ job_id: "a", image_index: 1 }), makeAlbumItem({ job_id: "b", image_index: 0 })];
const TRASH: Job[] = [job("t1", 6, { trashed_at: "2026-01-02T00:00:00Z", purge_at: new Date(Date.now() + 12 * 86_400_000 - 60_000).toISOString() })];

let trashAnswer: Promise<void> = Promise.resolve();
let unfiledJobs: Job[] = UNFILED;
let liveJobs: Job[] = LIVE;
let trashJobs: Job[] = TRASH;

function serve(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const url = new URL(String(input), "http://api.test");
  const method = init?.method ?? "GET";
  if (url.pathname === "/albums") return Promise.resolve(response([KEEP]));
  if (url.pathname === "/albums/a1/items") return Promise.resolve(response(ITEMS));
  if (url.pathname === "/favorites") return Promise.resolve(response(ITEMS.map(item => ({ ...item, favorite: true, favorited_at: "2026-01-02T00:00:00Z" }))));
  if (url.pathname === "/jobs/trash/summary") return Promise.resolve(response({ count: TRASH.length, retention_days: 30 }));
  if (url.pathname === "/jobs") {
    const params = url.searchParams;
    return Promise.resolve(response(params.get("trashed") === "true" ? trashJobs : params.get("unfiled") === "true" ? unfiledJobs : liveJobs));
  }
  const one = /^\/jobs\/([^/]+)$/.exec(url.pathname);
  if (one) return Promise.resolve(response([...LIVE, ...UNFILED, ...TRASH].find(value => value.id === one[1]) ?? job(one[1]!, 1)));
  if (/^\/jobs\/[^/]+\/albums$/.test(url.pathname)) return Promise.resolve(response([]));
  // Moving to Trash waits until the test lets it finish, so the gallery stays busy meanwhile.
  const trash = /^\/jobs\/([^/]+)\/trash$/.exec(url.pathname);
  if (trash && method === "POST") return trashAnswer.then(() => response({ ...LIVE.find(value => value.id === trash[1])!, trashed_at: "2026-02-01T00:00:00Z" }));
  throw new Error(`Unexpected request ${method} ${url.pathname}${url.search}`);
}

async function render(): Promise<HTMLDivElement> {
  vi.stubGlobal("fetch", vi.fn(withJobBatches(serve)));
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  await act(async () => {
    root!.render(<AppProviders><LocaleSwitch /><GalleryArea initialView="all" /></AppProviders>);
    await flush();
  });
  return container;
}

async function click(element: Element | null | undefined): Promise<void> {
  if (!element) throw new Error("Nothing to click");
  await act(async () => {
    (element as HTMLElement).click();
    await flush();
  });
  await vi.waitFor(() => expect(document.querySelector("[data-lazy-surface-pending]")).toBeNull());
}

function navItem(name: string): HTMLButtonElement {
  return Array.from(container!.querySelectorAll<HTMLButtonElement>("nav button.gallery-nav-item")).find(candidate => candidate.textContent?.startsWith(name))!;
}

type View = { name: string; open: () => Promise<void> };
const VIEWS: View[] = [
  { name: "All jobs", open: async () => {} },
  { name: "an album", open: () => openView(ALBUM) },
  { name: "Unfiled", open: () => openView("Unfiled") },
  { name: "Trash", open: () => openTrash() },
];

function grid(): HTMLElement {
  return container!.querySelector<HTMLElement>(".gallery-grid")!;
}

// The grid and, in All jobs, the Generating row above it, which holds the queued and running jobs.
function gallery(): HTMLElement {
  return container!.querySelector<HTMLElement>(".gallery-main")!;
}

/** The view's tiles: the grid's, then the Generating row's. */
function tiles(): HTMLElement[] {
  return [...Array.from(grid().querySelectorAll<HTMLElement>(".gallery-tile")), ...Array.from(gallery().querySelectorAll<HTMLElement>(".gallery-generating .gallery-tile"))];
}

const INTERACTIVE = 'button, a[href], input, select, textarea, [role="checkbox"], [role="button"], [tabindex]';

/** What each of a tile's own controls is: its checkbox, its open button or its More actions button. */
function kinds(tile: HTMLElement): string[] {
  return Array.from(tile.querySelectorAll<HTMLElement>(INTERACTIVE)).map(element =>
    element.getAttribute("role") === "checkbox" ? "checkbox"
      : element.classList.contains("gallery-tile-action") ? "open"
        : element.classList.contains("gallery-tile-menu") ? "menu"
          : element.classList.contains("gallery-tile-album") ? "album" : element.outerHTML);
}

function menuButton(tile: HTMLElement): HTMLButtonElement {
  return tile.querySelector<HTMLButtonElement>(".gallery-tile-menu")!;
}

async function openMenu(tile: HTMLElement): Promise<HTMLElement> {
  await click(menuButton(tile));
  const menu = document.body.querySelector<HTMLElement>('[role="menu"]');
  if (!menu) throw new Error("The menu did not open");
  return menu;
}

function menuItems(menu: HTMLElement): HTMLElement[] {
  return Array.from(menu.querySelectorAll<HTMLElement>('[role="menuitem"]'));
}

async function choose(tile: HTMLElement, label: string): Promise<void> {
  const menu = await openMenu(tile);
  await click(menuItems(menu).find(item => item.textContent?.trim() === label));
}

function viewer(): HTMLElement | null {
  return document.body.querySelector<HTMLElement>('[role="dialog"]');
}

async function closeViewer(): Promise<void> {
  await act(async () => {
    viewer()!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    await flush();
  });
}

function selectionCount(): string | null {
  return container!.querySelector('[role="group"][aria-label="Selection actions"]')?.textContent ?? null;
}

beforeEach(() => window.localStorage.clear());

afterEach(async () => {
  await act(async () => root?.unmount());
  container?.remove();
  root = undefined;
  container = undefined;
  document.body.innerHTML = "";
  unfiledJobs = UNFILED;
  liveJobs = LIVE;
  trashJobs = TRASH;
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("Gallery tiles", () => {
  it("a tile's checkbox, open button, Add to album button and More actions button are siblings, none inside another, in that Tab order", async () => {
    await render();
    for (const view of VIEWS) {
      await view.open();
      expect(tiles().length, view.name).toBeGreaterThan(0);
      expect(tiles().some(tile => kinds(tile).includes("album")), view.name).toBe(view.name === "All jobs" || view.name === "Unfiled");
      for (const tile of tiles()) {
        const selectable = tile.querySelector('[role="checkbox"]') !== null;
        // Add to album stands where the tile files images: in All jobs and Unfiled, on a tile with an image.
        const files = (view.name === "All jobs" || view.name === "Unfiled") && selectable && tile.querySelector("img") !== null;
        expect(kinds(tile), view.name).toEqual([...(selectable ? ["checkbox"] : []), "open", ...(files ? ["album"] : []), "menu"]);
        // Each is a direct child of the tile, so none is nested in another.
        for (const control of Array.from(tile.querySelectorAll<HTMLElement>(INTERACTIVE))) {
          expect(control.parentElement, view.name).toBe(tile);
          expect(control.querySelector(INTERACTIVE), view.name).toBeNull();
          // No tabindex reorders them: Tab follows the document order checked above.
          expect(control.tabIndex, view.name).toBe(0);
        }
      }
    }
    // Only a running job, the Generating row's tile, has no checkbox.
    await openView("All jobs");
    expect(tiles().map(tile => tile.querySelector('[role="checkbox"]') !== null)).toEqual([true, true, true, false]);
  });

  it("the More actions menu offers Select or Deselect and Open in All jobs, an album, Unfiled and Trash, and each does what it says", async () => {
    await render();
    // After them come each view's quick actions, which GalleryQuickActions.test.tsx covers.
    const quick: Record<string, string[]> = {
      "All jobs": ["Add to album…", "Add to favorites", "Move to trash"],
      "an album": ["Remove from album", "Add to favorites", "Move job to trash"],
      Unfiled: ["Add to album…", "Add to favorites", "Move job to trash (2 images)"],
      Trash: ["Restore", "Delete permanently…"],
    };
    for (const view of VIEWS) {
      await view.open();
      const tile = tiles()[0]!;
      const checkbox = tile.querySelector<HTMLElement>('[role="checkbox"]')!;
      expect(menuButton(tile).getAttribute("aria-haspopup"), view.name).toBe("menu");
      let menu = await openMenu(tile);
      expect(menuButton(tile).getAttribute("aria-expanded"), view.name).toBe("true");
      expect(menuItems(menu).map(item => item.textContent?.trim()), view.name).toEqual(["Select", "Open", ...quick[view.name]!]);
      await click(menuItems(menu)[0]);
      expect(checkbox.getAttribute("aria-checked"), view.name).toBe("true");
      expect(selectionCount(), view.name).toContain("1 selected");

      menu = await openMenu(tile);
      expect(menuItems(menu).map(item => item.textContent?.trim()), view.name).toEqual(["Deselect", "Open", ...quick[view.name]!]);
      await click(menuItems(menu)[0]);
      expect(checkbox.getAttribute("aria-checked"), view.name).toBe("false");
      expect(selectionCount(), view.name).toBeNull();

      await choose(tile, "Open");
      expect(viewer()?.textContent, view.name).toContain("Image viewer");
      await closeViewer();
      expect(viewer(), view.name).toBeNull();
    }
    // A running job can be neither selected, added nor moved to the trash, so its menu offers Open alone.
    await openView("All jobs");
    const menu = await openMenu(tiles()[3]!);
    expect(menuItems(menu).map(item => item.textContent?.trim())).toEqual(["Open"]);
  });

  it("Select from the menu enters selection, so a plain click then toggles another tile, while the menu's Open still opens the viewer", async () => {
    await render();
    const [first, second] = tiles();
    await choose(first!, "Select");
    expect(selectionCount()).toContain("1 selected");
    expect(container!.querySelector(".gallery-workspace")?.getAttribute("data-select-mode")).toBe("true");
    await click(second!.querySelector(".gallery-tile-action"));
    expect(viewer()).toBeNull();
    expect(second!.querySelector('[role="checkbox"]')?.getAttribute("aria-checked")).toBe("true");
    expect(selectionCount()).toContain("2 selected");
    await choose(second!, "Open");
    expect(viewer()).not.toBeNull();
  });

  it("Escape on the More actions button or inside its open menu closes the menu and keeps the selection", async () => {
    await render();
    const [first, second] = tiles();
    await choose(first!, "Select");
    await openMenu(second!);
    const target = menuButton(second!);
    await act(async () => {
      target.focus();
      target.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
      await flush();
    });
    expect(document.body.querySelector('[role="menu"]')).toBeNull();
    expect(target.getAttribute("aria-expanded")).toBe("false");
    expect(selectionCount()).toContain("1 selected");
    // Escape on an item inside the menu closes it too, and reaches the gallery only through the
    // portal, which the gallery ignores.
    const menu = await openMenu(second!);
    await act(async () => {
      menuItems(menu)[0]!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
      await flush();
    });
    expect(document.body.querySelector('[role="menu"]')).toBeNull();
    expect(selectionCount()).toContain("1 selected");
    // With the menu closed, Escape clears the selection as before.
    await act(async () => {
      target.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
      await flush();
    });
    expect(selectionCount()).toBeNull();
  });

  it("Ctrl+A or ⌘+A pressed in an open menu or on its button leaves the selection as it was", async () => {
    await render();
    const [first, second] = tiles();
    await choose(first!, "Select");
    const menu = await openMenu(second!);
    const press = async (element: HTMLElement, init: KeyboardEventInit) => {
      await act(async () => {
        element.dispatchEvent(new KeyboardEvent("keydown", { key: "a", bubbles: true, cancelable: true, ...init }));
        await flush();
      });
    };
    await press(menuItems(menu)[0]!, { ctrlKey: true });
    await press(menu, { metaKey: true });
    await press(menuButton(second!), { ctrlKey: true });
    expect(selectionCount()).toContain("1 selected");
    expect(second!.querySelector('[role="checkbox"]')?.getAttribute("aria-checked")).toBe("false");
    // Pressed in the grid, outside a menu, it still selects every selectable tile.
    await press(grid(), { ctrlKey: true });
    expect(selectionCount()).toContain("3 selected");
  });

  it("while its menu is open the More actions button passes on every key but Escape and Ctrl/⌘+A", async () => {
    await render();
    const tile = tiles()[0]!;
    const target = menuButton(tile);
    // The document is where the menu's focus trap and its keyboard handling listen.
    const reached: string[] = [];
    const listen = (event: KeyboardEvent) => reached.push(`${event.ctrlKey ? "Ctrl+" : ""}${event.metaKey ? "⌘+" : ""}${event.key}`);
    document.addEventListener("keydown", listen);
    try {
      const keys: KeyboardEventInit[] = [
        { key: "ArrowDown" }, { key: "ArrowUp" }, { key: "Tab" }, { key: "Tab", shiftKey: true }, { key: "Home" }, { key: "End" },
        { key: "a" }, { key: "c", ctrlKey: true }, { key: "v", metaKey: true }, { key: "a", ctrlKey: true }, { key: "A", metaKey: true }, { key: "Escape" },
      ];
      for (const init of keys) {
        if (target.getAttribute("aria-expanded") !== "true") await openMenu(tile);
        expect(target.getAttribute("aria-expanded"), init.key).toBe("true");
        await act(async () => {
          target.focus();
          target.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...init }));
          await flush();
        });
      }
    } finally {
      document.removeEventListener("keydown", listen);
    }
    expect(reached).toEqual(["ArrowDown", "ArrowUp", "Tab", "Tab", "Home", "End", "a", "Ctrl+c", "⌘+v"]);
  });

  it("an Unfiled tile whose image is missing draws “No image available” from its data-label, in English and in Traditional Chinese", async () => {
    unfiledJobs = [job("u2", 7, { images: [], unfiled_indexes: [0] })];
    await render();
    await openView("Unfiled");
    const open = () => tiles()[0]!.querySelector<HTMLElement>(".gallery-tile-action")!;
    expect(open().getAttribute("aria-label")).toBe("View image 1 for job u2");
    expect(open().querySelector(".gallery-tile-drawn")?.getAttribute("data-label")).toBe("No image available");
    // The label is drawn, so the button has no text of its own.
    expect(open().textContent).toBe("");
    await click(document.querySelector('[data-testid="locale-switch"]'));
    expect(open().querySelector(".gallery-tile-drawn")?.getAttribute("data-label")).toBe("沒有可用的圖片");
    expect(open().getAttribute("aria-label")).toBe("檢視工作 u2 的第 1 張圖片");
  });

  it("while a batch runs the menu's Select is disabled and selects nothing", async () => {
    let finish = () => {};
    trashAnswer = new Promise(resolve => { finish = resolve; });
    try {
      await render();
      const [first, , third] = tiles();
      await choose(first!, "Select");
      await click(Array.from(container!.querySelectorAll("button")).find(button => button.textContent?.trim() === "Move to trash"));
      expect(container!.textContent).toContain("Moving to trash");
      const menu = await openMenu(third!);
      const select = menuItems(menu).find(item => item.textContent?.trim() === "Select")!;
      expect(select.hasAttribute("disabled") || select.getAttribute("aria-disabled") === "true").toBe(true);
      await click(select);
      expect(third!.querySelector('[role="checkbox"]')?.getAttribute("aria-checked")).toBe("false");
    } finally {
      finish();
      trashAnswer = Promise.resolve();
      await act(async () => { await flush(); });
    }
  });

  it("names job and Trash tiles starting with what they show, and image tiles by the image they open, in English and in Traditional Chinese", async () => {
    await render();
    const names = () => tiles().map(tile => [tile.querySelector(".gallery-tile-action")!.getAttribute("aria-label"), menuButton(tile).getAttribute("aria-label")]);
    const views: [string, string[][], string[][]][] = [
      ["All jobs", [
        ["j4 succeeded, view details", "More actions for job j4"],
        ["j3 failed, view details", "More actions for job j3"],
        ["j2 succeeded, no image available, view details", "More actions for job j2"],
        ["j1 running, view details", "More actions for job j1"],
      ], [
        ["j4 已完成，檢視詳細資料", "工作 j4 的更多動作"],
        ["j3 失敗，檢視詳細資料", "工作 j3 的更多動作"],
        ["j2 已完成，沒有可用的圖片，檢視詳細資料", "工作 j2 的更多動作"],
        ["j1 生成中，檢視詳細資料", "工作 j1 的更多動作"],
      ]],
      [ALBUM, [
        ["View image 2 for job a", "More actions for image 2 of job a"],
        ["View image 1 for job b", "More actions for image 1 of job b"],
      ], [
        ["檢視工作 a 的第 2 張圖片", "工作 a 第 2 張圖片的更多動作"],
        ["檢視工作 b 的第 1 張圖片", "工作 b 第 1 張圖片的更多動作"],
      ]],
      ["Unfiled", [
        ["View image 1 for job u1", "More actions for image 1 of job u1"],
        ["View image 2 for job u1", "More actions for image 2 of job u1"],
      ], [
        ["檢視工作 u1 的第 1 張圖片", "工作 u1 第 1 張圖片的更多動作"],
        ["檢視工作 u1 的第 2 張圖片", "工作 u1 第 2 張圖片的更多動作"],
      ]],
      ["Trash", [["t1 succeeded, deleted in 12 days, view details", "More actions for job t1"]],
        [["t1 已完成，12 天後永久刪除，檢視詳細資料", "工作 t1 的更多動作"]]],
    ];
    const navNames: Record<string, [string, string]> = { "All jobs": ["All jobs", "全部工作"], [ALBUM]: [ALBUM, ALBUM], Unfiled: ["Unfiled", "未加入相簿"], Trash: ["Trash", "垃圾桶"] };
    // In English first: the placeholders carry their labels, and the open button's text is the caption.
    expect(tiles()[1]!.querySelector(".gallery-tile-action")!.textContent).toBe("j3failed");
    expect(tiles()[1]!.querySelector(".gallery-tile-drawn")?.getAttribute("data-label")).toBe("failed");
    expect(tiles()[2]!.querySelector(".gallery-tile-action")!.textContent).toBe("j2succeeded");
    expect(tiles()[2]!.querySelector(".gallery-tile-drawn")?.getAttribute("data-label")).toBe("No image available");
    for (const [locale, index] of [["en", 1], ["zh-Hant", 2]] as const) {
      if (locale === "zh-Hant") await click(document.querySelector('[data-testid="locale-switch"]'));
      for (const view of views) {
        await openView(navNames[view[0]]![locale === "en" ? 0 : 1]);
        expect(names(), `${locale} ${view[0]}`).toEqual(view[index]);
        expect(namesNotStartingWithVisibleText(gallery()), `${locale} ${view[0]}`).toEqual([]);
      }
    }
    // The open button's text is the caption its name starts with; the placeholders draw their labels.
    await openView("全部工作");
    expect(tiles()[1]!.querySelector(".gallery-tile-action")!.textContent).toBe("j3失敗");
    expect(tiles()[1]!.querySelector(".gallery-tile-drawn")?.getAttribute("data-label")).toBe("失敗");
    expect(tiles()[2]!.querySelector(".gallery-tile-drawn")?.getAttribute("data-label")).toBe("沒有可用的圖片");
    const menu = await openMenu(tiles()[0]!);
    expect(menuItems(menu).map(item => item.textContent?.trim())).toEqual(["選取", "檢視", "加入相簿…", "加入收藏", "移到垃圾桶"]);
    await click(menuItems(menu)[0]);
    expect(menuItems(await openMenu(tiles()[0]!)).map(item => item.textContent?.trim())).toEqual(["取消選取", "檢視", "加入相簿…", "加入收藏", "移到垃圾桶"]);
  });

  it("chooses the thumbnail for the width a stretched tile renders at, not the slider's size", async () => {
    window.localStorage.setItem(GALLERY_TILE_SIZE_KEY, "250");
    vi.stubGlobal("devicePixelRatio", 1);
    let width = 1000;
    // The observers watching each element, so a resize reaches only what observes the grid.
    const watching = new Map<Element, ResizeObserverCallback[]>();
    vi.stubGlobal("ResizeObserver", class {
      constructor(private readonly callback: ResizeObserverCallback) {}
      observe(target: Element) { watching.set(target, [...(watching.get(target) ?? []), this.callback]); }
      unobserve() {}
      disconnect() {}
    });
    const original = HTMLElement.prototype.getBoundingClientRect;
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
      return this.classList.contains("gallery-grid") ? { width, height: 600, top: 0, left: 0, right: width, bottom: 600, x: 0, y: 0, toJSON: () => ({}) } as DOMRect : original.call(this);
    });
    await render();
    const size = () => new URL(grid().querySelector<HTMLImageElement>('img[alt="First image for job j4"]')!.src, "http://test").searchParams.get("size");
    expect(grid().style.gridTemplateColumns).toBe("repeat(auto-fill, minmax(min(100%, 250px), 1fr))");
    // 1000 px holds three 250 px columns, stretched to 322.67 px: more than 256 device px.
    expect(size()).toBe("512");
    // At 520 px two columns of 252 px fit.
    width = 520;
    await act(async () => { for (const callback of watching.get(grid()) ?? []) callback([], {} as ResizeObserver); await flush(); });
    expect(size()).toBe("256");
  });
});

describe("Gallery tiles' prompt line", () => {
  const LONG = "masterpiece, 1girl, silver hair, white shirt, sitting on a bench under cherry blossoms in spring, smiling";
  const settings = (prompt: string): NonNullable<Job["settings"]> => ({
    version: 2, prompt, negative_prompt: "", style_tags: ["style"], negative_tags: [], tag_groups: [], rating: null, characters: [],
  });

  function line(tile: HTMLElement): HTMLElement | null {
    return tile.querySelector<HTMLElement>(".gallery-tile-prompt");
  }

  it("a job tile shows its preset and typed prompt as one line under its caption, cut short with the whole as its title, and its name gives it after the caption, in English and in Traditional Chinese", async () => {
    liveJobs = [
      // The typed prompt from the settings, not the composed one, on one line.
      job("p3", 4, { preset: "anime", inputs: { prompt: "1girl, smile, style" }, settings: settings("1girl,\n  smile") }),
      // A job without settings shows its composed prompt; a long one is cut short by the tile alone.
      job("p2", 3, { inputs: { prompt: LONG } }),
      job("p1", 2, { state: "running", images: [], preset: "anime" }),
      job("p0", 1),
    ];
    trashJobs = [{ ...TRASH[0]!, preset: "real", inputs: { prompt: "rain" } }];
    unfiledJobs = [{ ...UNFILED[0]!, preset: "anime", inputs: { prompt: "rain" } }];
    await render();
    // The running job is the Generating row's tile, after the grid's.
    const [p3, p2, p0, p1] = tiles();
    expect(line(p3!)?.textContent).toBe("anime · 1girl, smile");
    expect(line(p3!)?.getAttribute("title")).toBe("anime · 1girl, smile");
    expect(line(p3!)?.getAttribute("data-truncate")).toBe("end");
    // The line follows the caption, so the button's text keeps the order of its name.
    expect(p3!.querySelector(".gallery-tile-action")!.textContent).toBe("p3succeededanime · 1girl, smile");
    expect(line(p2!)?.textContent).toBe(LONG);
    expect(line(p2!)?.getAttribute("title")).toBe(LONG);
    expect(line(p1!)?.textContent).toBe("anime");
    expect(line(p0!)).toBeNull();
    const names = () => tiles().map(tile => tile.querySelector(".gallery-tile-action")!.getAttribute("aria-label"));
    expect(names()).toEqual([
      "p3 succeeded, anime · 1girl, smile, view details",
      `p2 succeeded, ${LONG}, view details`,
      "p0 succeeded, view details",
      "p1 running, anime, view details",
    ]);
    expect(namesNotStartingWithVisibleText(gallery())).toEqual([]);
    await openTrash();
    expect(line(tiles()[0]!)?.textContent).toBe("real · rain");
    expect(names()).toEqual(["t1 succeeded, real · rain, deleted in 12 days, view details"]);
    // Image tiles are image-first and show no text, in Unfiled, an album and Favorites, though their jobs have prompts.
    for (const view of ["Unfiled", ALBUM, "Favorites"]) {
      await openView(view);
      expect(tiles().map(line), view).toEqual([null, null]);
    }

    await click(document.querySelector('[data-testid="locale-switch"]'));
    await openView("全部工作");
    expect(names()).toEqual([
      "p3 已完成，anime · 1girl, smile，檢視詳細資料",
      `p2 已完成，${LONG}，檢視詳細資料`,
      "p0 已完成，檢視詳細資料",
      "p1 生成中，anime，檢視詳細資料",
    ]);
    expect(namesNotStartingWithVisibleText(gallery())).toEqual([]);
    await openView("垃圾桶");
    expect(names()).toEqual(["t1 已完成，real · rain，12 天後永久刪除，檢視詳細資料"]);
  });
});

describe("Gallery tiles' prompt line, cut short", () => {
  it("keeps the first 120 characters of a long line and an ellipsis, so the name stays short, with the whole line as the title and the Prompt marker left out", async () => {
    // A legacy prompt of 150 tags, as an older job without settings recorded it, with the Prompt marker in it.
    const tags = Array.from({ length: 150 }, (_, index) => `tag_${index}`);
    const prompt = ["{characters}", ...tags.slice(0, 2), " {Characters} ", ...tags.slice(2)].join(", ");
    const whole = `anime · ${tags.join(", ")}`;
    liveJobs = [job("long", 2, { preset: "anime", inputs: { prompt } }), job("marker", 1, { inputs: { prompt: "1girl, {characters}, smile" } })];
    await render();
    const [long, marker] = tiles();
    const shown = line(long!)!;
    expect(shown.textContent).toBe(`${Array.from(whole).slice(0, 120).join("")}…`);
    expect(Array.from(shown.textContent!)).toHaveLength(121);
    expect(shown.getAttribute("title")).toBe(whole);
    const name = long!.querySelector(".gallery-tile-action")!.getAttribute("aria-label")!;
    expect(name).toBe(`long succeeded, ${shown.textContent}, view details`);
    expect(name.length).toBeLessThan(160);
    expect(line(marker!)?.textContent).toBe("1girl, smile");
    expect(line(marker!)?.getAttribute("title")).toBe("1girl, smile");
    expect(namesNotStartingWithVisibleText(gallery())).toEqual([]);
  });

  function line(tile: HTMLElement): HTMLElement | null {
    return tile.querySelector<HTMLElement>(".gallery-tile-prompt");
  }
});
