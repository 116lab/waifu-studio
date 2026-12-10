import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import GalleryArea from "./gallery/GalleryArea";
import { AppProviders } from "../theme";
import type { Job } from "../api/client";
import { makeJob } from "../test-factories";
import { withJobBatches } from "./jobBatchTestKit";
import { openTrash, openView, openAlbum } from "./galleryNavTestKit";

Object.defineProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT", { configurable: true, value: true });
let root: Root;
let container: HTMLDivElement;
function job(n: number): Job {
  return makeJob({ id: `j${n}`, created_at: new Date(Date.UTC(2026, 0, 1, 0, 0, n)).toISOString(), updated_at: "2026-01-01", state: "succeeded" });
}
const page = (high = 60, count = 24) => Array.from({ length: count }, (_, i) => job(high - i));
function response(body: unknown, status = 200) { return { ok: status < 400, status, json: async () => body } as Response; }
function deferred() { let resolve!: (value: Response) => void; const promise = new Promise<Response>(r => { resolve = r; }); return { promise, resolve }; }
async function flush() { for (let i = 0; i < 20; i++) await Promise.resolve(); }
async function render(handler: (path: string, method: string) => Promise<Response>, onJobsDeleted = vi.fn(), trashCount = 0) {
  vi.stubGlobal("fetch", vi.fn(withJobBatches((input: RequestInfo | URL, init?: RequestInit) => {
    const path = String(input);
    if (path === "/jobs/trash/summary") return Promise.resolve(response({ count: trashCount, retention_days: 30 }));
    return handler(path, init?.method ?? "GET");
  })));
  container = document.createElement("div"); document.body.append(container); root = createRoot(container);
  await act(async () => { root.render(<AppProviders><GalleryArea initialView="all" onJobsDeleted={onJobsDeleted} /></AppProviders>); await flush(); });
}
async function click(text: string) {
  const button = Array.from(document.body.querySelectorAll<HTMLButtonElement>("button")).find(b => b.textContent?.trim() === text);
  if (!button) throw new Error("Missing button " + text);
  await act(async () => { button.click(); await flush(); });
  await vi.waitFor(() => expect(document.querySelector("[data-lazy-surface-pending]")).toBeNull());
}
async function named(label: string) { await act(async () => { document.body.querySelector<HTMLElement>(`[aria-label="${label}"]`)!.click(); await flush(); }); await vi.waitFor(() => expect(document.querySelector("[data-lazy-surface-pending]")).toBeNull()); }
function ids() { return Array.from(container.querySelectorAll(".gallery-tile-action[aria-label$='view details']"), e => e.getAttribute("aria-label")!.split(" ")[0]); }
function gallery(handler: (path: string) => Promise<Response>) { return (path: string) => path === "/albums" ? Promise.resolve(response([])) : handler(path); }
afterEach(async () => { if (root) await act(async () => root.unmount()); container?.remove(); vi.unstubAllGlobals(); });

describe("Gallery paging", () => {
  it("requests 24 appends deduplicated pages and hides Load more after a short page", async () => {
    const paths: string[] = [];
    await render(gallery(async path => { paths.push(path); return response(paths.length === 1 ? page() : [job(37), job(36)]); }));
    expect(paths).toEqual(["/jobs?limit=24"]);
    await click("Load more");
    expect(paths[1]).toBe("/jobs?before=j37&limit=24");
    expect(ids()).toEqual([...page(), job(36)].map(j => j.id));
    expect(container.textContent).not.toContain("Load more");
  });
  it("missing cursors after two loaded pages continue to older jobs without reloading the head", async () => {
    const paths: string[] = [];
    await render(gallery(async path => {
      paths.push(path);
      if (path === "/jobs/j13" || path === "/jobs/j14") return response({}, 404);
      const before = new URL(path, "https://api.example.test").searchParams.get("before");
      if (before === null) return response(page());
      if (before === "j37") return response(page(36));
      if (before === "j13" || before === "j14") return response({}, 404);
      if (before === "j15") return response([job(12), job(11)]);
      throw new Error("Unexpected cursor " + before);
    }));
    await click("Load more"); expect(ids()).toHaveLength(48);
    await click("Load more");
    expect(paths).toEqual([
      "/jobs?limit=24", "/jobs?before=j37&limit=24", "/jobs?before=j13&limit=24",
      "/jobs/j13", "/jobs?before=j14&limit=24", "/jobs/j14", "/jobs?before=j15&limit=24",
    ]);
    expect(ids()).toEqual([...page(), ...page(36, 22), job(12), job(11)].map(j => j.id));
    expect(container.textContent).not.toContain("Load more");
  });
  it("trashing the oldest loaded card uses the new last job without a wasted 404", async () => {
    const paths: string[] = [];
    await render(async (path, method) => {
      if (path === "/albums") return response([]);
      if (method === "POST") return response({ ...job(13), trashed_at: "2026-01-02T00:00:00Z" });
      paths.push(path);
      const before = new URL(path, "https://api.example.test").searchParams.get("before");
      if (before === null) return response(page());
      if (before === "j37") return response(page(36));
      if (before === "j14") return response([job(12)]);
      return response({}, 404);
    });
    await click("Load more");
    await named("j13 succeeded, no image available, view details"); await click("Move to trash");
    await click("Load more");
    expect(paths).toEqual(["/jobs?limit=24", "/jobs?before=j37&limit=24", "/jobs?before=j14&limit=24"]);
    expect(ids()).not.toContain("j13"); expect(ids()).toContain("j12");
  });
  it("exhausted Load more cursors reload the first page with retries bounded by loaded jobs", async () => {
    const paths: string[] = [];
    await render(gallery(async path => {
      paths.push(path);
      if (/^\/jobs\/j\d+$/.test(path)) return response({}, 404);
      return path.includes("before=") ? response({}, 404) : response(paths.length === 1 ? page() : [job(90)]);
    }));
    await click("Load more");
    await act(async () => { for (let i = 0; i < 20; i++) await flush(); });
    expect(paths).toEqual([
      "/jobs?limit=24", ...page().reverse().flatMap(j => [`/jobs?before=${j.id}&limit=24`, `/jobs/${j.id}`]), "/jobs?limit=24",
    ]);
    expect(ids()).toEqual(["j90"]);
  });
  it("refresh merges the head retains older pages removes missing head jobs and short pages replace everything", async () => {
    let head = page();
    await render(gallery(async path => response(path.includes("before=") ? page(36) : head)));
    await click("Load more");
    head = [job(61), ...page(60, 22), job(37)];
    await click("Refresh");
    expect(ids()).toEqual([...head, ...page(36)].map(j => j.id));
    head = [job(99)]; await click("Refresh"); expect(ids()).toEqual(["j99"]);
    expect(container.textContent).not.toContain("Load more");
  });
  it("refresh keeps cards visible with a small status while pending", async () => {
    const pending = deferred(); let count = 0;
    await render(gallery(async () => ++count === 1 ? response([job(60)]) : pending.promise));
    await click("Refresh"); expect(ids()).toEqual(["j60"]);
    expect(container.textContent).toContain("Refreshing jobs…"); expect(container.textContent).not.toContain("Loading jobs…");
    await act(async () => { pending.resolve(response([job(61)])); await flush(); }); expect(ids()).toEqual(["j61"]);
  });
  it("trashed ids filter every later job page including an in flight refresh and Load more", async () => {
    const pending = deferred(); let count = 0;
    await render(async (path, method) => {
      if (path === "/albums") return response([]);
      if (method === "POST") return response({ ...job(60), trashed_at: "2026-01-02T00:00:00Z" });
      if (path.includes("before=")) return response([job(60), job(1)]);
      return ++count === 1 ? response(page()) : pending.promise;
    });
    await click("Refresh"); await named("j60 succeeded, no image available, view details"); await click("Move to trash");
    await act(async () => { pending.resolve(response(page())); await flush(); });
    expect(ids()).not.toContain("j60"); await click("Load more"); expect(ids()).not.toContain("j60"); expect(ids()).toContain("j1");
  });
  it("moving to trash removes the card closes details refreshes albums and notifies", async () => {
    const onDeleted = vi.fn(); let albumReads = 0;
    await render(async (path, method) => {
      if (path === "/albums") { albumReads++; return response([]); }
      return method === "POST" ? response({ ...job(60), trashed_at: "2026-01-02T00:00:00Z" }) : response([job(60)]);
    }, onDeleted);
    await named("j60 succeeded, no image available, view details"); await click("Move to trash");
    expect(ids()).toEqual([]); expect(document.body.querySelector('[role="dialog"]')).toBeNull();
    expect(onDeleted).toHaveBeenCalledWith(["j60"]); expect(albumReads).toBe(2); expect(document.body.querySelector('[role="alert"]')).toBeNull();
  });
  it("permanently deleted ids cannot return in a later normal-list response", async () => {
    const stale = { ...job(1), trashed_at: "2026-01-02T00:00:00Z" };
    let permanentlyDeleted = false;
    await render(async (path, method) => {
      if (path === "/albums") return response([]);
      if (path.startsWith("/jobs?") && path.includes("trashed=true")) return response([stale]);
      if (path.startsWith("/jobs?") && method === "GET") return response(permanentlyDeleted ? [stale] : []);
      if (method === "DELETE") { permanentlyDeleted = true; return response(undefined, 204); }
      return response([]);
    }, vi.fn(), 1);
    await openTrash(); await named("j1 succeeded, no image available, view details");
    await click("Delete permanently…"); await click("Delete 1 permanently");
    await click("All jobs"); await click("Refresh");
    expect(ids()).not.toContain("j1");
  });
  it("album responses cannot restore deleted images and viewer fetch runs once per opening", async () => {
    const pending = deferred(); let itemReads = 0; let detailReads = 0;
    const item = { job_id: "j1", image_index: 0, url: "/jobs/j1/images/0", added_at: "2026-01-01" };
    await render(async (path, method) => {
      if (path === "/albums") return response([{ id: "a", name: "Favorites", item_count: 1, created_at: "today" }]);
      if (path === "/albums/a/items") return ++itemReads < 3 ? response([item]) : pending.promise;
      if (path === "/jobs/j1/albums") return response([]);
      if (method === "POST") return response({ ...job(1), trashed_at: "2026-01-02T00:00:00Z" });
      if (path === "/jobs/j1") { detailReads++; return response(job(1)); }
      return response([job(60)]);
    });
    await openAlbum("Favorites"); await named("View image 1 for job j1"); expect(detailReads).toBe(1);
    await click("Refresh"); expect(detailReads).toBe(1);
    await click("Move job to trash");
    await act(async () => { pending.resolve(response([item])); await flush(); });
    expect(container.querySelectorAll('[aria-label="Album images"] img')).toHaveLength(0);
    await click("Refresh"); expect(container.querySelectorAll('[aria-label="Album images"] img')).toHaveLength(0);
  });
  it("Trash pages follow the trashed order, so Load more reaches every trashed job when it differs from the creation order", async () => {
    // j1 was created first but trashed last: newest trashed first is j1, j2, ... j30
    const trashed = Array.from({ length: 30 }, (_, i) => ({ ...job(i + 1), trashed_at: new Date(Date.UTC(2026, 0, 2, 1, 59 - i)).toISOString() }));
    const paths: string[] = [];
    await render(gallery(async path => {
      paths.push(path);
      if (path === "/jobs?limit=24&trashed=true") return response(trashed.slice(0, 24));
      const before = new URL(path, "https://api.example.test").searchParams.get("before");
      const from = trashed.findIndex(j => j.id === before) + 1;
      return from > 0 ? response(trashed.slice(from, from + 24)) : response({}, 404);
    }), vi.fn(), 30);
    await openTrash();
    expect(ids()).toEqual(trashed.slice(0, 24).map(j => j.id));
    await click("Load more");
    expect(paths.at(-1)).toBe("/jobs?before=j24&limit=24&trashed=true");
    expect(ids()).toEqual(trashed.map(j => j.id));
    expect(container.textContent).not.toContain("Load more");
  });
  it("Trash refresh keeps the older loaded pages below a head that was created earlier but trashed later", async () => {
    const trashed = Array.from({ length: 30 }, (_, i) => ({ ...job(i + 1), trashed_at: new Date(Date.UTC(2026, 0, 2, 1, 59 - i)).toISOString() }));
    // created before every loaded job, trashed after all of them
    const fresh = Array.from({ length: 24 }, (_, i) => ({ ...job(1), id: `t${i + 1}`, created_at: new Date(Date.UTC(2025, 0, 1, 0, 0, 59 - i)).toISOString(), trashed_at: new Date(Date.UTC(2026, 0, 2, 3, 59 - i)).toISOString() }));
    let head: typeof trashed = trashed.slice(0, 24);
    await render(gallery(async path => response(path.includes("before=") ? trashed.slice(24) : head)), vi.fn(), 30);
    await openTrash(); await click("Load more");
    expect(ids()).toEqual(trashed.map(j => j.id));
    head = fresh; await click("Refresh");
    expect(ids()).toEqual([...fresh, ...trashed].map(j => j.id));
  });
});
