import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import GalleryArea, { BRIEF_NOTICE_MS } from "./gallery/GalleryArea";
import Layout from "./shell/Layout";
import { AppProviders } from "../theme";
import type { Job } from "../api/client";
import { makeAlbumItem, makeJob, makeJobImage } from "../test-factories";
import type { ImageSourceReference } from "./generate/SourceImageField";
import { appendLog, EMPTY_LOG, type JobLog } from "./jobs/jobLog";
import { endCoalescingWindows } from "./coalesceTestKit";
import { albumCard, moreViews, openAlbum, openAlbums, viewTabs } from "./galleryNavTestKit";
import { openCreatePanel } from "./createPanelTestKit";
import { expectConfirmLayout } from "./confirmDialogTestKit";

Object.defineProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT", { configurable: true, value: true });
let root: Root;
let container: HTMLDivElement;
const job: Job = makeJob({
  id: "old", state: "succeeded", images: [makeJobImage(2, { url: "/jobs/old/images/2" }), makeJobImage(0, { url: "/jobs/old/images/0" })],
  inputs: { prompt: "old prompt" },
  created_at: "2026-01-01", updated_at: "2026-01-01",
});
const item = makeAlbumItem({ job_id: "old", image_index: 2, url: "/jobs/old/images/2", added_at: "2026-01-01" });
let albums: { id: string; name: string; item_count: number; created_at: string; cover?: { job_id: string; image_index: number; url: string; thumbnail_url: string; width: number | null; height: number | null } | null }[];
let items: typeof item[];
let memberships: { album_id: string; job_id: string; image_index: number }[];
let jobs: Job[];
let failure: { method: string; path: string; status: number; detail: unknown; code?: string } | null;
let fetchMock: ReturnType<typeof vi.fn<typeof fetch>>;
function response(body: unknown, status = 200) { return { ok: status < 400, status, json: async () => body } as Response; }
async function flush() { for (let i = 0; i < 20; i++) await Promise.resolve(); }
async function setup() {
  albums = [{ id: "a", name: "Favorites", item_count: 1, created_at: "2026-01-01" }, { id: "b", name: "Sketches", item_count: 0, created_at: "2026-01-01" }];
  items = [item]; memberships = [{ album_id: "a", job_id: "old", image_index: 2 }]; jobs = [job]; failure = null; settledLog = EMPTY_LOG;
  vi.stubEnv("VITE_API_BASE", "https://api.example.test/base");
  fetchMock = vi.fn<typeof fetch>(async (input, init) => {
    const path = String(input).replace("https://api.example.test/base", "");
    const method = init?.method ?? "GET";
    if (failure?.method === method && failure.path === path) return response({ detail: failure.detail, code: failure.code }, failure.status);
    if (path === "/jobs/trash/summary") return response({ count: jobs.filter(value => value.trashed_at !== null).length, retention_days: 30 });
    if (path.split("?")[0] === "/jobs" && method === "GET") return response(jobs);
    if (path === "/jobs/old" && method === "GET") return response(job);
    if (path === "/jobs/old/albums") return response(memberships);
    if (path === "/jobs/grid/albums") return response([]);
    if (/^\/jobs\/(old|grid)\/trash$/.test(path) && method === "POST") {
      const jobId = path.split("/")[2];
      jobs = jobs.map(value => value.id === jobId ? { ...value, trashed_at: "2026-01-02T00:00:00Z", purge_at: "2026-02-01T00:00:00Z" } : value);
      items = items.filter(value => value.job_id !== jobId);
      albums[0].item_count = items.length;
      return response(jobs.find(value => value.id === jobId));
    }
    if ((path === "/jobs/old" || path === "/jobs/grid") && method === "DELETE") {
      const jobId = path.split("/")[2];
      jobs = jobs.filter(job => job.id !== jobId);
      items = items.filter(item => item.job_id !== jobId);
      albums[0].item_count = items.length;
      return response(undefined, 204);
    }
    if (path === "/albums" && method === "GET") return response([...albums]);
    if (path === "/albums/a/items" && method === "GET") return response([...items]);
    const albumItemMatch = path.match(/^\/albums\/([ab])\/items\/([^/]+)\/(\d+)$/);
    if (albumItemMatch) {
      const [, albumId, jobId, rawIndex] = albumItemMatch; const index = Number(rawIndex);
      if (method === "PUT") {
        if (!memberships.some(m => m.album_id === albumId && m.job_id === jobId && m.image_index === index)) memberships.push({ album_id: albumId, job_id: jobId, image_index: index });
        if (albumId === "a" && !items.some(value => value.job_id === jobId && value.image_index === index)) items.push(makeAlbumItem({ job_id: jobId, image_index: index }));
      } else {
        memberships = memberships.filter(m => m.album_id !== albumId || m.job_id !== jobId || m.image_index !== index);
        if (albumId === "a") items = items.filter(value => value.job_id !== jobId || value.image_index !== index);
      }
      albums.find(a => a.id === albumId)!.item_count = albumId === "a" ? items.length : new Set(memberships.filter(m => m.album_id === albumId).map(m => m.job_id + ":" + m.image_index)).size;
      return response(undefined, 204);
    }
    if (path === "/albums" && method === "POST") { albums.push({ id: "c", name: JSON.parse(String(init?.body)).name, item_count: 0, created_at: "today" }); return response(albums[2], 201); }
    if (path === "/albums/a" && method === "PATCH") { albums[0] = { ...albums[0], name: JSON.parse(String(init?.body)).name }; return response(albums[0]); }
    if (path === "/albums/a" && method === "DELETE") { albums = albums.filter(a => a.id !== "a"); return response(undefined, 204); }
    throw new Error("Unexpected request " + method + " " + path);
  });
  vi.stubGlobal("fetch", fetchMock);
  container = document.createElement("div"); document.body.append(container); root = createRoot(container);
}
async function render(onJobsDeleted = vi.fn(), onUseSource?: (source: ImageSourceReference) => void, settledJobs: JobLog<Job> = EMPTY_LOG) {
  openCreatePanel();
  await act(async () => { root.render(<AppProviders><Layout gallery={<GalleryArea initialView="all" onJobsDeleted={onJobsDeleted} onUseSource={onUseSource} settledJobs={settledJobs} />}><span>Generation panel</span></Layout></AppProviders>); await flush(); });
}
// The jobs that have settled in this test, as the app passes them to the gallery.
let settledLog: JobLog<Job> = EMPTY_LOG;
async function settle(job: Job) {
  settledLog = appendLog(settledLog, [job]);
  await render(vi.fn(), undefined, settledLog);
}
/** Ends the window in which the gallery gathers the refreshes that settled jobs ask for, as a second passing would. */
async function afterCoalescing() {
  await act(async () => { endCoalescingWindows(); await flush(); });
}
// The newest dialog the test opened.
const openedDialog = () => Array.from(document.body.querySelectorAll<HTMLElement>('[role="dialog"]')).at(-1);
function button(text: string, scope: ParentNode = openedDialog() ?? document.body): HTMLButtonElement {
  const found = Array.from(scope.querySelectorAll<HTMLButtonElement>("button")).find(b => b.textContent?.trim() === text);
  if (!found) throw new Error("Missing button " + text);
  return found;
}
async function click(element: HTMLElement) { await act(async () => { element.click(); await flush(); }); }
/** Lets requests and renders run until `check` holds, or fails after a while. */
async function until(check: () => boolean) {
  for (let turn = 0; turn < 50 && !check(); turn += 1) await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); await flush(); });
  expect(check()).toBe(true);
}
async function named(label: string) { await click(document.body.querySelector<HTMLElement>(`[aria-label="${label}"]`)!); }
async function name(value: string) {
  await act(async () => { const field = document.body.querySelector<HTMLInputElement>('[role="dialog"] .mantine-TextInput-input') ?? document.body.querySelector<HTMLInputElement>(".mantine-TextInput-input")!; Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(field, value); field.dispatchEvent(new Event("input", { bubbles: true })); await flush(); });
}
function calls(path: string, method = "GET") { return fetchMock.mock.calls.filter(([url, init]) => String(url) === "https://api.example.test/base" + path && init?.method === method); }
function checkbox(label: string) { return document.body.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`)!; }
/** The name of the open album, as the breadcrumb gives it. */
function openName() { return container.querySelector('.gallery-breadcrumb [aria-current="page"]')?.textContent; }
async function openImage() {
  await openAlbum("Favorites");
  await named("View image 3 for job old");
  await until(() => document.body.querySelector(".gallery-viewer__content") !== null);
}
async function setAutoAdd(checked: boolean) {
  await act(async () => {
    const input = container.querySelector<HTMLInputElement>('input[aria-label="New images go to this album"]')!;
    if (input.checked !== checked) input.click();
    await flush();
  });
}
afterEach(async () => { if (root) await act(async () => root.unmount()); container?.remove(); vi.unstubAllGlobals(); vi.unstubAllEnvs(); });

describe("Albums", () => {
  it("album list failure shows the api message and retry restores navigation while jobs stay usable", async () => {
    await setup();
    failure = { path: "/albums", method: "GET", status: 503, detail: "Collections are offline." };
    await render();
    // Jobs stay usable while the album list is down, and the Albums page says why it has no albums.
    await click(document.body.querySelector<HTMLElement>(`[aria-label^="old succeeded, "]`)!);
    await until(() => document.body.querySelector('[aria-label="Generation parameters"]') !== null);
    expect(document.body.querySelector('[aria-label="Generation parameters"]')?.textContent).toContain("old prompt");
    await click(document.body.querySelector<HTMLElement>(".mantine-Modal-close")!);
    await openAlbums();
    const nav = container.querySelector('.gallery-album-page')!;
    expect(nav.querySelector('[role="alert"]')?.textContent).toBe("Albums unavailable: Collections are offline.");
    // A failed retry keeps a usable retry action and the api's latest explanation.
    failure.detail = "Still offline.";
    await click(button("Retry", nav));
    expect(nav.querySelector('[role="alert"]')?.textContent).toBe("Albums unavailable: Still offline.");
    failure = null;
    await click(button("Retry", nav));
    expect(calls("/albums")).toHaveLength(3);
    expect(calls("/jobs?limit=24")).toHaveLength(1);
    expect(nav.querySelector('[role="alert"]')).toBeNull();
    await openAlbum("Favorites");
    expect(container.querySelectorAll('[aria-label="Album images"] img')).toHaveLength(1);
  });
  it("album items failure keeps the album open and retry shows items without clearing the list error", async () => {
    await setup(); await render();
    failure = { path: "/albums/a/items", method: "GET", status: 503, detail: [{ msg: "Images are offline." }] };
    await openAlbum("Favorites");
    expect(openName()).toBe("Favorites");
    expect(container.querySelector('[aria-label="Album load error"] [role="alert"]')?.textContent).toBe("Images are offline.");
    expect(container.textContent).not.toContain("No images in this album");
    // Make both requests fail independently, then recover just the items.
    failure = { path: "/albums", method: "GET", status: 503, detail: "Collections are offline." };
    const handler = fetchMock.getMockImplementation()!;
    fetchMock.mockImplementation((input, init) => String(input).endsWith("/albums/a/items")
      ? Promise.resolve(response({ detail: "Images are still offline." }, 503)) : handler(input, init));
    await click(button("Refresh"));
    const errorView = container.querySelector('[aria-label="Album load error"]')!;
    expect(errorView.querySelector('[role="alert"]')?.textContent).toBe("Images are still offline.");
    fetchMock.mockImplementation(handler);
    await click(button("Retry", errorView));
    expect(calls("/albums/a/items")).toHaveLength(3);
    expect(calls("/albums")).toHaveLength(2);
    expect(openName()).toBe("Favorites");
    expect(container.querySelector('[aria-label="Album load error"]')).toBeNull();
    expect(container.querySelector('[aria-label="Album images"] img')?.getAttribute("src")).toBe("https://api.example.test/base/jobs/old/images/2/thumbnail?size=256");
    // The album list's own error waits on the Albums page, which the breadcrumb returns to.
    await click(button("Albums", container.querySelector(".gallery-breadcrumb")!));
    expect(container.querySelector('.gallery-album-page [role="alert"]')?.textContent).toBe("Albums unavailable: Collections are offline.");
  });
  it("album item retry filters session deleted images from stale responses", async () => {
    await setup(); await render();
    await click(document.body.querySelector<HTMLElement>(`[aria-label^="old succeeded, "]`)!);
    await click(button("Move to trash"));
    failure = { path: "/albums/a/items", method: "GET", status: 503, detail: "Items unavailable." };
    await openAlbum("Favorites");
    expect(container.querySelector('[aria-label="Album load error"] [role="alert"]')?.textContent).toBe("Items unavailable.");
    failure = null;
    items = [item, { ...item, job_id: "survivor", url: "/jobs/survivor/images/2" }];
    await click(button("Retry", container.querySelector('[aria-label="Album load error"]')!));
    expect(container.querySelector('[aria-label="View image 3 for job old"]')).toBeNull();
    expect(container.querySelector('[aria-label="View image 3 for job survivor"]')).not.toBeNull();
    expect(container.querySelectorAll('[aria-label="Album images"] img')).toHaveLength(1);
    expect(openName()).toBe("Favorites");
  });
  it("auto-add sends every image once, shows them in the album without reading its items, and refreshes the album list once", async () => {
    await setup(); await render(); await openAlbum("Favorites");
    expect(container.querySelector<HTMLInputElement>('input[aria-label="New images go to this album"]')?.checked).toBe(false);
    await setAutoAdd(true);
    const settled = makeJob({ id: "generated", state: "succeeded", images: [makeJobImage(4), makeJobImage(8)] });
    const listReads = calls("/albums").length;
    const itemReads = calls("/albums/a/items").length;
    await settle(settled);
    expect(calls("/albums/a/items/generated/4", "PUT")).toHaveLength(1);
    expect(calls("/albums/a/items/generated/8", "PUT")).toHaveLength(1);
    expect(container.querySelector('.gallery-result-status[role="status"]')?.textContent).toBe("Added to Favorites");
    // The images join the album at once, the last added first, as the api lists them.
    expect(Array.from(container.querySelectorAll('[aria-label="Album images"] [aria-label^="View image"]'), tile => tile.getAttribute("aria-label")))
      .toEqual(["View image 9 for job generated", "View image 5 for job generated", "View image 3 for job old"]);
    expect(calls("/albums/a/items").length).toBe(itemReads);
    expect(calls("/albums").length).toBe(listReads);
    await afterCoalescing();
    expect(calls("/albums").length).toBe(listReads + 1);
    expect(calls("/albums/a/items").length).toBe(itemReads);
    await click(button("Albums", container.querySelector(".gallery-breadcrumb")!));
    expect(albumCard("Favorites").textContent).toContain("3 images");
    await settle({ ...settled });
    await afterCoalescing();
    expect(calls("/albums/a/items/generated/4", "PUT")).toHaveLength(1);
    expect(calls("/albums/a/items/generated/8", "PUT")).toHaveLength(1);
    expect(calls("/albums/a/items").length).toBe(itemReads);
  });
  it("auto-add stays off for disabled and failed settlements, resets on leave, and ignores another view", async () => {
    await setup(); await render(); await openAlbum("Favorites");
    const off = makeJob({ id: "off", state: "succeeded", images: [makeJobImage(1)] });
    await settle(off);
    expect(calls("/albums/a/items/off/1", "PUT")).toHaveLength(0);
    await setAutoAdd(true);
    const failed = makeJob({ id: "failed", state: "failed", images: [makeJobImage(2)] });
    await settle(failed);
    expect(calls("/albums/a/items/failed/2", "PUT")).toHaveLength(0);
    await click(button("All jobs"));
    await openAlbum("Favorites");
    expect(container.querySelector<HTMLInputElement>('input[aria-label="New images go to this album"]')?.checked).toBe(false);
    await setAutoAdd(true);
    await click(button("All jobs"));
    const otherView = makeJob({ id: "other-view", state: "succeeded", images: [makeJobImage(3)] });
    await settle(otherView);
    expect(calls("/albums/a/items/other-view/3", "PUT")).toHaveLength(0);
  });
  it("album options open a menu outside the album cards, and Rename and Delete give focus back to the options button", async () => {
    await setup(); await render(); await openAlbums();
    const nav = container.querySelector('.gallery-album-page')!;
    const options = nav.querySelector<HTMLButtonElement>('[aria-label="Album options for Favorites"]')!;
    await click(options);
    const menu = document.body.querySelector<HTMLElement>('[role="menu"]')!;
    expect(menu).not.toBeNull();
    expect(nav.contains(menu)).toBe(false);
    expect(options.getAttribute("aria-expanded")).toBe("true");
    expect(Array.from(menu.querySelectorAll('[role="menuitem"]'), item => item.textContent?.trim())).toEqual(["Rename", "Delete album"]);
    await click(options);
    expect(document.body.querySelector('[role="menu"]')).toBeNull();
    for (const item of ["Rename", "Delete album"]) {
      await click(options);
      await click(Array.from(document.body.querySelectorAll<HTMLElement>('[role="menuitem"]')).find(value => value.textContent?.trim() === item)!);
      expect(document.body.querySelector('[role="menu"]')).toBeNull();
      expect(document.body.querySelector('[role="dialog"]')).not.toBeNull();
      await click(button("Cancel"));
      expect(document.activeElement).toBe(options);
    }
  });

  it("Tab and Shift+Tab close the album menu and move to the next or previous control of the album cards", async () => {
    await setup(); await render(); await openAlbums();
    const nav = container.querySelector('.gallery-album-page')!;
    const options = nav.querySelector<HTMLButtonElement>('[aria-label="Album options for Favorites"]')!;
    const menu = () => document.body.querySelector<HTMLElement>('[role="menu"]');
    // After the options button comes the next card's open button, before it its own card's.
    for (const [shiftKey, target] of [[false, "b"], [true, "a"]] as const) {
      await click(options);
      const item = menu()!.querySelector<HTMLElement>('[role="menuitem"]')!;
      item.focus();
      const tab = new KeyboardEvent("keydown", { key: "Tab", shiftKey, bubbles: true, cancelable: true });
      await act(async () => { item.dispatchEvent(tab); await flush(); });
      await act(async () => { await new Promise(resolve => setTimeout(resolve, 20)); });
      expect(tab.defaultPrevented).toBe(true);
      expect(menu()).toBeNull();
      expect(options.getAttribute("aria-expanded")).toBe("false");
      expect(document.activeElement?.closest(".gallery-album-card")?.getAttribute("data-album-id")).toBe(target);
      expect(document.activeElement?.classList.contains("gallery-album-card__open")).toBe(true);
    }
  });

  it("a scroll of the page or the album cards, or a resize, closes the album menu and leaves focus where it was", async () => {
    await setup(); await render(); await openAlbums();
    const nav = container.querySelector('.gallery-album-page')!;
    const options = nav.querySelector<HTMLButtonElement>('[aria-label="Album options for Favorites"]')!;
    const menu = () => document.body.querySelector<HTMLElement>('[role="menu"]');
    const elsewhere = button("Refresh");
    // jsdom has no layout, so the button's place is set by hand; a scroll that moves it closes the menu.
    let place = { x: 300, y: 200 };
    vi.spyOn(options, "getBoundingClientRect").mockImplementation(() => new DOMRect(place.x, place.y, 36, 36));
    for (const [close, moved] of [
      [() => document.dispatchEvent(new Event("scroll")), { x: 300, y: 120 }],
      [() => nav.dispatchEvent(new Event("scroll")), { x: 180, y: 200 }],
      [() => window.dispatchEvent(new Event("resize")), { x: 300, y: 200 }],
    ] as const) {
      place = { x: 300, y: 200 };
      // A press focuses the button, which the menu would otherwise give focus back to as it closes.
      options.focus();
      await click(options);
      expect(menu()).not.toBeNull();
      // A scroll inside the menu, or one that has not moved the button since the menu opened, does not close it.
      await act(async () => { menu()!.dispatchEvent(new Event("scroll")); document.dispatchEvent(new Event("scroll")); await flush(); });
      expect(menu()).not.toBeNull();
      place = moved;
      elsewhere.focus();
      await act(async () => { close(); await flush(); });
      await act(async () => { await new Promise(resolve => setTimeout(resolve, 20)); });
      expect(menu()).toBeNull();
      expect(options.getAttribute("aria-expanded")).toBe("false");
      expect(document.activeElement).toBe(elsewhere);
    }
  });

  it("after Delete album succeeds, focus moves to New album, the first card", async () => {
    await setup(); await render(); await openAlbums();
    const nav = container.querySelector('.gallery-album-page')!;
    await named("Album options for Favorites");
    await click(Array.from(document.body.querySelectorAll<HTMLElement>('[role="menuitem"]')).find(value => value.textContent?.trim() === "Delete album")!);
    await click(button("Delete album"));
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 20)); });
    expect(nav.querySelector('[aria-label="Album options for Favorites"]')).toBeNull();
    expect(document.activeElement).toBe(nav.querySelector("[data-album-new]"));
    expect(document.activeElement?.textContent).toBe("New album");
  });

  it("the row of tabs fades at the edge where tabs are out of sight, so a tab pushed out of a phone's row can be found", async () => {
    // jsdom has no layout: the row is 200 px wide holding 320 px of tabs, as 390 px of English holds them.
    const sizes = { scrollWidth: 320, clientWidth: 200 };
    const originals = (["scrollWidth", "clientWidth"] as const).map(name => [name, Object.getOwnPropertyDescriptor(Element.prototype, name)] as const);
    for (const name of ["scrollWidth", "clientWidth"] as const) {
      Object.defineProperty(Element.prototype, name, {
        configurable: true,
        get(this: Element) { return this.classList.contains("gallery-view-tabs__scroller") ? sizes[name] : 0; },
      });
    }
    try {
      await setup();
      await render();
      const row = container.querySelector<HTMLElement>(".gallery-view-tabs__scroller")!;
      const edges = () => [row.hasAttribute("data-fade-start"), row.hasAttribute("data-fade-end")];
      expect(edges()).toEqual([false, true]);
      // The tab order is the same four tabs, and the fade takes no taps from them.
      expect(viewTabs().map(tab => tab.textContent)).toEqual(["Favorites", "All jobs", "Albums", "Unfiled"]);
      const scrollTo = async (left: number) => {
        row.scrollLeft = left;
        await act(async () => { row.dispatchEvent(new Event("scroll")); });
      };
      await scrollTo(60);
      expect(edges()).toEqual([true, true]);
      await scrollTo(120);
      expect(edges()).toEqual([true, false]);
      await scrollTo(0);
      expect(edges()).toEqual([false, true]);
      // A row that fits has nothing to hint at.
      sizes.scrollWidth = 200;
      await scrollTo(0);
      expect(edges()).toEqual([false, false]);
    } finally {
      for (const [name, descriptor] of originals) {
        if (descriptor) Object.defineProperty(Element.prototype, name, descriptor); else Reflect.deleteProperty(Element.prototype, name);
      }
    }
  });

  it("a tab that takes keyboard focus is scrolled wholly into the row, as a pressed one is", async () => {
    const reveal = vi.spyOn(HTMLElement.prototype, "scrollIntoView").mockImplementation(() => {});
    try {
      await setup();
      await render();
      await act(async () => { viewTabs()[2]!.focus(); });
      expect(reveal).toHaveBeenCalledWith({ block: "nearest", inline: "nearest" });
      expect(reveal.mock.contexts.at(-1)).toBe(viewTabs()[2]);
    } finally {
      reveal.mockRestore();
    }
  });

  it("the tabs name the views, with Trash in the menu, and the Albums page lists a card for each album with its cover, name and count; a card opens the album, whose breadcrumb leads back, and All jobs restores the jobs", async () => {
    await setup();
    albums[0].cover = { job_id: "old", image_index: 2, url: "/jobs/old/images/2", thumbnail_url: "/jobs/old/images/2/thumbnail", width: null, height: null };
    await render();
    const gallery = container.querySelector<HTMLElement>('[data-layout-column="gallery"]');
    expect(gallery).not.toBeNull();
    expect(gallery?.textContent).toContain("Gallery"); expect(gallery?.textContent).not.toContain("Generation panel");
    const tabs = container.querySelector('nav[aria-label="Views"]')!;
    expect(viewTabs().map(tab => tab.textContent)).toEqual(["Favorites", "All jobs", "Albums", "Unfiled"]);
    expect(tabs.querySelector('button[aria-current="true"]')?.textContent).toBe("All jobs");
    expect(tabs.textContent).not.toMatch(/All jobs\s*\(\d+\)/);
    expect(tabs.textContent).not.toContain("Trash");
    expect(container.querySelector(".gallery-album-cards")).toBeNull();
    await openAlbums();
    expect(tabs.querySelector('button[aria-current="true"]')?.textContent).toBe("Albums");
    const page = container.querySelector<HTMLElement>(".gallery-album-page")!;
    const cards = Array.from(page.querySelectorAll<HTMLElement>(".gallery-album-card"));
    // New album is the first card, then each album in the api's order, each with its count and its own menu.
    expect(cards.map(card => card.querySelector(".gallery-album-card__name")?.textContent)).toEqual(["New album", "Favorites", "Sketches"]);
    expect(cards[0]!.matches("[data-album-new]")).toBe(true);
    expect(cards.slice(1).map(card => card.querySelector(".gallery-album-card__count")?.textContent)).toEqual(["1 image", "0 images"]);
    expect(page.querySelector('[aria-label="Album options for Favorites"]')).not.toBeNull();
    // The cover is the album's own, asked for as a thumbnail; an album without one draws a placeholder.
    expect(cards[1]!.querySelector("img")?.getAttribute("src")).toBe("https://api.example.test/base/jobs/old/images/2/thumbnail?size=512");
    expect(cards[2]!.querySelector("img")).toBeNull();
    expect(page.querySelector("[draggable=true]")).toBeNull();
    expect(container.querySelector('[aria-label^="old succeeded, "]')).toBeNull();
    await click(page.querySelector<HTMLElement>('[data-album-id="a"] .gallery-album-card__open')!);
    const grid = container.querySelector('[aria-label="Album images"]')!;
    expect(tabs.querySelector('button[aria-current="true"]')?.textContent).toBe("Albums");
    expect(container.querySelector(".gallery-breadcrumb")?.textContent).toBe("Albums›Favorites");
    expect(openName()).toBe("Favorites");
    expect(container.querySelector(".gallery-album-cards")).toBeNull();
    // The card that was pressed is gone, so focus is on the album's name, which a screen reader then reads.
    expect(document.activeElement).toBe(container.querySelector(".gallery-breadcrumb__name"));
    expect(grid.querySelectorAll("img")).toHaveLength(1);
    expect(grid.querySelector("img")?.src).toBe("https://api.example.test/base/jobs/old/images/2/thumbnail?size=256");
    expect(container.querySelector('[aria-label^="old succeeded, "]')).toBeNull();
    // The breadcrumb's Albums goes back to the cards.
    await click(button("Albums", container.querySelector(".gallery-breadcrumb")!));
    expect(container.querySelector(".gallery-breadcrumb")).toBeNull();
    expect(container.querySelectorAll(".gallery-album-card")).toHaveLength(3);
    // The breadcrumb that was pressed is gone, so focus is on the card of the album the user came from.
    expect(document.activeElement).toBe(container.querySelector('[data-album-id="a"] .gallery-album-card__open'));
    await click(button("All jobs"));
    const jobCard = container.querySelector('[aria-label^="old succeeded, "]');
    expect(jobCard).not.toBeNull();
    expect(jobCard!.closest('[aria-label="All jobs grid"]')).not.toBeNull();
    expect(container.querySelector(".gallery-album-cards")).toBeNull();
  });
  it("Trash is in the menu beside the tabs, shows its count, opens the Trash view, and its way back returns to the view it came from", async () => {
    await setup();
    jobs = [job, makeJob({ id: "gone", state: "succeeded", images: [makeJobImage(0)], trashed_at: "2026-01-02T00:00:00Z", purge_at: "2026-02-01T00:00:00Z" })];
    await render();
    await click(button("Unfiled"));
    await click(moreViews());
    const item = document.body.querySelector<HTMLElement>('.gallery-view-menu [role="menuitem"]')!;
    expect(item.textContent).toBe("Trash (1)");
    expect(item.hasAttribute("aria-current")).toBe(false);
    await click(item);
    expect(viewTabs().some(tab => tab.getAttribute("aria-current") === "true")).toBe(false);
    expect(container.querySelector('[aria-label="Trash jobs grid"]')).not.toBeNull();
    await click(moreViews());
    expect(document.body.querySelector('.gallery-view-menu [role="menuitem"]')?.getAttribute("aria-current")).toBe("true");
    await click(moreViews());
    const back = button("Back to Unfiled", container);
    await click(back);
    expect(button("Unfiled", container.querySelector('nav[aria-label="Views"]')!).getAttribute("aria-current")).toBe("true");
    // The way back that was pressed is gone, so focus is on the tab that became current.
    expect(document.activeElement).toBe(button("Unfiled", container.querySelector('nav[aria-label="Views"]')!));
    expect(container.querySelector('[aria-label="Trash jobs grid"]')).toBeNull();
    expect(container.querySelector(".gallery-trash-back")).toBeNull();
  });
  it("an album list that fails to load shows its error and Retry in an open album too, whose breadcrumb never shows an id for a name", async () => {
    await setup(); await render();
    await openAlbum("Favorites");
    expect(container.querySelector(".gallery-album-header")).not.toBeNull();
    // Refresh asks for the list again, which fails: the album list read before stays, with its error.
    failure = { path: "/albums", method: "GET", status: 503, detail: "Collections are offline." };
    await click(button("Refresh"));
    const header = container.querySelector<HTMLElement>("[data-album-scope]")!;
    expect(header.querySelector('[role="alert"]')?.textContent).toBe("Albums unavailable: Collections are offline.");
    expect(openName()).toBe("Favorites");
    failure = null;
    await click(button("Retry", header));
    expect(container.querySelector("[data-album-scope] [role=\"alert\"]")).toBeNull();
    // The album deleted elsewhere is not in the list read next: the breadcrumb names it with an ellipsis, never its id.
    albums = [];
    await click(button("Refresh"));
    expect(openName()).toBe("…");
    expect(container.querySelector(".gallery-breadcrumb")!.textContent).toBe("Albums›…");
    expect(container.querySelector('[aria-label^="Album options for"]')).toBeNull();
  });
  it("renaming the open album, or switching the language, announces no change of view", async () => {
    await setup(); await render();
    const status = () => container.querySelector(".gallery-view-status")?.textContent;
    await openAlbum("Favorites");
    expect(status()).toBe("Showing Albums › Favorites");
    await named("Album options for Favorites"); await click(button("Rename")); await name("Renamed");
    await click(button("Save album"));
    expect(openName()).toBe("Renamed");
    expect(status()).toBe("Showing Albums › Favorites");
    await click(button("Albums", container.querySelector(".gallery-breadcrumb")!));
    expect(status()).toBe("Showing Albums");
  });
  it("lists thirty albums as cards after New album in the api's order, a long name whole in its title and in its menu's name", async () => {
    await setup();
    const long = "A very long album name that goes on and on and on, past any card".slice(0, 64);
    albums = Array.from({ length: 30 }, (_, index) => ({ id: `x${index}`, name: index === 7 ? long : `Album ${String(index + 1).padStart(2, "0")}`, item_count: index, created_at: "2026-01-01" }));
    await render(); await openAlbums();
    const cards = Array.from(container.querySelectorAll<HTMLElement>(".gallery-album-card"));
    expect(cards).toHaveLength(31);
    expect(cards.slice(1).map(card => card.querySelector(".gallery-album-card__name")?.textContent)).toEqual(albums.map(album => album.name));
    const card = container.querySelector<HTMLElement>('[data-album-id="x7"]')!;
    expect(card.querySelector(".gallery-album-card__name")?.getAttribute("title")).toBe(long);
    expect(card.querySelector(`[aria-label="Album options for ${long}"]`)).not.toBeNull();
    expect(card.querySelector(".gallery-album-card__count")?.textContent).toBe("7 images");
    // A card's open button and its menu are siblings, never one inside the other.
    expect(card.querySelector(".gallery-album-card__open button")).toBeNull();
    expect(card.querySelector(".gallery-album-card__options")?.closest(".gallery-album-card__open")).toBeNull();
  });
  it("album viewer fetches each job once per opening and shows a deleted job error", async () => {
    await setup(); await render(); await openImage();
    expect(document.body.querySelector('[aria-label="Generation parameters"]')?.textContent).toContain("old prompt"); expect(calls("/jobs/old")).toHaveLength(1);
    await click(document.body.querySelector<HTMLElement>(".mantine-Modal-close")!);
    jobs = []; await click(button("Refresh")); await named("View image 3 for job old");
    expect(calls("/jobs/old")).toHaveLength(2); expect(document.body.textContent).toContain("old prompt");
    await click(document.body.querySelector<HTMLElement>(".mantine-Modal-close")!);
    failure = { path: "/jobs/old", method: "GET", status: 404, detail: "job not found" };
    await named("View image 3 for job old"); expect(document.body.querySelector('[role="alert"]')?.textContent).toContain("deleted elsewhere (404)");
  });
  it("uses an album tile image as the source and closes the shared viewer", async () => {
    await setup();
    const onUseSource = vi.fn<(source: ImageSourceReference) => void>();
    await render(vi.fn(), onUseSource);
    await openAlbum("Favorites");
    await named("View image 3 for job old");
    await click(document.body.querySelector<HTMLElement>('[role="dialog"] [aria-label="Use as source image (image 3)"]')!);
    expect(onUseSource).toHaveBeenCalledWith({ kind: "image", job_id: "old", index: 2 });
    expect(document.body.querySelector('[role="dialog"]')).toBeNull();
  });
  it("create validates trimmed names and retains 409 and 422 errors before retry", async () => {
    await setup(); await render(); await openAlbums(); await click(button("New album"));
    for (const invalid of ["   ", "x".repeat(65)]) { await name(invalid); await click(button("Save album")); expect(document.body.textContent).toContain("1–64"); expect(calls("/albums", "POST")).toHaveLength(0); }
    await name("  New collection  ");
    for (const [status, code, detail, message] of [[409, "album_name_conflict", "album name already exists", "album name already exists"], [422, "validation_error", [{ msg: "invalid album name" }], "invalid album name"]] as const) {
      failure = { path: "/albums", method: "POST", status, detail, code }; await click(button("Save album")); expect(document.body.querySelector('[role="dialog"]')).not.toBeNull(); expect(document.body.querySelector('[role="alert"]')?.textContent).toBe(message);
    }
    failure = null; const count = calls("/albums").length; await click(button("Save album"));
    expect(document.body.querySelector('[role="dialog"]')).toBeNull(); expect(albumCard("New collection").textContent).toContain("0 images"); expect(calls("/albums").length).toBeGreaterThan(count);
    expect(calls("/albums", "POST").at(-1)?.[1]?.body).toBe(JSON.stringify({ name: "New collection" }));
  });
  it("New album is the first card, so a new album never pushes it out of reach, and its dialog gives focus back to it when cancelled, and a saved album's card takes it", async () => {
    await setup(); await render(); await openAlbums();
    const newCard = () => container.querySelector<HTMLElement>("[data-album-new]")!;
    newCard().focus();
    await click(newCard());
    await until(() => document.body.querySelector('[role="dialog"] .mantine-TextInput-input') !== null);
    await click(button("Cancel"));
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 20)); });
    expect(document.activeElement).toBe(newCard());
    await click(newCard());
    await name("New collection");
    const reveal = vi.spyOn(HTMLElement.prototype, "scrollIntoView").mockImplementation(() => {});
    await click(button("Save album"));
    await until(() => container.querySelector(".gallery-album-card[data-album-id=\"c\"]") !== null);
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 20)); });
    // A new card is appended after the others, maybe far down the page: it is focused and scrolled into view.
    const created = container.querySelector<HTMLElement>('[data-album-id="c"] .gallery-album-card__open')!;
    expect(document.activeElement).toBe(created);
    expect(reveal.mock.contexts).toContain(created);
    reveal.mockRestore();
    // The cards after it, the new one last, leave it first.
    expect(container.querySelector(".gallery-album-cards")!.firstElementChild).toBe(newCard());
    expect(albumCard("New collection").textContent).toContain("0 images");
  });
  it("a failed reload after New album shows the list's error on the Albums page, and a later refresh lists the album without moving focus", async () => {
    await setup(); await render(); await openAlbums();
    await click(button("New album"));
    await until(() => document.body.querySelector('[role="dialog"] .mantine-TextInput-input') !== null);
    await name("New collection");
    failure = { path: "/albums", method: "GET", status: 500, detail: "try again" };
    await click(button("Save album"));
    await until(() => container.querySelector('.gallery-album-page [role="alert"]')?.textContent?.includes("try again") === true);
    expect(calls("/albums", "POST")).toHaveLength(1);
    failure = null;
    const focused = document.activeElement;
    await click(button("Refresh"));
    await until(() => container.querySelector(".gallery-album-card[data-album-id=\"c\"]") !== null);
    expect(container.querySelector('.gallery-album-page [role="alert"]')).toBeNull();
    expect(document.activeElement).toBe(focused);
  });
  it("rename refreshes counts and delete requires confirmation and preserves failures", async () => {
    await setup(); await render(); await openAlbums(); await named("Album options for Favorites"); await click(button("Rename")); await name(" Renamed ");
    failure = { path: "/albums/a", method: "PATCH", status: 409, detail: "album name already exists", code: "album_name_conflict" };
    await click(button("Save album")); expect(document.body.querySelector('[role="alert"]')?.textContent).toContain("album name already exists");
    failure = null; let count = calls("/albums").length; await click(button("Save album")); expect(albumCard("Renamed").textContent).toContain("1 image"); expect(calls("/albums").length).toBeGreaterThan(count);
    await openAlbum("Renamed"); await named("Album options for Renamed"); await click(button("Delete album"));
    expect(document.body.textContent).toContain("Images stay in the gallery."); expect(document.body.textContent?.match(/Delete album\?/g)).toHaveLength(1); expect(calls("/albums/a", "DELETE")).toHaveLength(0);
    expectConfirmLayout(document.body.querySelector<HTMLElement>('[role="dialog"]'), { safe: "Cancel", confirm: "Delete album", destructive: true });
    await click(button("Cancel")); expect(calls("/albums/a", "DELETE")).toHaveLength(0); await named("Album options for Renamed"); await click(button("Delete album"));
    failure = { path: "/albums/a", method: "DELETE", status: 500, detail: "try again" }; await click(button("Delete album")); expect(document.body.querySelector('[role="dialog"]')).not.toBeNull(); expect(document.body.textContent).toContain("try again");
    failure = null; count = calls("/albums").length; await click(button("Delete album")); expect(container.textContent).not.toContain("Renamed"); expect(calls("/albums").length).toBeGreaterThan(count);
    // Deleting the open album leaves it for the album cards; the jobs stay in All jobs.
    expect(container.querySelector(".gallery-breadcrumb")).toBeNull(); expect(container.querySelector("[data-album-new]")).not.toBeNull();
    await click(button("All jobs")); expect(container.querySelector('[aria-label^="old succeeded, "]')).not.toBeNull();
  });
  it("viewer chips show the active image membership and album tiles preselect each image", async () => {
    await setup(); await render(); await openImage();
    expect(checkbox("Favorites for image 3").checked).toBe(true); expect(document.body.querySelector('input[aria-label="Favorites for image 1"]')).toBeNull();
    let count = calls("/albums").length; let itemCount = calls("/albums/a/items").length;
    await click(document.body.querySelector<HTMLElement>('[aria-label="Image 1 of job old"]')!);
    expect(checkbox("Favorites for image 1").checked).toBe(false);
    await click(checkbox("Sketches for image 1")); expect(calls("/albums/b/items/old/0", "PUT")).toHaveLength(1); expect(checkbox("Sketches for image 1").checked).toBe(true); expect(calls("/albums").length).toBeGreaterThan(count);
    count = calls("/albums").length; itemCount = calls("/albums/a/items").length;
    await click(document.body.querySelector<HTMLElement>('[aria-label="Image 3 of job old"]')!);
    await click(checkbox("Favorites for image 3")); expect(calls("/albums/a/items/old/2", "DELETE")).toHaveLength(1); expect(checkbox("Favorites for image 3").checked).toBe(false); expect(calls("/albums").length).toBeGreaterThan(count); expect(calls("/albums/a/items").length).toBeGreaterThan(itemCount); expect(container.querySelectorAll('[aria-label="Album images"] img')).toHaveLength(0);
    itemCount = calls("/albums/a/items").length; await click(document.body.querySelector<HTMLElement>('[aria-label="Image 1 of job old"]')!); await click(checkbox("Favorites for image 1")); expect(calls("/albums/a/items/old/0", "PUT")).toHaveLength(1); expect(calls("/albums/a/items").length).toBeGreaterThan(itemCount);
  });
  it("an image added by the viewer's chip shows a brief line where the toast would be, says it in the viewer's status, and the line goes after its time", async () => {
    await setup(); await render(); await openImage();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    try {
      const slot = () => document.body.querySelector<HTMLElement>(".gallery-viewer__undo")!;
      const status = document.body.querySelector<HTMLElement>(".gallery-viewer__result-status")!;
      expect(slot().textContent).toBe("");
      await click(checkbox("Sketches for image 3"));
      expect(slot().querySelector(".brief-notice")?.textContent).toBe("Added to Sketches");
      // It asks nothing, so it has no button, and the viewer's status, not the gallery's behind it, announces the result.
      expect(slot().querySelector("button")).toBeNull();
      expect(status.textContent).toBe("Added to Sketches");
      expect(container.querySelector(".gallery-result-status")?.textContent).toBe("");
      await act(async () => { vi.advanceTimersByTime(BRIEF_NOTICE_MS - 1); });
      expect(slot().querySelector(".brief-notice")).not.toBeNull();
      await act(async () => { vi.advanceTimersByTime(1); });
      expect(slot().querySelector(".brief-notice")).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });
  it("the brief line is timed from when it was set, so it keeps its time as it moves to the gallery when the viewer closes", async () => {
    await setup(); await render(); await openImage();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    try {
      await click(checkbox("Sketches for image 3"));
      expect(document.body.querySelector(".gallery-viewer__undo .brief-notice")).not.toBeNull();
      await act(async () => { vi.advanceTimersByTime(BRIEF_NOTICE_MS - 1000); });
      const close = Array.from(document.body.querySelectorAll<HTMLButtonElement>(".gallery-viewer__actions button")).find(candidate => candidate.textContent === "Close")!;
      await click(close);
      // In the gallery now, with the second it had left, not its whole time again.
      expect(container.querySelector(".gallery-notices .brief-notice")?.textContent).toBe("Added to Sketches");
      await act(async () => { vi.advanceTimersByTime(999); });
      expect(container.querySelector(".gallery-notices .brief-notice")).not.toBeNull();
      await act(async () => { vi.advanceTimersByTime(1); });
      expect(container.querySelector(".gallery-notices .brief-notice")).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });
  it("a brief line that ran out while the viewer was open never shows in the gallery", async () => {
    await setup(); await render(); await openImage();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    try {
      await click(checkbox("Sketches for image 3"));
      // The viewer's own line goes at its time; the viewer's close then finds nothing to show.
      await act(async () => { vi.advanceTimersByTime(BRIEF_NOTICE_MS); });
      const close = Array.from(document.body.querySelectorAll<HTMLButtonElement>(".gallery-viewer__actions button")).find(candidate => candidate.textContent === "Close")!;
      await click(close);
      expect(container.querySelector(".gallery-notices .brief-notice")).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });
  it("a brief line whose time passed while its timer did not fire is not shown when it mounts", async () => {
    await setup(); await render(); await openImage();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    try {
      await click(checkbox("Sketches for image 3"));
      expect(document.body.querySelector(".gallery-viewer__undo .brief-notice")).not.toBeNull();
      // The clock moves past its time without a timer callback running, as in a tab the browser has slowed.
      vi.setSystemTime(Date.now() + BRIEF_NOTICE_MS + 1000);
      const close = Array.from(document.body.querySelectorAll<HTMLButtonElement>(".gallery-viewer__actions button")).find(candidate => candidate.textContent === "Close")!;
      await act(async () => { close.click(); });
      expect(container.querySelector(".gallery-notices .brief-notice")).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });
  it("a membership load failure shows its error and leaves chips usable for add and remove", async () => {
    await setup();
    failure = { path: "/jobs/old/albums", method: "GET", status: 500, detail: "Memberships unavailable" };
    await render(); await openImage();
    expect(document.body.querySelector('[role="alert"]')?.textContent).toBe("Memberships unavailable");
    const chip = checkbox("Sketches for image 3");
    expect(chip.disabled).toBe(false);
    await click(chip);
    expect(calls("/albums/b/items/old/2", "PUT")).toHaveLength(1);
    expect(chip.checked).toBe(true);
    expect(chip.disabled).toBe(false);
    await click(chip);
    expect(calls("/albums/b/items/old/2", "DELETE")).toHaveLength(1);
    expect(chip.checked).toBe(false);
    expect(chip.disabled).toBe(false);
  });
  it("membership failures revert add and remove while a stale remove 404 drops locally", async () => {
    await setup(); await render(); await openImage();
    failure = { path: "/albums/b/items/old/2", method: "PUT", status: 500, detail: "cannot add" }; await click(checkbox("Sketches for image 3")); expect(checkbox("Sketches for image 3").checked).toBe(false); expect(document.body.textContent).toContain("cannot add");
    failure = { path: "/albums/a/items/old/2", method: "DELETE", status: 500, detail: "cannot remove" }; await click(checkbox("Favorites for image 3")); expect(checkbox("Favorites for image 3").checked).toBe(true); expect(document.body.textContent).toContain("cannot remove");
    failure = { path: "/albums/a/items/old/2", method: "DELETE", status: 404, detail: "gone" }; const count = calls("/albums").length; await click(checkbox("Favorites for image 3")); expect(checkbox("Favorites for image 3").checked).toBe(false); expect(document.body.querySelector('[role="alert"]')).toBeNull(); expect(calls("/albums").length).toBeGreaterThan(count);
  });
  it("moving jobs to Trash from the album viewer or the job grid refreshes counts and notifies the panel", async () => {
    await setup();
    const gridJob = makeJob({ ...job, id: "grid", images: [makeJobImage(2, { url: "/jobs/grid/images/2" })] });
    jobs.push(gridJob);
    items.push(makeAlbumItem({ ...item, job_id: gridJob.id, url: gridJob.images[0].url }));
    albums[0].item_count = 2;
    const onDeleted = vi.fn(); await render(onDeleted);
    await openAlbum("Favorites"); await named("View image 3 for job old");
    let count = calls("/albums").length; const itemCount = calls("/albums/a/items").length;
    await click(button("Move job to trash"));
    expect(calls("/jobs/old/trash", "POST")).toHaveLength(1);
    expect(onDeleted).toHaveBeenNthCalledWith(1, ["old"]);
    expect(calls("/albums").length).toBeGreaterThan(count);
    expect(calls("/albums/a/items").length).toBeGreaterThan(itemCount);
    expect(container.querySelectorAll('[aria-label="Album images"] img')).toHaveLength(1);
    await click(button("Albums", container.querySelector(".gallery-breadcrumb")!));
    expect(albumCard("Favorites").textContent).toContain("1 image");
    await click(button("All jobs", container)); await click(button("Refresh", container));
    expect(container.querySelector('[aria-label^="old succeeded, "]')).toBeNull();
    await click(document.body.querySelector<HTMLElement>(`[aria-label^="grid succeeded, "]`)!); count = calls("/albums").length;
    await click(button("Move to trash"));
    expect(calls("/jobs/grid/trash", "POST")).toHaveLength(1);
    expect(onDeleted).toHaveBeenCalledTimes(2); expect(onDeleted).toHaveBeenNthCalledWith(2, ["grid"]);
    expect(calls("/albums").length).toBeGreaterThan(count);
    expect(container.querySelector('[aria-label^="grid succeeded, "]')).toBeNull();
    await openAlbums();
    expect(albumCard("Favorites").textContent).toContain("0 images");
    await openAlbum("Favorites");
    expect(container.querySelectorAll('[aria-label="Album images"] img')).toHaveLength(0);
  });
});
