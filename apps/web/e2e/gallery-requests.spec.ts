import { expect, test, type Page } from "@playwright/test";
import type { components } from "../src/api/schema";
import { albumWith, finishedJobs, jobWithImages, mockApi, networkSettled, trashedJobs, openAllJobs, openAlbum, openTrash } from "./fixtures";

type Job = components["schemas"]["Job"];

// How many requests the two slow gallery operations send, counted against a mocked api. Each spec
// prints what it counted, and holds the counts the batch routes and the in-place updates give.

/** Counts the api requests the page sends from now on, by method and path without the query, but for the queue's reads of the active jobs. */
function countRequests(page: Page): () => Record<string, number> {
  const counts: Record<string, number> = {};
  page.on("request", (request) => {
    const url = new URL(request.url());
    if (url.pathname.startsWith("/src/") || url.pathname.startsWith("/@") || url.pathname.startsWith("/node_modules/")) return;
    if (/\/images\/\d+(\/thumbnail)?$/.test(url.pathname)) return;
    const key = `${request.method()} ${url.pathname.replace(/^\/jobs\/(?!trash\/|batch$)[^/]+(?=\/|$)/, "/jobs/{id}").replace(/\/items\/[^/]+\/\d+$/, "/items/{job}/{index}")}`;
    const counted = url.pathname === "/jobs" && url.searchParams.get("active") === "true" ? `${key}?active=true` : key;
    counts[counted] = (counts[counted] ?? 0) + 1;
  });
  return () => ({ ...counts });
}

test("Empty trash of 300 jobs sends three requests and reads the album list and the trash summary once", async ({ page, baseURL }) => {
  if (baseURL === undefined) throw new Error("The Playwright config must set baseURL");
  const trashed = trashedJobs(300);
  const unmocked = await mockApi(page, new URL(baseURL).origin, { trashed });
  // Trash pages by its cursor and limit, as the api does.
  await page.route(/\/jobs\?.*trashed=true/, async (route) => {
    const query = new URL(route.request().url()).searchParams;
    const before = query.get("before");
    const start = before === null ? 0 : trashed.findIndex((job) => job.id === before) + 1;
    await route.fulfill({ json: trashed.slice(start, start + Number(query.get("limit") ?? 100)) });
  });
  await page.route(/\/jobs\/trash\/empty(\?.*)?$/, async (route) => {
    const limit = new URL(route.request().url()).searchParams.get("limit");
    const removed = trashed.splice(0, limit === null ? trashed.length : Number(limit));
    await route.fulfill({ json: { deleted: removed.length, ids: removed.map((job) => job.id), failed: [], remaining: trashed.length } });
  });
  // A guarded delete of one job, as the gallery once emptied the trash.
  await page.route(/\/jobs\/[^/?]+\?only_if_trashed=true$/, async (route) => {
    if (route.request().method() !== "DELETE") return route.fallback();
    const id = new URL(route.request().url()).pathname.split("/")[2];
    const at = trashed.findIndex((job) => job.id === id);
    if (at < 0) return route.fulfill({ status: 404, json: { detail: "job not found", code: "job_not_found" } });
    trashed.splice(at, 1);
    await route.fulfill({ status: 204 });
  });
  await page.goto("/");
  await openAllJobs(page);
  await openTrash(page);
  await expect(page.getByRole("region", { name: "Trash jobs grid" }).locator(".gallery-tile")).not.toHaveCount(0);
  await networkSettled(page);

  const counted = countRequests(page);
  await page.getByRole("button", { name: "Empty trash" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Delete 300 permanently" }).click();
  await expect.poll(() => trashed.length, { timeout: 60_000 }).toBe(0);
  await expect(page.getByText(/^Emptying trash/)).toHaveCount(0, { timeout: 60_000 });
  await networkSettled(page);
  const counts = counted();
  console.log(`Empty trash of 300 jobs: ${JSON.stringify(counts)}`);

  expect(counts["POST /jobs/trash/empty"]).toBe(3);
  expect(counts["DELETE /jobs/{id}"] ?? 0).toBe(0);
  expect(counts["GET /jobs"] ?? 0).toBe(0);
  expect(counts["GET /albums"]).toBe(1);
  expect(counts["GET /jobs/trash/summary"]).toBe(1);
  expect(unmocked, "every request is a dev server asset or has a fixture").toEqual([]);
});

test("14 jobs settling in an album with auto-add read the album list once and never the album's items", async ({ page, baseURL }) => {
  if (baseURL === undefined) throw new Error("The Playwright config must set baseURL");
  const finished = finishedJobs(3);
  const active: Job[] = Array.from({ length: 14 }, (_, index) => ({
    ...jobWithImages(`gen-${14 - index}`, 0),
    state: "running",
    created_at: new Date(Date.UTC(2026, 9, 3, 0, 0, 14 - index)).toISOString(),
  }));
  const unmocked = await mockApi(page, new URL(baseURL).origin, { active, finished, albums: [albumWith("a1", "Keep", finished.slice(0, 1))] });
  const added: string[] = [];
  await page.route(/\/albums\/[^/]+\/items\/[^/]+\/\d+$/, async (route) => {
    if (route.request().method() !== "PUT") return route.fallback();
    added.push(new URL(route.request().url()).pathname);
    // Slow enough that the burst outlasts the coalescing window, as on a loaded machine.
    await new Promise((resolve) => setTimeout(resolve, 150));
    await route.fulfill({ status: 204 });
  });
  await page.goto("/");
  await openAllJobs(page);
  await openAlbum(page, "Keep");
  await expect(page.getByRole("region", { name: "Album images" }).locator(".gallery-tile")).toHaveCount(1);
  await page.getByLabel("New images go to this album").check();
  await networkSettled(page);

  const counted = countRequests(page);
  // Every job finishes; the queue's next poll finds them all done.
  for (const [index, job] of active.entries()) active[index] = { ...jobWithImages(job.id, 1), created_at: job.created_at };
  await expect.poll(() => added.length, { timeout: 30_000 }).toBe(14);
  await expect(page.getByRole("region", { name: "Album images" }).locator(".gallery-tile")).toHaveCount(15);
  // The album list is refreshed a second after the burst drains; a second refresh would follow
  // within another window.
  await expect.poll(() => counted()["GET /albums"] ?? 0, { timeout: 15_000 }).toBeGreaterThan(0);
  await page.waitForTimeout(1_500);
  await networkSettled(page);
  const counts = counted();
  console.log(`14 settles in an album: ${JSON.stringify(counts)}`);

  expect(counts["PUT /albums/a1/items/{job}/{index}"]).toBe(14);
  expect(counts["GET /albums/a1/items"] ?? 0).toBe(0);
  expect(counts["GET /albums"]).toBe(1);
  expect(counts["GET /jobs"] ?? 0).toBe(0);
  expect(unmocked, "every request is a dev server asset or has a fixture").toEqual([]);
});
