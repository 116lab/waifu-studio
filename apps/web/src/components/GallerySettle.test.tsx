import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Album, AlbumItem, Job } from "../api/client";
import { makeAlbumItem, makeJob, makeJobImage } from "../test-factories";
import { AppProviders } from "../theme";
import GalleryArea from "./GalleryArea";
import type { FiledImage } from "./GeneratePanel";
import { withJobBatches } from "./jobBatchTestKit";
import { appendLog, EMPTY_LOG, type JobLog } from "./jobLog";
import { endCoalescingWindows, openCoalescingWindows } from "./coalesceTestKit";
import { openView } from "./galleryNavTestKit";

Object.defineProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT", { configurable: true, value: true });

let root: Root | undefined;
let container: HTMLDivElement | undefined;
let jobs: Job[] = [];
let items: AlbumItem[] = [];
let requests: string[] = [];
let settled: JobLog<Job> = EMPTY_LOG;
let filed: JobLog<FiledImage> = EMPTY_LOG;
let queueDeleted: JobLog<string> = EMPTY_LOG;
let trashed: Job[] = [];
// Album additions as sent, one that waits until the test lets it through, and ones the api refuses.
let puts: string[] = [];
let heldPut: Promise<void> | null = null;
let refusedPuts = new Set<string>();
const albums: Album[] = [{ id: "a1", name: "Keep", item_count: 1, created_at: "2026-01-01", updated_at: "2026-01-01", cover: null }];

function job(id: string, minute: number, state: Job["state"] = "succeeded", images = 1): Job {
  return makeJob({
    id, state, created_at: new Date(Date.UTC(2026, 10, 1, 0, minute)).toISOString(),
    images: state === "succeeded" ? Array.from({ length: images }, (_, index) => makeJobImage(index, { url: `/jobs/${id}/images/${index}` })) : [],
  });
}

function answer(body: unknown, status = 200): Response {
  return { ok: status >= 200 && status < 300, status, json: async () => body } as Response;
}

async function serve(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const url = new URL(String(input), "http://api.test");
  const method = init?.method ?? "GET";
  requests.push(`${method} ${url.pathname}${url.search}`);
  if (url.pathname === "/jobs" && method === "GET") {
    if (url.searchParams.get("trashed") === "true") return answer(trashed);
    const listed = url.searchParams.get("unfiled") === "true"
      ? jobs.filter(value => value.images.length > 0).map(value => ({ ...value, unfiled_indexes: value.images.map(image => image.index) }))
      : jobs;
    return answer(listed.slice(0, Number(url.searchParams.get("limit")) || 24));
  }
  if (url.pathname === "/jobs/trash/summary") return answer({ count: 0, retention_days: 30 });
  if (url.pathname === "/albums") return answer(albums);
  if (url.pathname === "/albums/a1/items") return answer(items);
  if (/^\/albums\/a1\/items\/[^/]+\/\d+$/.test(url.pathname) && method === "PUT") {
    puts.push(url.pathname);
    if (heldPut) await heldPut;
    return refusedPuts.has(url.pathname) ? answer({ detail: "album is busy" }, 500) : answer(undefined, 204);
  }
  const trash = url.pathname.match(/^\/jobs\/([^/]+)\/trash$/);
  if (trash && method === "POST") {
    const moved = { ...jobs.find(value => value.id === trash[1])!, trashed_at: "2026-11-02T00:00:00Z" };
    jobs = jobs.filter(value => value.id !== trash[1]);
    trashed = [moved, ...trashed];
    return answer(moved);
  }
  if (url.pathname === "/favorites") return answer([]);
  throw new Error(`Unexpected request ${method} ${url.pathname}`);
}

async function flush(): Promise<void> {
  for (let index = 0; index < 30; index++) await Promise.resolve();
}

async function rerender(): Promise<void> {
  await act(async () => {
    root!.render(<AppProviders><GalleryArea initialView="all" settledJobs={settled} filedImages={filed} queueDeletedJobIds={queueDeleted} /></AppProviders>);
    await flush();
  });
}

async function render(listed: Job[]): Promise<void> {
  jobs = listed;
  items = [makeAlbumItem({ job_id: "old", image_index: 0, url: "/jobs/old/images/0", added_at: "2026-01-01" })];
  requests = [];
  settled = EMPTY_LOG;
  filed = EMPTY_LOG;
  queueDeleted = EMPTY_LOG;
  trashed = [];
  puts = [];
  heldPut = null;
  refusedPuts = new Set();
  vi.stubGlobal("fetch", vi.fn(withJobBatches(serve)));
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  await rerender();
}

/** Reports settled jobs as the app does, each in a render of its own. */
async function settle(...settledJobs: Job[]): Promise<void> {
  for (const value of settledJobs) {
    settled = appendLog(settled, [value]);
    await rerender();
  }
}

/** Mounts the gallery afresh with the logs the app holds, as a gallery that is mounted again would (the layout keeps one mounted across widths). */
async function remount(): Promise<void> {
  await act(async () => root!.unmount());
  container!.remove();
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  await rerender();
}

/** Opens a tile's More actions and chooses an entry. */
async function choose(key: string, label: string): Promise<void> {
  await click(container!.querySelector(`[data-tile-key="${key}"] .gallery-tile-menu`));
  await click(Array.from(document.body.querySelectorAll<HTMLElement>('[role="menuitem"]')).find(item => item.textContent?.trim() === label));
}

/** Lets requests and renders run until `check` holds, or fails after a while. */
async function until(check: () => boolean): Promise<void> {
  for (let turn = 0; turn < 50 && !check(); turn += 1) await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); await flush(); });
  expect(check()).toBe(true);
}

function loadMore(): HTMLButtonElement | undefined {
  return Array.from(container!.querySelectorAll<HTMLButtonElement>("button")).find(button => button.textContent?.trim() === "Load more");
}

async function file(image: FiledImage): Promise<void> {
  filed = appendLog(filed, [image]);
  await rerender();
}

/**
 * Ends the window in which the gallery gathers the refreshes that settled jobs ask for, as a second
 * passing would. Windows never end by themselves in a test, so a burst is one burst however slowly
 * the machine settles it.
 */
async function afterCoalescing(): Promise<void> {
  await act(async () => {
    endCoalescingWindows();
    await flush();
  });
}

async function click(element: Element | null | undefined): Promise<void> {
  if (!element) throw new Error("Nothing to click");
  await act(async () => {
    (element as HTMLElement).click();
    await flush();
  });
}

function navItem(name: string): HTMLButtonElement {
  return Array.from(container!.querySelectorAll<HTMLButtonElement>("nav button.gallery-nav-item")).find(candidate => candidate.textContent?.startsWith(name))!;
}

function tileKeys(): string[] {
  return Array.from(container!.querySelectorAll<HTMLElement>(".gallery-grid [data-tile-key]"), element => element.dataset.tileKey!);
}

function generatingKeys(): string[] {
  return Array.from(container!.querySelectorAll<HTMLElement>(".gallery-generating [data-tile-key]"), element => element.dataset.tileKey!);
}

function count(prefix: string): number {
  return requests.filter(request => request.startsWith(prefix)).length;
}

async function search(value: string): Promise<void> {
  const box = container!.querySelector<HTMLInputElement>('.gallery-toolbar [role="searchbox"]')!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(box, value);
    box.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText", data: value }));
    await flush();
  });
  await act(async () => {
    box.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
    await flush();
  });
}

afterEach(async () => {
  await act(async () => root?.unmount());
  container?.remove();
  root = undefined;
  container = undefined;
  vi.unstubAllGlobals();
});

describe("Gallery after a job settles", () => {
  it("a settled job joins All jobs at its place, and leaves the Generating row for its place in the grid, without a list request", async () => {
    await render([job("running", 5, "running"), job("old", 1)]);
    expect(tileKeys()).toEqual(["job:old"]);
    expect(generatingKeys()).toEqual(["job:running"]);
    const listReads = count("GET /jobs?");
    await settle(job("new", 10), job("running", 5));
    expect(tileKeys()).toEqual(["job:new", "job:running", "job:old"]);
    expect(generatingKeys()).toEqual([]);
    expect(container!.querySelector(".gallery-generating")).toBeNull();
    expect(container!.querySelector('[aria-label^="running succeeded, "]')).not.toBeNull();
    expect(count("GET /jobs?")).toBe(listReads);
    await afterCoalescing();
    expect(count("GET /jobs?")).toBe(listReads);
  });

  it("a settled job older than the last one loaded, while more remain, is left to the page that lists it", async () => {
    await render(Array.from({ length: 24 }, (_, index) => job(`j${index}`, 100 - index)));
    await settle(job("older", 1));
    expect(tileKeys()).toHaveLength(24);
    expect(tileKeys()).not.toContain("job:older");
  });

  it("a burst of settled jobs reads the album list and the trash summary once, a window after the first", async () => {
    await render([job("old", 1)]);
    const albumReads = count("GET /albums");
    const summaryReads = count("GET /jobs/trash/summary");
    const listReads = count("GET /jobs?");
    await settle(...Array.from({ length: 14 }, (_, index) => job(`n${index}`, 10 + index)));
    expect(tileKeys()).toHaveLength(15);
    // The whole burst waits in one window.
    expect(openCoalescingWindows()).toBe(1);
    expect(count("GET /albums")).toBe(albumReads);
    expect(count("GET /jobs/trash/summary")).toBe(summaryReads);
    await afterCoalescing();
    expect(count("GET /albums")).toBe(albumReads + 1);
    expect(count("GET /jobs/trash/summary")).toBe(summaryReads + 1);
    expect(count("GET /jobs?")).toBe(listReads);
    // A later settle starts a window of its own.
    await settle(job("later", 40));
    await afterCoalescing();
    expect(count("GET /albums")).toBe(albumReads + 2);
  });

  it("in Unfiled a settled job joins with all its images, and one without images does not", async () => {
    await render([job("old", 1)]);
    await openView("Unfiled");
    expect(tileKeys()).toEqual(["image:old:0"]);
    const listReads = count("GET /jobs?");
    await settle(job("new", 10, "succeeded", 2), job("broken", 11, "failed"));
    expect(tileKeys()).toEqual(["image:new:0", "image:new:1", "image:old:0"]);
    expect(count("GET /jobs?")).toBe(listReads);
  });

  it("a searched list cannot tell whether it holds a settled job, so it reloads its first page, once for a burst", async () => {
    await render([job("old", 1)]);
    await search("cat");
    const searchReads = () => requests.filter(request => request.startsWith("GET /jobs?") && request.includes("q=cat"));
    expect(searchReads()).toHaveLength(1);
    await settle(job("n1", 10), job("n2", 11), job("n3", 12));
    // Nothing is placed by guess, and the reload waits for the burst.
    expect(tileKeys()).toEqual(["job:old"]);
    expect(searchReads()).toHaveLength(1);
    jobs = [job("n3", 12), job("n2", 11), job("n1", 10), job("old", 1)];
    await afterCoalescing();
    expect(searchReads()).toHaveLength(2);
    expect(tileKeys()).toEqual(["job:n3", "job:n2", "job:n1", "job:old"]);
  });

  it("Trash and Favorites read nothing for a settled job beyond the album list and the summary", async () => {
    await render([job("old", 1)]);
    for (const view of ["Trash", "Favorites"]) {
      await openView(view);
      const before = requests.length;
      await settle(job(`in-${view}`, 20));
      await afterCoalescing();
      expect(requests.slice(before).sort(), view).toEqual(["GET /albums", "GET /jobs/trash/summary"]);
      // Trash lists no job that has just settled.
      if (view === "Trash") expect(tileKeys(), view).toEqual([]);
    }
  });

  it("an image the panel files shows at once in the open album, without reading its items, and leaves Unfiled", async () => {
    await render([job("old", 1)]);
    await openView("Keep");
    expect(tileKeys()).toEqual(["image:old:0"]);
    const itemReads = count("GET /albums/a1/items");
    const generated = job("card", 10, "succeeded", 2);
    await settle(generated);
    await file({ albumId: "a1", job: generated, index: 0 });
    await file({ albumId: "a1", job: generated, index: 1 });
    expect(tileKeys()).toEqual(["image:card:1", "image:card:0", "image:old:0"]);
    // Another album's image does not show here.
    await file({ albumId: "elsewhere", job: generated, index: 0 });
    expect(tileKeys()).toEqual(["image:card:1", "image:card:0", "image:old:0"]);
    await afterCoalescing();
    expect(count("GET /albums/a1/items")).toBe(itemReads);

    jobs = [generated, ...jobs];
    await openView("Unfiled");
    expect(tileKeys()).toEqual(["image:card:0", "image:card:1", "image:old:0"]);
    await file({ albumId: "a1", job: generated, index: 1 });
    expect(tileKeys()).toEqual(["image:card:0", "image:old:0"]);
  });

  it("a searched album reloads its items once for a burst of filed images, as only the api can tell whether they match", async () => {
    await render([job("old", 1)]);
    await openView("Keep");
    await search("cat");
    const itemReads = count("GET /albums/a1/items");
    const generated = job("card", 10, "succeeded", 2);
    await file({ albumId: "a1", job: generated, index: 0 });
    await file({ albumId: "a1", job: generated, index: 1 });
    expect(tileKeys()).toEqual(["image:old:0"]);
    expect(count("GET /albums/a1/items")).toBe(itemReads);
    await afterCoalescing();
    expect(count("GET /albums/a1/items")).toBe(itemReads + 1);
  });

  it("a gallery mounted again reads none of the jobs that settled before, so a job trashed since stays out and Load more stays", async () => {
    await render(Array.from({ length: 24 }, (_, index) => job(`j${index}`, 100 - index)));
    const gone = job("gone", 200);
    await settle(gone, job("older", 1));
    jobs = [gone, ...jobs];
    expect(tileKeys()[0]).toBe("job:gone");
    // Older than the last job loaded while more remain: a later page brings it.
    expect(tileKeys()).not.toContain("job:older");
    await choose("job:gone", "Move to trash");
    expect(tileKeys()).not.toContain("job:gone");
    // The gallery is mounted afresh, with the logs the app holds.
    await remount();
    expect(tileKeys()).toHaveLength(24);
    expect(tileKeys()).not.toContain("job:gone");
    expect(tileKeys()).not.toContain("job:older");
    expect(loadMore()).toBeDefined();
  });

  it("several queue cancellations reported in one render all take their tiles away", async () => {
    await render([job("a", 4), job("b", 3), job("c", 2), job("d", 1)]);
    queueDeleted = appendLog(appendLog(appendLog(queueDeleted, ["a"]), ["b"]), ["c"]);
    await rerender();
    expect(tileKeys()).toEqual(["job:d"]);
  });

  it("a settled job reported again after it was trashed, or after the queue deleted it, stays out of the list", async () => {
    await render([job("old", 1)]);
    const kept = job("kept", 10);
    await settle(kept);
    jobs = [kept, ...jobs];
    await choose("job:kept", "Move to trash");
    expect(tileKeys()).toEqual(["job:old"]);
    await settle(kept);
    queueDeleted = appendLog(queueDeleted, ["cancelled"]);
    await rerender();
    await settle(job("cancelled", 11));
    expect(tileKeys()).toEqual(["job:old"]);
  });

  it("an Unfiled with every image filed still says so after a job without images settles", async () => {
    await render([]);
    await openView("Unfiled");
    expect(container!.textContent).toContain("Every image is in an album.");
    await settle(job("broken", 10, "failed"), job("lost", 11, "lost"));
    expect(container!.textContent).toContain("Every image is in an album.");
    await settle(job("new", 12));
    expect(tileKeys()).toEqual(["image:new:0"]);
  });

  it("jobs that settle together are auto-added one after another under one progress line, keeping every failure", async () => {
    await render([job("old", 1)]);
    await openView("Keep");
    await click(container!.querySelector('input[aria-label="New images go to this album"]'));
    let release!: () => void;
    heldPut = new Promise(resolve => { release = resolve; });
    refusedPuts = new Set(["/albums/a1/items/q1/1"]);
    const albumReads = count("GET /albums");
    settled = appendLog(settled, [job("q1", 10, "succeeded", 2), job("q2", 11, "succeeded", 2), job("q3", 12, "succeeded", 2)]);
    await rerender();
    // One request at a time, and the line counts every image waiting.
    expect(puts).toEqual(["/albums/a1/items/q1/0"]);
    expect(container!.querySelector(".gallery-notice")?.textContent).toBe("Adding images to Keep 0 / 6");
    heldPut = null;
    await act(async () => { release(); await flush(); });
    await until(() => container!.querySelector('[role="status"]')?.textContent === "Added to Keep");
    expect(puts).toEqual(["q1/0", "q1/1", "q2/0", "q2/1", "q3/0", "q3/1"].map(path => `/albums/a1/items/${path}`));
    expect(Array.from(container!.querySelectorAll('[role="alert"]'), alert => alert.textContent)).toContain("q1 image 2: album is busy");
    expect(tileKeys()).toEqual(["image:q3:1", "image:q3:0", "image:q2:1", "image:q2:0", "image:q1:0", "image:old:0"]);
    // A burst with a failure still reads the album list once it has drained.
    await afterCoalescing();
    expect(count("GET /albums")).toBe(albumReads + 1);
  });

  it("an auto-add burst reads the album list once when it drains, however long its requests take", async () => {
    await render([job("old", 1)]);
    await openView("Keep");
    await click(container!.querySelector('input[aria-label="New images go to this album"]'));
    const albumReads = count("GET /albums");
    let release!: () => void;
    heldPut = new Promise(resolve => { release = resolve; });
    await settle(job("q1", 10), job("q2", 11));
    expect(puts).toEqual(["/albums/a1/items/q1/0"]);
    // A window that ran out while the burst is under way would read the list in its middle.
    expect(openCoalescingWindows()).toBe(0);
    await afterCoalescing();
    // A job that settles during the burst joins it.
    await settle(job("q3", 12));
    await afterCoalescing();
    expect(count("GET /albums")).toBe(albumReads);
    // Between one job's images and the next, the burst asks for nothing either.
    let releaseNext!: () => void;
    heldPut = new Promise(resolve => { releaseNext = resolve; });
    await act(async () => { release(); await flush(); });
    await until(() => puts.length === 2);
    expect(openCoalescingWindows()).toBe(0);
    await afterCoalescing();
    expect(count("GET /albums")).toBe(albumReads);
    heldPut = null;
    await act(async () => { releaseNext(); await flush(); });
    await until(() => puts.length === 3 && container!.querySelector('[role="status"]')?.textContent === "Added to Keep");
    expect(openCoalescingWindows()).toBe(1);
    await afterCoalescing();
    expect(count("GET /albums")).toBe(albumReads + 1);
  });

  it("auto-adds already queued keep sending their requests after the view changes and after the gallery unmounts", async () => {
    for (const leave of ["view", "unmount"] as const) {
      await render([job("old", 1)]);
      await openView("Keep");
      await click(container!.querySelector('input[aria-label="New images go to this album"]'));
      let release!: () => void;
      heldPut = new Promise(resolve => { release = resolve; });
      settled = appendLog(settled, [job(`${leave}1`, 10, "succeeded", 2), job(`${leave}2`, 11, "succeeded", 2)]);
      await rerender();
      expect(puts, leave).toHaveLength(1);
      if (leave === "view") await openView("All jobs");
      else await act(async () => root!.unmount());
      const albumReads = count("GET /albums");
      heldPut = null;
      await act(async () => { release(); await flush(); });
      await until(() => puts.length === 4);
      expect(puts, leave).toEqual([`${leave}1/0`, `${leave}1/1`, `${leave}2/0`, `${leave}2/1`].map(path => `/albums/a1/items/${path}`));
      // The drained burst reads the album list once in the view shown now, and nothing after unmount.
      await afterCoalescing();
      expect(count("GET /albums"), leave).toBe(albumReads + (leave === "view" ? 1 : 0));
      if (leave === "view") await act(async () => root!.unmount());
      container!.remove();
      root = undefined;
    }
  });
});
