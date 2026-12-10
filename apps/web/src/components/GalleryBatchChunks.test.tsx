import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Job } from "../api/client";
import { makeJob } from "../test-factories";
import { AppProviders } from "../theme";
import GalleryArea from "./gallery/GalleryArea";
import { withJobBatches } from "./jobBatchTestKit";
import { openTrash } from "./galleryNavTestKit";

// Ten jobs a request, so one page of 24 takes three requests.
vi.mock("../api/client", async (importOriginal) => ({ ...await importOriginal<typeof import("../api/client")>(), JOB_BATCH_SIZE: 10 }));

Object.defineProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT", { configurable: true, value: true });

let root: Root | undefined;
let container: HTMLDivElement | undefined;
let live: Job[] = [];
let trash: Job[] = [];
// The requests the gallery sent, before the fake answered a batch job by job.
let sent: string[] = [];
function job(n: number): Job {
  return makeJob({ id: `j${n}`, created_at: new Date(Date.UTC(2026, 0, 1, 0, 0, n)).toISOString() });
}

function answer(body: unknown, status = 200): Response {
  return { ok: status >= 200 && status < 300, status, json: async () => body } as Response;
}

async function single(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const url = new URL(String(input), "http://api.test");
  const method = init?.method ?? "GET";
  if (url.pathname === "/jobs" && method === "GET") return answer((url.searchParams.get("trashed") === "true" ? trash : live).slice(0, 24));
  if (url.pathname === "/jobs/trash/summary") return answer({ count: trash.length, retention_days: 30 });
  if (url.pathname === "/albums") return answer([]);
  const match = url.pathname.match(/^\/jobs\/([^/]+)(?:\/(trash|restore))?$/);
  if (match?.[2] === "trash") {
    const moved = { ...live.find(value => value.id === match[1])!, trashed_at: "2026-01-02T00:00:00Z" };
    live = live.filter(value => value.id !== match[1]); trash = [moved, ...trash];
    return answer(moved);
  }
  if (match?.[2] === "restore") {
    const restored = { ...trash.find(value => value.id === match[1])!, trashed_at: null };
    trash = trash.filter(value => value.id !== match[1]); live = [restored, ...live];
    return answer(restored);
  }
  if (match && method === "DELETE") {
    trash = trash.filter(value => value.id !== match[1]);
    return answer(undefined, 204);
  }
  throw new Error(`Unexpected request ${method} ${url.pathname}`);
}

const batches = withJobBatches(single);
async function serve(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  sent.push(`${init?.method ?? "GET"} ${new URL(String(input), "http://api.test").pathname}`);
  return batches(input, init);
}

async function flush(): Promise<void> {
  for (let index = 0; index < 40; index++) await Promise.resolve();
}

async function render(onJobsDeleted: (ids: string[]) => void): Promise<void> {
  vi.stubGlobal("fetch", vi.fn(serve));
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  await act(async () => {
    root!.render(<AppProviders><GalleryArea initialView="all" onJobsDeleted={onJobsDeleted} /></AppProviders>);
    await flush();
  });
}

function button(text: string): HTMLButtonElement {
  const found = Array.from(document.body.querySelectorAll<HTMLButtonElement>("button")).find(value => value.textContent?.trim() === text);
  if (!found) throw new Error("Missing button " + text);
  return found;
}

async function click(text: string): Promise<void> {
  await act(async () => { button(text).click(); await flush(); });
}

async function selectAll(label: string): Promise<void> {
  const grid = container!.querySelector<HTMLElement>(`[aria-label="${label}"]`)!;
  await act(async () => {
    grid.focus();
    grid.dispatchEvent(new KeyboardEvent("keydown", { key: "a", ctrlKey: true, bubbles: true }));
    await flush();
  });
}

function tiles(): number {
  return container!.querySelectorAll('.gallery-tile-action[aria-label$="view details"]').length;
}

afterEach(async () => {
  await act(async () => root?.unmount());
  container?.remove();
  root = undefined;
  container = undefined;
  vi.unstubAllGlobals();
});

describe("Gallery batch requests", () => {
  it("Move to trash, Restore and Delete permanently send a request per ten jobs, update the gallery once a request and refresh the albums and the summary once at the end", async () => {
    live = Array.from({ length: 24 }, (_, index) => job(24 - index));
    trash = [];
    sent = [];
    const onJobsDeleted = vi.fn<(ids: string[]) => void>();
    await render(onJobsDeleted);
    expect(tiles()).toBe(24);

    /** Runs the selection bar's action on every tile of the grid and answers the requests it sent. */
    async function runOnAll(grid: string, action: string, confirm?: string): Promise<string[]> {
      await selectAll(grid);
      onJobsDeleted.mockClear();
      const before = sent.length;
      await click(action);
      if (confirm) await click(confirm);
      const during = sent.slice(before);
      expect(during.filter(request => request === "POST /jobs/batch"), action).toHaveLength(3);
      expect(during.filter(request => /^(POST|DELETE) \/jobs\/[^/]+(\/(trash|restore))?$/.test(request) && request !== "POST /jobs/batch"), action).toEqual([]);
      expect(during.filter(request => request === "GET /albums"), action).toHaveLength(1);
      expect(during.filter(request => request === "GET /jobs/trash/summary"), action).toHaveLength(1);
      expect(tiles(), action).toBe(0);
      return onJobsDeleted.mock.calls.map(([ids]) => String(ids.length));
    }

    expect(await runOnAll("All jobs grid", "Move to trash")).toEqual(["10", "10", "4"]);
    await openTrash();
    expect(await runOnAll("Trash jobs grid", "Restore")).toEqual([]);
    await click("All jobs");
    expect(await runOnAll("All jobs grid", "Move to trash")).toEqual(["10", "10", "4"]);
    await openTrash();
    expect(await runOnAll("Trash jobs grid", "Delete permanently…", "Delete 24 permanently")).toEqual(["10", "10", "4"]);
    expect(live).toEqual([]);
    expect(trash).toEqual([]);
  });
});
