import { beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError, listJobs, type Job } from "../api/client";
import { makeJob } from "../test-factories";
import { listActiveJobs } from "./queue/activeJobs";

vi.mock("../api/client", async (importOriginal) => ({
  ...await importOriginal<typeof import("../api/client")>(),
  listJobs: vi.fn(),
}));

const page = (prefix: string, length: number): Job[] =>
  Array.from({ length }, (_, index) => makeJob({ id: `${prefix}${index}`, state: "queued" }));
const cursorGone = () => new ApiError(404, ["job cursor not found"], "job_cursor_not_found");

describe("listActiveJobs", () => {
  beforeEach(() => {
    vi.mocked(listJobs).mockReset();
  });

  it("reads after the last job of each full page until a short one", async () => {
    vi.mocked(listJobs).mockResolvedValueOnce(page("a", 100)).mockResolvedValueOnce(page("b", 100)).mockResolvedValueOnce([]);
    const jobs = await listActiveJobs();
    expect(jobs).toHaveLength(200);
    expect(vi.mocked(listJobs).mock.calls).toEqual([
      [{ active: true, limit: 100 }],
      [{ active: true, limit: 100, before: "a99" }],
      [{ active: true, limit: 100, before: "b99" }],
    ]);
  });

  it("starts again from the first page when a cursor job is gone, and returns only the fresh read", async () => {
    const first = page("a", 100);
    // Meanwhile a0 started running and a5 was deleted, with the cursor a99.
    const fresh = [makeJob({ id: "a0", state: "running" }), ...first.slice(1, 99).filter((job) => job.id !== "a5")];
    vi.mocked(listJobs)
      .mockResolvedValueOnce(first)
      .mockRejectedValueOnce(cursorGone())
      .mockResolvedValueOnce(fresh);
    const jobs = await listActiveJobs();
    expect(jobs).toEqual(fresh);
    expect(vi.mocked(listJobs).mock.calls.slice(1)).toEqual([
      [{ active: true, limit: 100, before: "a99" }],
      [{ active: true, limit: 100 }],
    ]);
  });

  it("keeps one copy of a job that a page boundary moved past while the pages load", async () => {
    const first = page("a", 100);
    vi.mocked(listJobs).mockResolvedValueOnce(first).mockResolvedValueOnce([makeJob({ id: "a99", state: "running" }), ...page("b", 1)]);
    const jobs = await listActiveJobs();
    expect(jobs.map((job) => job.id)).toEqual([...first.map((job) => job.id), "b0"]);
    expect(jobs.find((job) => job.id === "a99")?.state).toBe("running");
  });

  it("gives up after two fresh starts, and never retries the first page or another error", async () => {
    vi.mocked(listJobs).mockImplementation(async ({ before } = {}) => {
      if (before !== undefined) throw cursorGone();
      return page("a", 100);
    });
    await expect(listActiveJobs()).rejects.toMatchObject({ status: 404 });
    expect(listJobs).toHaveBeenCalledTimes(6);

    vi.mocked(listJobs).mockReset().mockRejectedValue(cursorGone());
    await expect(listActiveJobs()).rejects.toMatchObject({ status: 404 });
    expect(listJobs).toHaveBeenCalledTimes(1);

    vi.mocked(listJobs).mockReset().mockResolvedValueOnce(page("a", 100)).mockRejectedValue(new ApiError(503, ["down"]));
    await expect(listActiveJobs()).rejects.toMatchObject({ status: 503 });
    expect(listJobs).toHaveBeenCalledTimes(2);
  });
});
