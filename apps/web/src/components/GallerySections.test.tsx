import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AlbumItem, Job } from "../api/client";
import { LOCALE_STORAGE_KEY } from "../i18n";
import { makeAlbumItem, makeJob, makeJobImage } from "../test-factories";
import { AppProviders } from "../theme";
import GalleryArea from "./gallery/GalleryArea";
import { englishWords } from "./localeTestKit";
import { withJobBatches } from "./jobBatchTestKit";
import { openTrash, openView } from "./galleryNavTestKit";

Object.defineProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT", { configurable: true, value: true });

// The tests run in Asia/Taipei (vite.config.ts), eight hours ahead of UTC, and the clock stands at
// 10:00 on 4 November 2026 there unless a test moves it.
const NOW = "2026-11-04T10:00:00+08:00";

function job(id: string, createdAt: string, overrides: Partial<Job> = {}): Job {
  return makeJob({
    id, created_at: createdAt,
    images: [makeJobImage(0, { url: `/jobs/${id}/images/0`, thumbnail_url: `/jobs/${id}/images/0/thumbnail` })],
    ...overrides,
  });
}

// Newest first, as the api lists them. b2 was created just after local midnight, which is still
// the day before in UTC.
function liveJobs(): Job[] {
  return [
    job("a1", "2026-11-04T09:00:00+08:00"),
    job("a2", "2026-11-04T00:05:00+08:00"),
    job("b1", "2026-11-03T23:50:00+08:00"),
    job("b2", "2026-11-03T08:00:00+08:00"),
    job("c1", "2026-10-30T12:00:00+08:00"),
    job("d1", "2025-11-03T12:00:00+08:00"),
  ];
}

// Trash lists the most recently trashed first; each job was created on another day than it was trashed.
function trashJobs(): Job[] {
  return [
    job("t1", "2025-01-01T12:00:00+08:00", { trashed_at: "2026-11-04T08:00:00+08:00", purge_at: "2099-01-01T00:00:00Z" }),
    job("t2", "2026-11-04T07:00:00+08:00", { trashed_at: "2026-11-03T12:00:00+08:00", purge_at: "2099-01-01T00:00:00Z" }),
  ];
}

// The album lists the most recently added first; d1, created in 2025, was added today and a1,
// created today, was added on 30 October.
function albumItems(): AlbumItem[] {
  return [
    makeAlbumItem({ job_id: "d1", image_index: 0, added_at: "2026-11-04T09:30:00+08:00" }),
    makeAlbumItem({ job_id: "a1", image_index: 0, added_at: "2026-10-30T12:00:00+08:00" }),
  ];
}

let live: Job[] = [];
let trashed: Job[] = [];
let items: AlbumItem[] = [];
/** The job list answers by its `before` cursor; null is the first page. */
let pages: ((before: string | null) => Job[]) | null = null;
let requests: string[] = [];

function response(body: unknown, status = 200): Response {
  return { ok: status >= 200 && status < 300, status, json: async () => body } as Response;
}

async function serve(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const url = new URL(String(input), "http://api.test");
  const method = init?.method ?? "GET";
  const path = url.pathname;
  requests.push(`${method} ${path}${url.search}`);
  if (path === "/albums") return response([{ id: "a1", name: "Keep", created_at: "2026-01-01", updated_at: "2026-01-01", item_count: items.length, cover: null }]);
  if (path === "/albums/a1/items") return response(items);
  if (path === "/jobs/trash/summary") return response({ count: trashed.length, retention_days: 30 });
  if (path === "/jobs") {
    if (url.searchParams.get("trashed") === "true") return response(trashed);
    if (url.searchParams.get("unfiled") === "true") return response(live.map(value => ({ ...value, unfiled_indexes: value.images.map(image => image.index) })));
    return response(pages ? pages(url.searchParams.get("before")) : live);
  }
  const trash = /^\/jobs\/([^/]+)\/trash$/.exec(path);
  if (trash && method === "POST") {
    const moved = live.find(value => value.id === trash[1])!;
    live = live.filter(value => value !== moved);
    const record = { ...moved, trashed_at: NOW, purge_at: "2099-01-01T00:00:00Z" };
    trashed = [record, ...trashed];
    return response(record);
  }
  throw new Error(`Unexpected request ${method} ${path}${url.search}`);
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
  await rerender();
}

/** Renders the gallery again, as the app does on a settled job or any change of its own state. */
async function rerender(): Promise<void> {
  await act(async () => {
    root!.render(<AppProviders><GalleryArea initialView="all" /></AppProviders>);
    await flush();
  });
}

beforeEach(() => {
  // Only the clock is faked, so the gallery's timers and promises run as usual.
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(NOW));
  live = liveJobs();
  trashed = trashJobs();
  items = albumItems();
  pages = null;
  requests = [];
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

async function click(element: Element | null | undefined, init: MouseEventInit = {}): Promise<void> {
  if (!element) throw new Error("Nothing to click");
  await act(async () => {
    element.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, ...init }));
    await flush();
  });
}

async function press(text: string): Promise<void> {
  await click(Array.from(container!.querySelectorAll<HTMLButtonElement>("button")).find(button => button.textContent?.trim() === text));
}

function navItem(name: string): HTMLButtonElement {
  return Array.from(container!.querySelectorAll<HTMLButtonElement>("nav button.gallery-nav-item")).find(candidate => candidate.textContent?.startsWith(name))!;
}

function grid(): HTMLElement {
  return container!.querySelector<HTMLElement>(".gallery-grid")!;
}

/** Each section's heading and its tiles' keys, in the order shown. */
function sections(): [string | null, string[]][] {
  return Array.from(grid().querySelectorAll<HTMLElement>(":scope > .gallery-section")).map(section => [
    section.querySelector(":scope > h3")?.textContent ?? null,
    Array.from(section.querySelectorAll<HTMLElement>(":scope > [data-tile-key]")).map(tile => tile.dataset.tileKey!),
  ]);
}

function tile(key: string): HTMLElement {
  return grid().querySelector<HTMLElement>(`[data-tile-key="${key}"]`)!;
}

function checkbox(key: string): HTMLElement {
  return tile(key).querySelector<HTMLElement>('[role="checkbox"]')!;
}

function selection(): string | null {
  return container!.querySelector('[role="group"][aria-label="Selection actions"]')?.textContent ?? null;
}

function checked(): string[] {
  return Array.from(grid().querySelectorAll<HTMLElement>("[data-tile-key]"))
    .filter(element => element.querySelector('[role="checkbox"]')?.getAttribute("aria-checked") === "true")
    .map(element => element.dataset.tileKey!);
}

async function openMenu(key: string): Promise<HTMLElement> {
  const button = tile(key).querySelector<HTMLElement>(".gallery-tile-menu")!;
  // A click focuses the button in a browser; jsdom's click() does not.
  button.focus();
  await click(button);
  const menu = document.getElementById(button.getAttribute("aria-controls") ?? "");
  if (!menu) throw new Error(`The menu of ${key} did not open`);
  return menu;
}

async function choose(key: string, label: string): Promise<void> {
  const menu = await openMenu(key);
  const item = Array.from(menu.querySelectorAll<HTMLElement>('[role="menuitem"]')).find(candidate => candidate.textContent?.trim() === label);
  if (!item) throw new Error(`No ${label} in the menu of ${key}`);
  await click(item);
}

describe("Gallery date sections", () => {
  it("All jobs groups its tiles by the local day each job was created, labelled Today, Yesterday or the date, as h3 headings with no count", async () => {
    await render();
    expect(sections()).toEqual([
      ["Today", ["job:a1", "job:a2"]],
      ["Yesterday", ["job:b1", "job:b2"]],
      ["Oct 30", ["job:c1"]],
      ["Nov 3, 2025", ["job:d1"]],
    ]);
    // The sections are one level below the gallery's own heading, inside the one grid region.
    expect(container!.querySelector("h2")?.textContent).toBe("Gallery");
    const headings = Array.from(grid().querySelectorAll("h1, h2, h3, h4, h5, h6"));
    expect(headings.map(heading => heading.tagName)).toEqual(["H3", "H3", "H3", "H3"]);
    expect(container!.querySelectorAll('[role="region"]')).toHaveLength(1);
    expect(grid().getAttribute("aria-label")).toBe("All jobs grid");
  });

  it("Unfiled groups its images by their job's creation day, Trash its jobs by the day they were trashed, and an album its images by the day they were added", async () => {
    await render();
    await openView("Unfiled");
    expect(sections()).toEqual([
      ["Today", ["image:a1:0", "image:a2:0"]],
      ["Yesterday", ["image:b1:0", "image:b2:0"]],
      ["Oct 30", ["image:c1:0"]],
      ["Nov 3, 2025", ["image:d1:0"]],
    ]);
    await openTrash();
    // t1 was created in 2025 and t2 today; their trashed days decide.
    expect(sections()).toEqual([
      ["Today", ["job:t1"]],
      ["Yesterday", ["job:t2"]],
    ]);
    await openView("Keep");
    // d1 was created in 2025 and a1 today; the days they were added decide.
    expect(sections()).toEqual([
      ["Today", ["image:d1:0"]],
      ["Oct 30", ["image:a1:0"]],
    ]);
  });

  it("an album whose order and days disagree keeps the api's order and shows that day twice", async () => {
    items = [
      makeAlbumItem({ job_id: "a1", image_index: 0, added_at: "2026-11-04T09:00:00+08:00" }),
      makeAlbumItem({ job_id: "b1", image_index: 0, added_at: "2026-11-03T09:00:00+08:00" }),
      makeAlbumItem({ job_id: "a2", image_index: 0, added_at: "2026-11-04T08:00:00+08:00" }),
    ];
    await render();
    await openView("Keep");
    expect(sections()).toEqual([
      ["Today", ["image:a1:0"]],
      ["Yesterday", ["image:b1:0"]],
      ["Today", ["image:a2:0"]],
    ]);
  });

  it("Trash groups a job without a trashed time by its creation day, the time its list is sorted by", async () => {
    // t3 has no trashed time, so the list sorts it by its creation, yesterday, after t1 and before t2.
    trashed = [...trashJobs(), job("t3", "2026-11-03T20:00:00+08:00", { trashed_at: null, purge_at: null })];
    await render();
    await openTrash();
    expect(sections()).toEqual([
      ["Today", ["job:t1"]],
      ["Yesterday", ["job:t3", "job:t2"]],
    ]);
  });

  it("a first tile whose time cannot be read sits in a section with no heading, and a later one stays in the section before it", async () => {
    items = [
      makeAlbumItem({ job_id: "a1", image_index: 0, added_at: "not a time" }),
      makeAlbumItem({ job_id: "a2", image_index: 0, added_at: "2026-11-04T08:00:00+08:00" }),
      makeAlbumItem({ job_id: "b1", image_index: 0, added_at: "" }),
      makeAlbumItem({ job_id: "b2", image_index: 0, added_at: "2026-11-03T08:00:00+08:00" }),
    ];
    await render();
    await openView("Keep");
    expect(sections()).toEqual([
      [null, ["image:a1:0"]],
      ["Today", ["image:a2:0", "image:b1:0"]],
      ["Yesterday", ["image:b2:0"]],
    ]);
  });

  it("Load more still takes the last job in the api's order as its cursor, and a day split across pages goes on under its one heading", async () => {
    const first = Array.from({ length: 24 }, (_, index) => job(`p${index + 1}`, new Date(Date.parse("2026-11-04T09:00:00+08:00") - index * 60_000).toISOString()));
    const second = Array.from({ length: 24 }, (_, index) => job(`q${index + 1}`, new Date(Date.parse("2026-11-04T01:00:00+08:00") - index * 3_600_000).toISOString()));
    pages = before => before === null ? first : before === "p24" ? second : [];
    await render();
    expect(sections()).toEqual([["Today", first.map(value => `job:${value.id}`)]]);
    await press("Load more");
    await press("Load more");
    // Each cursor is the last job loaded, in the api's order, whatever section it is shown in.
    expect(requests.filter(request => request.startsWith("GET /jobs?"))).toEqual([
      "GET /jobs?limit=24", "GET /jobs?before=p24&limit=24", "GET /jobs?before=q24&limit=24",
    ]);
    // q1 and q2 are from 01:00 and 00:00 today, the rest from yesterday.
    expect(sections()).toEqual([
      ["Today", [...first, ...second.slice(0, 2)].map(value => `job:${value.id}`)],
      ["Yesterday", second.slice(2).map(value => `job:${value.id}`)],
    ]);
    // The first page's Today section took the new tile under the same heading, not a second one.
    expect(grid().querySelectorAll(".gallery-section")[0].querySelectorAll("h3")).toHaveLength(1);
  });

  it("Shift selects a range across two sections, Ctrl/⌘+A selects the tiles of every section, and a menu action on a section's last tile gives focus to the next section's first", async () => {
    await render();
    await click(checkbox("job:a2"));
    await click(checkbox("job:b2"), { shiftKey: true });
    expect(checked()).toEqual(["job:a2", "job:b1", "job:b2"]);
    expect(selection()).toContain("3 selected");
    await act(async () => {
      grid().dispatchEvent(new KeyboardEvent("keydown", { key: "a", ctrlKey: true, bubbles: true }));
      await flush();
    });
    expect(checked()).toEqual(["job:a1", "job:a2", "job:b1", "job:b2", "job:c1", "job:d1"]);
    expect(selection()).toContain("6 selected");
    await press("Clear");
    await act(async () => {
      grid().dispatchEvent(new KeyboardEvent("keydown", { key: "a", metaKey: true, bubbles: true }));
      await flush();
    });
    expect(selection()).toContain("6 selected");
    await press("Clear");
    await choose("job:a2", "Move to trash");
    expect(sections()[0]).toEqual(["Today", ["job:a1"]]);
    expect(document.activeElement).toBe(tile("job:b1").querySelector(".gallery-tile-action"));
  });

  it("a page left open past midnight relabels its days on the next render, with no timer of its own", async () => {
    // Timers are faked too, so any timeout or interval the gallery set would run as the clock moves.
    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
    vi.setSystemTime(new Date("2026-11-04T23:59:00+08:00"));
    await render();
    expect(sections().map(([heading]) => heading)).toEqual(["Today", "Yesterday", "Oct 30", "Nov 3, 2025"]);
    // Two hours pass, midnight among them, with every timer due in them run; nothing renders the
    // gallery, so the labels are still the evening's.
    await act(async () => {
      vi.advanceTimersByTime(2 * 60 * 60 * 1000);
      await flush();
    });
    expect(new Date().getDate()).toBe(5);
    expect(sections().map(([heading]) => heading)).toEqual(["Today", "Yesterday", "Oct 30", "Nov 3, 2025"]);
    // A refresh, a settled job or an action renders the gallery again.
    await rerender();
    expect(sections().map(([heading]) => heading)).toEqual(["Yesterday", "Nov 3", "Oct 30", "Nov 3, 2025"]);
  });

  it("the headings read 今天, 昨天 and the date in Traditional Chinese, with the year only for another year", async () => {
    window.localStorage.setItem(LOCALE_STORAGE_KEY, "zh-Hant");
    await render();
    expect(sections().map(([heading]) => heading)).toEqual(["今天", "昨天", "10月30日", "2025年11月3日"]);
    for (const heading of Array.from(grid().querySelectorAll("h3"))) expect(englishWords(heading, [])).toEqual([]);
  });
});
