import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AlbumItem, Job } from "../api/client";
import { makeAlbumItem, makeJob, makeJobImage } from "../test-factories";
import { AppProviders } from "../theme";
import GalleryArea from "./GalleryArea";
import { GenerationQueueJobsContext } from "./GenerationQueueContext";
import galleryCss from "./gallery-area.css?raw";
import { appendLog, EMPTY_LOG, type JobLog } from "./jobLog";
import { endCoalescingWindows, openCoalescingWindows } from "./coalesceTestKit";
import { LocaleSwitch } from "./localeTestKit";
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
// The queue's active jobs, oldest first, as the panel reports them through the layout; null without a panel.
let queue: Job[] | null = null;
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
  if (one) return answer([...listed, ...(queue ?? [])].find(value => value.id === one[1]) ?? job(one[1]!, 0));
  throw new Error(`Unexpected request ${method} ${url.pathname}${url.search}`);
}

async function flush(): Promise<void> {
  for (let index = 0; index < 30; index++) await Promise.resolve();
}

async function rerender(): Promise<void> {
  await act(async () => {
    root!.render(<AppProviders><LocaleSwitch />
      <GenerationQueueJobsContext.Provider value={queue}><GalleryArea initialView="all" settledJobs={settled} /></GenerationQueueJobsContext.Provider>
    </AppProviders>);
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
async function render(jobs: Job[], reported: Job[] | null = null): Promise<void> {
  await unmount();
  listed = jobs;
  matching = [];
  queue = reported;
  gone = new Set();
  requests = [];
  settled = EMPTY_LOG;
  vi.stubGlobal("fetch", vi.fn(serve));
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  await rerender();
}

/** The queue reports its jobs again, as the panel does after a poll or a submit. */
async function report(reported: Job[]): Promise<void> {
  queue = reported;
  await rerender();
}

/** Reports a settled job as the app does: the panel drops it from the queue in the same update. */
async function settle(value: Job): Promise<void> {
  settled = appendLog(settled, [value]);
  if (queue !== null) queue = queue.filter(candidate => candidate.id !== value.id);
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

function row(): HTMLElement | null {
  return container!.querySelector<HTMLElement>(".gallery-generating");
}

function rowKeys(): string[] {
  return Array.from(row()?.querySelectorAll<HTMLElement>("[data-tile-key]") ?? [], element => element.dataset.tileKey!);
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

describe("Gallery Generating row", () => {
  it("shows the queued and running jobs in a row above the grid, the running one first and then the queued ones oldest first, and none with no active job", async () => {
    // The running job is newer than one of the queued jobs, which the queue lists before it.
    await render([job("q2", 9, "queued"), job("r1", 8, "running"), job("q1", 7, "queued"), job("done", 5), job("failed", 4, "failed")]);
    expect(row()?.querySelector("h3")?.textContent).toBe("Generating (3)");
    expect(rowKeys()).toEqual(["job:r1", "job:q1", "job:q2"]);
    // The row lies between the toolbar and the grid.
    const grid = container!.querySelector(".gallery-grid")!;
    expect(row()!.compareDocumentPosition(grid) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(container!.querySelector(".gallery-toolbar")!.compareDocumentPosition(row()!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    // Each tile shows its id and state as its caption, with its state on the placeholder in place of a thumbnail.
    expect(openButton("job:r1").getAttribute("aria-label")).toBe("r1 running, view details");
    expect(openButton("job:q1").querySelector(".gallery-tile-drawn")?.getAttribute("data-label")).toBe("queued");
    expect(row()!.querySelector("img")).toBeNull();

    await render([job("done", 5), job("failed", 4, "failed")]);
    expect(row()).toBeNull();
    expect(container!.textContent).not.toContain("Generating");
  });

  it("leaves the queued and running jobs out of the grid, and with no other job shows no empty state", async () => {
    await render([job("q1", 8, "queued"), job("r1", 7, "running"), job("done", 5), job("failed", 4, "failed"), job("lost", 3, "lost")]);
    expect(gridKeys()).toEqual(["job:done", "job:failed", "job:lost"]);
    expect(gridKeys()).not.toContain("job:q1");
    expect(gridKeys()).not.toContain("job:r1");

    await render([job("r1", 7, "running")]);
    expect(rowKeys()).toEqual(["job:r1"]);
    expect(gridKeys()).toEqual([]);
    expect(container!.textContent).not.toContain("No jobs yet");
    // A first job, which the list has not loaded and only the queue reports, says nothing of an empty gallery.
    await render([], [job("first", 9, "queued")]);
    expect(rowKeys()).toEqual(["job:first"]);
    expect(container!.textContent).not.toContain("No jobs yet");
    await render([]);
    expect(container!.textContent).toContain("No jobs yet");
  });

  it("uses a compact badge for the full queued and running labels", async () => {
    await render([job("q1", 8, "queued"), job("r1", 7, "running")]);
    const badges = [...container!.querySelectorAll<HTMLElement>(".gallery-generating .mantine-Badge-root")];

    expect(badges).toHaveLength(2);
    expect(badges.map((badge) => badge.getAttribute("data-size"))).toEqual(["sm", "sm"]);
    expect([...container!.querySelectorAll(".gallery-generating .gallery-tile-drawn")]
      .map((label) => label.getAttribute("data-label"))).toEqual(["running", "queued"]);
  });

  it("takes each listed job's state from the queue and adds the queue's jobs that the list has not loaded, without a request", async () => {
    await render([job("q1", 8, "queued"), job("done", 5)], [job("q1", 8, "queued")]);
    const reads = listReads().length;
    // The listed job starts running and a job submitted after the list loaded joins the row.
    await report([job("q1", 8, "running"), job("new", 9, "queued")]);
    expect(rowKeys()).toEqual(["job:q1", "job:new"]);
    expect(openButton("job:q1").getAttribute("aria-label")).toBe("q1 running, view details");
    expect(row()?.querySelector("h3")?.textContent).toBe("Generating (2)");
    await afterCoalescing();
    expect(listReads()).toHaveLength(reads);
  });

  it("a settled job leaves the row for its place in the grid without a list request, and failed and lost jobs land in the grid too", async () => {
    await render([job("q2", 9, "queued"), job("r1", 8, "running"), job("done", 5)],
      [job("r1", 8, "running"), job("q2", 9, "queued"), job("q3", 10, "queued")]);
    expect(rowKeys()).toEqual(["job:r1", "job:q2", "job:q3"]);
    const reads = listReads().length;
    await settle(job("r1", 8, "succeeded"));
    expect(rowKeys()).toEqual(["job:q2", "job:q3"]);
    expect(gridKeys()).toEqual(["job:r1", "job:done"]);
    await settle(job("q3", 10, "failed"));
    await settle(job("q2", 9, "lost"));
    expect(row()).toBeNull();
    expect(gridKeys()).toEqual(["job:q3", "job:q2", "job:r1", "job:done"]);
    expect(openButton("job:q3").getAttribute("aria-label")).toBe("q3 failed, view details");
    expect(openButton("job:q2").getAttribute("aria-label")).toBe("q2 lost, view details");
    await afterCoalescing();
    expect(listReads()).toHaveLength(reads);
  });

  it("Load more takes the last job loaded in the api's order as its cursor, also when it is in the row, and after a first page of active jobs", async () => {
    // The newest three of the first page are active; the 24th job loaded, the cursor, is one too.
    const all = [
      job("a3", 100, "queued"), job("a2", 99, "queued"), job("a1", 98, "running"),
      ...Array.from({ length: 20 }, (_, index) => job(`d${index}`, 97 - index)),
      job("old-queued", 50, "queued"),
      ...Array.from({ length: 5 }, (_, index) => job(`e${index}`, 40 - index)),
    ];
    await render(all);
    expect(rowKeys()).toEqual(["job:a1", "job:old-queued", "job:a2", "job:a3"]);
    expect(gridKeys()).toHaveLength(20);
    await click(loadMore());
    expect(listReads().at(-1)).toBe("GET /jobs?before=old-queued&limit=24");
    expect(gridKeys()).toEqual([...Array.from({ length: 20 }, (_, index) => `job:d${index}`), ...Array.from({ length: 5 }, (_, index) => `job:e${index}`)]);
    expect(loadMore()).toBeUndefined();

    // A first page whose 24 jobs are all active shows an empty grid and Load more, which goes on from the last of them.
    const active = Array.from({ length: 24 }, (_, index) => job(`q${index}`, 200 - index, "queued"));
    await render([...active, job("older", 10)]);
    expect(rowKeys()).toHaveLength(24);
    expect(gridKeys()).toEqual([]);
    await click(loadMore());
    expect(listReads().at(-1)).toBe("GET /jobs?before=q23&limit=24");
    expect(gridKeys()).toEqual(["job:older"]);
  });

  it("a searched list shows only the active jobs its pages list, and reloads its first page once for a burst of new queue jobs so the api decides", async () => {
    await render([job("q-dog", 9, "queued"), job("q-cat", 8, "running"), job("done", 5)],
      [job("q-cat", 8, "running"), job("q-dog", 9, "queued")]);
    matching = [job("q-cat", 8, "running")];
    await search("cat");
    const searchReads = () => listReads().filter(request => request.includes("q=cat"));
    expect(searchReads()).toHaveLength(1);
    expect(rowKeys()).toEqual(["job:q-cat"]);
    // The count is the row's, not the queue's two jobs.
    expect(row()?.querySelector("h3")?.textContent).toBe("Generating (1)");
    // The queue's jobs at the search's load are decided by it: nothing more is read.
    await afterCoalescing();
    expect(searchReads()).toHaveLength(1);

    // Two submits after it load the first page again, once, and only the one the api lists shows.
    await report([job("q-cat", 8, "running"), job("q-dog", 9, "queued"), job("n-cat", 10, "queued")]);
    await report([job("q-cat", 8, "running"), job("q-dog", 9, "queued"), job("n-cat", 10, "queued"), job("n-dog", 11, "queued")]);
    expect(rowKeys()).toEqual(["job:q-cat"]);
    expect(openCoalescingWindows()).toBe(1);
    matching = [job("n-cat", 10, "queued"), job("q-cat", 8, "running")];
    await afterCoalescing();
    expect(searchReads()).toHaveLength(2);
    expect(rowKeys()).toEqual(["job:q-cat", "job:n-cat"]);
    expect(row()?.querySelector("h3")?.textContent).toBe("Generating (2)");
    await afterCoalescing();
    expect(searchReads()).toHaveLength(2);

    // A listed job that settles leaves the row for the grid at once; the reload a settled job asks of a searched list follows.
    await settle(job("q-cat", 8, "succeeded"));
    expect(rowKeys()).toEqual(["job:n-cat"]);
    expect(gridKeys()).toEqual(["job:q-cat"]);
  });

  it("shows no row in Unfiled, Favorites, Trash or an album, also with auto-add on", async () => {
    await render([job("r1", 7, "running"), job("done", 5)], [job("r1", 7, "running"), job("q1", 8, "queued")]);
    expect(rowKeys()).toEqual(["job:r1", "job:q1"]);
    for (const view of ["Unfiled", "Favorites", "Trash", "Keep"]) {
      await openView(view);
      expect(row(), view).toBeNull();
      expect(container!.querySelector('[data-tile-key="job:r1"]'), view).toBeNull();
    }
    await click(container!.querySelector('input[aria-label="New images go to this album"]'));
    expect((container!.querySelector('input[aria-label="New images go to this album"]') as HTMLInputElement).checked).toBe(true);
    expect(row()).toBeNull();
    await openView("All jobs");
    expect(rowKeys()).toEqual(["job:r1", "job:q1"]);
  });

  it("a row tile has no checkbox and opens the viewer, while selection, Shift ranges and Ctrl+A leave it out", async () => {
    await render([job("r1", 7, "running"), job("d2", 6), job("d1", 5)], [job("r1", 7, "running"), job("q1", 8, "queued")]);
    expect(row()!.querySelector('[role="checkbox"]')).toBeNull();
    await click(openButton("job:q1"));
    const viewer = document.body.querySelector<HTMLElement>('[role="dialog"]');
    expect(viewer?.textContent).toContain("Image viewer");
    expect(viewer?.textContent).toContain("q1");
    await act(async () => {
      viewer!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
      await flush();
    });
    expect(document.body.querySelector('[role="dialog"]')).toBeNull();
    expect(document.activeElement).toBe(openButton("job:q1"));

    // Ctrl+A in the grid selects the grid's jobs only; a click on a row tile while a selection exists selects nothing.
    const grid = container!.querySelector<HTMLElement>(".gallery-grid")!;
    await act(async () => {
      grid.focus();
      grid.dispatchEvent(new KeyboardEvent("keydown", { key: "a", ctrlKey: true, bubbles: true, cancelable: true }));
      await flush();
    });
    expect(container!.textContent).toContain("2 selected");
    await click(openButton("job:r1"), { shiftKey: true });
    await click(openButton("job:r1"));
    expect(container!.textContent).toContain("2 selected");
    expect(document.body.querySelector('[role="dialog"]')).toBeNull();
  });

  it("the viewer goes through the jobs as shown, the Generating row in its order and then the grid", async () => {
    // The api lists the queued q2 first, but the row shows the running r1 first, then q1 and q2.
    await render([job("q2", 9, "queued"), job("r1", 8, "running"), job("q1", 7, "queued"), job("d2", 6), job("d1", 5)]);
    const position = () => document.body.querySelector(".gallery-viewer__position")?.textContent;
    await click(openButton("job:r1"));
    const steps = [position()];
    for (let step = 0; step < 4; step++) {
      await click(document.body.querySelector('button[aria-label="Next image"]'));
      steps.push(position());
    }
    expect(steps).toEqual(["1 / 5Job r1", "2 / 5Job q1", "3 / 5Job q2", "4 / 5Job d2", "5 / 5Job d1"]);
    // A grid tile opens at its place after the row.
    await act(async () => {
      document.body.querySelector<HTMLElement>('[role="dialog"]')!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
      await flush();
    });
    await click(openButton("job:d2"));
    expect(position()).toBe("4 / 5Job d2");
  });

  it("an active job that Load more finds deleted as its cursor stays out of the row while the queue still reports it", async () => {
    // The oldest job of the first page, the cursor, is active and has been deleted elsewhere; the
    // queue has not polled it since, so it still reports the job.
    const listedJobs = [...Array.from({ length: 23 }, (_, index) => job(`d${index}`, 100 - index)), job("x", 50, "queued"), job("older", 10)];
    await render(listedJobs, [job("x", 50, "queued")]);
    expect(rowKeys()).toEqual(["job:x"]);
    gone = new Set(["x"]);
    listed = listedJobs.filter(value => value.id !== "x");
    await click(loadMore());
    expect(requests).toContain("GET /jobs/x");
    // Paging went on from the job before it, and the job, known to be deleted, is not put back from the queue.
    expect(listReads().at(-1)).toBe("GET /jobs?before=d22&limit=24");
    expect(gridKeys()).toContain("job:older");
    expect(row()).toBeNull();
  });

  it("a searched list with more than 24 matching active jobs shows those on its loaded pages, and more after Load more", async () => {
    const active = Array.from({ length: 30 }, (_, index) => job(`cat${index}`, 200 - index, "queued"));
    await render([...active, job("done", 5)], active);
    matching = active;
    await search("cat");
    expect(rowKeys()).toHaveLength(24);
    expect(row()?.querySelector("h3")?.textContent).toBe("Generating (24)");
    await click(loadMore());
    expect(listReads().at(-1)).toBe("GET /jobs?before=cat23&limit=24&q=cat");
    expect(rowKeys()).toHaveLength(30);
    expect(row()?.querySelector("h3")?.textContent).toBe("Generating (30)");
    // Queued jobs come oldest first.
    expect(rowKeys()[0]).toBe("job:cat29");
  });

  it("reads in Traditional Chinese with the catalog's job states", async () => {
    await render([job("r1", 7, "running"), job("done", 5)], [job("r1", 7, "running"), job("q1", 8, "queued")]);
    await act(async () => {
      container!.querySelector<HTMLButtonElement>('[data-testid="locale-switch"]')!.click();
      await flush();
    });
    expect(row()?.querySelector("h3")?.textContent).toBe("生成中（2）");
    expect(openButton("job:r1").getAttribute("aria-label")).toBe("r1 生成中，檢視詳細資料");
    expect(openButton("job:q1").getAttribute("aria-label")).toBe("q1 排隊中，檢視詳細資料");
    expect(openButton("job:q1").querySelector(".gallery-tile-drawn")?.getAttribute("data-label")).toBe("排隊中");
  });

  it("marks the running job's placeholder, which moves only where the user has not asked for reduced motion", async () => {
    await render([job("q1", 8, "queued"), job("r1", 7, "running")]);
    expect(openButton("job:r1").querySelector(".gallery-tile-image")?.getAttribute("data-state")).toBe("running");
    expect(openButton("job:q1").querySelector(".gallery-tile-image")?.getAttribute("data-state")).toBe("queued");
    const animated = /\.gallery-tile-image\[data-state="running"\] \{([^}]*)\}/.exec(galleryCss)?.[1] ?? "";
    expect(animated).toMatch(/animation: gallery-generating-pulse /);
    const reduced = /@media \(prefers-reduced-motion: reduce\) \{\s*\.gallery-tile-image\[data-state="running"\] \{([^}]*)\}\s*\}/.exec(galleryCss)?.[1] ?? "";
    expect(reduced.replace(/\s+/g, " ").trim()).toBe("animation: none;");
  });
});
