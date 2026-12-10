import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError, getJob, listJobs, type Job } from "../../api/client";
import { makeJob } from "../../test-factories";
import { AppProviders } from "../../theme";
import { QueueProvider } from "./QueueProvider";
import { useQueueHost, useQueueReport } from "./QueueContext";
import type { GenerationQueueReport } from "./GenerationQueueContext";
import type { QueueHost } from "./QueueContext";

vi.mock("../../api/client", async (original) => ({
  ...await original<typeof import("../../api/client")>(),
  listJobs: vi.fn(),
  getJob: vi.fn(),
  addAlbumItem: vi.fn(),
}));

Object.defineProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT", { configurable: true, value: true });

let root: Root;
let target: HTMLDivElement;
let report: GenerationQueueReport | null = null;
let host: QueueHost | null = null;
let probeRenders = 0;
const settled = vi.fn();
const deleted = vi.fn();

function queuedJob(id: string, overrides: Partial<Job> = {}): Job {
  return makeJob({
    id, state: "queued", created_at: `2026-01-01T00:00:0${id.length}Z`, updated_at: "2026-01-01T00:00:00Z",
    preset: "preset-one", inputs: { prompt: `prompt ${id}` }, ...overrides,
  });
}

/** A reader of both contexts, as the top bar and the Create form are: it holds no queue of its own. */
function Probe() {
  report = useQueueReport();
  host = useQueueHost();
  probeRenders += 1;
  return null;
}

async function renderProvider() {
  await act(async () => {
    root.render(<AppProviders><QueueProvider onJobSettled={settled} onJobDeleted={deleted}><Probe /></QueueProvider></AppProviders>);
  });
}
async function tick(ms = 2000) {
  await act(async () => { await vi.advanceTimersByTimeAsync(ms); });
}

beforeEach(async () => {
  vi.useFakeTimers();
  report = null;
  host = null;
  probeRenders = 0;
  vi.mocked(listJobs).mockResolvedValue([queuedJob("a")]);
  target = document.createElement("div");
  document.body.append(target);
  root = createRoot(target);
});
afterEach(async () => {
  await act(async () => root.unmount());
  target.remove();
  settled.mockReset();
  deleted.mockReset();
  vi.resetAllMocks();
  vi.useRealTimers();
});

describe("QueueProvider", () => {
  it("polls the active list from mount with no form mounted, and a reader of the report sees the restored jobs", async () => {
    await renderProvider();
    await tick(50);
    expect(listJobs).toHaveBeenCalledTimes(1);
    expect(report?.jobs.map((job) => job.id)).toEqual(["a"]);
    await tick();
    expect(listJobs).toHaveBeenCalledTimes(2);
  });

  it("a render of the provider that changes nothing keeps the report's identity, and a tick that changes a job gives a new one", async () => {
    await renderProvider();
    await tick(50);
    const held = report;
    const hostHeld = host;
    await renderProvider();
    expect(report).toBe(held);
    expect(host).toBe(hostHeld);
    // A tick that reads the same job again changes nothing and renders no reader.
    vi.mocked(listJobs).mockResolvedValue([queuedJob("a")]);
    const renders = probeRenders;
    await tick();
    expect(report).toBe(held);
    expect(probeRenders).toBe(renders);
    // The job starts running: the report is a new object, and the host the form holds is not.
    vi.mocked(listJobs).mockResolvedValue([queuedJob("a", { state: "running", updated_at: "2026-01-01T00:00:05Z" })]);
    await tick();
    expect(report).not.toBe(held);
    expect(report?.jobs[0]?.state).toBe("running");
    expect(host).toBe(hostHeld);
  });

  it("a job handed in through the host context is followed, settled once and reported deleted on a 404", async () => {
    vi.mocked(listJobs).mockResolvedValue([]);
    await renderProvider();
    await tick(50);
    const created = queuedJob("bb");
    const gone = queuedJob("ccc");
    await act(async () => { host!.receiveJob(created); host!.receiveJob(gone); });
    expect(report?.jobs.map((job) => job.id).sort()).toEqual(["bb", "ccc"]);
    expect(host!.activeJobsRef.current.has("bb")).toBe(true);
    vi.mocked(getJob).mockImplementation(async (id: string) => {
      if (id === "ccc") throw new ApiError(404, ["gone"]);
      return { ...created, state: "succeeded", updated_at: "2026-01-01T00:01:00Z" };
    });
    await tick();
    await tick();
    expect(settled).toHaveBeenCalledTimes(1);
    expect(settled).toHaveBeenCalledWith(expect.objectContaining({ id: "bb", state: "succeeded" }));
    expect(deleted).toHaveBeenCalledWith("ccc");
    expect(report?.jobs).toEqual([]);
  });
});
