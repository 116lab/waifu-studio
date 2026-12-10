import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import GalleryArea from "./gallery/GalleryArea";
import { deliverSynchronously, intersect, observing, probeDeliveries } from "./intersectionTestKit";
import { AppProviders } from "../theme";
import type { Job } from "../api/client";
import { makeJob } from "../test-factories";
import { appendLog, EMPTY_LOG, type JobLog } from "./jobs/jobLog";
import { endCoalescingWindows } from "./coalesceTestKit";
import { openTrash, openView, openAlbum } from "./galleryNavTestKit";

Object.defineProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT", { configurable: true, value: true });
let root: Root;
let container: HTMLDivElement;
let restoreMatchMedia: (() => void) | null = null;
function job(n: number, overrides: Partial<Job> = {}): Job {
  return makeJob({ id: `j${n}`, created_at: new Date(Date.UTC(2026, 0, 1, 0, 0, n)).toISOString(), updated_at: "2026-01-01", state: "succeeded", ...overrides });
}
const page = (high = 60, count = 24) => Array.from({ length: count }, (_, i) => job(high - i));
function response(body: unknown, status = 200) { return { ok: status < 400, status, json: async () => body } as Response; }
function deferred() { let resolve!: (value: Response) => void; const promise = new Promise<Response>(r => { resolve = r; }); return { promise, resolve }; }
async function flush() { for (let i = 0; i < 20; i++) await Promise.resolve(); }
const paths: string[] = [];
/** The job list requests that carried a cursor, in order. */
const cursors = () => paths.filter(path => path.startsWith("/jobs?") && path.includes("before="));
async function render(handler: (path: string, method: string) => Promise<Response>, { trashCount = 0, className = "" } = {}) {
  paths.length = 0;
  vi.stubGlobal("fetch", vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
    const path = String(input);
    const method = init?.method ?? "GET";
    if (path === "/jobs/trash/summary") return Promise.resolve(response({ count: trashCount, retention_days: 30 }));
    if (path === "/albums" && method === "GET") return Promise.resolve(response([{ id: "a", name: "Favorites", item_count: 1, created_at: "today" }]));
    if (path === "/albums/a/items") return Promise.resolve(response([{ job_id: "j1", image_index: 0, url: "/jobs/j1/images/0", added_at: "2026-01-01" }]));
    paths.push(path);
    return handler(path, method);
  }));
  container = document.createElement("div"); container.className = className; document.body.append(container); root = createRoot(container);
  settled = EMPTY_LOG;
  await rerender();
}
// The jobs that have settled in this test, as the app passes them to the gallery.
let settled: JobLog<Job> = EMPTY_LOG;
async function rerender() {
  await act(async () => { root.render(<AppProviders><GalleryArea initialView="all" settledJobs={settled} /></AppProviders>); await flush(); });
}
/** Applies a keyword search, as typed and entered. */
async function search(value: string) {
  const box = container.querySelector<HTMLInputElement>('.gallery-toolbar [role="searchbox"]')!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(box, value);
    box.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText", data: value }));
    await flush();
  });
  await act(async () => { box.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true })); await flush(); });
}
/**
 * The refresh nobody asked for: a job settles while a search applies, which the gallery cannot place
 * itself, so a moment later the searched list reloads its first page.
 */
async function automaticRefresh() {
  settled = appendLog(settled, [job(1000 + settled.count)]);
  await rerender();
  await act(async () => { endCoalescingWindows(); await flush(); });
}
function buttonNamed(text: string): HTMLButtonElement {
  const button = Array.from(document.body.querySelectorAll<HTMLButtonElement>("button")).find(b => b.textContent?.trim() === text);
  if (!button) throw new Error("Missing button " + text);
  return button;
}
async function click(text: string) { const button = buttonNamed(text); await act(async () => { button.click(); await flush(); }); }
/** Picks an album in the selection bar's Add to album dialog, which a sidebar entry of the same name does not answer for. */
async function pickAlbum(name: string) {
  const item = Array.from(document.body.querySelectorAll<HTMLElement>('[role="dialog"] button')).find(element => element.textContent?.trim() === name)!;
  await act(async () => { item.click(); await flush(); });
}
async function named(label: string) { await act(async () => { document.body.querySelector<HTMLElement>(`[aria-label="${label}"]`)!.click(); await flush(); }); }
async function scrolledToEnd(isIntersecting = true) { await act(async () => { intersect(isIntersecting); await flush(); }); }
function ids() { return Array.from(container.querySelectorAll(".gallery-tile-action[aria-label$='view details']"), e => e.getAttribute("aria-label")!.split(" ")[0]); }
/** Pages by cursor: the first page from `high`, then each page from the job after the cursor. */
function pages(high: number, total: number, hold?: (before: string) => Promise<Response> | null) {
  return async (path: string) => {
    const before = new URL(path, "https://api.example.test").searchParams.get("before");
    const from = before === null ? high : Number(before.slice(1)) - 1;
    const body = Array.from({ length: Math.min(24, Math.max(0, from - (high - total))) }, (_, i) => job(from - i));
    return (before !== null && hold?.(before)) || response(body);
  };
}
/** A window whose `(min-width: 64em)` query matches as `wide` says; `resize` changes it and tells its listeners. */
function screen64em(wide: boolean) {
  const original = Object.getOwnPropertyDescriptor(window, "matchMedia")!;
  const listeners = new Set<(event: { matches: boolean }) => void>();
  Object.defineProperty(window, "matchMedia", {
    configurable: true,
    value: (media: string) => ({
      get matches() { return media === "(min-width: 64em)" && wide; }, media, onchange: null,
      addListener: () => undefined, removeListener: () => undefined,
      addEventListener: (_: string, listener: (event: { matches: boolean }) => void) => { if (media === "(min-width: 64em)") listeners.add(listener); },
      removeEventListener: (_: string, listener: (event: { matches: boolean }) => void) => { listeners.delete(listener); },
      dispatchEvent: () => false,
    }) as unknown as MediaQueryList,
  });
  restoreMatchMedia = () => Object.defineProperty(window, "matchMedia", original);
  return async (next: boolean) => {
    wide = next;
    await act(async () => { for (const listener of [...listeners]) listener({ matches: next }); await flush(); });
  };
}
afterEach(async () => {
  if (root) await act(async () => root.unmount());
  container?.remove(); vi.unstubAllGlobals(); restoreMatchMedia?.(); restoreMatchMedia = null;
});

describe("Gallery infinite scroll", () => {
  it("the end of All jobs coming into view loads the next page with Load more's cursor, observed against the window below 64em", async () => {
    await render(pages(60, 60));
    expect(observing()).toEqual([{ root: null, rootMargin: "0px 0px 600px 0px", targets: [container.querySelector(".gallery-load-sentinel")] }]);
    // The marker follows the grid region, before Load more, and is hidden from assistive technology.
    const sentinel = container.querySelector(".gallery-load-sentinel")!;
    expect(sentinel.previousElementSibling?.getAttribute("aria-label")).toBe("All jobs grid");
    expect(sentinel.nextElementSibling?.textContent).toBe("Load more");
    expect(sentinel.getAttribute("aria-hidden")).toBe("true");
    await scrolledToEnd();
    expect(paths).toEqual(["/jobs?limit=24", "/jobs?before=j37&limit=24"]);
    expect(ids()).toEqual(page(60, 48).map(j => j.id));
  });

  it("from 64em it observes the gallery column, which scrolls there", async () => {
    screen64em(true);
    await render(pages(60, 60), { className: "studio-gallery-column" });
    expect(observing().map(observer => observer.root)).toEqual([container]);
  });

  it("crossing 64em while the gallery stays mounted observes again against the box that now scrolls", async () => {
    const resize = screen64em(false);
    await render(pages(60, 60), { className: "studio-gallery-column" });
    expect(observing().map(observer => observer.root)).toEqual([null]);
    await resize(true);
    expect(observing().map(observer => observer.root)).toEqual([container]);
    await resize(false);
    expect(observing().map(observer => observer.root)).toEqual([null]);
    expect(observing().map(observer => observer.rootMargin)).toEqual(["0px 0px 600px 0px"]);
  });

  it("Trash and Unfiled load their next page the same way, keeping their own query", async () => {
    const trashed = page(60).map(value => ({ ...value, trashed_at: value.created_at }));
    await render(async path => {
      if (path.includes("trashed=true")) return response(path.includes("before=") ? [] : trashed);
      if (path.includes("unfiled=true")) return response(path.includes("before=") ? [] : page(60).map(value => ({ ...value, unfiled_indexes: [0] })));
      return response(page());
    }, { trashCount: 24 });
    await openTrash();
    await scrolledToEnd();
    expect(cursors()).toEqual(["/jobs?before=j37&limit=24&trashed=true"]);
    await scrolledToEnd(false);
    await click("Unfiled");
    await scrolledToEnd();
    expect(cursors()).toEqual(["/jobs?before=j37&limit=24&trashed=true", "/jobs?before=j37&limit=24&unfiled=true"]);
  });

  it("repeated intersections while the page is in flight send one request", async () => {
    const pending = deferred();
    await render(pages(60, 60, () => pending.promise));
    await act(async () => { intersect(); intersect(); intersect(); await flush(); });
    await scrolledToEnd(false); await scrolledToEnd(); await scrolledToEnd();
    expect(cursors()).toEqual(["/jobs?before=j37&limit=24"]);
    await scrolledToEnd(false);
    await act(async () => { pending.resolve(response(page(36))); await flush(); });
    expect(ids()).toHaveLength(48);
    expect(cursors()).toEqual(["/jobs?before=j37&limit=24"]);
  });

  it("a click on Load more during an automatic load sends nothing more, and the button shows the same loading state as after a click", async () => {
    const pending = deferred();
    await render(pages(60, 60, () => pending.promise));
    await scrolledToEnd();
    const button = buttonNamed("Loading more…");
    expect(button.getAttribute("aria-disabled")).toBe("true");
    expect(button.hasAttribute("data-disabled")).toBe(true);
    await click("Loading more…");
    expect(cursors()).toEqual(["/jobs?before=j37&limit=24"]);
    await act(async () => { pending.resolve(response(page(36))); await flush(); });
    expect(buttonNamed("Load more").hasAttribute("aria-disabled")).toBe(false);
  });

  it("Load more still loads the next page on a click and shows its loading state, which keeps the button focusable", async () => {
    const pending = deferred();
    await render(pages(60, 60, () => pending.promise));
    await click("Load more");
    expect(cursors()).toEqual(["/jobs?before=j37&limit=24"]);
    const button = buttonNamed("Loading more…");
    expect(button.getAttribute("aria-disabled")).toBe("true");
    expect(button.hasAttribute("data-disabled")).toBe(true);
    expect(button.disabled).toBe(false);
    await click("Loading more…");
    expect(cursors()).toHaveLength(1);
    await act(async () => { pending.resolve(response(page(36))); await flush(); });
    expect(ids()).toHaveLength(48);
    expect(buttonNamed("Load more").getAttribute("aria-disabled")).toBeNull();
  });

  it("no automatic load while a refresh runs, while a batch action runs, or when nothing is left", async () => {
    const refresh = deferred(); const trash = deferred(); let heads = 0;
    await render(async (path, method) => {
      if (method === "POST") return trash.promise;
      if (path.includes("before=")) return response(page(36));
      return ++heads === 1 ? response(page()) : refresh.promise;
    });
    await click("Refresh");
    await scrolledToEnd();
    expect(cursors()).toEqual([]);
    await scrolledToEnd(false);
    await act(async () => { refresh.resolve(response(page())); await flush(); });

    await click("Select");
    await named("j60 succeeded, no image available, view details");
    await click("Move to trash");
    expect(buttonNamed("Load more").getAttribute("aria-disabled")).toBe("true");
    await click("Load more");
    await scrolledToEnd();
    expect(cursors()).toEqual([]);
    await act(async () => { trash.resolve(response({ ...job(60), trashed_at: "2026-01-02T00:00:00Z" })); await flush(); });
    // The batch over, the end still in view loads the next page.
    expect(cursors()).toEqual(["/jobs?before=j37&limit=24"]);

    await act(async () => { root.unmount(); }); container.remove();
    await render(async () => response(page(60, 10)));
    expect(container.querySelector(".gallery-load-sentinel")).toBeNull();
    await scrolledToEnd();
    expect(cursors()).toEqual([]);
  });

  it("an Unfiled list emptied by filing reloads its first page once, by itself, with nothing loaded from the end", async () => {
    const filing = deferred(); let held = false;
    await render(async (path, method) => {
      if (method === "PUT") { if (held) return response(undefined, 204); held = true; return filing.promise; }
      if (path.includes("before=")) return response(page(36));
      return response(page(60).map(value => ({ ...value, unfiled_indexes: [0] })));
    });
    await click("Unfiled");
    await click("Select");
    const grid = container.querySelector<HTMLElement>('[aria-label="Unfiled images"]')!;
    await act(async () => { grid.dispatchEvent(new KeyboardEvent("keydown", { key: "a", ctrlKey: true, bubbles: true })); await flush(); });
    await click("Add to album…");
    await pickAlbum("Favorites");
    // The end is in view while the filing runs, and stays in view as the list empties.
    await scrolledToEnd();
    const before = paths.length;
    await act(async () => { filing.resolve(response(undefined, 204)); await flush(); });
    // One reload of the first page; the full page it brings then goes on from its own last job.
    expect(paths.slice(before).filter(path => path.startsWith("/jobs?"))).toEqual(["/jobs?limit=24&unfiled=true", "/jobs?before=j37&limit=24&unfiled=true"]);
  });

  it("with the observer's report arriving at once, nothing is reported while an emptied Unfiled list waits for its own reload", async () => {
    deliverSynchronously();
    const tilesAtReport: number[] = [];
    probeDeliveries((_, isIntersecting) => { if (isIntersecting) tilesAtReport.push(container.querySelectorAll(".gallery-tile").length); });
    const filing = deferred(); let held = false;
    await render(async (path, method) => {
      if (method === "PUT") { if (held) return response(undefined, 204); held = true; return filing.promise; }
      if (path.includes("before=")) return response(page(36, 12).map(value => ({ ...value, unfiled_indexes: [0] })));
      return response(page(60).map(value => ({ ...value, unfiled_indexes: [0] })));
    });
    await click("Unfiled");
    await click("Select");
    const grid = container.querySelector<HTMLElement>('[aria-label="Unfiled images"]')!;
    await act(async () => { grid.dispatchEvent(new KeyboardEvent("keydown", { key: "a", ctrlKey: true, bubbles: true })); await flush(); });
    await click("Add to album…");
    await pickAlbum("Favorites");
    await scrolledToEnd();
    const before = paths.length;
    await act(async () => { filing.resolve(response(undefined, 204)); await flush(); });
    expect(paths.slice(before).filter(path => path.startsWith("/jobs?"))).toEqual(["/jobs?limit=24&unfiled=true", "/jobs?before=j37&limit=24&unfiled=true"]);
    // Reports came only while tiles were shown: the reloaded first page, then the page after it.
    expect(tilesAtReport.length).toBeGreaterThan(0);
    expect(tilesAtReport.filter(count => count === 0)).toEqual([]);
  });

  it("opening another list after a failed load lets the new list's end load by itself", async () => {
    const trashed = page(60).map(value => ({ ...value, trashed_at: value.created_at }));
    await render(async path => {
      if (path.includes("trashed=true")) return response(path.includes("before=") ? [] : trashed);
      return path.includes("before=") ? response({ detail: "down" }, 500) : response(page());
    }, { trashCount: 24 });
    await scrolledToEnd();
    expect(cursors()).toEqual(["/jobs?before=j37&limit=24"]);
    await openTrash();
    expect(cursors()).toEqual(["/jobs?before=j37&limit=24", "/jobs?before=j37&limit=24&trashed=true"]);
  });

  it("an automatic load that brings the last page and takes away a focused Load more gives focus to the first tile it added", async () => {
    await render(pages(60, 36));
    const button = buttonNamed("Load more");
    act(() => button.focus());
    await scrolledToEnd();
    expect(ids()).toHaveLength(36);
    expect(container.textContent).not.toContain("Load more");
    expect(document.activeElement?.getAttribute("aria-label")).toBe("j36 succeeded, no image available, view details");
  });

  it("an automatic load that adds no tile and takes away a focused Load more gives focus to the grid", async () => {
    await render(pages(60, 24));
    act(() => buttonNamed("Load more").focus());
    await scrolledToEnd();
    expect(cursors()).toEqual(["/jobs?before=j37&limit=24"]);
    expect(container.textContent).not.toContain("Load more");
    expect(document.activeElement?.getAttribute("aria-label")).toBe("All jobs grid");
  });

  it("after an automatic load, a click on the focused Load more that brings the last page gives focus to the first tile the click added", async () => {
    await render(pages(60, 60));
    await scrolledToEnd();
    await scrolledToEnd(false);
    expect(ids()).toHaveLength(48);
    const button = buttonNamed("Load more");
    act(() => button.focus());
    await click("Load more");
    expect(ids()).toHaveLength(60);
    expect(container.textContent).not.toContain("Load more");
    expect(document.activeElement?.getAttribute("aria-label")).toBe("j12 succeeded, no image available, view details");
  });

  it("a click on the focused Load more that brings the last page gives focus to the first tile it added", async () => {
    await render(pages(60, 36));
    act(() => buttonNamed("Load more").focus());
    await click("Load more");
    expect(ids()).toHaveLength(36);
    expect(document.activeElement?.getAttribute("aria-label")).toBe("j36 succeeded, no image available, view details");
  });

  it("a refresh during a load ends it, so when the refresh takes away the focused Load more no tile takes focus", async () => {
    const pending = deferred(); let heads = 0;
    await render(async path => {
      if (path.includes("before=")) return pending.promise;
      return ++heads === 1 ? response(page()) : response([job(99)]);
    });
    const button = buttonNamed("Load more");
    act(() => button.focus());
    await click("Load more");
    expect(cursors()).toEqual(["/jobs?before=j37&limit=24"]);
    expect(document.activeElement).toBe(button);
    // Refresh reloads the list; its short first page replaces everything, Load more with it.
    await click("Refresh");
    expect(ids()).toEqual(["j99"]);
    expect(container.textContent).not.toContain("Load more");
    expect(document.activeElement).toBe(document.body);
    await act(async () => { pending.resolve(response(page(36))); await flush(); });
    expect(ids()).toEqual(["j99"]);
    expect(document.activeElement).toBe(document.body);
  });

  it("when focus leaves Load more while the last page loads, it stays where the user put it", async () => {
    const pending = deferred();
    await render(pages(60, 36, () => pending.promise));
    act(() => buttonNamed("Load more").focus());
    await scrolledToEnd();
    expect(cursors()).toEqual(["/jobs?before=j37&limit=24"]);
    const tile = container.querySelector<HTMLElement>('[aria-label="j50 succeeded, no image available, view details"]')!;
    act(() => tile.focus());
    await act(async () => { pending.resolve(response(page(36, 12))); await flush(); });
    expect(ids()).toHaveLength(36);
    expect(container.textContent).not.toContain("Load more");
    expect(document.activeElement).toBe(tile);
  });

  it("an automatic load that brings the last page leaves focus elsewhere where it is", async () => {
    await render(pages(60, 36));
    const tile = container.querySelector<HTMLElement>('[aria-label="j50 succeeded, no image available, view details"]')!;
    act(() => tile.focus());
    await scrolledToEnd();
    expect(ids()).toHaveLength(36);
    expect(document.activeElement).toBe(tile);
  });

  it("an album has no paging, so nothing loads at its end", async () => {
    await render(pages(60, 60));
    await openAlbum("Favorites");
    expect(container.querySelector(".gallery-load-sentinel")).toBeNull();
    // The thumbnails observe themselves (see ThumbnailImage); nothing else is observed to load a page.
    expect(observing().flatMap(observer => observer.targets).filter(target => !(target instanceof HTMLImageElement))).toEqual([]);
    await scrolledToEnd();
    expect(cursors()).toEqual([]);
  });

  it("after a failed load nothing loads by itself, even after an automatic refresh, until Load more is clicked", async () => {
    let fail = true;
    await render(async path => {
      if (!path.includes("before=")) return response(page());
      return fail ? response({ detail: "down" }, 500) : response(page(36));
    });
    await search("x");
    await scrolledToEnd();
    expect(cursors()).toHaveLength(1);
    expect(container.querySelector('[role="alert"]')?.textContent).toBe("down");
    await scrolledToEnd(false); await scrolledToEnd();
    // A settled job refreshes the searched list, which clears the error, but the failed load still waits for the user.
    const heads = paths.length;
    await automaticRefresh();
    expect(paths.slice(heads)).toEqual(["/jobs?limit=24&q=x"]);
    expect(container.querySelector('[role="alert"]')).toBeNull();
    await scrolledToEnd(false); await scrolledToEnd();
    expect(cursors()).toHaveLength(1);
    fail = false;
    await scrolledToEnd(false);
    await click("Load more");
    expect(cursors()).toEqual(["/jobs?before=j37&limit=24&q=x", "/jobs?before=j37&limit=24&q=x"]);
    expect(ids()).toHaveLength(48);
    // Load more has lifted the pause, so the next page loads at the end again.
    await scrolledToEnd();
    expect(cursors()).toEqual(["/jobs?before=j37&limit=24&q=x", "/jobs?before=j37&limit=24&q=x", "/jobs?before=j13&limit=24&q=x"]);
  });

  it("a failed refresh stops the end loading by itself, while its error shows and after an automatic refresh, until Load more", async () => {
    let failHead = false;
    await render(async path => {
      if (path.includes("before=")) return response(page(36));
      return failHead ? response({ detail: "down" }, 500) : response(page());
    });
    await search("x");
    failHead = true;
    await click("Refresh");
    failHead = false;
    expect(container.querySelector('[role="alert"]')?.textContent).toBe("down");
    expect(ids()).toHaveLength(24);
    await scrolledToEnd();
    expect(cursors()).toEqual([]);
    await scrolledToEnd(false);
    await automaticRefresh();
    expect(container.querySelector('[role="alert"]')).toBeNull();
    await scrolledToEnd();
    expect(cursors()).toEqual([]);
    await scrolledToEnd(false);
    await click("Load more");
    expect(cursors()).toEqual(["/jobs?before=j37&limit=24&q=x"]);
  });

  it("after a failed load Refresh lets the end load the next page again", async () => {
    let fail = true;
    await render(async path => {
      if (!path.includes("before=")) return response(page());
      return fail ? response({ detail: "down" }, 500) : response(page(36));
    });
    await scrolledToEnd();
    await scrolledToEnd(false); await scrolledToEnd();
    expect(cursors()).toHaveLength(1);
    fail = false;
    await scrolledToEnd(false);
    await click("Refresh");
    await scrolledToEnd();
    expect(cursors()).toEqual(["/jobs?before=j37&limit=24", "/jobs?before=j37&limit=24"]);
  });

  it("while the end stays in view the pages fill one request at a time, and stop once it leaves view", async () => {
    const held = new Map<string, ReturnType<typeof deferred>>();
    await render(pages(100, 100, before => { const gate = deferred(); held.set(before, gate); return gate.promise; }));
    const release = async (before: string) => {
      const from = Number(before.slice(1)) - 1;
      await act(async () => { held.get(before)!.resolve(response(page(from))); await flush(); });
    };
    await scrolledToEnd();
    expect(cursors()).toEqual(["/jobs?before=j77&limit=24"]);
    await release("j77");
    // Still in view, the end loads the next page once the last one has arrived, and not before.
    expect(cursors()).toEqual(["/jobs?before=j77&limit=24", "/jobs?before=j53&limit=24"]);
    await scrolledToEnd(false);
    await release("j53");
    expect(ids()).toHaveLength(72);
    expect(cursors()).toEqual(["/jobs?before=j77&limit=24", "/jobs?before=j53&limit=24"]);
  });

  it("an automatic load leaves focus where it is, on a tile or on Load more, which stays focusable while it loads", async () => {
    const held = new Map<string, ReturnType<typeof deferred>>();
    await render(pages(60, 60, before => { const gate = deferred(); held.set(before, gate); return gate.promise; }));
    const tile = container.querySelector<HTMLElement>('[aria-label="j45 succeeded, no image available, view details"]')!;
    act(() => tile.focus());
    await scrolledToEnd();
    await scrolledToEnd(false);
    await act(async () => { held.get("j37")!.resolve(response(page(36))); await flush(); });
    expect(ids()).toHaveLength(48);
    expect(document.activeElement).toBe(tile);

    const button = buttonNamed("Load more");
    act(() => button.focus());
    await scrolledToEnd();
    expect(cursors()).toEqual(["/jobs?before=j37&limit=24", "/jobs?before=j13&limit=24"]);
    // A browser drops focus from a button that becomes disabled, so the loading button is not.
    expect(button.textContent).toBe("Loading more…");
    expect(button.disabled).toBe(false);
    expect(document.activeElement).toBe(button);
    await act(async () => { held.get("j13")!.resolve(response(page(12, 12))); await flush(); });
    expect(ids()).toHaveLength(60);
  });
});
