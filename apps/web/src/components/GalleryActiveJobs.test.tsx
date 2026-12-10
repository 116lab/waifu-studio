import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AlbumItem, Job } from "../api/client";
import { makeAlbumItem, makeJob, makeJobImage } from "../test-factories";
import { AppProviders } from "../theme";
import GalleryArea from "./gallery/GalleryArea";
import { appendLog, EMPTY_LOG, type JobLog } from "./jobs/jobLog";
import { endCoalescingWindows } from "./coalesceTestKit";
import { openView } from "./galleryNavTestKit";

Object.defineProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT", { configurable: true, value: true });

let root: Root | undefined;
let container: HTMLDivElement | undefined;
// What the api lists: All jobs newest first, and the jobs a search for “cat” matches.
let listed: Job[] = [];
let matching: Job[] = [];
// Jobs deleted elsewhere: the api answers 404 for them, as a page cursor or as a job.
let gone = new Set<string>();
let requests: string[] = [];
let settled: JobLog<Job> = EMPTY_LOG;
const ITEMS: AlbumItem[] = [makeAlbumItem({ job_id: "done", image_index: 0, url: "/jobs/done/images/0" })];

function job(id: string, minute: number, state: Job["state"] = "succeeded", overrides: Partial<Job> = {}): Job {
  return makeJob({
    id, state, created_at: new Date(Date.UTC(2026, 10, 1, 0, minute)).toISOString(),
    images: state === "succeeded" ? [makeJobImage(0, { url: `/jobs/${id}/images/0` })] : [],
    ...overrides,
  });
}

function answer(body: unknown, status = 200): Response {
  return { ok: status >= 200 && status < 300, status, json: async () => body } as Response;
}

/** Pages a list by `before` and `limit` as the api does. */
function page(list: Job[], params: URLSearchParams): Job[] {
  const before = params.get("before");
  const from = before === null ? 0 : list.findIndex(value => value.id === before) + 1;
  return list.slice(from, from + (Number(params.get("limit")) || 24));
}

async function serve(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const url = new URL(String(input), "http://api.test");
  const method = init?.method ?? "GET";
  requests.push(`${method} ${url.pathname}${url.search}`);
  const params = url.searchParams;
  if (url.pathname === "/jobs" && method === "GET") {
    if (params.has("before") && gone.has(params.get("before")!)) return answer({ detail: "job not found", code: "job_not_found" }, 404);
    if (params.get("trashed") === "true") return answer([]);
    if (params.get("unfiled") === "true") {
      return answer(page(listed.filter(value => value.images.length > 0).map(value => ({ ...value, unfiled_indexes: [0] })), params));
    }
    return answer(page(params.get("q") === "cat" ? matching : listed, params));
  }
  if (url.pathname === "/jobs/trash/summary") return answer({ count: 0, retention_days: 30 });
  if (url.pathname === "/albums") return answer([{ id: "a1", name: "Keep", item_count: 1, created_at: "2026-01-01", updated_at: "2026-01-01", cover: null }]);
  if (url.pathname === "/albums/a1/items") return answer(ITEMS);
  if (url.pathname === "/favorites") return answer(ITEMS.map(item => ({ ...item, favorite: true, favorited_at: "2026-11-01T00:00:00Z" })));
  if (/^\/jobs\/[^/]+\/albums$/.test(url.pathname)) return answer([]);
  const one = /^\/jobs\/([^/]+)$/.exec(url.pathname);
  if (one && gone.has(one[1]!)) return answer({ detail: "job not found", code: "job_not_found" }, 404);
  if (one) return answer(listed.find(value => value.id === one[1]) ?? job(one[1]!, 0));
  throw new Error(`Unexpected request ${method} ${url.pathname}${url.search}`);
}

async function flush(): Promise<void> {
  for (let index = 0; index < 30; index++) await Promise.resolve();
}

async function rerender(): Promise<void> {
  await act(async () => {
    root!.render(<AppProviders><GalleryArea initialView="all" settledJobs={settled} /></AppProviders>);
    await flush();
  });
}

async function unmount(): Promise<void> {
  if (root) await act(async () => root!.unmount());
  container?.remove();
  root = undefined;
  container = undefined;
}

/** Mounts the gallery afresh, in place of one a test mounted before. */
async function render(jobs: Job[]): Promise<void> {
  await unmount();
  listed = jobs;
  matching = [];
  gone = new Set();
  requests = [];
  settled = EMPTY_LOG;
  vi.stubGlobal("fetch", vi.fn(serve));
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  await rerender();
}

/** Reports a settled job as the app does. */
async function settle(value: Job): Promise<void> {
  settled = appendLog(settled, [value]);
  await rerender();
}

async function afterCoalescing(): Promise<void> {
  await act(async () => {
    endCoalescingWindows();
    await flush();
  });
}

async function click(element: Element | null | undefined, init: MouseEventInit = {}): Promise<void> {
  if (!element) throw new Error("Nothing to click");
  await act(async () => {
    element.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, ...init }));
    await flush();
  });
  await vi.waitFor(() => expect(document.querySelector("[data-lazy-surface-pending]")).toBeNull());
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

function navItem(name: string): HTMLButtonElement {
  return Array.from(container!.querySelectorAll<HTMLButtonElement>("nav button.gallery-nav-item")).find(candidate => candidate.textContent?.startsWith(name))!;
}

function gridKeys(): string[] {
  return Array.from(container!.querySelectorAll<HTMLElement>(".gallery-grid [data-tile-key]"), element => element.dataset.tileKey!);
}

function openButton(key: string): HTMLElement {
  return container!.querySelector<HTMLElement>(`[data-tile-key="${key}"] .gallery-tile-action`)!;
}

function loadMore(): HTMLButtonElement | undefined {
  return Array.from(container!.querySelectorAll<HTMLButtonElement>("button")).find(button => button.textContent?.trim() === "Load more");
}

function listReads(): string[] {
  return requests.filter(request => request.startsWith("GET /jobs?"));
}

afterEach(async () => {
  await unmount();
  vi.unstubAllGlobals();
});

/** Every tile of the gallery, wherever it is: an active job has none. */
function tileKeys(): string[] {
  return Array.from(container!.querySelectorAll<HTMLElement>("[data-tile-key]"), element => element.dataset.tileKey!);
}

describe("Gallery with active jobs", () => {
  it("shows no row and no tile for a queued or running job in All jobs, however many the list holds, and says nothing is there when no job has settled", async () => {
    await render([job("q2", 9, "queued"), job("r1", 8, "running"), job("q1", 7, "queued"), job("done", 5), job("failed", 4, "failed"), job("lost", 3, "lost")]);
    expect(gridKeys()).toEqual(["job:done", "job:failed", "job:lost"]);
    expect(tileKeys()).toEqual(["job:done", "job:failed", "job:lost"]);
    expect(container!.querySelector(".gallery-generating")).toBeNull();
    expect(container!.textContent).not.toContain("Generating");

    // A list that holds only active jobs has nothing to show yet.
    await render([job("r1", 7, "running"), job("q1", 6, "queued")]);
    expect(tileKeys()).toEqual([]);
    expect(container!.textContent).toContain("No jobs yet");
  });

  it("a first page of only active jobs with pages remaining says the jobs are loading, not that there are none, until the last page has loaded", async () => {
    const active = Array.from({ length: 25 }, (_, index) => job(`q${index}`, 200 - index, "queued"));
    await render(active);
    expect(gridKeys()).toEqual([]);
    expect(container!.textContent).toContain("Loading jobs…");
    expect(container!.textContent).not.toContain("No jobs yet");
    expect(container!.textContent).not.toContain("Generate an image to see it here");
    // The last page, one more active job, leaves nothing to show, and now says so.
    await click(loadMore());
    expect(listReads().at(-1)).toBe("GET /jobs?before=q23&limit=24");
    expect(gridKeys()).toEqual([]);
    expect(container!.textContent).toContain("No jobs yet");
    expect(container!.textContent).not.toContain("Loading jobs…");
  });

  it("a search whose first page holds only active jobs, with pages remaining, announces no match only once the last page has loaded", async () => {
    await render([job("done", 5)]);
    matching = Array.from({ length: 25 }, (_, index) => job(`cat${index}`, 200 - index, "queued"));
    await search("cat");
    const status = () => container!.querySelector<HTMLElement>(".gallery-no-match-status")!.textContent;
    expect(gridKeys()).toEqual([]);
    expect(container!.textContent).toContain("Loading jobs…");
    expect(container!.textContent).not.toContain("No images match these filters.");
    expect(status()).toBe("");
    await click(loadMore());
    expect(listReads().at(-1)).toBe("GET /jobs?before=cat23&limit=24&q=cat");
    expect(container!.textContent).toContain("No images match these filters.");
    expect(container!.textContent).not.toContain("Loading jobs…");
    expect(status()).toBe("No images match these filters.");
  });

  it("a job that settles joins the grid at its place without a list request, whether the list held its active copy or not, and failed and lost jobs land in the grid too", async () => {
    await render([job("q2", 9, "queued"), job("r1", 8, "running"), job("done", 5)]);
    expect(gridKeys()).toEqual(["job:done"]);
    const reads = listReads().length;
    await settle(job("r1", 8, "succeeded"));
    expect(gridKeys()).toEqual(["job:r1", "job:done"]);
    // A job submitted after the list loaded is not in it at all.
    await settle(job("q3", 10, "failed"));
    await settle(job("q2", 9, "lost"));
    expect(gridKeys()).toEqual(["job:q3", "job:q2", "job:r1", "job:done"]);
    expect(openButton("job:q3").getAttribute("aria-label")).toBe("q3 failed, view details");
    expect(openButton("job:q2").getAttribute("aria-label")).toBe("q2 lost, view details");
    await afterCoalescing();
    expect(listReads()).toHaveLength(reads);
  });

  it("Load more takes the last job loaded in the api's order as its cursor, also when it is active, and after a first page of active jobs", async () => {
    // The newest three of the first page are active; the 24th job loaded, the cursor, is one too.
    const all = [
      job("a3", 100, "queued"), job("a2", 99, "queued"), job("a1", 98, "running"),
      ...Array.from({ length: 20 }, (_, index) => job(`d${index}`, 97 - index)),
      job("old-queued", 50, "queued"),
      ...Array.from({ length: 5 }, (_, index) => job(`e${index}`, 40 - index)),
    ];
    await render(all);
    expect(gridKeys()).toHaveLength(20);
    await click(loadMore());
    expect(listReads().at(-1)).toBe("GET /jobs?before=old-queued&limit=24");
    expect(gridKeys()).toEqual([...Array.from({ length: 20 }, (_, index) => `job:d${index}`), ...Array.from({ length: 5 }, (_, index) => `job:e${index}`)]);
    expect(loadMore()).toBeUndefined();

    // A first page whose 24 jobs are all active shows an empty grid and Load more, which goes on from the last of them.
    const active = Array.from({ length: 24 }, (_, index) => job(`q${index}`, 200 - index, "queued"));
    await render([...active, job("older", 10)]);
    expect(gridKeys()).toEqual([]);
    await click(loadMore());
    expect(listReads().at(-1)).toBe("GET /jobs?before=q23&limit=24");
    expect(gridKeys()).toEqual(["job:older"]);
  });

  it("a searched list that holds a job's active copy puts the settled job in its place at once, and reloads its first page once for the api to decide", async () => {
    await render([job("q-dog", 9, "queued"), job("q-cat", 8, "running"), job("done", 5)]);
    matching = [job("q-cat", 8, "running")];
    await search("cat");
    const searchReads = () => listReads().filter(request => request.includes("q=cat"));
    expect(searchReads()).toHaveLength(1);
    expect(gridKeys()).toEqual([]);
    await settle(job("q-cat", 8, "succeeded"));
    expect(gridKeys()).toEqual(["job:q-cat"]);
    matching = [job("q-cat", 8, "succeeded")];
    await afterCoalescing();
    expect(searchReads()).toHaveLength(2);
    expect(gridKeys()).toEqual(["job:q-cat"]);
  });

  it("shows no tile for an active job in Unfiled, Favorites, Trash or an album either, also with auto-add on", async () => {
    await render([job("r1", 7, "running"), job("done", 5)]);
    expect(tileKeys()).toEqual(["job:done"]);
    for (const view of ["Unfiled", "Favorites", "Trash", "Keep"]) {
      await openView(view);
      expect(container!.querySelector('[data-tile-key="job:r1"]'), view).toBeNull();
    }
    await click(container!.querySelector('input[aria-label="New images go to this album"]'));
    expect((container!.querySelector('input[aria-label="New images go to this album"]') as HTMLInputElement).checked).toBe(true);
    await openView("All jobs");
    expect(tileKeys()).toEqual(["job:done"]);
  });

  it("Ctrl+A in the grid selects the settled jobs, never an active one the list holds", async () => {
    await render([job("r1", 7, "running"), job("d2", 6), job("d1", 5)]);
    const grid = container!.querySelector<HTMLElement>(".gallery-grid")!;
    await act(async () => {
      grid.focus();
      grid.dispatchEvent(new KeyboardEvent("keydown", { key: "a", ctrlKey: true, bubbles: true, cancelable: true }));
      await flush();
    });
    expect(container!.textContent).toContain("2 selected");
  });

  it("the viewer goes through the grid only, in its order, leaving out the active jobs the list holds", async () => {
    await render([job("q2", 9, "queued"), job("r1", 8, "running"), job("q1", 7, "queued"), job("d2", 6), job("d1", 5)]);
    const position = () => document.body.querySelector(".gallery-viewer__position")?.textContent;
    await click(openButton("job:d2"));
    expect(position()).toBe("1 / 2Job d2");
    await click(document.body.querySelector('button[aria-label="Next image"]'));
    expect(position()).toBe("2 / 2Job d1");
  });

  it("an active job that Load more finds deleted as its cursor is left out and paging goes on from the job before it", async () => {
    // The oldest job of the first page, the cursor, is active and has been deleted elsewhere.
    const listedJobs = [...Array.from({ length: 23 }, (_, index) => job(`d${index}`, 100 - index)), job("x", 50, "queued"), job("older", 10)];
    await render(listedJobs);
    gone = new Set(["x"]);
    listed = listedJobs.filter(value => value.id !== "x");
    await click(loadMore());
    expect(requests).toContain("GET /jobs/x");
    expect(listReads().at(-1)).toBe("GET /jobs?before=d22&limit=24");
    expect(gridKeys()).toContain("job:older");
  });
});
