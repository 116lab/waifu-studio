import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Album, AlbumItem, FavoriteItem, Job } from "../api/client";
import { makeAlbumItem, makeJob, makeJobImage } from "../test-factories";
import { AppProviders } from "../theme";
import GalleryArea from "./gallery/GalleryArea";
import { intersect } from "./intersectionTestKit";
import { englishWords, LocaleSwitch, namesNotStartingWithVisibleText } from "./localeTestKit";
import { withJobBatches } from "./jobBatchTestKit";
import { appendLog, EMPTY_LOG, type JobLog } from "./jobs/jobLog";
import { moreViews, openAlbum, openTrash, openView, viewTabs } from "./galleryNavTestKit";

Object.defineProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT", { configurable: true, value: true });

// The vitest run fixes the time zone to Asia/Taipei; noon there on 6 November.
const NOW = "2026-11-06T12:00:00+08:00";
// The Select button's title keeps its keys in Latin letters, as Taiwanese keyboards print them.
const KEYCAPS = ["Shift", "Ctrl", "Esc"];
const ALBUMS: Album[] = [{ id: "a1", name: "Keep", created_at: "2026-01-01", updated_at: "2026-01-01", item_count: 2, cover: null }];

function job(id: string, imageCount: number, overrides: Partial<Job> = {}): Job {
  return makeJob({
    id, created_at: "2026-11-01T00:00:00Z",
    images: Array.from({ length: imageCount }, (_, index) => makeJobImage(index, { url: `/jobs/${id}/images/${index}`, thumbnail_url: `/jobs/${id}/images/${index}/thumbnail` })),
    ...overrides,
  });
}

/** What the fake api holds; each test starts from a fresh copy. */
let live: Job[] = [];
let trashed: Job[] = [];
let albumItems: AlbumItem[] = [];
let unfiled: Record<string, number[]> = {};
/** Marked images by `job:index`, with the time each was marked. */
let marked = new Map<string, string>();
/** More favorites than one page holds, for the paging test: their marks are listed after these. */
let filler = 0;
let changes: string[] = [];
let requests: string[] = [];
let failures: Record<string, { status: number; body: unknown }> = {};
/** Marking and unmarking wait for this, so a test can see the change before the api answers. */
let markAnswer: Promise<void> = Promise.resolve();
/** The time the fake api gives a new mark; a test sets an older one to put it on a later page. */
let markTime = "2026-11-06T04:00:00+00:00";
/** The first page of the plain job list waits for this, so a test can see what shows before it arrives. */
let firstJobsAnswer: Promise<void> = Promise.resolve();

function reset() {
  live = [job("m3", 3), job("s1", 1), job("s2", 1)];
  trashed = [
    job("t1", 1, { trashed_at: "2026-11-03T00:00:00Z", purge_at: "2099-01-01T00:00:00Z" }),
    job("t2", 1, { trashed_at: "2026-11-02T00:00:00Z", purge_at: "2099-01-01T00:00:00Z" }),
    job("t3", 2, { trashed_at: "2026-11-01T00:00:00Z", purge_at: "2099-01-01T00:00:00Z" }),
  ];
  albumItems = [makeAlbumItem({ job_id: "s2", image_index: 0 }), makeAlbumItem({ job_id: "s1", image_index: 0 })];
  unfiled = { m3: [0, 1], s2: [0] };
  // s1 was marked this morning, m3's third image yesterday; t1 and t3's second image belong to trashed jobs.
  marked = new Map([
    ["s1:0", "2026-11-06T01:00:00+00:00"],
    ["m3:2", "2026-11-05T01:00:00+00:00"],
    ["t1:0", "2026-11-04T01:00:00+00:00"],
    ["t3:1", "2026-11-04T00:00:00+00:00"],
  ]);
  filler = 0;
  changes = [];
  requests = [];
  failures = {};
  markAnswer = Promise.resolve();
  markTime = "2026-11-06T04:00:00+00:00";
  firstJobsAnswer = Promise.resolve();
}

function gate(): { wait: Promise<void>; open: () => void } {
  let open = () => {};
  const wait = new Promise<void>(resolve => { open = resolve; });
  return { wait, open };
}

function response(body: unknown, status = 200): Response {
  return { ok: status >= 200 && status < 300, status, json: async () => body } as Response;
}

/** A job as the api answers it: each image says whether it is marked. */
function answered(value: Job): Job {
  return { ...value, images: value.images.map(image => ({ ...image, favorite: marked.has(`${value.id}:${image.index}`) })) };
}

function favoriteItems(): FavoriteItem[] {
  const listed = [...marked].flatMap(([key, time]) => {
    const [jobId, index] = key.split(":") as [string, string];
    if (!live.some(value => value.id === jobId)) return [];
    const url = `/jobs/${jobId}/images/${index}`;
    return [{ job_id: jobId, image_index: Number(index), url, thumbnail_url: `${url}/thumbnail`, width: null, height: null, favorite: true, favorited_at: time }];
  });
  for (let index = 0; index < filler; index++) {
    const id = `f${String(index).padStart(2, "0")}`;
    const url = `/jobs/${id}/images/0`;
    listed.push({ job_id: id, image_index: 0, url, thumbnail_url: `${url}/thumbnail`, width: null, height: null, favorite: true, favorited_at: `2026-10-${String(30 - Math.floor(index / 2)).padStart(2, "0")}T00:00:00+00:00` });
  }
  return listed.sort((left, right) => right.favorited_at.localeCompare(left.favorited_at) || (left.job_id < right.job_id ? 1 : -1) || right.image_index - left.image_index);
}

async function serve(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const url = new URL(String(input), "http://api.test");
  const method = init?.method ?? "GET";
  const path = url.pathname;
  const request = `${method} ${path}${url.search}`;
  if (method !== "GET") changes.push(request);
  requests.push(request);
  const mark = /^\/jobs\/([^/]+)\/images\/(\d+)\/favorite$/.exec(path);
  if (mark) await markAnswer;
  const failure = failures[request];
  if (failure) return response(failure.body, failure.status);
  if (mark) {
    const key = `${mark[1]}:${mark[2]}`;
    if (method === "PUT") {
      if (trashed.some(value => value.id === mark[1]) && !marked.has(key)) return response({ code: "job_not_found", detail: "job not found" }, 404);
      if (!marked.has(key)) marked.set(key, markTime);
    } else marked.delete(key);
    return response({ job_id: mark[1], image_index: Number(mark[2]), favorite: method === "PUT" });
  }
  if (path === "/favorites") {
    const limit = Number(url.searchParams.get("limit") ?? 100);
    const at = url.searchParams.get("before_favorited_at");
    const all = favoriteItems();
    const from = at === null ? 0 : all.findIndex(item => item.favorited_at < at
      || (item.favorited_at === at && (item.job_id < url.searchParams.get("before_job_id")!
        || (item.job_id === url.searchParams.get("before_job_id") && item.image_index < Number(url.searchParams.get("before_image_index"))))));
    return response(from < 0 ? [] : all.slice(from, from + limit));
  }
  if (path === "/albums") return response(ALBUMS);
  if (/^\/albums\/a1\/items\/[^/]+\/\d+$/.test(path) && method === "PUT") return response(undefined, 204);
  if (path === "/albums/a1/items") return response(albumItems.map(item => ({ ...item, favorite: marked.has(`${item.job_id}:${item.image_index}`) })));
  if (path === "/jobs/trash/summary") return response({ count: trashed.length, retention_days: 30 });
  if (path === "/jobs") {
    if (url.searchParams.get("trashed") === "true") return response(trashed.map(answered));
    if (url.searchParams.get("unfiled") === "true") {
      return response(live.filter(value => unfiled[value.id]?.length).map(value => ({ ...answered(value), unfiled_indexes: unfiled[value.id] })));
    }
    // The plain list pages by limit and cursor, and answers a cursor it no longer lists, as a trashed job's, with a 404.
    const before = url.searchParams.get("before");
    if (before === null) await firstJobsAnswer;
    const at = before === null ? -1 : live.findIndex(value => value.id === before);
    if (before !== null && at < 0) return response({ code: "cursor_not_found", detail: "cursor not found" }, 404);
    return response(live.slice(at + 1, at + 1 + Number(url.searchParams.get("limit") ?? 100)).map(answered));
  }
  if (/^\/jobs\/[^/]+\/albums$/.test(path)) return response([]);
  const trash = /^\/jobs\/([^/]+)\/trash$/.exec(path);
  if (trash && method === "POST") {
    const moved = live.find(value => value.id === trash[1])!;
    live = live.filter(value => value !== moved);
    const record = { ...moved, trashed_at: "2026-11-06T03:00:00Z", purge_at: "2099-01-01T00:00:00Z" };
    trashed = [record, ...trashed];
    return response(answered(record));
  }
  const restore = /^\/jobs\/([^/]+)\/restore$/.exec(path);
  if (restore && method === "POST") {
    const back = trashed.find(value => value.id === restore[1])!;
    trashed = trashed.filter(value => value !== back);
    const record = { ...back, trashed_at: null, purge_at: null };
    live = [...live, record];
    return response(answered(record));
  }
  const one = /^\/jobs\/([^/]+)$/.exec(path);
  if (one) {
    const found = [...live, ...trashed].find(value => value.id === one[1]);
    return found ? response(answered(found)) : response({ code: "job_not_found", detail: "job not found" }, 404);
  }
  throw new Error(`Unexpected request ${request}`);
}

let root: Root | undefined;
let container: HTMLDivElement | undefined;

async function flush(): Promise<void> {
  for (let index = 0; index < 30; index++) await Promise.resolve();
}

async function render(): Promise<void> {
  vi.stubGlobal("fetch", vi.fn(withJobBatches(serve)));
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  await rerender({});
}

/** Renders the gallery as the app opens it: on its home, with no view chosen. */
async function renderHome(): Promise<void> {
  vi.stubGlobal("fetch", vi.fn(withJobBatches(serve)));
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  await act(async () => {
    root!.render(<AppProviders><LocaleSwitch /><GalleryArea /></AppProviders>);
    await flush();
  });
}

/** Renders the gallery again with these props, as the app does when a generation settles. */
async function rerender(props: { settledJobs?: JobLog<Job> }): Promise<void> {
  await act(async () => {
    root!.render(<AppProviders><LocaleSwitch /><GalleryArea initialView="all" {...props} /></AppProviders>);
    await flush();
  });
}

/** Types a keyword in the search box and presses Enter, which searches at once. */
async function search(text: string, label = "Search prompts and tags"): Promise<void> {
  await act(async () => {
    const box = container!.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`)!;
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(box, text);
    box.dispatchEvent(new Event("input", { bubbles: true }));
    box.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    await flush();
  });
}

beforeEach(() => {
  reset();
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(NOW));
});

afterEach(async () => {
  await act(async () => root?.unmount());
  container?.remove();
  root = undefined;
  container = undefined;
  document.body.innerHTML = "";
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

async function click(element: Element | null | undefined): Promise<void> {
  if (!element) throw new Error("Nothing to click");
  await act(async () => {
    (element as HTMLElement).click();
    await flush();
  });
  await vi.waitFor(() => expect(document.querySelector("[data-lazy-surface-pending]")).toBeNull());
}

async function switchLocale(): Promise<void> {
  await click(document.querySelector('[data-testid="locale-switch"]'));
}

function navItems(): HTMLButtonElement[] {
  return viewTabs(container!);
}

function navItem(name: string): HTMLButtonElement {
  return navItems().find(candidate => candidate.textContent === name)!;
}

/** The grid of the view shown, not the recent images an empty Favorites shows below its guidance. */
function grid(): HTMLElement | null {
  return container!.querySelector<HTMLElement>('.gallery-grid:not([aria-label="Recent images"])');
}

/** The recent images the empty Favorites shows, by tile key. */
function recentKeys(): string[] {
  return Array.from(container!.querySelectorAll<HTMLElement>('[aria-label="Recent images"] [data-tile-key]'), tile => tile.dataset.tileKey!);
}

function tile(key: string): HTMLElement | null {
  return grid()?.querySelector<HTMLElement>(`[data-tile-key="${key}"]`) ?? null;
}

function tileKeys(): string[] {
  return Array.from(grid()?.querySelectorAll<HTMLElement>("[data-tile-key]") ?? []).map(element => element.dataset.tileKey!);
}

function openButton(key: string): HTMLElement {
  return tile(key)!.querySelector<HTMLElement>(".gallery-tile-action")!;
}

function heart(key: string): Element | null {
  return tile(key)!.querySelector(".gallery-tile-favorite");
}

async function openMenu(key: string): Promise<HTMLElement> {
  for (const open of Array.from(document.body.querySelectorAll<HTMLElement>('[role="menu"]'))) {
    await act(async () => {
      open.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
      await flush();
    });
  }
  const button = tile(key)!.querySelector<HTMLElement>(".gallery-tile-menu")!;
  button.focus();
  await click(button);
  const id = button.getAttribute("aria-controls");
  const menu = id === null ? null : document.getElementById(id);
  if (!menu) throw new Error(`The menu of ${key} did not open`);
  return menu;
}

function labels(menu: HTMLElement): string[] {
  return Array.from(menu.querySelectorAll<HTMLElement>('[role="menuitem"]')).map(item => item.textContent?.trim() ?? "");
}

async function choose(key: string, label: string): Promise<void> {
  const menu = await openMenu(key);
  const item = Array.from(menu.querySelectorAll<HTMLElement>('[role="menuitem"]')).find(candidate => candidate.textContent?.trim() === label);
  if (!item) throw new Error(`No ${label} in ${labels(menu).join(", ")}`);
  await click(item);
}

function button(name: string, scope: ParentNode = document.body): HTMLButtonElement | null {
  return Array.from(scope.querySelectorAll<HTMLButtonElement>("button")).find(candidate => (candidate.getAttribute("aria-label") ?? candidate.textContent?.trim()) === name) ?? null;
}

/** An open dialog by its title, which Mantine mounts in the body. */
function dialog(name: string): HTMLElement | null {
  return Array.from(document.body.querySelectorAll<HTMLElement>('[role="dialog"]')).find(element => {
    const labelledBy = element.getAttribute("aria-labelledby");
    return (labelledBy ? document.getElementById(labelledBy)?.textContent : element.getAttribute("aria-label")) === name;
  }) ?? null;
}

function focused(): Element | null {
  return document.activeElement;
}

function viewer(): HTMLElement {
  return document.body.querySelector<HTMLElement>(".gallery-viewer__content")!;
}

function viewerHeart(): HTMLButtonElement | null {
  return document.body.querySelector<HTMLButtonElement>(".gallery-viewer__favorite");
}

async function press(key: string, init: KeyboardEventInit = {}, target: Element = viewer()): Promise<void> {
  await act(async () => {
    target.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...init }));
    await flush();
  });
}

function marks(): string[] {
  return changes.filter(change => change.includes("/favorite"));
}

async function openFavorites(): Promise<void> {
  await openView("Favorites");
}

describe("Gallery favorites", () => {
  it("the viewer's heart marks the image shown at once, before the api answers, and F does the same", async () => {
    await render();
    await openView("Unfiled");
    await click(openButton("image:m3:0"));
    const toggle = viewerHeart()!;
    expect(toggle.getAttribute("aria-label")).toBe("Add to favorites");
    expect(toggle.getAttribute("aria-pressed")).toBe("false");

    const answer = gate();
    markAnswer = answer.wait;
    await click(toggle);
    // Shown at once, while the request is under way, with the viewer's busy look.
    expect(viewerHeart()!.getAttribute("aria-pressed")).toBe("true");
    expect(viewerHeart()!.getAttribute("aria-label")).toBe("Remove from favorites");
    expect(viewerHeart()!.getAttribute("aria-disabled")).toBe("true");
    expect(marks()).toEqual(["PUT /jobs/m3/images/0/favorite"]);
    // A press or F meanwhile sends nothing more.
    await click(viewerHeart());
    await press("f");
    expect(marks()).toHaveLength(1);
    await act(async () => { answer.open(); await flush(); });
    expect(viewerHeart()!.hasAttribute("aria-disabled")).toBe(false);

    await press("F");
    expect(marks()).toEqual(["PUT /jobs/m3/images/0/favorite", "DELETE /jobs/m3/images/0/favorite"]);
    expect(viewerHeart()!.getAttribute("aria-pressed")).toBe("false");
    // The image picked in the filmstrip is the one F marks, and its thumbnail says it is a favorite.
    await click(button("Image 3 of job m3, favorite"));
    expect(viewerHeart()!.getAttribute("aria-pressed")).toBe("true");
    await press("f");
    expect(marks().at(-1)).toBe("DELETE /jobs/m3/images/2/favorite");
    expect(button("Image 3 of job m3")).not.toBeNull();
  });

  it("F does nothing in a text field, with Ctrl, ⌘, Alt or Shift held, on a held key's repeat, or from the Undo toast, and the panel lists it", async () => {
    await render();
    await click(openButton("job:s2"));
    const field = document.createElement("input");
    viewer().append(field);
    await press("f", {}, field);
    for (const init of [{ ctrlKey: true }, { metaKey: true }, { altKey: true }, { shiftKey: true }, { repeat: true }]) await press("f", init);
    expect(marks()).toEqual([]);

    await click(button("Shortcuts"));
    const panel = Array.from(document.body.querySelectorAll<HTMLElement>(".gallery-viewer__shortcut")).map(row => row.textContent);
    expect(panel).toContain("FAdd to favorites");
    // A key in the panel is the panel's.
    await press("f", {}, document.body.querySelector(".gallery-viewer__shortcuts")!);
    expect(marks()).toEqual([]);
    await press("Escape", {}, document.body.querySelector(".gallery-viewer__shortcuts")!);

    // From the Undo toast shown inside the viewer, F is the toast's.
    await press("Delete");
    const undo = button("Undo", viewer())!;
    await press("f", {}, undo);
    expect(marks()).toEqual([]);
  });

  it("a mark the api refuses goes back and shows its error, in the viewer and from a tile's menu", async () => {
    await render();
    failures["PUT /jobs/s2/images/0/favorite"] = { status: 500, body: { detail: "disk full" } };
    await click(openButton("job:s2"));
    await click(viewerHeart());
    expect(viewerHeart()!.getAttribute("aria-pressed")).toBe("false");
    expect(viewer().textContent).toContain("disk full");
    await click(button("Close"));

    await openAlbum("Keep");
    await choose("image:s2:0", "Add to favorites");
    expect(heart("image:s2:0")).toBeNull();
    expect(openButton("image:s2:0").getAttribute("aria-label")).toBe("View image 1 for job s2");
    expect(container!.querySelector('[role="alert"]')?.textContent).toBe("s2 image 1: disk full");
    // Focus goes back to the tile's More actions, as after any menu action.
    expect(document.activeElement).toBe(tile("image:s2:0")!.querySelector(".gallery-tile-menu"));
  });

  it("image tiles show a decorative heart on a favorite and say so after the image's name, and a change shows in every view without a reload", async () => {
    await render();
    await openAlbum("Keep");
    expect(heart("image:s1:0")!.getAttribute("aria-hidden")).toBe("true");
    expect(openButton("image:s1:0").getAttribute("aria-label")).toBe("View image 1 for job s1, favorite");
    expect(heart("image:s2:0")).toBeNull();
    expect(openButton("image:s2:0").getAttribute("aria-label")).toBe("View image 1 for job s2");

    // Marked from the album's viewer: the album's tile and Unfiled's tile of the same image show it.
    await click(openButton("image:s2:0"));
    await press("f");
    await click(button("Close"));
    expect(heart("image:s2:0")).not.toBeNull();
    const reads = requests.length;
    await openView("Unfiled");
    expect(heart("image:s2:0")).not.toBeNull();
    expect(openButton("image:s2:0").getAttribute("aria-label")).toBe("View image 1 for job s2, favorite");

    // Unmarked from Unfiled's menu: the album, opened again, shows it unmarked, though the
    // album's items were read before the change.
    await choose("image:s2:0", "Remove from favorites");
    expect(heart("image:s2:0")).toBeNull();
    await openAlbum("Keep");
    expect(heart("image:s2:0")).toBeNull();
    expect(requests.slice(reads).filter(request => request.startsWith("GET /jobs/s2"))).toEqual([]);

    // In All jobs the job's menu says the same: a job of one image acts on it directly.
    await openView("All jobs");
    expect(labels(await openMenu("job:s1"))).toEqual(["Select", "Open", "Add to album…", "Remove from favorites", "Move to trash"]);
    expect(labels(await openMenu("job:s2"))).toEqual(["Select", "Open", "Add to album…", "Add to favorites", "Move to trash"]);
  });

  it("a job tile in All jobs shows the heart of a favorite image, and removing it from favorites there or in the viewer offers Undo, as Favorites does", async () => {
    await render();
    const heartOn = (key: string) => tile(key)!.querySelector(".gallery-favorite-mark") !== null;
    // s1's image and m3's third are favorites; s2's is not.
    expect([heartOn("job:s1"), heartOn("job:m3"), heartOn("job:s2")]).toEqual([true, true, false]);
    expect(openButton("job:s1").getAttribute("aria-label")).toContain(", favorite");
    expect(openButton("job:s2").getAttribute("aria-label")).not.toContain("favorite");

    await choose("job:s1", "Remove from favorites");
    expect(marks()).toEqual(["DELETE /jobs/s1/images/0/favorite"]);
    expect(heartOn("job:s1")).toBe(false);
    expect(container!.textContent).toContain("1 image removed from favorites");
    await click(button("Undo"));
    expect(marks()).toEqual(["DELETE /jobs/s1/images/0/favorite", "PUT /jobs/s1/images/0/favorite"]);
    expect(heartOn("job:s1")).toBe(true);
    expect(button("Undo")).toBeNull();

    // Adding one is no removal: no Undo is offered.
    await choose("job:s2", "Add to favorites");
    expect(heartOn("job:s2")).toBe(true);
    expect(button("Undo")).toBeNull();

    // The viewer's heart offers it too, and its Undo marks the image again.
    await click(openButton("job:s2"));
    await click(viewerHeart());
    expect(heartOn("job:s2")).toBe(false);
    expect(button("Undo", viewer())).not.toBeNull();
    await click(button("Undo", viewer()));
    expect(marks().slice(-2)).toEqual(["DELETE /jobs/s2/images/0/favorite", "PUT /jobs/s2/images/0/favorite"]);
    expect(viewerHeart()!.getAttribute("aria-pressed")).toBe("true");
  });

  it("a job of several images asks which image in the picker, and marks or unmarks that one", async () => {
    await render();
    await choose("job:m3", "Favorites…");
    const picker = document.body.querySelector<HTMLElement>(".gallery-tile-picker [role='dialog']") ?? document.body.querySelector<HTMLElement>("[role='dialog']")!;
    expect(picker.textContent).toContain("Which image of job m3 to add to or remove from favorites?");
    const choices = Array.from(picker.querySelectorAll<HTMLButtonElement>("button[aria-label^='Image']")).map(choice => choice.getAttribute("aria-label"));
    expect(choices).toEqual(["Image 1, add to favorites", "Image 2, add to favorites", "Image 3, remove from favorites"]);
    expect(document.activeElement).toBe(button("Image 1, add to favorites"));
    await click(button("Image 2, add to favorites"));
    expect(marks()).toEqual(["PUT /jobs/m3/images/1/favorite"]);
    expect(document.body.querySelector("[role='dialog']")).toBeNull();
    expect(document.activeElement).toBe(tile("job:m3")!.querySelector(".gallery-tile-menu"));

    await choose("job:m3", "Favorites…");
    expect(button("Image 2, remove from favorites")).not.toBeNull();
    await click(button("Close"));
    expect(marks()).toHaveLength(1);
  });

  it("a trashed job's image can be unmarked but not marked: Trash offers only Remove from favorites, and the viewer only the pressed heart", async () => {
    await render();
    await openTrash();
    expect(labels(await openMenu("job:t1"))).toEqual(["Select", "Open", "Restore", "Remove from favorites", "Delete permanently…"]);
    expect(labels(await openMenu("job:t2"))).toEqual(["Select", "Open", "Restore", "Delete permanently…"]);
    await choose("job:t3", "Favorites…");
    const choices = Array.from(document.body.querySelectorAll<HTMLButtonElement>("[role='dialog'] button[aria-label^='Image']")).map(choice => choice.getAttribute("aria-label"));
    expect(choices).toEqual(["Image 2, remove from favorites"]);
    await click(button("Close"));

    await click(tile("job:t2")!.querySelector(".gallery-tile-action"));
    expect(viewerHeart()).toBeNull();
    await press("f");
    expect(marks()).toEqual([]);
    await press("ArrowLeft");
    // t1's image is marked: the heart is offered to unmark it, and once unmarked it is gone, with
    // focus back on the viewer's content so its keys still work.
    viewerHeart()!.focus();
    await click(viewerHeart());
    expect(marks()).toEqual(["DELETE /jobs/t1/images/0/favorite"]);
    expect(viewerHeart()).toBeNull();
    expect(document.activeElement).toBe(viewer());
  });

  it("Favorites is the first tab, with no count, and lists the marked images of jobs not in the trash by the day they were marked", async () => {
    await render();
    const names = navItems().map(item => item.textContent);
    expect(names).toEqual(["Favorites", "All jobs", "Albums", "Unfiled"]);
    await openFavorites();
    expect(navItem("Favorites").getAttribute("aria-current")).toBe("true");
    expect(requests).toContain("GET /favorites?limit=24");
    expect(grid()!.getAttribute("aria-label")).toBe("Favorite images");
    expect(tileKeys()).toEqual(["image:s1:0", "image:m3:2"]);
    expect(Array.from(grid()!.querySelectorAll("h3"), heading => heading.textContent)).toEqual(["Today", "Yesterday"]);
    expect(openButton("image:m3:2").getAttribute("aria-label")).toBe("View image 3 for job m3, favorite");
    expect(labels(await openMenu("image:m3:2"))).toEqual(["Select", "Open", "Remove from favorites", "Add to album…", "Move job to trash (3 images)"]);
  });

  it("Trash sits in the menu beside the tabs, not among them, with its count, and choosing it opens the Trash view", async () => {
    await render();
    expect(navItems().map(item => item.textContent)).not.toContain("Trash (3)");
    expect(container!.textContent).not.toContain("Trash");
    expect(moreViews().getAttribute("aria-label")).toBe("More views");
    await click(moreViews());
    const trash = document.body.querySelector<HTMLElement>('.gallery-view-menu [role="menuitem"]')!;
    expect(trash.textContent).toBe("Trash (3)");
    expect(trash.hasAttribute("aria-current")).toBe(false);
    await click(trash);
    expect(navItems().filter(item => item.getAttribute("aria-current") === "true")).toEqual([]);
    expect(moreViews().getAttribute("data-variant")).toBe("light");
    await click(moreViews());
    expect(document.body.querySelector('.gallery-view-menu [role="menuitem"]')!.getAttribute("aria-current")).toBe("true");
    await click(moreViews());
    expect(requests).toContain("GET /jobs?limit=24&trashed=true");
    expect(grid()!.getAttribute("aria-label")).toBe("Trash jobs grid");
    expect(tileKeys()).toEqual(["job:t1", "job:t2", "job:t3"]);
  });

  it("a tab chosen is brought wholly into view, as the phone's row of tabs can show only part of it", async () => {
    await render();
    const unfiled = navItem("Unfiled");
    const reveal = vi.spyOn(unfiled, "scrollIntoView");
    await click(unfiled);
    expect(reveal).toHaveBeenCalledWith({ block: "nearest", inline: "nearest" });
    expect(unfiled.getAttribute("aria-current")).toBe("true");
    expect(unfiled.getAttribute("data-variant")).toBe("light");
  });

  it("the search and Filters leave the toolbar in Favorites, whose list the api does not filter, and come back with the search kept", async () => {
    await render();
    const search = () => container!.querySelector<HTMLInputElement>('input[aria-label="Search prompts and tags"]');
    await act(async () => {
      const box = search()!;
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(box, "s1");
      box.dispatchEvent(new Event("input", { bubbles: true }));
      box.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
      await flush();
    });
    await openFavorites();
    expect(search()).toBeNull();
    expect(button("Filters")).toBeNull();
    expect(container!.textContent).toContain("The search applies to the other views; Favorites lists every favorite.");
    expect(requests.filter(request => request.startsWith("GET /favorites"))).toEqual(["GET /favorites?limit=24"]);
    await openView("All jobs");
    expect(search()!.value).toBe("s1");
  });

  it("an empty Favorites says so and how to mark an image", async () => {
    marked = new Map();
    await render();
    marked.clear();
    await openFavorites();
    expect(container!.textContent).toContain("No favorites yet.");
    expect(container!.textContent).toContain("Select the heart on an image you like to keep it here. Your most recent images are below.");
  });

  it("Load more and the end of the grid page by the position of the last item listed, also after that item is unmarked", async () => {
    filler = 30;
    await render();
    await openFavorites();
    expect(tileKeys()).toHaveLength(24);
    const last = tileKeys().at(-1)!;
    // Within a day the api lists the higher job id first, so the page ends at f20.
    expect(last).toBe("image:f20:0");
    await choose(last, "Remove from favorites");
    expect(tile(last)).toBeNull();
    await act(async () => { intersect(); await flush(); });
    expect(requests.filter(request => request.startsWith("GET /favorites"))).toEqual([
      "GET /favorites?limit=24",
      "GET /favorites?limit=24&before_favorited_at=2026-10-20T00%3A00%3A00%2B00%3A00&before_job_id=f20&before_image_index=0",
    ]);
    expect(tileKeys()).toHaveLength(31);
    expect(tileKeys().slice(-2)).toEqual(["image:f29:0", "image:f28:0"]);
    // The last page was short, so nothing is left to load.
    expect(button("Load more")).toBeNull();
    // A day split by the page boundary goes on under its one heading.
    expect(new Set(Array.from(grid()!.querySelectorAll("h3"), heading => heading.textContent)).size).toBe(grid()!.querySelectorAll("h3").length);
  });

  it("Remove from favorites takes the tile out at once, gives focus to the next tile, and Undo marks it again in its place with focus on it", async () => {
    await render();
    await openFavorites();
    const answer = gate();
    markAnswer = answer.wait;
    await choose("image:s1:0", "Remove from favorites");
    expect(tileKeys()).toEqual(["image:m3:2"]);
    await act(async () => { answer.open(); await flush(); });
    expect(marks()).toEqual(["DELETE /jobs/s1/images/0/favorite"]);
    expect(document.activeElement).toBe(openButton("image:m3:2"));
    const toast = container!.querySelector<HTMLElement>('[role="status"].mantine-Alert-root') ?? Array.from(container!.querySelectorAll<HTMLElement>('[role="status"]')).find(element => element.textContent?.includes("removed from favorites"))!;
    expect(toast.textContent).toContain("1 image removed from favorites");

    // A click focuses the button in a browser; jsdom's click() does not.
    button("Undo")!.focus();
    await click(button("Undo"));
    expect(marks()).toEqual(["DELETE /jobs/s1/images/0/favorite", "PUT /jobs/s1/images/0/favorite"]);
    expect(tileKeys()).toEqual(["image:s1:0", "image:m3:2"]);
    expect(document.activeElement).toBe(openButton("image:s1:0"));
    expect(button("Undo")).toBeNull();
  });

  it("an unmark the api refuses puts the tile back in its place and shows the error", async () => {
    await render();
    await openFavorites();
    failures["DELETE /jobs/s1/images/0/favorite"] = { status: 500, body: { detail: "locked" } };
    await choose("image:s1:0", "Remove from favorites");
    expect(tileKeys()).toEqual(["image:s1:0", "image:m3:2"]);
    expect(heart("image:s1:0")).not.toBeNull();
    expect(container!.querySelector('[role="alert"]')?.textContent).toBe("s1 image 1: locked");
    expect(button("Undo")).toBeNull();
  });

  it("the selection bar in Favorites offers Remove from favorites, Add to album and Move to trash, and its Undo marks every image again", async () => {
    await render();
    await openFavorites();
    await click(tile("image:s1:0")!.querySelector('[role="checkbox"]'));
    await click(tile("image:m3:2")!.querySelector('[role="checkbox"]'));
    const bar = container!.querySelector<HTMLElement>(".gallery-selection-bar")!;
    expect(Array.from(bar.querySelectorAll("button"), item => item.textContent)).toEqual(["Remove from favorites", "Add to album…", "Move 2 jobs to trash", "Clear"]);
    await click(button("Add to album…", bar));
    expect(dialog("Add to album")!.textContent).toContain("Add 2 images");
    // Escape closes the dialog alone: the selection stays, focus is back on the bar's button and the dialog does not return by itself.
    await act(async () => { dialog("Add to album")!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })); await flush(); });
    expect(dialog("Add to album")).toBeNull();
    expect(container!.querySelector(".gallery-selection-bar")).not.toBeNull();
    expect(focused()).toBe(button("Add to album…", bar));

    await click(button("Remove from favorites", bar));
    expect(marks()).toEqual(["DELETE /jobs/s1/images/0/favorite", "DELETE /jobs/m3/images/2/favorite"]);
    expect(tileKeys()).toEqual([]);
    expect(container!.querySelector(".gallery-selection-bar")).toBeNull();
    await click(button("Undo"));
    expect(tileKeys()).toEqual(["image:s1:0", "image:m3:2"]);
  });

  it("a Favorites tile's Add to album button files that image of a job of several without asking which", async () => {
    await render();
    await openFavorites();
    const add = tile("image:m3:2")!.querySelector<HTMLElement>(".gallery-tile-album")!;
    expect(add.getAttribute("aria-label")).toBe("Add image 3 of job m3 to album");
    await click(add);
    const picker = Array.from(document.body.querySelectorAll<HTMLElement>('[role="dialog"]')).find(element => element.textContent?.includes("Adds image 3 of job m3"))!;
    expect(picker.textContent).not.toContain("Which images");
    await click(button("Keep", picker));
    expect(changes).toEqual(["PUT /albums/a1/items/m3/2"]);
  });

  it("a job moved to the trash takes its images out of Favorites, Undo brings them back, and a restore from Trash shows them on the next load", async () => {
    await render();
    await openFavorites();
    await choose("image:m3:2", "Move job to trash (3 images)");
    expect(tileKeys()).toEqual(["image:s1:0"]);
    await click(button("Undo"));
    expect(tileKeys()).toEqual(["image:s1:0", "image:m3:2"]);

    await click(tile("image:s1:0")!.querySelector('[role="checkbox"]'));
    await click(button("Move 1 job to trash"));
    expect(tileKeys()).toEqual(["image:m3:2"]);
    await openTrash();
    await choose("job:s1", "Restore");
    await openFavorites();
    expect(tileKeys()).toEqual(["image:s1:0", "image:m3:2"]);
  });

  it("the viewer opened from Favorites steps through its images, names its trash action Move job to trash, and unmarking there keeps its entries", async () => {
    await render();
    await openFavorites();
    await click(openButton("image:s1:0"));
    expect(viewer().textContent).toContain("1 / 2");
    expect(button("Move job to trash", viewer())).not.toBeNull();
    await press("f");
    expect(tileKeys()).toEqual(["image:m3:2"]);
    expect(viewer().textContent).toContain("1 / 2");
    // Marking it again from the viewer puts its tile back in its place.
    await press("f");
    expect(tileKeys()).toEqual(["image:s1:0", "image:m3:2"]);
    await press("ArrowRight");
    expect(viewerHeart()!.getAttribute("aria-pressed")).toBe("true");
  });
});

describe("Gallery favorites after review", () => {
  it("an image marked from the viewer while Favorites is open gets its tile at the top, and a later page that lists it adds no second tile", async () => {
    filler = 30;
    // The fake api dates this mark so that it falls on the second page.
    markTime = "2026-10-15T00:00:00+00:00";
    await render();
    await openFavorites();
    expect(tileKeys()).toHaveLength(24);
    await click(openButton("image:m3:2"));
    // The filmstrip shows the job's other images, which Favorites does not list.
    await click(button("Image 1 of job m3"));
    expect(viewerHeart()!.getAttribute("aria-pressed")).toBe("false");
    await press("f");
    expect(marks()).toEqual(["PUT /jobs/m3/images/0/favorite"]);
    expect(tileKeys()[0]).toBe("image:m3:0");
    expect(tileKeys()).toHaveLength(25);
    await click(button("Close"));
    expect(heart("image:m3:0")).not.toBeNull();

    await act(async () => { intersect(); await flush(); });
    expect(requests.filter(request => request.startsWith("GET /favorites"))).toHaveLength(2);
    expect(tileKeys().filter(key => key === "image:m3:0")).toHaveLength(1);
    expect(tileKeys()).toHaveLength(33);
    // Unmarking it again from its new tile takes it out like any other.
    await choose("image:m3:0", "Remove from favorites");
    expect(tileKeys()).not.toContain("image:m3:0");
  });

  it("a tile's favorite entry, Favorites… and the viewer's heart are unavailable while that image's change is under way, and do nothing", async () => {
    await render();
    await openAlbum("Keep");
    const answer = gate();
    markAnswer = answer.wait;
    await choose("image:s2:0", "Add to favorites");
    expect(marks()).toEqual(["PUT /jobs/s2/images/0/favorite"]);
    const entry = () => Array.from(document.body.querySelectorAll<HTMLElement>('[role="menuitem"]')).find(item => item.textContent?.trim() === "Remove from favorites")!;
    await openMenu("image:s2:0");
    expect(entry().hasAttribute("data-disabled")).toBe(true);
    await click(entry());
    expect(marks()).toHaveLength(1);

    await click(openButton("image:s2:0"));
    expect(viewerHeart()!.getAttribute("aria-pressed")).toBe("true");
    expect(viewerHeart()!.getAttribute("aria-disabled")).toBe("true");
    await click(viewerHeart());
    await press("f");
    expect(marks()).toHaveLength(1);
    await act(async () => { answer.open(); await flush(); });
    expect(viewerHeart()!.hasAttribute("aria-disabled")).toBe(false);
    await click(button("Close"));
    await openMenu("image:s2:0");
    expect(entry().hasAttribute("data-disabled")).toBe(false);

    // A job of several images: Favorites… waits for the change of any of its images.
    await openView("All jobs");
    const second = gate();
    markAnswer = second.wait;
    await choose("job:m3", "Favorites…");
    await click(button("Image 2, add to favorites"));
    const favorites = () => Array.from(document.body.querySelectorAll<HTMLElement>('[role="menuitem"]')).find(item => item.textContent?.trim() === "Favorites…")!;
    await openMenu("job:m3");
    expect(favorites().hasAttribute("data-disabled")).toBe(true);
    await act(async () => { second.open(); await flush(); });
    await openMenu("job:m3");
    expect(favorites().hasAttribute("data-disabled")).toBe(false);
  });

  it("Refresh lists only the first page again, in place of the pages loaded, and a settled generation does not reload Favorites", async () => {
    filler = 50;
    await render();
    await openFavorites();
    // The end of the grid comes into view, loads the second page and is scrolled away again.
    await act(async () => { intersect(); await flush(); });
    await act(async () => { intersect(false); await flush(); });
    expect(tileKeys()).toHaveLength(48);
    const favoritesReads = () => requests.filter(request => request.startsWith("GET /favorites"));
    expect(favoritesReads()).toHaveLength(2);

    // A generation settles, as the app reports it: Favorites keeps its pages and reads nothing.
    await rerender({ settledJobs: appendLog(EMPTY_LOG, [makeJob({ id: "n1", state: "succeeded", images: [makeJobImage(0)] })]) });
    expect(favoritesReads()).toHaveLength(2);
    expect(tileKeys()).toHaveLength(48);

    await click(button("Refresh"));
    expect(favoritesReads()).toEqual(["GET /favorites?limit=24", expect.stringContaining("before_favorited_at="), "GET /favorites?limit=24"]);
    expect(tileKeys()).toHaveLength(24);

    // Leaving and opening Favorites again also starts from its first page.
    await openView("All jobs");
    await openFavorites();
    expect(tileKeys()).toHaveLength(24);
    await act(async () => { intersect(); await flush(); });
    await act(async () => { intersect(false); await flush(); });
    expect(tileKeys()).toHaveLength(48);
    await openView("All jobs");
    await openFavorites();
    expect(tileKeys()).toHaveLength(24);
  });

  it("a second press of Undo while the marks are on their way sends nothing more", async () => {
    await render();
    await openFavorites();
    await click(tile("image:s1:0")!.querySelector('[role="checkbox"]'));
    await click(tile("image:m3:2")!.querySelector('[role="checkbox"]'));
    await click(button("Remove from favorites", container!.querySelector(".gallery-selection-bar")!));
    const answer = gate();
    markAnswer = answer.wait;
    const undo = button("Undo")!;
    undo.focus();
    await click(undo);
    await click(undo);
    expect(marks().filter(change => change.startsWith("PUT"))).toEqual(["PUT /jobs/s1/images/0/favorite"]);
    await act(async () => { answer.open(); await flush(); });
    expect(marks().filter(change => change.startsWith("PUT"))).toEqual(["PUT /jobs/s1/images/0/favorite", "PUT /jobs/m3/images/2/favorite"]);
    expect(tileKeys()).toEqual(["image:s1:0", "image:m3:2"]);
  });
});

describe("Gallery favorites after the second review", () => {
  it("the selection bar's Remove from favorites is unavailable while a selected image's change is under way, and sends nothing", async () => {
    await render();
    await openFavorites();
    await click(openButton("image:s1:0"));
    // Unmarked and then marked again from the viewer; the mark is held, and the tile is back.
    await press("f");
    const answer = gate();
    markAnswer = answer.wait;
    await press("f");
    expect(tileKeys()).toEqual(["image:s1:0", "image:m3:2"]);
    await click(button("Close"));
    await click(tile("image:s1:0")!.querySelector('[role="checkbox"]'));
    await click(tile("image:m3:2")!.querySelector('[role="checkbox"]'));
    const remove = () => button("Remove from favorites", container!.querySelector(".gallery-selection-bar")!)!;
    expect(remove().disabled).toBe(true);
    await click(remove());
    expect(marks()).toEqual(["DELETE /jobs/s1/images/0/favorite", "PUT /jobs/s1/images/0/favorite"]);
    await act(async () => { answer.open(); await flush(); });
    expect(remove().disabled).toBe(false);
  });

  it("a mark made in Favorites puts its tile first, even when an existing mark's time is later than the browser's clock", async () => {
    // The api's clock runs an hour ahead of the browser's: s1's mark is dated after the browser's now.
    marked.set("s1:0", "2026-11-06T05:00:00.000001+00:00");
    await render();
    await openFavorites();
    expect(tileKeys()).toEqual(["image:s1:0", "image:m3:2"]);
    await click(openButton("image:m3:2"));
    await click(button("Image 1 of job m3"));
    await press("f");
    expect(tileKeys()).toEqual(["image:m3:0", "image:s1:0", "image:m3:2"]);
    // An Undo of another image's unmark still puts that tile in its own place, after the new one.
    await click(button("Close"));
    await choose("image:m3:2", "Remove from favorites");
    button("Undo")!.focus();
    await click(button("Undo"));
    expect(tileKeys()).toEqual(["image:m3:0", "image:s1:0", "image:m3:2"]);
  });

  it("F leaves the key to the browser and the heart as it is while a change of the image from a tile is under way", async () => {
    await render();
    await openAlbum("Keep");
    const answer = gate();
    markAnswer = answer.wait;
    await choose("image:s2:0", "Add to favorites");
    await click(openButton("image:s2:0"));
    expect(viewerHeart()!.getAttribute("aria-pressed")).toBe("true");
    const key = new KeyboardEvent("keydown", { key: "f", bubbles: true, cancelable: true });
    await act(async () => { viewer().dispatchEvent(key); await flush(); });
    expect(key.defaultPrevented).toBe(false);
    expect(viewerHeart()!.getAttribute("aria-pressed")).toBe("true");
    expect(marks()).toEqual(["PUT /jobs/s2/images/0/favorite"]);
    await act(async () => { answer.open(); await flush(); });
    const after = new KeyboardEvent("keydown", { key: "f", bubbles: true, cancelable: true });
    await act(async () => { viewer().dispatchEvent(after); await flush(); });
    expect(after.defaultPrevented).toBe(true);
    expect(viewerHeart()!.getAttribute("aria-pressed")).toBe("false");
  });
});

describe("Gallery favorites in Traditional Chinese", () => {
  it("name the entry, the heart, the menus, the picker, the bar and the toast in Traditional Chinese, each name starting with its visible text", async () => {
    await render();
    await switchLocale();
    expect(navItems().map(item => item.textContent)).toEqual(["收藏", "全部工作", "相簿", "未加入相簿"]);
    expect(labels(await openMenu("job:s2"))).toEqual(["選取", "檢視", "加入相簿…", "加入收藏", "移到垃圾桶"]);
    expect(labels(await openMenu("job:m3"))).toContain("收藏…");
    await choose("job:m3", "收藏…");
    expect(document.body.querySelector("[role='dialog']")!.textContent).toContain("要將工作 m3 的哪張圖片加入收藏或取消收藏？");
    expect(button("第 3 張，取消收藏")).not.toBeNull();
    expect(button("第 1 張，加入收藏")).not.toBeNull();
    expect(namesNotStartingWithVisibleText(document.body.querySelector("[role='dialog']")!)).toEqual([]);
    await click(button("關閉"));

    await openView("收藏");
    expect(grid()!.getAttribute("aria-label")).toBe("收藏的圖片");
    expect(openButton("image:s1:0").getAttribute("aria-label")).toBe("檢視工作 s1 的第 1 張圖片，已收藏");
    expect(labels(await openMenu("image:s1:0"))).toEqual(["選取", "檢視", "取消收藏", "加入相簿…", "將工作移到垃圾桶"]);
    await choose("image:s1:0", "取消收藏");
    expect(container!.textContent).toContain("已取消收藏 1 張圖片");

    await click(openButton("image:m3:2"));
    expect(viewerHeart()!.getAttribute("aria-label")).toBe("取消收藏");
    await click(button("快捷鍵"));
    expect(Array.from(document.body.querySelectorAll(".gallery-viewer__shortcut"), row => row.textContent)).toContain("F取消收藏");
  });

  it("say an empty Favorites, how to mark an image and the search note in Traditional Chinese", async () => {
    marked = new Map();
    await render();
    await switchLocale();
    await openView("收藏");
    expect(container!.textContent).toContain("還沒有收藏的圖片。");
    expect(container!.textContent).toContain("在喜歡的圖片上點一下愛心，就會收進這裡。下方是你最近產生的圖片。");
    expect(container!.textContent).not.toContain("搜尋只會套用到其他檢視");
    await openView("全部工作");
    await search("s1", "搜尋提示詞與標籤");
    await openView("收藏");
    expect(container!.textContent).toContain("搜尋只會套用到其他檢視；「收藏」會列出所有已收藏的圖片。");
  });
});

describe("Gallery favorites in quick succession", () => {
  const toasts = () => Array.from(container!.querySelectorAll<HTMLElement>(".undo-toast"));

  it("removals from Favorites while the toast shows add to it, and its Undo marks every image again in its place", async () => {
    await render();
    await openFavorites();
    await choose("image:s1:0", "Remove from favorites");
    expect(toasts().map(toast => toast.textContent)).toEqual([expect.stringContaining("1 image removed from favorites")]);
    await choose("image:m3:2", "Remove from favorites");
    expect(tileKeys()).toEqual([]);
    expect(toasts()).toHaveLength(1);
    expect(toasts()[0]!.textContent).toContain("2 images removed from favorites");
    await click(button("Undo"));
    expect(marks()).toEqual([
      "DELETE /jobs/s1/images/0/favorite", "DELETE /jobs/m3/images/2/favorite",
      "PUT /jobs/s1/images/0/favorite", "PUT /jobs/m3/images/2/favorite",
    ]);
    expect(tileKeys()).toEqual(["image:s1:0", "image:m3:2"]);
    expect(toasts()).toEqual([]);
  });

  it("an image taken out of Favorites, marked again and taken out again while the toast shows is held once, and its Undo marks it once", async () => {
    await render();
    await openFavorites();
    await choose("image:s1:0", "Remove from favorites");
    await openView("All jobs");
    await choose("job:s1", "Add to favorites");
    await openFavorites();
    await choose("image:s1:0", "Remove from favorites");
    expect(toasts()).toHaveLength(1);
    expect(toasts()[0]!.textContent).toContain("1 image removed from favorites");
    await click(button("Undo"));
    // The mark and unmark of each step, and one mark for the Undo, not one for each time the image was taken out.
    expect(marks()).toEqual([
      "DELETE /jobs/s1/images/0/favorite", "PUT /jobs/s1/images/0/favorite",
      "DELETE /jobs/s1/images/0/favorite", "PUT /jobs/s1/images/0/favorite",
    ]);
  });

  it("a move to the trash and a removal from Favorites share one toast, whose Undo brings the job back and marks the image again", async () => {
    await render();
    await openFavorites();
    await choose("image:s1:0", "Remove from favorites");
    await choose("image:m3:2", "Move job to trash (3 images)");
    expect(tileKeys()).toEqual([]);
    expect(toasts()).toHaveLength(1);
    // Moved from Favorites, where an image was chosen and its whole job went, which the toast says.
    expect(toasts()[0]!.textContent).toContain("1 job moved to the trash with all its images; 1 image removed from favorites");
    await click(button("Undo"));
    expect(changes.filter(change => change.includes("/restore") || change.startsWith("PUT"))).toEqual(["POST /jobs/m3/restore", "PUT /jobs/s1/images/0/favorite"]);
    expect(tileKeys()).toEqual(["image:s1:0", "image:m3:2"]);
    expect(toasts()).toEqual([]);
  });
});

describe("Gallery notices in Traditional Chinese", () => {
  it("say the shared toast, its buttons and the dismiss button of the errors in Traditional Chinese", async () => {
    await render();
    await switchLocale();
    await openView("收藏");
    failures["DELETE /jobs/m3/images/2/favorite"] = { status: 500, body: { detail: "locked" } };
    await choose("image:m3:2", "取消收藏");
    // The same refusal again is counted, in Traditional Chinese too, by the catalog's own wording.
    expect(container!.querySelector('[role="alert"]')?.textContent).toBe("m3 第 3 張圖片：locked");
    await choose("image:m3:2", "取消收藏");
    expect(container!.querySelector('[role="alert"]')?.textContent).toBe("m3 第 3 張圖片：locked（×2）");
    await choose("image:s1:0", "取消收藏");
    await choose("image:m3:2", "將整個工作移到垃圾桶（共 3 張圖片）");
    const toast = container!.querySelector<HTMLElement>(".undo-toast")!;
    expect(toast.textContent).toContain("已將 1 個工作連同所有圖片移到垃圾桶；已取消收藏 1 張圖片");
    expect(button("復原", toast)).not.toBeNull();
    expect(toast.querySelector('[aria-label="關閉"]')).not.toBeNull();
    expect(englishWords(toast, [])).toEqual([]);
    const dismiss = container!.querySelector<HTMLElement>(".gallery-errors button")!;
    expect(dismiss.getAttribute("aria-label")).toBe("清除訊息");
    await click(dismiss);
    expect(container!.querySelector('[role="alert"]')).toBeNull();
  });
});

describe("Gallery home", () => {
  /** Thirty jobs of one image each, the newest first, none of them marked. */
  function manyJobs() {
    marked = new Map();
    live = Array.from({ length: 30 }, (_, index) => job(`r${String(index).padStart(2, "0")}`, 1, { created_at: `2026-11-01T00:${String(59 - index).padStart(2, "0")}:00Z` }));
  }
  const recentOpen = (key: string) => container!.querySelector<HTMLElement>(`[aria-label="Recent images"] [data-tile-key="${key}"] .gallery-tile-action`)!;
  const heartButton = (key: string) => container!.querySelector<HTMLElement>(`[data-tile-key="${key}"] .gallery-tile-heart`);
  const jobReads = () => requests.filter(request => request.startsWith("GET /jobs?"));
  const viewStatus = () => container!.querySelector(".gallery-view-status")?.textContent;

  it("opens on Favorites, not All jobs, on every load, and remembers no other view", async () => {
    await renderHome();
    expect(navItems().map(item => item.getAttribute("aria-current"))).toEqual(["true", null, null, null]);
    expect(requests).toContain("GET /favorites?limit=24");
    expect(grid()!.getAttribute("aria-label")).toBe("Favorite images");
    expect(tileKeys()).toEqual(["image:s1:0", "image:m3:2"]);
    await openView("All jobs");
    expect(navItem("All jobs").getAttribute("aria-current")).toBe("true");
    // Nothing is kept for the next load: it opens on Favorites again.
    expect(Object.keys(window.localStorage).filter(key => /view|home|tab/i.test(key))).toEqual([]);
    await act(async () => root!.unmount());
    container!.remove();
    await renderHome();
    expect(navItems().map(item => item.getAttribute("aria-current"))).toEqual(["true", null, null, null]);
    expect(grid()!.getAttribute("aria-label")).toBe("Favorite images");
  });

  it("opens on All jobs when the gallery has no image at all, without announcing it, and never leaves Favorites by itself later", async () => {
    marked = new Map();
    live = [];
    await renderHome();
    await vi.waitFor(() => expect(navItem("All jobs").getAttribute("aria-current")).toBe("true"));
    expect(navItems().map(item => item.getAttribute("aria-current"))).toEqual([null, "true", null, null]);
    expect(container!.textContent).toContain("No jobs yet");
    // Favorites' guidance, which points at recent images there are none of, never shows.
    expect(container!.textContent).not.toContain("No favorites yet.");
    expect(container!.textContent).not.toContain("Your most recent images are below.");
    expect(viewStatus()).toBe("");
    // Favorites opened by hand stays, empty as it is.
    await openFavorites();
    expect(navItem("Favorites").getAttribute("aria-current")).toBe("true");
    expect(container!.textContent).toContain("No favorites yet.");
    expect(viewStatus()).toBe("Showing Favorites");
  });

  it("on a fresh install shows only the loading status until the job list answers, never Favorites' guidance", async () => {
    marked = new Map();
    live = [];
    const answer = gate();
    firstJobsAnswer = answer.wait;
    await renderHome();
    await vi.waitFor(() => expect(jobReads()).toEqual(["GET /jobs?limit=24"]));
    expect(Array.from(container!.querySelectorAll('[role="status"]'), status => status.textContent)).toContain("Loading favorites…");
    expect(container!.textContent).not.toContain("No favorites yet.");
    expect(container!.textContent).not.toContain("Your most recent images are below.");
    expect(navItem("Favorites").getAttribute("aria-current")).toBe("true");
    await act(async () => { answer.open(); await flush(); });
    await vi.waitFor(() => expect(navItem("All jobs").getAttribute("aria-current")).toBe("true"));
    expect(container!.textContent).not.toContain("No favorites yet.");
  });

  it("stays on Favorites when a full first page of jobs holds no image but more jobs follow it", async () => {
    marked = new Map();
    live = Array.from({ length: 30 }, (_, index) => job(`x${String(index).padStart(2, "0")}`, 0, { state: "failed" }));
    await renderHome();
    await vi.waitFor(() => expect(jobReads()).toContain("GET /jobs?limit=24"));
    await vi.waitFor(() => expect(container!.textContent).toContain("No favorites yet."));
    expect(navItem("Favorites").getAttribute("aria-current")).toBe("true");
    expect(button("Load more")).not.toBeNull();
  });

  it("stays on Favorites when its last favorite and the gallery's last image go after it opened", async () => {
    marked = new Map([["s1:0", "2026-11-06T01:00:00+00:00"]]);
    live = [job("s1", 1)];
    await renderHome();
    expect(tileKeys()).toEqual(["image:s1:0"]);
    await choose("image:s1:0", "Move job to trash");
    await vi.waitFor(() => expect(container!.textContent).toContain("No favorites yet."));
    await vi.waitFor(() => expect(jobReads()).toContain("GET /jobs?limit=24"));
    await act(async () => { await flush(); });
    expect(navItem("Favorites").getAttribute("aria-current")).toBe("true");
  });

  it("opens on All jobs when no job holds an image, but stays on Favorites when one does", async () => {
    marked = new Map();
    live = [job("failed", 0, { state: "failed" })];
    await renderHome();
    await vi.waitFor(() => expect(navItem("All jobs").getAttribute("aria-current")).toBe("true"));
    await act(async () => root!.unmount());
    container!.remove();

    live = [job("failed", 0, { state: "failed" }), job("made", 1)];
    await renderHome();
    expect(navItem("Favorites").getAttribute("aria-current")).toBe("true");
    expect(container!.textContent).toContain("No favorites yet.");
    expect(recentKeys()).toEqual(["image:made:0"]);
  });

  it("an empty Favorites says what to do, then shows the newest images, 24 and Load more for the rest, each with a heart, and leaves out what cannot apply to them", async () => {
    manyJobs();
    await renderHome();
    expect(container!.textContent).toContain("No favorites yet.");
    expect(container!.textContent).toContain("Select the heart on an image you like to keep it here. Your most recent images are below.");
    expect(tileKeys()).toEqual([]);
    expect(container!.querySelector(".gallery-favorites-empty h3")?.textContent).toBe("Recent images");
    // The jobs in the api's order, newest first, 24 images of them.
    expect(recentKeys()).toEqual(Array.from({ length: 24 }, (_, index) => `image:r${String(index).padStart(2, "0")}:0`));
    expect(heartButton("image:r00:0")!.getAttribute("aria-label")).toBe("Add image 1 of job r00 to favorites");
    expect(container!.querySelectorAll(".gallery-tile-heart")).toHaveLength(24);
    expect(recentOpen("image:r00:0").getAttribute("aria-label")).toBe("View image 1 for job r00");
    // Nothing here can be selected or searched, and Favorites takes no search.
    expect(button("Select")).toBeNull();
    expect(container!.querySelector('input[aria-label="Search prompts and tags"]')).toBeNull();
    expect(container!.querySelectorAll('[role="checkbox"]')).toHaveLength(0);
    await click(button("Load more"));
    expect(recentKeys()).toHaveLength(30);
    expect(button("Load more")).toBeNull();
    expect(jobReads()).toEqual(["GET /jobs?limit=24", "GET /jobs?before=r23&limit=24"]);
    // Opening Favorites again starts from the first 24.
    await openView("All jobs");
    await openFavorites();
    expect(recentKeys()).toHaveLength(24);
    expect(button("Load more")).not.toBeNull();
  });

  it("a favorite marked from the recent images moves into Favorites at once, before the api answers", async () => {
    marked = new Map();
    const answer = gate();
    markAnswer = answer.wait;
    await renderHome();
    expect(recentKeys()).toEqual(["image:m3:0", "image:m3:1", "image:m3:2", "image:s1:0", "image:s2:0"]);
    await click(heartButton("image:s1:0"));
    expect(changes).toEqual(["PUT /jobs/s1/images/0/favorite"]);
    // The api has not answered: the image is already a favorite, in Favorites' own grid, and the guidance is gone.
    expect(tileKeys()).toEqual(["image:s1:0"]);
    expect(recentKeys()).toEqual([]);
    expect(container!.textContent).not.toContain("No favorites yet.");
    expect(heart("image:s1:0")).not.toBeNull();
    await act(async () => { answer.open(); await flush(); });
    expect(tileKeys()).toEqual(["image:s1:0"]);
    expect(marks()).toEqual(["PUT /jobs/s1/images/0/favorite"]);
    // The heart that was pressed is gone with the guidance, so focus goes to the image's new tile.
    expect(tile("image:s1:0")!.contains(document.activeElement)).toBe(true);
    // Unmarking it brings the guidance and the recent images back, with the image among them.
    await choose("image:s1:0", "Remove from favorites");
    expect(tileKeys()).toEqual([]);
    expect(recentKeys()).toContain("image:s1:0");
  });

  it("a mark the api refuses puts the image back among the recent images and shows the error", async () => {
    marked = new Map();
    failures["PUT /jobs/s1/images/0/favorite"] = { status: 500, body: { detail: "the heart was refused" } };
    await renderHome();
    await click(heartButton("image:s1:0"));
    expect(tileKeys()).toEqual([]);
    expect(recentKeys()).toContain("image:s1:0");
    expect(container!.querySelector('[role="alert"]')?.textContent).toContain("the heart was refused");
  });

  it("the viewer opened from a recent image steps through the recent images in order, and its heart marks the image shown", async () => {
    marked = new Map();
    await renderHome();
    await click(recentOpen("image:s1:0"));
    expect(viewer().textContent).toContain("4 / 5");
    expect(viewer().textContent).toContain("Job s1");
    await press("ArrowRight");
    expect(viewer().textContent).toContain("5 / 5");
    expect(viewer().textContent).toContain("Job s2");
    await press("ArrowLeft");
    await press("ArrowLeft");
    expect(viewer().textContent).toContain("Job m3");
    await click(viewerHeart());
    expect(marks()).toEqual(["PUT /jobs/m3/images/2/favorite"]);
  });

  it("reads no job list while Favorites has favorites and none again for a round trip, and reads the plain list only for the recent images of an empty Favorites", async () => {
    await renderHome();
    // Favorites holds favorites: nothing asks for the job list, which no tile of it shows.
    expect(jobReads()).toEqual([]);
    expect(requests).toContain("GET /favorites?limit=24");
    await openView("All jobs");
    expect(jobReads()).toEqual(["GET /jobs?limit=24"]);
    await search("s1");
    expect(jobReads()).toEqual(["GET /jobs?limit=24", "GET /jobs?limit=24&q=s1"]);
    // A round trip with the search applied reloads nothing, and the pages loaded stay.
    await openFavorites();
    await openView("All jobs");
    expect(jobReads()).toEqual(["GET /jobs?limit=24", "GET /jobs?limit=24&q=s1"]);
    expect(tileKeys()).toEqual(["job:m3", "job:s1", "job:s2"]);
    // Emptied, Favorites reads the plain list, not the searched one, for the recent images.
    marked = new Map();
    await openFavorites();
    await click(button("Refresh"));
    expect(jobReads().at(-1)).toBe("GET /jobs?limit=24");
    expect(recentKeys()).toEqual(["image:m3:0", "image:m3:1", "image:m3:2", "image:s1:0", "image:s2:0"]);
    await openView("All jobs");
    expect(jobReads().at(-1)).toBe("GET /jobs?limit=24&q=s1");
  });

  it("Unfiled, read before a trip through Favorites, is read again on its return, so an image filed from Favorites in between is no longer listed", async () => {
    marked.set("m3:0", "2026-11-06T02:00:00+00:00");
    await renderHome();
    const unfiledReads = () => requests.filter(request => request.includes("unfiled=true"));
    await openView("Unfiled");
    expect(tileKeys()).toEqual(["image:m3:0", "image:m3:1", "image:s2:0"]);
    expect(unfiledReads()).toHaveLength(1);
    await openFavorites();
    // m3's first image is a favorite and in no album: file it from Favorites, whose action is not in Unfiled to apply.
    await click(tile("image:m3:0")!.querySelector('[role="checkbox"]'));
    await click(button("Add to album…", container!.querySelector(".gallery-selection-bar")!));
    await click(button("Keep", dialog("Add to album")!));
    expect(changes).toContain("PUT /albums/a1/items/m3/0");
    unfiled = { m3: [1], s2: [0] };
    await openView("Unfiled");
    expect(unfiledReads()).toHaveLength(2);
    expect(tileKeys()).toEqual(["image:m3:1", "image:s2:0"]);
  });

  it("Trash, read before a trip through Favorites, is read again on its return, so a job moved to the trash from Favorites in between is listed", async () => {
    await renderHome();
    const trashReads = () => requests.filter(request => request.includes("trashed=true"));
    await openTrash();
    expect(tileKeys()).toEqual(["job:t1", "job:t2", "job:t3"]);
    expect(trashReads()).toHaveLength(1);
    await openFavorites();
    await choose("image:s1:0", "Move job to trash");
    expect(changes).toContain("POST /jobs/s1/trash");
    await openTrash();
    expect(trashReads()).toHaveLength(2);
    expect(tileKeys()).toEqual(["job:s1", "job:t1", "job:t2", "job:t3"]);
  });

  it("Load more under the recent images pages from the last job still shown, so a job moved to the trash that was the last loaded does not make it fail", async () => {
    manyJobs();
    await renderHome();
    expect(recentKeys()).toHaveLength(24);
    // The 24th recent job, the cursor of the next page, goes to the trash from the viewer.
    await click(recentOpen("image:r23:0"));
    await click(Array.from(viewer().querySelectorAll<HTMLButtonElement>("button")).find(item => /^Move (job )?to trash$/.test(item.textContent?.trim() ?? "")));
    expect(changes).toContain("POST /jobs/r23/trash");
    if (container!.querySelector('[role="dialog"]')) await click(button("Close"));
    expect(recentKeys()).not.toContain("image:r23:0");
    await click(button("Load more"));
    // The page after the last job still shown, r22; the trashed r23 is not the cursor, which the api would answer with a 404.
    expect(jobReads().at(-1)).toBe("GET /jobs?before=r22&limit=24");
    expect(container!.querySelector('[role="alert"]')).toBeNull();
    expect(recentKeys()).toHaveLength(29);
    expect(recentKeys()).toContain("image:r29:0");
    expect(recentKeys()).not.toContain("image:r23:0");
  });

  it("the recent images take Ctrl+A as the other grids do: handled, with nothing to select and no selection bar", async () => {
    marked = new Map();
    await renderHome();
    const recents = container!.querySelector<HTMLElement>('.gallery-grid[aria-label="Recent images"]')!;
    const key = new KeyboardEvent("keydown", { key: "a", ctrlKey: true, bubbles: true, cancelable: true });
    await act(async () => { recents.dispatchEvent(key); await flush(); });
    expect(key.defaultPrevented).toBe(true);
    expect(container!.querySelector(".gallery-selection-bar")).toBeNull();
    expect(container!.querySelectorAll('[role="checkbox"]')).toHaveLength(0);
  });

  it("announces a change of view once, by a status that stays mounted, and not the view the gallery opens on", async () => {
    await renderHome();
    expect(viewStatus()).toBe("");
    await openView("Unfiled");
    expect(viewStatus()).toBe("Showing Unfiled");
    await openView("Albums");
    expect(viewStatus()).toBe("Showing Albums");
    await openAlbum("Keep");
    expect(viewStatus()).toBe("Showing Albums › Keep");
    await openTrash();
    expect(viewStatus()).toBe("Showing Trash");
    // The language changes the words and not the view: nothing is announced for it.
    await switchLocale();
    expect(viewStatus()).toBe("Showing Trash");
    await openView("收藏");
    expect(viewStatus()).toBe("目前顯示：收藏");
    expect(container!.querySelectorAll(".gallery-view-status")).toHaveLength(1);
  });

  it("the Albums page takes no search, says so while one is applied, and the search is back with All jobs", async () => {
    await render();
    await search("s1");
    await openView("Albums");
    expect(container!.querySelector('input[aria-label="Search prompts and tags"]')).toBeNull();
    expect(button("Filters")).toBeNull();
    expect(container!.textContent).toContain("The search applies to the images inside an album; this page lists every album.");
    expect(button("Select")).toBeNull();
    await openView("All jobs");
    expect(container!.querySelector<HTMLInputElement>('input[aria-label="Search prompts and tags"]')!.value).toBe("s1");
    expect(button("Select")).not.toBeNull();
  });

  it("says in Traditional Chinese that the Albums page takes no search, and what an empty Albums page is for", async () => {
    await render();
    await switchLocale();
    await openView("全部工作");
    await search("s1", "搜尋提示詞與標籤");
    await openView("相簿");
    expect(container!.textContent).toContain("搜尋只會套用到相簿內的圖片；此頁列出所有相簿。");
    expect(moreViews().getAttribute("aria-label")).toBe("其他檢視");
  });

  it("Trash's way back names the tab it came from, also an album's, whose Albums page it returns to", async () => {
    await render();
    await openAlbum("Keep");
    await openTrash();
    expect(button("Back to Albums")).not.toBeNull();
    await click(button("Back to Albums"));
    expect(container!.querySelector(".gallery-album-cards")).not.toBeNull();
    expect(navItem("Albums").getAttribute("aria-current")).toBe("true");
  });

  it("names the home's guidance, the recent images, their hearts, the way back from Trash and the tabs in Traditional Chinese", async () => {
    manyJobs();
    await renderHome();
    await switchLocale();
    expect(navItems().map(item => item.textContent)).toEqual(["收藏", "全部工作", "相簿", "未加入相簿"]);
    expect(container!.textContent).toContain("還沒有收藏的圖片。");
    expect(container!.textContent).toContain("在喜歡的圖片上點一下愛心，就會收進這裡。下方是你最近產生的圖片。");
    expect(container!.querySelector(".gallery-favorites-empty h3")?.textContent).toBe("最近的圖片");
    expect(container!.querySelectorAll(".gallery-grid")).toHaveLength(1);
    expect(container!.querySelector('.gallery-grid[aria-label="最近的圖片"]')).not.toBeNull();
    expect(heartButton("image:r00:0")!.getAttribute("aria-label")).toBe("將工作 r00 的第 1 張圖片加入收藏");
    expect(button("載入更多")).not.toBeNull();
    expect(englishWords(container!, ["r00", "px", ...KEYCAPS])).toEqual([]);
    await openTrash();
    expect(button("回到收藏")).not.toBeNull();
    expect(englishWords(container!, ["t1", "t2", "t3", "px", ...KEYCAPS])).toEqual([]);
  });
});
