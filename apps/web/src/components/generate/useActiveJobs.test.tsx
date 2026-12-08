import { act, useEffect, useRef } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getJob, listJobs, type Job } from "../../api/client";
import { makeJob } from "../../test-factories";
import { useActiveJobs } from "../queue/useActiveJobs";

vi.mock("../../api/client", async (original) => ({
  ...await original<typeof import("../../api/client")>(),
  listJobs: vi.fn(),
  getJob: vi.fn(),
  addAlbumItem: vi.fn(),
}));

Object.defineProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT", { configurable: true, value: true });

const COUNT = 50;
let root: Root;
let target: HTMLDivElement;
let renders = 0;
let latest: Job[] = [];

/** What the api lists: newest first, each read a fresh copy, as a response parsed again is. */
let listed: Job[] = [];
function queuedJob(n: number, overrides: Partial<Job> = {}): Job {
  return makeJob({
    id: `job-${String(n).padStart(3, "0")}`,
    state: "queued",
    created_at: new Date(Date.UTC(2026, 0, 1, 0, 0, n)).toISOString(),
    updated_at: "2026-01-01T00:00:00Z",
    preset: "preset-one",
    inputs: { prompt: `prompt ${n}` },
    ...overrides,
  });
}

function Probe() {
  const mountedRef = useRef(false);
  const { activeJobs, startPolling } = useActiveJobs({ mountedRef, setErrors: () => undefined });
  renders += 1;
  latest = activeJobs;
  useEffect(() => startPolling(() => undefined), []);
  return null;
}

async function tick() {
  await act(async () => { await vi.advanceTimersByTimeAsync(2000); });
}

beforeEach(async () => {
  vi.useFakeTimers();
  listed = Array.from({ length: COUNT }, (_, index) => queuedJob(COUNT - index));
  vi.mocked(listJobs).mockImplementation(async () => structuredClone(listed));
  vi.mocked(getJob).mockImplementation(async (id: string) => structuredClone(listed.find((job) => job.id === id)!));
  target = document.createElement("div");
  document.body.append(target);
  root = createRoot(target);
  renders = 0;
  await act(async () => { root.render(<Probe />); });
  await act(async () => { await vi.advanceTimersByTimeAsync(50); });
});
afterEach(async () => {
  await act(async () => root.unmount());
  target.remove();
  vi.resetAllMocks();
  vi.useRealTimers();
});

describe("polling the active jobs", () => {
  it("restores the listed jobs", () => {
    expect(latest.map((job) => job.id).sort()).toEqual(listed.map((job) => job.id).sort());
  });

  it("an unchanged read of the active list renders nothing and keeps the jobs it holds", async () => {
    const held = latest;
    const before = renders;
    await tick(); await tick(); await tick();
    expect(listJobs).toHaveBeenCalledTimes(1 + 3);
    expect(renders).toBe(before);
    expect(latest).toBe(held);
  });

  it("a read that changes several jobs renders once, and only the changed jobs are replaced", async () => {
    const held = new Map(latest.map((job) => [job.id, job]));
    listed = listed.map((job, index) => index < 5
      ? { ...job, state: "running" as const, updated_at: "2026-01-01T00:00:05Z" } : job);
    const before = renders;
    await tick();
    expect(renders).toBe(before + 1);
    const changed = new Set(listed.slice(0, 5).map((job) => job.id));
    for (const job of latest) {
      if (changed.has(job.id)) {
        expect(job.state).toBe("running");
        expect(job).not.toBe(held.get(job.id));
      } else {
        expect(job).toBe(held.get(job.id));
      }
    }
  });

  it("a job that settled leaves the list in the same single render", async () => {
    const settledId = listed[listed.length - 1]!.id;
    // The list leaves a settled job out, and its own read tells how it ended.
    const settled = { ...listed[listed.length - 1]!, state: "succeeded" as const, updated_at: "2026-01-01T00:00:09Z" };
    listed = listed.slice(0, -1);
    vi.mocked(getJob).mockImplementation(async (id: string) => structuredClone(id === settledId ? settled : listed.find((job) => job.id === id)!));
    const before = renders;
    await tick();
    expect(latest.some((job) => job.id === settledId)).toBe(false);
    expect(latest).toHaveLength(COUNT - 1);
    expect(renders).toBe(before + 1);
  });
});
