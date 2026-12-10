import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { appendLog, EMPTY_LOG } from "./jobs/jobLog";
import GalleryArea from "./gallery/GalleryArea";
import { AppProviders } from "../theme";
import type { Job } from "../api/client";
import { makeJob, makeJobImage } from "../test-factories";
import galleryCss from "./gallery/gallery-area.css?raw";
import { withJobBatches } from "./jobBatchTestKit";
import { openTrash, openView, openAlbum, albumCard, openAlbums } from "./galleryNavTestKit";

Object.defineProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT", { configurable: true, value: true });
let root: Root;
let container: HTMLDivElement;
let live: Job[];
let trash: Job[];
let guardedRaces = new Map<string, number>();
let holdDelete: string | null = null;
let releaseHeldDelete: (() => void) | null = null;
let heldAlbumItemPath: string | null = null;
let releaseHeldAlbumItem: (() => void) | null = null;
let albumItemFailurePath: string | null = null;
// Jobs the api reports as active although the page loaded them finished, as when another tab reruns one.
let activeElsewhere = new Set<string>();
// Answers to a guarded delete given as the api or a proxy would send them; a 409 restores the job.
let deleteAnswers = new Map<string, { status: number; body: unknown }>();
let availableAlbums: Array<{ id: string; name: string; item_count: number; created_at: string }> = [];
// Answers a batch or an empty itself, before the fake changes anything, as a failing api or proxy would.
let refuseBatch: ((href: string) => Response | undefined) | undefined;
let availableItems: Array<{ album_id: string; job_id: string; image_index: number; url: string; thumbnail_url: string; added_at: string }> = [];
const requestLog: Array<[string, string]> = [];

function job(n: number, state: Job["state"] = "succeeded"): Job {
  return makeJob({ id: `j${n}`, created_at: new Date(Date.UTC(2026, 0, 1, 0, 0, n)).toISOString(), updated_at: "2026-01-01", state });
}
function response(body: unknown, status = 200) { return { ok: status >= 200 && status < 300, status, json: async () => body } as Response; }
async function flush() { for (let i = 0; i < 30; i++) await Promise.resolve(); }
function page(url: URL, rows: Job[]) {
  const before = url.searchParams.get("before");
  const start = before === null ? 0 : Math.max(0, rows.findIndex(value => value.id === before) + 1);
  return rows.slice(start, start + (Number(url.searchParams.get("limit")) || 24));
}
function updateAlbumItem(path: string, method: string): Response {
  const match = path.match(/^\/albums\/([^/]+)\/items\/([^/]+)\/(\d+)$/)!;
  const [, albumId, jobId, rawIndex] = match;
  const imageIndex = Number(rawIndex);
  if (method === "PUT" && !availableItems.some(item => item.album_id === albumId && item.job_id === jobId && item.image_index === imageIndex)) {
    availableItems.push({ album_id: albumId, job_id: jobId, image_index: imageIndex, url: `/jobs/${jobId}/images/${imageIndex}`, thumbnail_url: `/jobs/${jobId}/images/${imageIndex}/thumbnail`, added_at: "2026-01-01" });
  }
  if (method === "DELETE") availableItems = availableItems.filter(item => item.album_id !== albumId || item.job_id !== jobId || item.image_index !== imageIndex);
  const album = availableAlbums.find(value => value.id === albumId);
  if (album) album.item_count = availableItems.filter(item => item.album_id === albumId).length;
  return response(undefined, 204);
}
async function render(jobs: Job[], trashed: Job[] = [], onDeleted = vi.fn(), retentionDays = 30, races: Record<string, number> = {}, holdDeleteId: string | null = null, albums: typeof availableAlbums = [], albumItems: typeof availableItems = []) {
  live = [...jobs]; trash = [...trashed]; requestLog.length = 0;
  guardedRaces = new Map(Object.entries(races).map(([id, status]) => [id, status]));
  holdDelete = holdDeleteId; releaseHeldDelete = null; activeElsewhere = new Set(); deleteAnswers = new Map();
  heldAlbumItemPath = null; releaseHeldAlbumItem = null; albumItemFailurePath = null;
  availableAlbums = [...albums];
  availableItems = [...albumItems];
  refuseBatch = undefined;
  vi.stubGlobal("fetch", vi.fn(withJobBatches(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input), "https://api.example.test");
    const path = url.pathname, method = init?.method ?? "GET";
    requestLog.push([path + url.search, method]);
    if (path === "/albums" && method === "GET") return response(availableAlbums);
    if (path === "/albums" && method === "POST") {
      const created = { id: "new", name: JSON.parse(String(init?.body)).name, item_count: 0, created_at: "2026-01-02" };
      availableAlbums.push(created);
      return response(created, 201);
    }
    if (/^\/albums\/[^/]+\/items$/.test(path)) {
      const albumId = path.split("/")[2];
      return response(availableItems.filter(item => item.album_id === albumId));
    }
    const albumItemMatch = path.match(/^\/albums\/([^/]+)\/items\/([^/]+)\/(\d+)$/);
    if (albumItemMatch && (method === "PUT" || method === "DELETE")) {
      if (albumItemFailurePath === path) return response({ detail: "backend unavailable" }, 503);
      if (heldAlbumItemPath === path) return new Promise<Response>(resolve => {
        releaseHeldAlbumItem = () => resolve(updateAlbumItem(path, method));
      });
      return updateAlbumItem(path, method);
    }
    if (path === "/jobs/trash/summary") return response({ count: trash.length, retention_days: retentionDays });
    if (path === "/jobs" && method === "GET") return response(page(url, url.searchParams.get("trashed") === "true" ? trash : live));
    const trashMatch = path.match(/^\/jobs\/([^/]+)\/trash$/);
    if (trashMatch && method === "POST") {
      const selected = live.find(value => value.id === trashMatch[1]);
      if (!selected) return response({ detail: "job not found", code: "job_not_found" }, 404);
      if (selected.state === "queued" || selected.state === "running" || activeElsewhere.has(selected.id)) return response({ detail: "active", code: "job_active" }, 409);
      const moved = { ...selected, trashed_at: "2026-01-02T00:00:00Z", purge_at: "2026-01-13T00:00:00Z" };
      live = live.filter(value => value.id !== selected.id); trash.unshift(moved);
      return response(moved);
    }
    const restoreMatch = path.match(/^\/jobs\/([^/]+)\/restore$/);
    if (restoreMatch && method === "POST") {
      const selected = trash.find(value => value.id === restoreMatch[1]);
      if (!selected) return response({ detail: "job not found", code: "job_not_found" }, 404);
      const restored = { ...selected, trashed_at: null, purge_at: null };
      trash = trash.filter(value => value.id !== selected.id); live.unshift(restored);
      return response(restored);
    }
    const jobMatch = path.match(/^\/jobs\/([^/]+)$/);
    if (jobMatch && method === "DELETE") {
      if (url.searchParams.get("only_if_trashed") !== "true") throw new Error("Permanent deletes require only_if_trashed.");
      const answer = deleteAnswers.get(jobMatch[1]);
      if (answer) {
        const changed = trash.find(value => value.id === jobMatch[1]);
        if (answer.status === 409 && changed) {
          trash = trash.filter(value => value.id !== jobMatch[1]);
          live.unshift({ ...changed, trashed_at: null, purge_at: null });
        }
        return response(answer.body, answer.status);
      }
      const race = guardedRaces.get(jobMatch[1]);
      if (race) {
        const changed = trash.find(value => value.id === jobMatch[1]);
        if (race === 409 || race === 404) trash = trash.filter(value => value.id !== jobMatch[1]);
        if (race === 409 && changed) live.unshift({ ...changed, trashed_at: null, purge_at: null });
        return response(race === 409 ? { detail: "not trashed", code: "job_not_trashed" }
          : race === 404 ? { detail: "job not found", code: "job_not_found" }
          : { detail: "backend unavailable; the job was kept", code: "backend_unavailable" }, race);
      }
      if (holdDelete === jobMatch[1]) return new Promise<Response>(resolve => {
        releaseHeldDelete = () => {
          trash = trash.filter(value => value.id !== jobMatch[1]);
          resolve(response(undefined, 204));
        };
      });
      if (!trash.some(value => value.id === jobMatch[1])) return response({ detail: "not trashed", code: "job_not_trashed" }, 409);
      trash = trash.filter(value => value.id !== jobMatch[1]);
      return response(undefined, 204);
    }
    if (jobMatch && method === "GET") return response([...live, ...trash].find(value => value.id === jobMatch[1]) ?? {}, 404);
    if (/^\/jobs\/[^/]+\/albums$/.test(path)) return response([]);
    throw new Error("Unexpected request " + method + " " + path);
  }, href => refuseBatch?.(href))));
  container = document.createElement("div"); document.body.append(container); root = createRoot(container);
  await act(async () => { root.render(<AppProviders><GalleryArea initialView="all" onJobsDeleted={onDeleted} /></AppProviders>); await flush(); });
}
function button(text: string, scope: ParentNode = document.body) {
  const found = Array.from(scope.querySelectorAll<HTMLButtonElement>("button")).find(value => value.textContent?.trim() === text);
  if (!found) throw new Error("Missing button " + text);
  return found;
}
async function click(text: string) { await act(async () => { button(text).click(); await flush(); }); await vi.waitFor(() => expect(document.querySelector("[data-lazy-surface-pending]")).toBeNull()); }
/** Picks an album in the selection bar's Add to album dialog, which a sidebar entry of the same name does not answer for. */
async function pickAlbum(name: string) {
  const item = Array.from(document.body.querySelectorAll<HTMLElement>('[role="dialog"] button')).find(element => element.textContent?.trim() === name)!;
  await act(async () => { item.click(); await flush(); });
  await vi.waitFor(() => expect(document.querySelector("[data-lazy-surface-pending]")).toBeNull());
}
async function clickLabel(label: string) {
  await act(async () => { container.querySelector<HTMLElement>(`[aria-label="${label}"]`)!.click(); await flush(); });
  await vi.waitFor(() => expect(document.querySelector("[data-lazy-surface-pending]")).toBeNull());
}
function cards() { return Array.from(container.querySelectorAll('.gallery-tile-action[aria-label$="view details"]'), value => value.getAttribute("aria-label")!.split(" ")[0]); }
async function selectAllInGrid(label = "All jobs grid") {
  const grid = container.querySelector<HTMLElement>(`[aria-label="${label}"]`)!;
  await act(async () => { grid.focus(); grid.dispatchEvent(new KeyboardEvent("keydown", { key: "a", ctrlKey: true, bubbles: true })); await flush(); });
}
function requests(method: string) { return requestLog.filter(([, value]) => value === method); }
/** The requests the gallery itself sent, before the batch routes were answered job by job. */
function sent(): Array<[string, string]> {
  return vi.mocked(fetch).mock.calls.map(([input, init]) => {
    const url = new URL(String(input), "https://api.example.test");
    return [url.pathname + url.search, init?.method ?? "GET"];
  });
}
function batchesSent(): Array<{ action: string; ids: string[] }> {
  return vi.mocked(fetch).mock.calls.filter(([input]) => String(input).endsWith("/jobs/batch")).map(([, init]) => JSON.parse(String(init?.body)));
}
afterEach(async () => { if (root) await act(async () => root.unmount()); container?.remove(); vi.unstubAllGlobals(); vi.useRealTimers(); });

describe("Gallery batch", () => {
  it("the Select button's title lists the selection shortcuts, in both of its states", async () => {
    await render([job(2), job(1)]);
    const button = () => container.querySelector<HTMLButtonElement>(".gallery-toolbar-select")!;
    const SHORTCUTS = "Shift-click selects a range, Ctrl/⌘-click adds or removes, Ctrl/⌘+A selects all, Esc clears the selection";
    expect(button().textContent).toBe("Select");
    expect(button().title).toBe(SHORTCUTS);
    await click("Select");
    expect(button().textContent).toBe("Leave select mode");
    expect(button().title).toBe(SHORTCUTS);
  });

  it("selects loaded terminal jobs, keeps selection across paging, and clears it when leaving select mode", async () => {
    const rows = Array.from({ length: 24 }, (_, i) => job(30 - i));
    await render(rows);
    await click("Select"); await selectAllInGrid();
    expect(container.querySelectorAll('[role="checkbox"][aria-checked="true"]')).toHaveLength(24);
    expect(button("Move to trash").disabled).toBe(false);
    await click("Load more");
    expect(container.querySelectorAll('[role="checkbox"][aria-checked="true"]')).toHaveLength(24);
    await click("Leave select mode");
    expect(container.querySelectorAll('[role="checkbox"][aria-checked="true"]')).toHaveLength(0);
  });

  it("the selection bar is fixed to the bottom only while a selection exists, keeps its count and actions, and the gallery's bottom reserve follows the bar's measured height", async () => {
    const style = document.createElement("style");
    style.textContent = galleryCss;
    document.head.append(style);
    // jsdom has no layout, so the bar reports the height of a bar wrapped onto two lines.
    const measure = vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
      return new DOMRect(0, 0, 0, this.classList.contains("gallery-selection-bar") ? 104 : 0);
    });
    try {
      await render(Array.from({ length: 24 }, (_, i) => job(30 - i)), [], undefined, 30, {}, null,
        [{ id: "a", name: "Favorites", item_count: 0, created_at: "2026-01-01" }]);
      const gallery = container.querySelector<HTMLElement>(".gallery-area")!;
      const bar = () => container.querySelector<HTMLElement>(".gallery-selection-bar");
      expect(bar()).toBeNull();
      expect(getComputedStyle(gallery).paddingBottom).not.toBe("var(--gallery-selection-bar-space)");
      await clickLabel("Select job j7");
      const shown = bar()!;
      expect(shown.getAttribute("aria-label")).toBe("Selection actions");
      expect(getComputedStyle(shown).position).toBe("fixed");
      expect(getComputedStyle(shown).bottom).toBe("var(--gallery-selection-bar-bottom)");
      expect(shown.textContent).toContain("1 selected");
      expect(Array.from(shown.querySelectorAll("button"), value => value.textContent?.trim())).toEqual(["Add to album…", "Move to trash", "Clear"]);
      expect(gallery.contains(shown)).toBe(true);
      expect(gallery.contains(button("Load more"))).toBe(true);
      expect(getComputedStyle(gallery).paddingBottom).toBe("var(--gallery-selection-bar-space)");
      expect(gallery.style.getPropertyValue("--gallery-selection-bar-space")).toBe("calc(104px + var(--gallery-selection-bar-bottom) + var(--mantine-spacing-md))");
      await click("Clear");
      expect(bar()).toBeNull();
      expect(getComputedStyle(gallery).paddingBottom).not.toBe("var(--gallery-selection-bar-space)");
      expect(gallery.style.getPropertyValue("--gallery-selection-bar-space")).toBe("");
    } finally {
      measure.mockRestore();
      style.remove();
    }
  });

  it("job and album tile checkboxes show an svg check icon while keeping their role and accessible name", async () => {
    const expectCheckbox = (label: string, checked: boolean) => {
      const checkbox = container.querySelector<HTMLElement>(`[aria-label="${label}"]`)!;
      expect(checkbox.getAttribute("role"), label).toBe("checkbox");
      expect(checkbox.getAttribute("aria-checked"), label).toBe(String(checked));
      expect(checkbox.textContent, label).toBe("");
      const icon = checkbox.querySelector("svg.tabler-icon-check");
      if (checked) expect(icon?.getAttribute("aria-hidden"), label).toBe("true");
      else expect(icon, label).toBeNull();
    };
    const imageJob = { ...job(1), images: [makeJobImage(0), makeJobImage(1)] };
    const albumItem = { album_id: "a", job_id: "j1", image_index: 0, url: "/jobs/j1/images/0", thumbnail_url: "/jobs/j1/images/0/thumbnail", added_at: "2026-01-01" };
    await render([imageJob, job(2)], [], undefined, 30, {}, null,
      [{ id: "a", name: "Favorites", item_count: 1, created_at: "2026-01-01" }], [albumItem]);
    await click("Select");
    expectCheckbox("Select job j2", false);
    await clickLabel("Select job j2");
    expectCheckbox("Select job j2", true);
    expectCheckbox("Select job j1", false);
    await click("Leave select mode");
    await openAlbum("Favorites");
    await click("Select");
    expectCheckbox("Select image 1 for job j1", false);
    await clickLabel("Select image 1 for job j1");
    expectCheckbox("Select image 1 for job j1", true);
  });

  it("album selection is per image and offers non-destructive removal plus whole-job trash", async () => {
    const imageJob = { ...job(1), images: [makeJobImage(0), makeJobImage(1)] };
    const albumItem = { album_id: "a", job_id: "j1", image_index: 0, url: "/jobs/j1/images/0", thumbnail_url: "/jobs/j1/images/0/thumbnail", added_at: "2026-01-01" };
    const otherAlbumItem = { ...albumItem, image_index: 1, url: "/jobs/j1/images/1", thumbnail_url: "/jobs/j1/images/1/thumbnail" };
    await render([imageJob], [], undefined, 30, {}, null,
      [{ id: "a", name: "Favorites", item_count: 2, created_at: "2026-01-01" }], [albumItem, otherAlbumItem]);
    await openAlbum("Favorites");
    await click("Select");
    expect(container.querySelector('[aria-label="Select image 1 for job j1"]')).not.toBeNull();
    await clickLabel("Select image 1 for job j1");
    expect(container.querySelector('[aria-label="Select image 2 for job j1"]')?.getAttribute("aria-checked")).toBe("false");
    expect(container.textContent).toContain("1 selected");
    expect(container.textContent).toContain("Remove from Favorites");
    expect(container.textContent).toContain("The jobs stay in All jobs.");
    expect(container.querySelector(".gallery-selection-bar")).not.toBeNull();
    await selectAllInGrid("Album images");
    expect(container.textContent).toContain("2 selected");
    expect(container.textContent).toContain("Move 1 job to trash");
    expect(container.textContent).not.toContain("Delete album and its jobs");
    await click("Move 1 job to trash");
    expect(requests("POST").filter(([path]) => path.endsWith("/trash"))).toEqual([["/jobs/j1/trash", "POST"]]);
    expect(container.querySelector(".undo-toast")?.textContent).toContain("1 job moved to the trash with all its images");
  });

  it("a batch trash skips a job the api answers with job_active and says so instead of reporting an error", async () => {
    await render([job(2), job(1)]);
    activeElsewhere = new Set(["j1"]);
    await click("Select"); await selectAllInGrid();
    await click("Move to trash");
    expect(container.textContent).toContain("1 running job was skipped; cancel them from the queue");
    expect(container.querySelector('[role="alert"]')).toBeNull();
    expect(cards()).toEqual(["j1"]);
  });

  it("queued and running jobs never receive selection controls or enter select all", async () => {
    const onDeleted = vi.fn();
    await render([job(3), job(2, "running"), job(1, "queued")], [], onDeleted);
    await click("Select"); await selectAllInGrid();
    expect(container.querySelector('[aria-label="Select job j3"]')?.getAttribute("aria-checked")).toBe("true");
    expect(container.querySelector('[aria-label="Select job j2"]')).toBeNull();
    expect(container.querySelector('[aria-label="Select job j1"]')).toBeNull();
    await click("Move to trash");
    // The active jobs have no tile to lose, and the one settled job has left.
    expect(cards()).toEqual([]);
    expect(container.querySelector(".gallery-toast-status")?.textContent).toContain("1 job moved to the trash");
    expect(requests("POST").filter(([path]) => path.endsWith("/trash"))).toEqual([["/jobs/j3/trash", "POST"]]);
    expect(requests("DELETE")).toHaveLength(0);
    expect(onDeleted).toHaveBeenCalledExactlyOnceWith(["j3"]);
  });

  it("file manager selection handles checkbox clicks, modifiers, ranges, plain clicks, select all and Escape", async () => {
    await render([job(3), job(2), job(1), job(0, "running")]);
    const checkbox = (id: string) => container.querySelector<HTMLButtonElement>(`[aria-label="Select job ${id}"]`)!;
    await act(async () => {
      container.querySelector<HTMLButtonElement>('[aria-label^="j1 succeeded, no image available, "]')!
        .dispatchEvent(new MouseEvent("click", { bubbles: true, ctrlKey: true }));
      await flush();
    });
    expect(checkbox("j1").getAttribute("aria-checked")).toBe("true");
    await click("Clear");
    await act(async () => {
      container.querySelector<HTMLButtonElement>('[aria-label^="j2 succeeded, no image available, "]')!
        .dispatchEvent(new MouseEvent("click", { bubbles: true, metaKey: true }));
      await flush();
    });
    expect(checkbox("j2").getAttribute("aria-checked")).toBe("true");
    await click("Clear");
    await click("Select");
    await clickLabel("Select job j3");
    await act(async () => {
      container.querySelector<HTMLButtonElement>('[aria-label^="j1 succeeded, no image available, "]')!
        .dispatchEvent(new MouseEvent("click", { bubbles: true, shiftKey: true }));
      await flush();
    });
    expect(container.querySelectorAll('[role="checkbox"][aria-checked="true"]')).toHaveLength(3);
    await clickLabel("j3 succeeded, no image available, view details");
    expect(checkbox("j3").getAttribute("aria-checked")).toBe("false");
    expect(document.body.querySelector('[role="dialog"]')).toBeNull();
    await act(async () => {
      document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "a", ctrlKey: true, bubbles: true }));
      await flush();
    });
    expect(container.querySelectorAll('[role="checkbox"][aria-checked="true"]')).toHaveLength(2);
    await selectAllInGrid();
    expect(container.querySelectorAll('[role="checkbox"][aria-checked="true"]')).toHaveLength(3);
    const clearButton = button("Clear");
    await act(async () => {
      clearButton.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
      await flush();
    });
    expect(container.querySelectorAll('[role="checkbox"][aria-checked="true"]')).toHaveLength(0);
  });

  it("the selection bar's Add to album is the tile picker's dialog: Escape closes it alone, focus returns to its button, and it never reopens by itself", async () => {
    await render([{ ...job(2), images: [makeJobImage(0)] }, { ...job(1), images: [makeJobImage(0)] }], [], undefined, 30, {}, null,
      [{ id: "a", name: "Favorites", item_count: 0, created_at: "2026-01-01" }]);
    const dialog = () => document.body.querySelector<HTMLElement>('[role="dialog"]');
    const escape = async (target: Element) => { await act(async () => { target.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })); await flush(); }); };
    await click("Select"); await clickLabel("Select job j2");
    expect(document.body.querySelector('[role="menu"]')).toBeNull();
    await click("Add to album…");
    expect(dialog()?.textContent).toContain("Add all images of 1 job");
    // The dialog asks only for the album, as the selection already says which images.
    expect(Array.from(dialog()!.querySelectorAll("button"), value => value.textContent?.trim()).filter(Boolean)).toEqual(["Favorites", "New album…"]);
    await escape(dialog()!);
    expect(dialog()).toBeNull();
    expect(container.querySelector(".gallery-selection-bar")?.textContent).toContain("1 selected");
    expect(document.activeElement).toBe(button("Add to album…"));
    // Escape with the dialog closed clears the selection, and the next selection finds no dialog.
    await escape(button("Add to album…"));
    expect(container.querySelector(".gallery-selection-bar")).toBeNull();
    await clickLabel("Select job j1");
    expect(dialog()).toBeNull();
    // Adding closes the dialog and, the selection bar being gone, leaves focus in the gallery, not on the page body.
    await click("Add to album…");
    await pickAlbum("Favorites");
    expect(dialog()).toBeNull();
    expect(container.querySelector(".gallery-selection-bar")).toBeNull();
    await vi.waitFor(() => expect(document.activeElement).not.toBe(document.body));
    expect(container.contains(document.activeElement)).toBe(true);
  });

  it("the selection bar's Add to album dialog closes when the selection is emptied from outside, by a deletion elsewhere or a new search", async () => {
    const rows = [{ ...job(2), images: [makeJobImage(0)] }, { ...job(1), images: [makeJobImage(0)] }];
    await render(rows, [], undefined, 30, {}, null, [{ id: "a", name: "Favorites", item_count: 0, created_at: "2026-01-01" }]);
    const dialog = () => document.body.querySelector<HTMLElement>('[role="dialog"]');
    // The queue reports the selected job deleted.
    await click("Select"); await clickLabel("Select job j2");
    await click("Add to album…");
    expect(dialog()).not.toBeNull();
    await act(async () => { root.render(<AppProviders><GalleryArea initialView="all" queueDeletedJobIds={appendLog(EMPTY_LOG, ["j2"])} /></AppProviders>); await flush(); });
    expect(container.querySelector(".gallery-selection-bar")).toBeNull();
    expect(dialog()).toBeNull();
    // A search applied meanwhile clears the selection through the gallery itself.
    await clickLabel("Select job j1");
    await click("Add to album…");
    expect(dialog()).not.toBeNull();
    await act(async () => {
      const box = container.querySelector<HTMLInputElement>('input[aria-label="Search prompts and tags"]')!;
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(box, "zzz");
      box.dispatchEvent(new Event("input", { bubbles: true }));
      box.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
      await flush();
    });
    expect(container.querySelector(".gallery-selection-bar")).toBeNull();
    expect(dialog()).toBeNull();
  });

  it("the selection bar's Add to album dialog closes when only some of the selected jobs are deleted elsewhere, since its note and images are stale", async () => {
    const rows = [{ ...job(2), images: [makeJobImage(0)] }, { ...job(1), images: [makeJobImage(0)] }];
    await render(rows, [], undefined, 30, {}, null, [{ id: "a", name: "Favorites", item_count: 0, created_at: "2026-01-01" }]);
    await click("Select"); await clickLabel("Select job j2"); await clickLabel("Select job j1");
    await click("Add to album…");
    expect(document.body.querySelector('[role="dialog"]')?.textContent).toContain("Add all images of 2 jobs");
    await act(async () => { root.render(<AppProviders><GalleryArea initialView="all" queueDeletedJobIds={appendLog(EMPTY_LOG, ["j2"])} /></AppProviders>); await flush(); });
    // One job is still selected, and the dialog, made for two, is gone.
    expect(container.querySelector(".gallery-selection-bar")?.textContent).toContain("1 selected");
    expect(document.body.querySelector('[role="dialog"]')).toBeNull();
    await click("Add to album…");
    expect(document.body.querySelector('[role="dialog"]')?.textContent).toContain("Add all images of 1 job");
  });

  it("plain clicks toggle another tile when selection is active outside Select mode in jobs and albums", async () => {
    const firstJob = { ...job(3), images: [makeJobImage(0), makeJobImage(1)] };
    const secondJob = job(2);
    const albumItems = [0, 1].map(imageIndex => ({
      album_id: "a", job_id: "j3", image_index: imageIndex,
      url: `/jobs/j3/images/${imageIndex}`, thumbnail_url: `/jobs/j3/images/${imageIndex}/thumbnail`, added_at: "2026-01-01",
    }));
    await render([firstJob, secondJob], [], undefined, 30, {}, null,
      [{ id: "a", name: "Favorites", item_count: 2, created_at: "2026-01-01" }], albumItems);

    async function focusAndSelect(label: string) {
      await act(async () => {
        const checkbox = container.querySelector<HTMLButtonElement>(`[aria-label="${label}"]`)!;
        checkbox.focus();
        checkbox.click();
        await flush();
      });
    }
    function expectViewerClosed() {
      expect(document.body.querySelector('[role="dialog"]')).toBeNull();
      expect(document.body.querySelector('[aria-label="Image viewer content"]')).toBeNull();
    }
    function expectViewerOpen() {
      expect(document.body.querySelector('[role="dialog"]')?.textContent).toContain("Image viewer");
      expect(document.body.querySelector('[aria-label="Image viewer content"]')).not.toBeNull();
    }

    await focusAndSelect("Select job j3");
    expect(container.textContent).toContain("1 selected");
    expect(button("Select")).not.toBeNull();
    await clickLabel("j2 succeeded, no image available, view details");
    expect(container.textContent).toContain("2 selected");
    expectViewerClosed();
    await click("Clear");
    expect(container.querySelector('[aria-label="Select job j3"]')?.getAttribute("aria-checked")).toBe("false");
    await clickLabel("j2 succeeded, no image available, view details");
    expectViewerOpen();
    await click("Close");

    await openAlbum("Favorites");
    await focusAndSelect("Select image 1 for job j3");
    expect(container.textContent).toContain("1 selected");
    await clickLabel("View image 2 for job j3");
    expect(container.textContent).toContain("2 selected");
    expectViewerClosed();
    await click("Clear");
    expect(container.querySelector('[aria-label="Select image 1 for job j3"]')?.getAttribute("aria-checked")).toBe("false");
    await clickLabel("View image 2 for job j3");
    expectViewerOpen();
  });

  it("bulk add sends every image, counts an existing membership as done, reports progress and continues after an item failure", async () => {
    const rows = [
      { ...job(1), images: [makeJobImage(0), makeJobImage(1)] },
      { ...job(2), images: [makeJobImage(0)] },
    ];
    const existing = { album_id: "a", job_id: "j1", image_index: 0, url: "/jobs/j1/images/0", thumbnail_url: "/jobs/j1/images/0/thumbnail", added_at: "2026-01-01" };
    await render(rows, [], undefined, 30, {}, null,
      [{ id: "a", name: "Favorites", item_count: 1, created_at: "2026-01-01" }], [existing]);
    const initialAlbumReads = requests("GET").filter(([path]) => path === "/albums").length;
    await click("Select"); await selectAllInGrid();
    await click("Add to album…");
    expect(document.body.textContent).toContain("Add all images of 2 jobs");
    expect(document.body.textContent).toContain("New album…");
    heldAlbumItemPath = "/albums/a/items/j2/0";
    albumItemFailurePath = "/albums/a/items/j1/1";
    await pickAlbum("Favorites");
    expect(container.textContent).toContain("Adding images to Favorites 0 / 3");
    await act(async () => { releaseHeldAlbumItem?.(); await flush(); });
    expect(requests("PUT").map(([path]) => path)).toEqual([
      "/albums/a/items/j2/0", "/albums/a/items/j1/0", "/albums/a/items/j1/1",
    ]);
    expect(container.textContent).toContain("Added 2 images to Favorites");
    expect(container.querySelector('[role="alert"]')?.textContent).toContain("j1 image 2: backend unavailable");
    await openAlbums();
    expect(albumCard("Favorites").textContent).toContain("2 images");
    expect(requests("GET").filter(([path]) => path === "/albums").length).toBeGreaterThan(initialAlbumReads);
  });

  it("Add to album creates a new album and adds every image from the selected job", async () => {
    await render([{ ...job(1), images: [makeJobImage(0), makeJobImage(2)] }]);
    await click("Select"); await clickLabel("Select job j1");
    await click("Add to album…"); await click("New album…");
    const nameInput = document.body.querySelector<HTMLInputElement>(".mantine-TextInput-input")!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(nameInput, "Collection");
      nameInput.dispatchEvent(new Event("input", { bubbles: true }));
      await flush();
    });
    await click("Save album");
    expect(requests("POST")).toContainEqual(["/albums", "POST"]);
    expect(requests("PUT").map(([path]) => path)).toEqual(["/albums/new/items/j1/0", "/albums/new/items/j1/2"]);
    expect(container.textContent).toContain("Added 2 images to Collection");
    await openAlbums();
    expect(albumCard("Collection").textContent).toContain("2 images");
  });

  it("bulk remove reports progress and a per-image failure, then refreshes album items and counts", async () => {
    const first = { album_id: "a", job_id: "j1", image_index: 0, url: "/jobs/j1/images/0", thumbnail_url: "/jobs/j1/images/0/thumbnail", added_at: "2026-01-01" };
    const second = { ...first, image_index: 1, url: "/jobs/j1/images/1", thumbnail_url: "/jobs/j1/images/1/thumbnail" };
    await render([{ ...job(1), images: [makeJobImage(0), makeJobImage(1)] }], [], undefined, 30, {}, null,
      [{ id: "a", name: "Favorites", item_count: 2, created_at: "2026-01-01" }], [first, second]);
    await openAlbum("Favorites");
    const initialAlbumReads = requests("GET").filter(([path]) => path === "/albums").length;
    const initialItemReads = requests("GET").filter(([path]) => path === "/albums/a/items").length;
    await selectAllInGrid("Album images");
    heldAlbumItemPath = "/albums/a/items/j1/0";
    albumItemFailurePath = "/albums/a/items/j1/1";
    await click("Remove from Favorites");
    expect(container.textContent).toContain("Removing images from Favorites 0 / 2");
    await act(async () => { releaseHeldAlbumItem?.(); await flush(); });
    expect(requests("DELETE").map(([path]) => path)).toEqual(["/albums/a/items/j1/0", "/albums/a/items/j1/1"]);
    expect(container.textContent).toContain("Removed 1 image from Favorites. The jobs stay in All jobs.");
    expect(container.querySelector('[role="alert"]')?.textContent).toContain("j1 image 2: backend unavailable");
    expect(requests("GET").filter(([path]) => path === "/albums").length).toBeGreaterThan(initialAlbumReads);
    expect(requests("GET").filter(([path]) => path === "/albums/a/items").length).toBeGreaterThan(initialItemReads);
    await openAlbums();
    expect(albumCard("Favorites").textContent).toContain("1 image");
    expect(container.textContent).not.toContain("Delete album and its jobs");
  });

  it("Trash view shows retention and purge time and restores a selected batch", async () => {
    const rows = [job(2), job(1)].map(value => ({ ...value, trashed_at: "2026-01-02T00:00:00Z", purge_at: new Date(Date.now() + 12 * 86_400_000).toISOString() }));
    await render([], rows);
    await openTrash();
    expect(container.textContent).toContain("Jobs stay in the trash for 30 days, then they are deleted for good. Restoring brings back their albums.");
    expect(container.textContent).toContain("deleted in 12 days");
    expect(requests("GET").some(([path]) => path === "/jobs?limit=24&trashed=true")).toBe(true);
    await click("Select"); await selectAllInGrid("Trash jobs grid"); await click("Restore");
    expect(cards()).toEqual([]);
    // One request restores the selection; the fake api answers it job by job.
    expect(batchesSent()).toEqual([{ action: "restore", ids: ["j2", "j1"] }]);
    expect(requests("POST").filter(([path]) => path.endsWith("/restore"))).toHaveLength(2);
    await click("All jobs"); await click("Refresh");
    expect(cards()).toEqual(["j2", "j1"]);
  });

  it("a job trashed during this session is visible after restore and gallery refresh", async () => {
    await render([job(1)]);
    await act(async () => { container.querySelector<HTMLButtonElement>('[aria-label^="j1 succeeded, no image available, "]')!.click(); await flush(); });
    await click("Move to trash");
    await openTrash();
    await act(async () => { container.querySelector<HTMLButtonElement>('[aria-label^="j1 succeeded, no image available, deleted in "]')!.click(); await flush(); });
    await click("Restore");
    await click("All jobs"); await click("Refresh");
    expect(cards()).toContain("j1");
  });

  it("Trash Load more uses the last job as the before cursor", async () => {
    const rows = Array.from({ length: 25 }, (_, index) => job(25 - index))
      .map(value => ({ ...value, trashed_at: "2026-01-02T00:00:00Z" }));
    await render([], rows); await openTrash();
    expect(cards()).toHaveLength(24);
    await click("Load more");
    expect(cards()).toHaveLength(25);
    expect(requests("GET")).toContainEqual(["/jobs?before=j2&limit=24&trashed=true", "GET"]);
  });

  it("shows the no-retention note and uses guarded permanent deletion with a counted confirmation", async () => {
    const trashed = { ...job(1), trashed_at: "2026-01-02T00:00:00Z", purge_at: null };
    await render([], [trashed], undefined, 0);
    await openTrash();
    expect(container.textContent).toContain("Jobs stay in the trash until you delete them.");
    await act(async () => { container.querySelector<HTMLButtonElement>('[aria-label^="j1 succeeded, no image available, "]')!.click(); await flush(); });
    const details = document.body.querySelector<HTMLElement>('[role="dialog"]')!;
    expect(details.textContent).toContain("Restore"); expect(details.textContent).toContain("Delete permanently…");
    expect(details.textContent).not.toContain("Move to trash");
    await act(async () => { button("Delete permanently…").click(); await flush(); });
    expect(Array.from(document.body.querySelectorAll<HTMLElement>('[role="dialog"]')).some(dialog => dialog.textContent?.includes("Delete 1 job permanently?"))).toBe(true);
    expect(Array.from(document.body.querySelectorAll<HTMLElement>('[role="dialog"]')).some(dialog => dialog.textContent?.includes("This cannot be undone."))).toBe(true);
    await click("Delete 1 permanently");
    expect(requests("DELETE")).toEqual([["/jobs/j1?only_if_trashed=true", "DELETE"]]);
    expect(cards()).toEqual([]);
  });

  it("restores one trashed job from the viewer and keeps reuse and source actions available", async () => {
    const trashed = { ...job(1), images: [makeJobImage()], inputs: { prompt: "trashed prompt", seed: 7 }, trashed_at: "2026-01-02T00:00:00Z", purge_at: null };
    await render([], [trashed]); await openTrash();
    await act(async () => { container.querySelector<HTMLButtonElement>('[aria-label^="j1 succeeded, "]')!.click(); await flush(); });
    const details = document.body.querySelector<HTMLElement>('[role="dialog"]')!;
    expect(details.textContent).toContain("Reuse settings"); expect(details.textContent).toContain("Use as source image");
    expect(details.querySelector('[aria-label="Generation parameters"]')?.textContent).toContain("trashed prompt");
    expect(details.querySelector('img[alt^="Generated image 1"]')).not.toBeNull();
    expect(details.textContent).not.toContain("Move to trash");
    await act(async () => { button("Restore").click(); await flush(); });
    expect(document.body.querySelector('[role="dialog"]')).toBeNull();
    await click("All jobs"); await click("Refresh");
    expect(cards()).toContain("j1");
  });

  it("batch permanent deletion confirms the selected count and guards every delete", async () => {
    const rows = [job(2), job(1)].map(value => ({ ...value, trashed_at: "2026-01-02T00:00:00Z" }));
    await render([], rows); await openTrash(); await click("Select"); await selectAllInGrid("Trash jobs grid");
    await click("Delete permanently…");
    expect(document.body.querySelector('[role="dialog"]')?.textContent).toContain("Delete 2 jobs permanently?");
    await click("Delete 2 permanently");
    // One request deletes the selection, each job guarded as only_if_trashed is.
    expect(batchesSent()).toEqual([{ action: "delete", ids: ["j2", "j1"] }]);
    expect(requests("DELETE")).toEqual([["/jobs/j2?only_if_trashed=true", "DELETE"], ["/jobs/j1?only_if_trashed=true", "DELETE"]]);
    expect(cards()).toEqual([]);
  });

  it("a batch delete reads a lost race from each job's result, and a failed request reports each of its jobs", async () => {
    const rows = [job(3), job(2), job(1)].map(value => ({ ...value, trashed_at: "2026-01-02T00:00:00Z" }));
    await render([], rows, undefined, 30, { j3: 409, j2: 404 });
    await openTrash(); await click("Select"); await selectAllInGrid("Trash jobs grid");
    await click("Delete permanently…"); await click("Delete 3 permanently");
    // Restored and deleted in another tab: both leave Trash and are said to be already gone.
    expect(container.textContent).toContain("Already restored or deleted.");
    expect(Array.from(container.querySelectorAll('[role="alert"]'), alert => alert.textContent ?? "").filter(text => /^j\d+:/.test(text))).toEqual([]);
    expect(cards()).toEqual([]);
    expect(live.map(value => value.id)).toEqual(["j3"]);
    // A request that fails before the api changes anything names each of its jobs with the error, and they stay in Trash.
    await act(async () => { root.unmount(); }); container.remove();
    await render([], rows.slice(1));
    refuseBatch = () => response({ detail: "backend unavailable; the job was kept", code: "backend_unavailable" }, 503);
    await openTrash(); await click("Select"); await selectAllInGrid("Trash jobs grid");
    await click("Delete permanently…"); await click("Delete 2 permanently");
    expect(Array.from(container.querySelectorAll('[role="alert"]'), alert => alert.textContent ?? "").filter(text => /^j\d+:/.test(text)))
      .toEqual(["j2: backend unavailable; the job was kept; j1: backend unavailable; the job was kept"]);
    expect(cards()).toEqual(["j2", "j1"]);
  });

  it("a job the api could not delete is reported alone and stays in Trash, while the others of its request leave it", async () => {
    const rows = [job(3), job(2), job(1)].map(value => ({ ...value, trashed_at: "2026-01-02T00:00:00Z" }));
    const onDeleted = vi.fn();
    await render([], rows, onDeleted, 30, { j2: 503 });
    await openTrash(); await click("Select"); await selectAllInGrid("Trash jobs grid");
    await click("Delete permanently…"); await click("Delete 3 permanently");
    expect(Array.from(container.querySelectorAll('[role="alert"]'), alert => alert.textContent ?? "").filter(text => /^j\d+:/.test(text)))
      .toEqual(["j2: Request failed."]);
    expect(cards()).toEqual(["j2"]);
    expect(trash.map(value => value.id)).toEqual(["j2"]);
    expect(onDeleted).toHaveBeenCalledExactlyOnceWith(["j3", "j1"]);
  });

  it("the viewer's guarded delete reads a lost race by its code, and only an answer without a code by its 404 or 409 status", async () => {
    const rows = [job(2), job(1)].map(value => ({ ...value, trashed_at: "2026-01-02T00:00:00Z" }));
    await render([], rows);
    // Restored in another tab, answered by a proxy-style body without a code.
    deleteAnswers.set("j2", { status: 409, body: { detail: "not trashed" } });
    // A 404 with another code is no race: the route itself was not found, and the job is still in Trash.
    deleteAnswers.set("j1", { status: 404, body: { detail: "Not Found", code: "not_found" } });
    await openTrash();
    for (const id of ["j2", "j1"]) {
      await act(async () => { container.querySelector<HTMLButtonElement>(`[aria-label^="${id} succeeded, "]`)!.click(); await flush(); });
      await act(async () => { button("Delete permanently…").click(); await flush(); });
      await click("Delete 1 permanently");
      if (id === "j2") {
        // The lost race is said by the status of the viewer the delete was made in, not the gallery's behind its modal.
        expect(document.body.querySelector(".gallery-viewer__result-status")?.textContent).toBe("Already restored or deleted.");
        expect(container.querySelector(".gallery-result-status")?.textContent).toBe("");
      }
    }
    // The first viewer, open for j2, said it, and went; the viewer now open for j1 does not mount with it, nor does the gallery's status behind it.
    expect(document.body.querySelector(".gallery-viewer__result-status")?.textContent).toBe("");
    expect(container.querySelector(".gallery-result-status")?.textContent).toBe("");
    expect(document.body.querySelector('[role="dialog"]')?.textContent).toContain("Not Found");
    expect(cards()).toEqual(["j1"]);
    expect(live.map(value => value.id)).toEqual(["j2"]);
  });

  it("Empty trash confirms the count, then empties the trash 100 jobs a request, updating the gallery once a request", async () => {
    const rows = Array.from({ length: 250 }, (_, index) => ({ ...job(250 - index), trashed_at: "2026-01-02T00:00:00Z" }));
    const onDeleted = vi.fn();
    await render([], rows, onDeleted, 30, {}, "j140");
    await openTrash(); await click("Empty trash");
    expect(document.body.querySelector('[role="dialog"]')?.textContent).toContain("250 jobs and all their images");
    expect(document.body.querySelector('[role="dialog"]')?.textContent).toContain("This cannot be undone.");
    const before = sent().length;
    await click("Delete 250 permanently");
    // The first request has deleted the 100 most recently trashed; the second waits on the api.
    expect(container.textContent).toContain("Emptying trash 100 / 250");
    expect(cards()).toEqual([]);
    expect(onDeleted).toHaveBeenCalledTimes(1);
    expect(onDeleted.mock.calls[0]![0]).toHaveLength(100);
    await act(async () => { releaseHeldDelete?.(); await flush(); });
    await act(async () => { await flush(); });
    expect(trash.length).toBe(0);
    // The emptied Trash is known to hold nothing more, so it offers no later page.
    expect(Array.from(container.querySelectorAll("button")).some(value => value.textContent?.trim() === "Load more")).toBe(false);
    const during = sent().slice(before);
    expect(during.filter(([, method]) => method === "POST")).toEqual(Array.from({ length: 3 }, () => ["/jobs/trash/empty?limit=100", "POST"]));
    // One update a request: the panel hears of each request's jobs once, and the albums and the
    // summary are read once at the end; the gallery lists no Trash page to empty it.
    expect(onDeleted.mock.calls.map(([ids]) => (ids as string[]).length)).toEqual([100, 100, 50]);
    expect(during.filter(([path]) => path === "/albums")).toHaveLength(1);
    expect(during.filter(([path]) => path === "/jobs/trash/summary")).toHaveLength(1);
    expect(during.filter(([path]) => path.startsWith("/jobs?"))).toEqual([]);
    expect(requests("DELETE").every(([path]) => path.includes("only_if_trashed=true"))).toBe(true);
  });

  it("Empty trash removes raced jobs and reports another tab's 404 or 409", async () => {
    const rows = [job(3), job(2), job(1)].map(value => ({ ...value, trashed_at: "2026-01-02T00:00:00Z" }));
    await render([], rows, undefined, 30, { j3: 409, j2: 404 });
    await openTrash(); await click("Empty trash"); await click("Delete 3 permanently");
    expect(container.textContent).toContain("Already restored or deleted.");
    expect(cards()).toEqual([]);
    expect(live.map(value => value.id)).toContain("j3");
    expect(trash).toEqual([]);
  });

  it("Empty trash deletes what it can, reports a job it cannot delete once, and stops with how many are left after three requests that delete nothing", async () => {
    const rows = [job(3), job(2), job(1)].map(value => ({ ...value, trashed_at: "2026-01-02T00:00:00Z" }));
    const onDeleted = vi.fn();
    await render([], rows, onDeleted, 30, { j2: 503 });
    await openTrash(); await click("Empty trash"); await click("Delete 3 permanently");
    const alerts = Array.from(container.querySelectorAll<HTMLElement>('[role="alert"]'), alert => alert.textContent ?? "");
    // The latest first: the stop, which came after the failure.
    expect(alerts).toContain("Emptying stopped: 1 job is still in the trash and could not be deleted.; j2: Request failed.");
    expect(cards()).toEqual(["j2"]);
    expect(trash.map(value => value.id)).toEqual(["j2"]);
    expect(onDeleted).toHaveBeenCalledExactlyOnceWith(["j3", "j1"]);
    // One request that deleted two jobs, then three that deleted nothing.
    expect(sent().filter(([path]) => path.startsWith("/jobs/trash/empty"))).toHaveLength(4);
  });

  it("Empty trash goes on after a request that deletes nothing while jobs are left, as when that part was restored meanwhile", async () => {
    const rows = [job(2), job(1)].map(value => ({ ...value, trashed_at: "2026-01-02T00:00:00Z" }));
    await render([], rows);
    let first = true;
    refuseBatch = () => {
      if (!first) return undefined;
      first = false;
      return response({ deleted: 0, ids: [], failed: [], remaining: 2 });
    };
    await openTrash(); await click("Empty trash"); await click("Delete 2 permanently");
    expect(trash).toEqual([]);
    expect(cards()).toEqual([]);
    expect(sent().filter(([path]) => path.startsWith("/jobs/trash/empty"))).toHaveLength(2);
    expect(container.textContent).not.toContain("Emptying stopped");
    expect(container.textContent).not.toContain("Unable to empty the trash");
  });

  it("Empty trash stops only after three requests in a row delete nothing: one that deletes starts the count again", async () => {
    const rows = [job(3), job(2), job(1)].map(value => ({ ...value, trashed_at: "2026-01-02T00:00:00Z" }));
    await render([], rows);
    // Nothing, then one job, then nothing twice, as when other tabs restore what each request read;
    // the fifth request is answered by the api itself and empties the trash.
    const answers = [
      { deleted: 0, ids: [], failed: [], remaining: 3 },
      { deleted: 1, ids: ["j3"], failed: [], remaining: 2 },
      { deleted: 0, ids: [], failed: [], remaining: 2 },
      { deleted: 0, ids: [], failed: [], remaining: 2 },
    ];
    refuseBatch = () => {
      const next = answers.shift();
      if (next === undefined) return undefined;
      if (next.deleted > 0) trash = trash.filter(value => !next.ids.includes(value.id));
      return response(next);
    };
    await openTrash(); await click("Empty trash"); await click("Delete 3 permanently");
    expect(sent().filter(([path]) => path.startsWith("/jobs/trash/empty"))).toHaveLength(5);
    expect(container.textContent).not.toContain("Emptying stopped");
    expect(trash).toEqual([]);
    expect(cards()).toEqual([]);
  });

  it("Empty trash reports a failed request and stops", async () => {
    const rows = [job(2), job(1)].map(value => ({ ...value, trashed_at: "2026-01-02T00:00:00Z" }));
    await render([], rows);
    refuseBatch = () => response({ detail: "backend unavailable; the job was kept", code: "backend_unavailable" }, 503);
    await openTrash(); await click("Empty trash"); await click("Delete 2 permanently");
    expect(Array.from(container.querySelectorAll<HTMLElement>('[role="alert"]'))
      .some(alert => alert.textContent === "Unable to empty the trash: backend unavailable; the job was kept")).toBe(true);
    expect(trash.map(value => value.id)).toEqual(["j2", "j1"]);
    expect(cards()).toEqual(["j2", "j1"]);
    expect(sent().filter(([path]) => path.startsWith("/jobs/trash/empty"))).toHaveLength(1);
  });
});
