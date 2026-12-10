import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError, deleteJob, createJob, getJob, getPresets, listJobs, type Job, type Preset } from "../api/client";
import { makeJob } from "../test-factories";
import GeneratePanel from "./GeneratePanel";
import { InlineQueue } from "./queue/InlineQueue";
import { QueueProvider } from "./queue/QueueProvider";
import Layout from "./shell/Layout";
import { openCreatePanel } from "./createPanelTestKit";
import { appendLog, EMPTY_LOG, type JobLog } from "./jobs/jobLog";
import { AppProviders } from "../theme";
import { LOCALE_STORAGE_KEY } from "../i18n";
import { expectConfirmLayout } from "./confirmDialogTestKit";

vi.mock("../api/client", async (original) => ({
  ...await original<typeof import("../api/client")>(),
  getPresets: vi.fn(async () => []),
  listJobs: vi.fn(async () => []),
  createJob: vi.fn(),
  deleteJob: vi.fn(),
  getJob: vi.fn(),
}));
vi.mock("../seed", () => ({ randomSeed: () => 42 }));

Object.defineProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT", { configurable: true, value: true });

let root: Root;
let target: HTMLDivElement;
const settled = vi.fn();
const queuePreset: Preset = {
  rating: {},
  license: "Test licence",
  source_url: "https://example.test/preset-one",
  name: "preset-one",
  model: "preset-one.safetensors",
  workflow: "txt2img",
  style_tags: [],
  negative_tags: [],
  params: { steps: 25, cfg: 7, width: 1024, height: 1024 },
  size: {
    width: { default: 1024, min: 64, max: 2048 },
    height: { default: 1024, min: 64, max: 2048 },
  },
  default: true,
};
function job(id: string, state: Job["state"], overrides: Partial<Job> = {}): Job {
  return makeJob({
    id,
    state,
    created_at: "2026-01-01T00:00:0" + (id === "one" ? 1 : 2) + "Z",
    updated_at: "2026-01-01T00:00:03Z",
    workflow: "txt2img",
    preset: "preset-" + id,
    inputs: { prompt: "prompt-" + id, seed: 42, steps: 25 },
    ...overrides,
  });
}
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((done, fail) => { resolve = done; reject = fail; });
  return { promise, resolve, reject };
}
// The jobs the gallery has deleted, as the app passes them: a log that only grows, kept for one test.
let deletedLog: JobLog<string> = EMPTY_LOG;
async function render(deletedJobId?: string, onJobDeleted?: (id: string) => void) {
  if (deletedJobId !== undefined) deletedLog = appendLog(deletedLog, [deletedJobId]);
  await act(async () => {
    root.render(<AppProviders>
      <QueueProvider onJobDeleted={onJobDeleted} onJobSettled={settled} deletedJobIds={deletedLog}><GeneratePanel /><InlineQueue /></QueueProvider>
    </AppProviders>);
  });
}
async function submit() {
  await act(async () => {
    target.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
  });
}
async function tick(ms = 2000) {
  await act(async () => { await vi.advanceTimersByTimeAsync(ms); });
}
const queue = () => target.querySelector('[aria-label="Generation queue"]')!;
const button = () => target.querySelector<HTMLButtonElement>('button[type="submit"]')!;
beforeEach(() => {
  deletedLog = EMPTY_LOG;
  vi.useFakeTimers();
  vi.stubGlobal("crypto", { randomUUID: () => "key" });
  vi.mocked(getPresets).mockResolvedValue([queuePreset]);
  vi.mocked(listJobs).mockResolvedValue([]);
  target = document.createElement("div");
  document.body.append(target);
  root = createRoot(target);
});
afterEach(async () => {
  await act(async () => root.unmount());
  target.remove();
  vi.resetAllMocks();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("Generation queue", () => {
  it("the standalone panel's inline queue reads in the chosen language", async () => {
    window.localStorage.setItem(LOCALE_STORAGE_KEY, "zh-Hant");
    vi.mocked(listJobs).mockResolvedValueOnce([job("two", "queued"), job("one", "running", { preset: null })]);
    await render();
    await act(async () => { await Promise.resolve(); });
    expect(target.querySelector('[aria-label="Generation queue"]')).toBeNull();
    const inline = target.querySelector<HTMLElement>('[aria-label="生成佇列"]')!;
    expect(inline.querySelector("h3")?.textContent).toBe("佇列（2）");
    const rows = Array.from(inline.querySelectorAll("li"));
    expect(rows.map((row) => row.querySelector("p")?.textContent)).toEqual([
      "prompt-one · 無 · 生成中",
      "prompt-two · preset-two · 排隊中",
    ]);
    expect(rows.map((row) => row.querySelector("button")?.textContent)).toEqual(["取消生成", "取消生成"]);
    await act(async () => rows[0]!.querySelector("button")!.click());
    const confirmation = Array.from(document.body.querySelectorAll<HTMLElement>('[role="dialog"]'))
      .find((dialog) => dialog.textContent?.includes("要取消這個工作嗎？工作會被刪除。"));
    expect(confirmation?.textContent).toContain("保留工作");
    expect(confirmation?.textContent).toContain("取消並刪除");
    expect(confirmation?.querySelector('button[aria-label="關閉"]')).not.toBeNull();
  });

  it("confirms cancellation keeps failures and removes success despite stale polls", async () => {
    vi.mocked(listJobs).mockResolvedValueOnce([job("one", "running"), job("two", "queued")]);
    const stale = deferred<Job>();
    vi.mocked(getJob).mockImplementation(id => id === "one" ? stale.promise : Promise.resolve(job("two", "queued")));
    await render();
    const click = async (label: string) => {
      await act(async () => {
        const button = [...document.body.querySelectorAll<HTMLButtonElement>("button")].find(b => b.textContent === label);
        expect(button, label).toBeDefined();
        button!.click();
      });
    };
    await click("Cancel generation");
    expect(document.body.textContent).toContain("Cancel this job? It will be deleted.");
    expect(document.body.querySelector('[role="dialog"] button[aria-label="Close"]')).not.toBeNull();
    expectConfirmLayout(document.body.querySelector<HTMLElement>('[role="dialog"]'), { safe: "Keep job", confirm: "Cancel and delete", destructive: true });
    await click("Keep job");
    expect(deleteJob).not.toHaveBeenCalled();
    await tick();
    vi.mocked(deleteJob).mockRejectedValueOnce(new ApiError(503, ["Cancellation unavailable"]));
    await click("Cancel generation"); await click("Cancel and delete");
    // The failure names the job as its row shows it and sits with the queue; the form, which only submits, has no error.
    expect(queue().querySelector('[role="alert"]')?.textContent).toBe("Could not cancel “prompt-one” (preset-one): Cancellation unavailable");
    expect(target.querySelector("form")!.querySelector('[role="alert"]')).toBeNull();
    expect(queue().textContent).toContain("Queue (2)");
    const pending = deferred<void>();
    vi.mocked(deleteJob).mockReturnValueOnce(pending.promise);
    await click("Cancel generation"); await click("Cancel and delete");
    expect([...document.body.querySelectorAll<HTMLButtonElement>("button")].find(b => b.textContent === "Cancel and delete")?.disabled).toBe(true);
    await act(async () => pending.resolve());
    expect(deleteJob).toHaveBeenLastCalledWith("one");
    expect(queue().textContent).toContain("Queue (1)");
    expect(queue().textContent).not.toContain("prompt-one");
    await act(async () => stale.resolve(job("one", "succeeded")));
    await tick();
    expect(queue().textContent).toContain("Queue (1)");
    expect(settled).not.toHaveBeenCalled();
    expect(vi.mocked(getJob).mock.calls.filter(([id]) => id === "one")).toHaveLength(1);
  });

  it("a cancel 404 removes the entry and notifies deletion without an error", async () => {
    const onDeleted = vi.fn();
    const stale = deferred<Job>();
    vi.mocked(listJobs).mockResolvedValueOnce([job("one", "running")]);
    vi.mocked(getJob).mockReturnValue(stale.promise);
    vi.mocked(deleteJob).mockRejectedValueOnce(new ApiError(404, ["job not found"]));
    await render(undefined, onDeleted);
    await tick();
    const click = async (label: string) => {
      await act(async () => {
        const control = [...document.body.querySelectorAll<HTMLButtonElement>("button")].find(b => b.textContent === label);
        expect(control, label).toBeDefined();
        control!.click();
      });
    };
    await click("Cancel generation"); await click("Cancel and delete");
    expect(deleteJob).toHaveBeenCalledExactlyOnceWith("one");
    expect(queue().textContent).toContain("Queue (0)");
    expect(target.querySelector('[role="alert"]')).toBeNull();
    expect(document.body.querySelector('[role="dialog"]')).toBeNull();
    expect(onDeleted).toHaveBeenCalledExactlyOnceWith("one");
    await act(async () => stale.resolve(job("one", "running")));
    await tick();
    expect(queue().textContent).toContain("Queue (0)");
    expect(getJob).toHaveBeenCalledTimes(1);
    expect(onDeleted).toHaveBeenCalledTimes(1);
    expect(settled).not.toHaveBeenCalled();
  });

  it("submits current values while running and shows both jobs oldest first with states and presets", async () => {
    vi.mocked(createJob).mockResolvedValueOnce(job("one", "running")).mockResolvedValueOnce(job("two", "queued"));
    await render();
    await submit();
    expect(button().disabled).toBe(false);
    await act(async () => {
      const input = target.querySelector<HTMLTextAreaElement>("#prompt")!;
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(input, "second subject");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await submit();
    expect(createJob).toHaveBeenCalledTimes(2);
    expect(vi.mocked(createJob).mock.calls[1][0].inputs?.prompt).toBe("second subject");
    expect(queue().textContent).toContain("Queue (2)");
    expect([...queue().querySelectorAll("li")].map((row) => row.querySelector("p")?.textContent)).toEqual([
      "prompt-one · preset-one · running", "prompt-two · preset-two · queued",
    ]);
    expect([...queue().querySelectorAll("button")].filter(b => b.textContent === "Cancel generation")).toHaveLength(2);
  });

  it("blocks a double submit only until POST resolves and recovers from rejection", async () => {
    const pending = deferred<Job>();
    vi.mocked(createJob).mockReturnValueOnce(pending.promise).mockRejectedValueOnce(new Error("POST unavailable"));
    await render();
    await act(async () => {
      button().click();
      button().click();
      target.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
      target.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    });
    expect(createJob).toHaveBeenCalledTimes(1);
    expect(button().disabled).toBe(true);
    await act(async () => pending.resolve(job("one", "running")));
    expect(button().disabled).toBe(false);
    await submit();
    expect(target.textContent).toContain("POST unavailable");
    expect(button().disabled).toBe(false);
    expect(queue().textContent).toContain("Queue (1)");
  });

  it("polls once per job per tick and settles each once while keeping the latest result", async () => {
    vi.mocked(createJob).mockResolvedValueOnce(job("one", "queued")).mockResolvedValueOnce(job("two", "queued"));
    vi.mocked(getJob).mockImplementation(async (id) => job(id, "running"));
    await render();
    await submit();
    await submit();
    await tick();
    expect(vi.mocked(getJob).mock.calls).toEqual([["one"], ["two"]]);
    await render();
    await tick();
    expect(vi.mocked(getJob).mock.calls).toEqual([["one"], ["two"], ["one"], ["two"]]);
    vi.mocked(getJob).mockImplementation(async (id) => job(id, id === "one" ? "failed" : "lost", { error: `error-${id}` }));
    await tick();
    expect(queue().textContent).toContain("Queue (0)");
    expect(settled.mock.calls.map(([value]) => value.id)).toEqual(["one", "two"]);
    expect(settled.mock.calls[1]?.[0]).toMatchObject({ id: "two", state: "lost", error: "error-two" });
    expect(target.textContent).not.toContain("error-one");
    expect(target.textContent).not.toContain("error-two");
    vi.mocked(createJob).mockResolvedValueOnce(job("three", "queued"));
    await submit();
    expect(target.textContent).not.toContain("error-two");
    await render("three");
    await tick(6000);
    expect(getJob).toHaveBeenCalledTimes(6);
    expect(settled).toHaveBeenCalledTimes(2);
  });

  it("restores every active job page by page oldest first and polls them", async () => {
    // A full page means more may follow: past the newest 100, the restore keeps reading after the last job.
    const waiting = Array.from({ length: 98 }, (_, index) => job(`w${index}`, "queued"));
    vi.mocked(listJobs)
      .mockResolvedValueOnce([job("two", "queued"), ...waiting, job("done", "succeeded")])
      .mockResolvedValueOnce([job("one", "running")]);
    vi.mocked(getJob).mockImplementation(async (id) => job(id, "succeeded"));
    await render();
    expect(vi.mocked(listJobs).mock.calls).toEqual([
      [{ active: true, limit: 100 }],
      [{ active: true, limit: 100, before: "done" }],
    ]);
    const rows = [...queue().querySelectorAll("li")].map((row) => row.querySelector("p")?.textContent);
    expect(rows).toHaveLength(100);
    expect(rows.slice(0, 2)).toEqual(["prompt-one · preset-one · running", "prompt-two · preset-two · queued"]);
    expect(queue().textContent).toContain("Queue (100)");
    expect(settled).not.toHaveBeenCalled();
    await tick();
    expect(getJob).toHaveBeenCalledTimes(100);
    expect(queue().textContent).toContain("Queue (0)");
    expect(settled).toHaveBeenCalledTimes(100);
    await tick(6000);
    expect(getJob).toHaveBeenCalledTimes(100);
    expect(settled).toHaveBeenCalledTimes(100);
  });

  it("each tick reads the active list once and reads alone only the jobs it leaves out", async () => {
    vi.mocked(listJobs).mockResolvedValueOnce([job("two", "queued"), job("one", "running"), job("three", "queued")]);
    vi.mocked(getJob).mockImplementation(async (id) => id === "three" ? job(id, "failed", { error: "boom" }) : job(id, "queued"));
    await render();
    vi.mocked(listJobs).mockClear();
    // The list settles one, moves another on, leaves a third out and names a job the panel does not hold.
    vi.mocked(listJobs).mockResolvedValueOnce([
      job("stranger", "queued"), job("two", "running"), job("one", "succeeded"),
    ]);
    await tick();
    expect(vi.mocked(listJobs).mock.calls).toEqual([[{ active: true, limit: 100 }]]);
    expect(vi.mocked(getJob).mock.calls).toEqual([["three"]]);
    expect(settled.mock.calls.map(([value]) => [value.id, value.state])).toEqual([["one", "succeeded"], ["three", "failed"]]);
    expect([...queue().querySelectorAll("li")].map((row) => row.querySelector("p")?.textContent)).toEqual([
      "prompt-two · preset-two · running",
    ]);
  });

  it("starts no read of the active list while the last one is still in flight", async () => {
    vi.mocked(listJobs).mockResolvedValueOnce([job("one", "queued")]);
    vi.mocked(getJob).mockImplementation(async (id) => job(id, "running"));
    await render();
    const slow = deferred<Job[]>();
    vi.mocked(listJobs).mockClear().mockReturnValueOnce(slow.promise);
    await tick();
    await tick(6000);
    expect(listJobs).toHaveBeenCalledTimes(1);
    await act(async () => { slow.resolve([job("one", "running")]); await Promise.resolve(); });
    await tick();
    expect(listJobs).toHaveBeenCalledTimes(2);
    expect(queue().textContent).toContain("running");
  });

  it("a list read that answers after the job started does not move it back to queued", async () => {
    vi.mocked(listJobs).mockResolvedValueOnce([job("one", "queued")]);
    await render();
    vi.mocked(listJobs).mockResolvedValueOnce([job("one", "running")]).mockResolvedValueOnce([job("one", "queued")]);
    await tick();
    expect(queue().textContent).toContain("running");
    await tick();
    expect(vi.mocked(listJobs)).toHaveBeenCalledTimes(3);
    expect(queue().textContent).toContain("running");
    expect(queue().textContent).not.toContain("queued");
  });

  it("starts no tick's read of the active list while the restore still reads it, and reads a job submitted meanwhile on its own", async () => {
    const restore = deferred<Job[]>();
    vi.mocked(listJobs).mockReturnValueOnce(restore.promise);
    vi.mocked(createJob).mockResolvedValueOnce(job("one", "queued"));
    vi.mocked(getJob).mockImplementation(async (id) => job(id, "running"));
    await render();
    await submit();
    await tick();
    await tick();
    expect(listJobs).toHaveBeenCalledTimes(1);
    expect(vi.mocked(getJob).mock.calls).toEqual([["one"], ["one"]]);
    expect(queue().textContent).toContain("running");
    await act(async () => { restore.resolve([job("two", "queued")]); await Promise.resolve(); });
    vi.mocked(getJob).mockClear();
    vi.mocked(listJobs).mockResolvedValueOnce([job("two", "queued"), job("one", "running")]);
    await tick();
    expect(listJobs).toHaveBeenCalledTimes(2);
    expect(getJob).not.toHaveBeenCalled();
    expect(queue().textContent).toContain("Queue (2)");
  });

  it("skips overlapping reads and ignores pending responses after deletion and unmount", async () => {
    const pending = deferred<Job>();
    vi.mocked(listJobs).mockResolvedValueOnce([job("one", "queued")]);
    vi.mocked(getJob).mockReturnValue(pending.promise);
    await render();
    await tick(6000);
    expect(getJob).toHaveBeenCalledTimes(1);
    await render("one");
    expect(queue().textContent).toContain("Queue (0)");
    await act(async () => pending.resolve(job("one", "succeeded")));
    expect(settled).not.toHaveBeenCalled();
    vi.mocked(createJob).mockResolvedValue(job("two", "queued"));
    await submit();
    const afterUnmount = deferred<Job>();
    vi.mocked(getJob).mockReturnValue(afterUnmount.promise);
    await tick();
    await act(async () => root.unmount());
    await act(async () => afterUnmount.resolve(job("two", "succeeded")));
    await tick(6000);
    expect(getJob).toHaveBeenCalledTimes(2);
    expect(settled).not.toHaveBeenCalled();
    root = createRoot(target);
  });

  it("limits prompt excerpts and ignores submission responses after unmount", async () => {
    vi.mocked(createJob).mockResolvedValueOnce(job("one", "queued", { inputs: { prompt: "x".repeat(120) } }));
    await render();
    await submit();
    expect(queue().querySelector("li p")?.textContent).toBe(`${"x".repeat(80)} · preset-one · queued`);
    const pending = deferred<Job>();
    vi.mocked(createJob).mockReturnValue(pending.promise);
    await submit();
    await act(async () => root.unmount());
    await act(async () => pending.resolve(job("two", "succeeded")));
    expect(settled).not.toHaveBeenCalled();
    root = createRoot(target);
  });

  it("removes a missing polled job once, reports it deleted as a cancellation does, and prevents a delayed restore from resurrecting it", async () => {
    const restore = deferred<Job[]>();
    vi.mocked(listJobs).mockReturnValueOnce(restore.promise);
    vi.mocked(createJob).mockResolvedValueOnce(job("one", "queued"));
    vi.mocked(getJob).mockRejectedValue(new ApiError(404, ["Job no longer exists."]));
    const deleted: string[] = [];
    await render(undefined, id => deleted.push(id));
    await submit();
    await tick();
    expect(queue().textContent).toContain("Queue (0)");
    // The job is dropped without a message: the gallery is told, and nothing reaches the form or the queue's notice.
    expect(target.querySelector('[role="alert"]')).toBeNull();
    // The gallery hears of it on the path cancellations use, so it drops the job's copy.
    expect(deleted).toEqual(["one"]);
    await tick(6000);
    expect(getJob).toHaveBeenCalledExactlyOnceWith("one");
    await act(async () => restore.resolve([job("one", "queued")]));
    expect(queue().textContent).toContain("Queue (0)");
    vi.mocked(createJob).mockResolvedValueOnce(job("two", "succeeded"));
    await submit();
    await tick(6000);
    expect(getJob).toHaveBeenCalledTimes(1);
    expect(target.querySelector('[role="alert"]')).toBeNull();
    expect(deleted).toEqual(["one"]);
    expect(settled).toHaveBeenCalledExactlyOnceWith(job("two", "succeeded"));
  });

  it("a failed mount restore shows one error and leaves the form usable", async () => {
    vi.mocked(listJobs).mockRejectedValue(new ApiError(503, ["Queue restore unavailable."]));
    await render();
    // One line in the queue's notice, not in the form.
    expect([...target.querySelectorAll('[role="alert"]')].map((alert) => alert.textContent)).toEqual(["Could not read the queue: Queue restore unavailable."]);
    expect(queue().querySelector('[role="alert"]')).not.toBeNull();
    expect(target.querySelector('form [role="alert"]')).toBeNull();
    expect(button().disabled).toBe(false);
    expect(queue().textContent).toContain("Queue (0)");
    // The restore is tried again on each tick, with the same line meanwhile and no read of a job nobody holds.
    await tick(6000);
    expect(listJobs).toHaveBeenCalledTimes(1 + 3);
    expect(getJob).not.toHaveBeenCalled();
    expect(target.querySelectorAll('[role="alert"]')).toHaveLength(1);
    // A job submitted meanwhile is read on its own, and the line stays until the list reads.
    vi.mocked(createJob).mockResolvedValueOnce(job("one", "queued"));
    await submit();
    expect(createJob).toHaveBeenCalledTimes(1);
    expect(queue().textContent).toContain("Queue (1)");
    expect(target.querySelectorAll('[role="alert"]')).toHaveLength(1);
    expect(button().disabled).toBe(false);
    vi.mocked(listJobs).mockResolvedValue([job("one", "queued"), job("two", "queued")]);
    vi.mocked(getJob).mockResolvedValue(job("one", "queued"));
    await tick();
    expect(target.querySelector('[role="alert"]')).toBeNull();
    expect(queue().textContent).toContain("Queue (2)");
  });

  it("polling keeps job state in the queue, not the form, and invalid seeds still block submission", async () => {
    vi.mocked(listJobs).mockResolvedValueOnce([job("one", "queued"), job("two", "queued")]);
    const first = deferred<Job>();
    const second = deferred<Job>();
    vi.mocked(getJob).mockImplementation((id) => id === "one" ? first.promise : second.promise);
    await render();
    await tick();
    await act(async () => second.resolve(job("two", "running")));
    await vi.waitFor(() => expect([...queue().querySelectorAll("li")]
      .find((row) => row.textContent?.includes("prompt-two"))?.textContent).toContain("running"));
    expect(target.querySelector('[role="status"]')).toBeNull();
    expect(queue().textContent).toContain("running");
    await act(async () => first.resolve(job("one", "running")));
    await vi.waitFor(() => expect([...queue().querySelectorAll("li")]
      .find((row) => row.textContent?.includes("prompt-one"))?.textContent).toContain("running"));
    expect(target.querySelector('[role="status"]')).toBeNull();
    expect(queue().textContent).toContain("running");
    await act(async () => {
      const input = target.querySelector<HTMLInputElement>("#seed")!;
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, "invalid");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await submit();
    await vi.waitFor(() => expect(target.querySelector('[role="alert"]')).not.toBeNull());
    expect(target.querySelector('[role="status"]')).toBeNull();
    expect(target.querySelector('[role="alert"]')).not.toBeNull();
    expect(queue().textContent).toContain("Queue (2)");
    expect(createJob).not.toHaveBeenCalled();
  });

  it("a failed read of the queue never replaces the form's error, shows one line in the queue, and goes with the next good read", async () => {
    vi.mocked(listJobs).mockResolvedValueOnce([job("one", "queued")]);
    vi.mocked(getJob).mockRejectedValue(new ApiError(503, ["Queue unavailable."]));
    await render();
    await act(async () => {
      const input = target.querySelector<HTMLInputElement>("#seed")!;
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, "invalid");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await submit();
    const formAlert = () => target.querySelector('form [role="alert"]')?.textContent;
    const validation = formAlert();
    expect(validation).toBeTruthy();
    vi.mocked(listJobs).mockRejectedValue(new ApiError(503, ["Queue unavailable."]));
    await tick();
    await tick();
    // The validation error is still the form's alone; the failed read is one line in the queue, however many ticks failed.
    expect(formAlert()).toBe(validation);
    expect([...queue().querySelectorAll('[role="alert"] > *')].map((line) => line.textContent))
      .toEqual(["Could not read the queue: Queue unavailable."]);
    vi.mocked(listJobs).mockResolvedValue([job("one", "queued")]);
    await tick();
    expect(queue().querySelector('[role="alert"]')).toBeNull();
    expect(formAlert()).toBe(validation);
  });

  it("a pending restore cannot undo deletion and a settled job adds no form status", async () => {
    const pending = deferred<Job[]>();
    vi.mocked(listJobs).mockReturnValueOnce(pending.promise);
    vi.mocked(createJob).mockResolvedValue(job("two", "succeeded"));
    await render();
    await submit();
    await render("one");
    await act(async () => pending.resolve([job("one", "queued")]));
    await vi.waitFor(() => expect(queue().textContent).toContain("Queue (0)"));
    expect(queue().textContent).toContain("Queue (0)");
    expect(target.querySelector('[role="status"]')).toBeNull();
    await render("two");
    await vi.waitFor(() => expect(settled).toHaveBeenCalledWith(job("two", "succeeded")));
    expect(target.querySelector('[role="status"]')).toBeNull();
  });
});

/** The panel in the layout, so its queue is the top bar badge's popover, which this opens. */
async function renderPopover(onJobDeleted?: (id: string) => void) {
  openCreatePanel();
  await act(async () => {
    root.render(<AppProviders><QueueProvider onJobDeleted={onJobDeleted} onJobSettled={settled}>
      <Layout gallery={<div data-testid="gallery" />}><GeneratePanel /></Layout>
    </QueueProvider></AppProviders>);
  });
  await act(async () => { await Promise.resolve(); });
  await act(async () => badge().click());
  await act(async () => {
    await vi.waitFor(() => expect(document.body.querySelector('[data-testid="queue-popover"]')).not.toBeNull());
  });
}
/** A job created `order` seconds in, so the queue lists jobs by that order. */
function ordered(id: string, order: number, state: Job["state"] = "queued"): Job {
  return job(id, state, { created_at: `2026-01-01T00:00:${String(10 + order)}Z` });
}
const badge = () => document.body.querySelector<HTMLButtonElement>('[data-testid="queue-badge"]')!;
const popover = () => document.body.querySelector<HTMLElement>('[data-testid="queue-popover"]')!;
const rowIds = () => [...popover().querySelectorAll<HTMLElement>("[data-popover-row]")].map((row) => row.dataset.popoverRow);
const buttonNamed = (label: string) =>
  [...document.body.querySelectorAll<HTMLButtonElement>("button")].find((candidate) => candidate.textContent === label);
const checkbox = (prompt: string) => document.body.querySelector<HTMLInputElement>(`input[aria-label="Select: ${prompt}"]`);
const checkboxes = () => [...popover().querySelectorAll<HTMLInputElement>('input[type="checkbox"]')].map((box) => box.getAttribute("aria-label"));
const batchDialog = () => [...document.body.querySelectorAll<HTMLElement>('[role="dialog"]')]
  .find((dialog) => dialog.textContent?.includes("queued job") || dialog.textContent?.includes("排隊中的工作嗎"));
/** A row's own Cancel generation. */
const rowCancel = (id: string) => [...popover().querySelectorAll<HTMLButtonElement>(`[data-popover-row="${id}"] button`)]
  .find((button) => button.textContent === "Cancel generation")!;
const notice = () => popover().querySelector<HTMLElement>(".studio-queue-popover__notice")!;
/** jsdom measures every box and its viewport as 0 by 0, where Mantine hides the popover and focus cannot
 * enter it; a box and a viewport keep it shown, so focus can be followed. */
function giveLayout() {
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockReturnValue(new DOMRect(10, 10, 100, 30));
  vi.spyOn(document.documentElement, "clientWidth", "get").mockReturnValue(1440);
  vi.spyOn(document.documentElement, "clientHeight", "get").mockReturnValue(900);
}
const popoverHeading = () => document.getElementById(popover().getAttribute("aria-labelledby") ?? "");
/** Presses as a pointer does, mousedown first, so a popover's outside-click handling sees it. */
async function press(label: string) {
  await act(async () => {
    const found = buttonNamed(label);
    expect(found, label).toBeDefined();
    found!.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
    found!.click();
  });
}
async function tickBox(prompt: string) {
  await act(async () => {
    const box = checkbox(prompt);
    expect(box, prompt).not.toBeNull();
    box!.click();
  });
}
/** Answers polls with each job's current state, as the api would. */
function pollStates(states: Map<string, Job>) {
  vi.mocked(getJob).mockImplementation(async (id) => {
    const current = states.get(id);
    if (current === undefined) throw new ApiError(404, ["job not found"], "job_not_found");
    return current;
  });
}

async function renderLayout() {
  openCreatePanel();
  await act(async () => {
    root.render(<AppProviders><QueueProvider onJobSettled={settled}>
      <Layout gallery={<div data-testid="gallery" />}><GeneratePanel /></Layout>
    </QueueProvider></AppProviders>);
  });
  await act(async () => { await Promise.resolve(); });
}

describe("Generation queue that cannot be read", () => {
  it("keeps one failure per source: a good list read does not clear a job's own failure, and the same failure leaves the line untouched across polls", async () => {
    // As in the browser: the list read works every tick, and the unlisted job's own request answers later, with a 500.
    // The answer comes in a step of its own, as a network answer does, so a line that a good list read had taken away
    // would be drawn again by it, and the notice would be seen to change.
    vi.mocked(listJobs).mockResolvedValueOnce([job("one", "queued"), job("two", "queued")]).mockResolvedValue([job("two", "queued")]);
    const pending: ReturnType<typeof deferred<Job>>[] = [];
    vi.mocked(getJob).mockImplementation(() => { const answer = deferred<Job>(); pending.push(answer); return answer.promise; });
    const answerWithFailure = async () => {
      const answers = pending.splice(0);
      await act(async () => { answers.forEach((answer) => answer.reject(new ApiError(500, ["History unavailable."]))); });
    };
    await renderLayout();
    await act(async () => badge().click());
    const line = () => notice().textContent;
    await tick();
    await answerWithFailure();
    expect(line()).toBe("Could not read the queue: History unavailable.");
    expect(notice().getAttribute("role")).toBe("alert");
    // Several more polls: nothing in the notice moves, the alert element included.
    const alertText = notice().firstChild;
    const changes: MutationRecord[] = [];
    const watcher = new MutationObserver((records) => changes.push(...records));
    watcher.observe(notice(), { subtree: true, childList: true, characterData: true, attributes: true });
    for (let poll = 0; poll < 3; poll += 1) {
      await tick();
      expect(line(), `after the list read of poll ${poll + 1}`).toBe("Could not read the queue: History unavailable.");
      await answerWithFailure();
    }
    watcher.takeRecords().forEach((record) => changes.push(record));
    watcher.disconnect();
    expect(changes).toEqual([]);
    expect(notice().firstChild).toBe(alertText);
    expect(line()).toBe("Could not read the queue: History unavailable.");
    expect(vi.mocked(getJob).mock.calls.length).toBeGreaterThanOrEqual(4);
    // The job's own read working is what clears it.
    await tick();
    const answers = pending.splice(0);
    await act(async () => { answers.forEach((answer) => answer.resolve(job("one", "running"))); });
    expect(line()).toBe("");
    expect(notice().getAttribute("role")).toBeNull();
  });

  it("a job's failed read goes with the job when it leaves the queue", async () => {
    vi.mocked(listJobs).mockResolvedValueOnce([job("one", "queued"), job("two", "queued")]).mockResolvedValue([job("two", "queued")]);
    vi.mocked(getJob).mockRejectedValue(new ApiError(500, ["History unavailable."]));
    await renderLayout();
    await act(async () => badge().click());
    await tick();
    expect(notice().textContent).toContain("History unavailable.");
    vi.mocked(getJob).mockRejectedValue(new ApiError(404, ["Job no longer exists."]));
    await tick();
    expect(notice().textContent).toBe("");
    expect(badge().getAttribute("aria-label")).toBe("Generation queue: 1 active job");
  });

  it("while the restore fails the badge says the queue could not be read, the popover does not claim nothing is generating, and a restore that works takes it all away", async () => {
    vi.mocked(listJobs).mockRejectedValue(new ApiError(503, ["Queue unavailable."]));
    await renderLayout();
    expect(badge().getAttribute("aria-label")).toBe("Generation queue: could not be read");
    expect(badge().hasAttribute("data-unreadable")).toBe(true);
    expect(badge().getAttribute("data-variant")).toBe("light");
    expect(badge().style.getPropertyValue("--button-bg")).toContain("red");
    // The popover is not opened for it.
    expect(badge().getAttribute("aria-expanded")).toBe("false");
    expect(popover() ?? null).toBeNull();
    await act(async () => badge().click());
    await vi.waitFor(() => expect(popover()).not.toBeNull());
    expect(popover().textContent).toContain("Could not read the queue: Queue unavailable.");
    expect(popover().textContent).not.toContain("Nothing is generating");
    await tick(); await tick();
    expect(listJobs).toHaveBeenCalledTimes(3);
    vi.mocked(listJobs).mockResolvedValue([job("one", "queued"), job("two", "queued")]);
    vi.mocked(getJob).mockImplementation(async (id) => job(id, "queued"));
    await tick();
    expect(badge().hasAttribute("data-unreadable")).toBe(false);
    expect(badge().getAttribute("aria-label")).toBe("Generation queue: 2 active jobs");
    expect(popover().textContent).not.toContain("Could not read the queue");
  });

  it("the badge reads in Traditional Chinese", async () => {
    window.localStorage.setItem(LOCALE_STORAGE_KEY, "zh-Hant");
    vi.mocked(listJobs).mockRejectedValue(new ApiError(503, ["Queue unavailable."]));
    await renderLayout();
    expect(badge().getAttribute("aria-label")).toBe("生成佇列：無法讀取");
    await act(async () => badge().click());
    await vi.waitFor(() => expect(popover()).not.toBeNull());
    expect(popover().textContent).toContain("無法讀取佇列：Queue unavailable.");
    expect(popover().textContent).not.toContain("目前沒有生成中的工作");
  });
});

describe("Generation queue batch cancel", () => {
  it("in the badge's popover every job is listed, queued rows have a checkbox named by their prompt, and the running row's column stays empty", async () => {
    const jobs = [ordered("run", 0, "running"), ordered("a", 1), ordered("b", 2), ordered("c", 3)];
    vi.mocked(listJobs).mockResolvedValueOnce(jobs);
    pollStates(new Map(jobs.map((value) => [value.id, value])));
    await renderPopover();
    // No strip above the gallery: the queue is only in the popover, which lists every job.
    expect(target.querySelector('[aria-label="Generation queue"]')).toBeNull();
    expect(rowIds()).toEqual(["run", "a", "b", "c"]);
    expect(buttonNamed("+2 more")).toBeUndefined();
    const runningColumn = popover().querySelector('[data-popover-row="run"] .studio-queue-popover__select');
    expect(runningColumn).not.toBeNull();
    expect(runningColumn!.childElementCount).toBe(0);
    expect([...popover().querySelectorAll('[data-popover-row="run"] button')].map((found) => found.textContent)).toEqual(["Details", "Cancel generation"]);
    expect(checkboxes()).toEqual(["Select: prompt-a", "Select: prompt-b", "Select: prompt-c"]);
    expect(buttonNamed("Cancel all queued (3)")).toBeDefined();
    expect(buttonNamed("Clear selection")).toBeUndefined();
    await tickBox("prompt-a");
    await tickBox("prompt-c");
    expect(buttonNamed("Cancel selected (2)")).toBeDefined();
    await press("Clear selection");
    expect(buttonNamed("Cancel selected (2)")).toBeUndefined();
    expect(buttonNamed("Clear selection")).toBeUndefined();
    expect(checkbox("prompt-a")?.checked).toBe(false);
  });

  it("offers Cancel all queued only from two queued jobs", async () => {
    vi.mocked(listJobs).mockResolvedValueOnce([ordered("run", 0, "running"), ordered("a", 1)]);
    await renderPopover();
    expect(checkboxes()).toEqual(["Select: prompt-a"]);
    expect([...popover().querySelectorAll("button")].map((found) => found.textContent)).toEqual(["Details", "Cancel generation", "Details", "Cancel generation"]);
    // With no batch control to show, the head holds the heading and the empty result line alone.
    const head = popover().querySelector(".studio-queue-popover__head")!;
    expect(head.childElementCount).toBe(2);
    expect(head.lastElementChild?.className).toContain("studio-queue-popover__notice");
    expect(head.lastElementChild?.textContent).toBe("");
  });

  it("a selected job leaves the selection when it starts running, settles or is deleted elsewhere", async () => {
    const jobs = [ordered("a", 1), ordered("b", 2), ordered("c", 3), ordered("d", 4)];
    const states = new Map(jobs.map((value) => [value.id, value]));
    vi.mocked(listJobs).mockResolvedValueOnce(jobs);
    pollStates(states);
    await renderPopover();
    for (const id of ["a", "b", "c", "d"]) await tickBox(`prompt-${id}`);
    expect(buttonNamed("Cancel selected (4)")).toBeDefined();
    states.set("a", ordered("a", 1, "running"));
    await tick();
    expect(buttonNamed("Cancel selected (3)")).toBeDefined();
    expect(checkbox("prompt-a")).toBeNull();
    states.set("b", ordered("b", 2, "succeeded"));
    states.delete("c");
    await tick();
    expect(buttonNamed("Cancel selected (1)")).toBeDefined();
    // Queued again by a stale answer, it does not come back selected.
    states.set("a", ordered("a", 1));
    await tick();
    expect(checkbox("prompt-a")?.checked).toBe(false);
    expect(buttonNamed("Cancel selected (1)")).toBeDefined();
  });

  it("Cancel selected confirms with the count over the open popover, Keep jobs deletes nothing, and confirming deletes one job after another while queued only", async () => {
    const jobs = [ordered("run", 0, "running"), ordered("a", 1), ordered("b", 2), ordered("c", 3)];
    vi.mocked(listJobs).mockResolvedValueOnce(jobs);
    pollStates(new Map(jobs.map((value) => [value.id, value])));
    const deleted: string[] = [];
    await renderPopover((id) => deleted.push(id));
    await tickBox("prompt-a");
    await tickBox("prompt-c");
    await press("Cancel selected (2)");
    expect(batchDialog()?.textContent).toContain("Cancel 2 queued jobs? They will be deleted.");
    expect(batchDialog()?.querySelector('button[aria-label="Close"]')).not.toBeNull();
    expectConfirmLayout(batchDialog(), { safe: "Keep jobs", confirm: "Cancel and delete", destructive: true });
    // The confirmation lies above the popover, which stays open beneath it.
    const modalLayer = Number((batchDialog()!.closest<HTMLElement>(".mantine-Modal-root")!).style.getPropertyValue("--mb-z-index"));
    expect(modalLayer).toBeGreaterThan(Number(popover().style.zIndex));
    expect(badge().getAttribute("aria-expanded")).toBe("true");
    await press("Keep jobs");
    expect(batchDialog()).toBeUndefined();
    expect(badge().getAttribute("aria-expanded")).toBe("true");
    expect(deleteJob).not.toHaveBeenCalled();
    const first = deferred<void>();
    const second = deferred<void>();
    vi.mocked(deleteJob).mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
    await press("Cancel selected (2)");
    await press("Cancel and delete");
    expect(vi.mocked(deleteJob).mock.calls).toEqual([["a", { onlyIfQueued: true }]]);
    await act(async () => first.resolve());
    expect(vi.mocked(deleteJob).mock.calls).toEqual([["a", { onlyIfQueued: true }], ["c", { onlyIfQueued: true }]]);
    expect(deleted).toEqual(["a"]);
    await act(async () => second.resolve());
    expect(deleted).toEqual(["a", "c"]);
    expect(batchDialog()).toBeUndefined();
    expect(badge().getAttribute("aria-expanded")).toBe("true");
    expect(rowIds()).toEqual(["run", "b"]);
    expect(badge().getAttribute("aria-label")).toBe("Generation queue: 2 active jobs");
    // A batch that fully succeeds still says how many jobs it cancelled, in the popover.
    expect(notice().textContent).toBe("2 jobs were cancelled");
    expect(target.querySelector('[role="alert"]')).toBeNull();
    // A later poll or restore that still lists them does not bring them back.
    await tick();
    expect(rowIds()).toEqual(["run", "b"]);
  });

  it("Cancel all queued takes every queued job and never the running one", async () => {
    const jobs = [ordered("run", 0, "running"), ordered("a", 1), ordered("b", 2), ordered("c", 3)];
    vi.mocked(listJobs).mockResolvedValueOnce(jobs);
    vi.mocked(deleteJob).mockResolvedValue(undefined);
    await renderPopover();
    await press("Cancel all queued (3)");
    expect(batchDialog()?.textContent).toContain("Cancel 3 queued jobs? They will be deleted.");
    await press("Cancel and delete");
    expect(vi.mocked(deleteJob).mock.calls).toEqual([
      ["a", { onlyIfQueued: true }], ["b", { onlyIfQueued: true }], ["c", { onlyIfQueued: true }],
    ]);
    expect(rowIds()).toEqual(["run"]);
    expect(popover().textContent).toContain("prompt-run");
    expect(notice().textContent).toBe("3 jobs were cancelled");
  });

  it("a batch that cancels one job says so in the singular, and one that cancels nothing says nothing", async () => {
    const jobs = [ordered("run", 0, "running"), ordered("a", 1), ordered("b", 2)];
    const states = new Map(jobs.map((value) => [value.id, value]));
    vi.mocked(listJobs).mockResolvedValueOnce(jobs);
    pollStates(states);
    vi.mocked(deleteJob).mockResolvedValue(undefined);
    await renderPopover();
    await tickBox("prompt-a");
    await press("Cancel selected (1)");
    await press("Cancel and delete");
    expect(notice().textContent).toBe("1 job was cancelled");
    // A batch whose jobs have all gone another way before it starts has nothing to report.
    vi.mocked(deleteJob).mockClear();
    await tickBox("prompt-b");
    await press("Cancel selected (1)");
    states.delete("b");
    await tick();
    await press("Cancel and delete");
    expect(deleteJob).not.toHaveBeenCalled();
    expect(notice().textContent).toBe("");
  });

  it("the job set is fixed when the confirmation opens", async () => {
    const jobs = [ordered("a", 1), ordered("b", 2)];
    vi.mocked(listJobs).mockResolvedValueOnce(jobs);
    const states = new Map(jobs.map((value) => [value.id, value]));
    pollStates(states);
    vi.mocked(deleteJob).mockResolvedValue(undefined);
    await renderPopover();
    await press("Cancel all queued (2)");
    vi.mocked(createJob).mockResolvedValue(ordered("new", 3));
    await submit();
    expect(rowIds()).toEqual(["a", "b", "new"]);
    expect(batchDialog()?.textContent).toContain("Cancel 2 queued jobs?");
    await press("Cancel and delete");
    expect(vi.mocked(deleteJob).mock.calls.map(([id]) => id)).toEqual(["a", "b"]);
    expect(rowIds()).toEqual(["new"]);
  });

  it("a job no longer queued is kept and reported, a 404 counts as done, and another error is shown while the rest continue", async () => {
    const jobs = [ordered("a", 1), ordered("b", 2), ordered("c", 3), ordered("d", 4), ordered("e", 5), ordered("f", 6)];
    const states = new Map(jobs.map((value) => [value.id, value]));
    vi.mocked(listJobs).mockResolvedValueOnce(jobs);
    pollStates(states);
    const deleted: string[] = [];
    const started = new Set(["a"]);
    const failing = new Set(["c", "f"]);
    vi.mocked(deleteJob).mockImplementation(async (id) => {
      if (started.has(id)) {
        states.set(id, { ...states.get(id)!, state: "running" });
        throw new ApiError(409, ["not queued"], "job_not_queued");
      }
      if (id === "b") throw new ApiError(404, ["job not found"], "job_not_found");
      if (failing.has(id)) throw new ApiError(503, ["backend unavailable; the job was kept"]);
    });
    await renderPopover((id) => deleted.push(id));
    await press("Cancel all queued (6)");
    await press("Cancel and delete");
    expect(vi.mocked(deleteJob).mock.calls.map(([id]) => id)).toEqual(["a", "b", "c", "d", "e", "f"]);
    expect(deleted).toEqual(["b", "d", "e"]);
    // The count, then a line for each job the api refused, in one red alert; nothing goes to the form, which only submits.
    expect(notice().getAttribute("role")).toBe("alert");
    expect(notice().hasAttribute("aria-live")).toBe(false);
    expect([...notice().children].map((line) => line.textContent)).toEqual([
      "3 jobs were cancelled; 1 was no longer queued and was kept; 2 could not be cancelled.",
      "Could not cancel “prompt-c” (preset-c): backend unavailable; the job was kept",
      "Could not cancel “prompt-f” (preset-f): backend unavailable; the job was kept",
    ]);
    expect(target.querySelector('form [role="alert"]')).toBeNull();
    expect(rowIds()).toEqual(["a", "c", "f"]);

    vi.mocked(deleteJob).mockClear();
    failing.clear();
    started.add("c");
    await press("Cancel all queued (2)");
    await press("Cancel and delete");
    expect(vi.mocked(deleteJob).mock.calls.map(([id]) => id)).toEqual(["c", "f"]);
    expect(notice().textContent).toBe("1 job was cancelled; 1 was no longer queued and was kept.");
  });

  it("a job the api kept as no longer queued leaves the selection and shows its state at once, even when it cannot be read again", async () => {
    const jobs = [ordered("a", 1), ordered("b", 2), ordered("c", 3)];
    const states = new Map(jobs.map((value) => [value.id, value]));
    vi.mocked(listJobs).mockResolvedValueOnce(jobs);
    pollStates(states);
    vi.mocked(deleteJob).mockImplementation(async (id) => {
      if (id === "a") {
        states.set("a", ordered("a", 1, "running"));
        throw new ApiError(409, ["not queued"], "job_not_queued");
      }
    });
    await renderPopover();
    await tickBox("prompt-a");
    await tickBox("prompt-b");
    await press("Cancel selected (2)");
    await press("Cancel and delete");
    expect(vi.mocked(getJob).mock.calls.map(([id]) => id)).toEqual(["a"]);
    expect(popover().querySelector('[data-popover-row="a"] input')).toBeNull();
    expect(popover().querySelector('[data-popover-row="a"]')?.textContent).toContain("running");
    expect(buttonNamed("Cancel selected (1)")).toBeUndefined();
    expect([...popover().querySelectorAll("button")].some((found) => /^Cancel (selected|all queued)/.test(found.textContent ?? ""))).toBe(false);

    // When the job cannot be read again, it still leaves the selection.
    vi.mocked(getJob).mockRejectedValue(new TypeError("Failed to fetch"));
    vi.mocked(deleteJob).mockReset();
    vi.mocked(deleteJob).mockRejectedValueOnce(new ApiError(409, ["not queued"], "job_not_queued"));
    vi.mocked(listJobs).mockResolvedValueOnce([ordered("x", 1), ordered("y", 2)]);
    await act(async () => root.unmount());
    root = createRoot(target);
    await renderPopover();
    await tickBox("prompt-x");
    await press("Cancel selected (1)");
    await press("Cancel and delete");
    expect(checkbox("prompt-x")?.checked).toBe(false);
    expect(buttonNamed("Cancel selected (1)")).toBeUndefined();
    expect(buttonNamed("Cancel all queued (2)")).toBeDefined();
  });

  it("a job deleted another way while a batch runs is not sent again", async () => {
    const jobs = [ordered("a", 1), ordered("b", 2)];
    const states = new Map(jobs.map((value) => [value.id, value]));
    vi.mocked(listJobs).mockResolvedValueOnce(jobs);
    pollStates(states);
    const first = deferred<void>();
    vi.mocked(deleteJob).mockReturnValueOnce(first.promise).mockResolvedValue(undefined);
    const deleted: string[] = [];
    await renderPopover((id) => deleted.push(id));
    await press("Cancel all queued (2)");
    await press("Cancel and delete");
    // A poll finds b gone while a's request is still under way.
    states.delete("b");
    await tick();
    expect(popover().textContent).not.toContain("prompt-b");
    await act(async () => first.resolve());
    expect(vi.mocked(deleteJob).mock.calls.map(([id]) => id)).toEqual(["a"]);
    // The poll reports b deleted, as it reports any job it finds gone; the batch reports a.
    expect(deleted).toEqual(["b", "a"]);
  });

  it("names at most three failed jobs, then counts the rest, in one red alert with the batch result", async () => {
    const jobs = ["a", "b", "c", "d", "e"].map((id, index) => ordered(id, index + 1));
    vi.mocked(listJobs).mockResolvedValueOnce(jobs);
    pollStates(new Map(jobs.map((value) => [value.id, value])));
    vi.mocked(deleteJob).mockImplementation(async (id) => { throw new ApiError(503, [`refused ${id}`]); });
    await renderPopover();
    await press("Cancel all queued (5)");
    await press("Cancel and delete");
    const lines = [...notice().children].map((line) => line.textContent);
    expect(lines).toEqual([
      "0 jobs were cancelled; 5 could not be cancelled.",
      "Could not cancel “prompt-a” (preset-a): refused a",
      "Could not cancel “prompt-b” (preset-b): refused b",
      "Could not cancel “prompt-c” (preset-c): refused c",
      "and 2 more",
    ]);
    expect(notice().getAttribute("role")).toBe("alert");
    expect([...notice().children].every((line) => line.className.includes("mantine-Text-root"))).toBe(true);
    // Nothing is written to the form, which only submits.
    expect(target.querySelector('form [role="alert"]')).toBeNull();
    expect(rowIds()).toEqual(["a", "b", "c", "d", "e"]);
  });

  it("says how many more failed jobs there are in Traditional Chinese", async () => {
    window.localStorage.setItem(LOCALE_STORAGE_KEY, "zh-Hant");
    const jobs = ["a", "b", "c", "d"].map((id, index) => ordered(id, index + 1));
    vi.mocked(listJobs).mockResolvedValueOnce(jobs);
    pollStates(new Map(jobs.map((value) => [value.id, value])));
    vi.mocked(deleteJob).mockImplementation(async (id) => { throw new ApiError(503, [`refused ${id}`]); });
    await renderPopover();
    await press("取消全部排隊中（4）");
    await press("取消並刪除");
    const lines = [...notice().children].map((line) => line.textContent);
    expect(lines.slice(1)).toEqual([
      "無法取消工作「prompt-a」（preset-a）：refused a",
      "無法取消工作「prompt-b」（preset-b）：refused b",
      "無法取消工作「prompt-c」（preset-c）：refused c",
      "另有 1 個",
    ]);
    window.localStorage.removeItem(LOCALE_STORAGE_KEY);
  });

  it("a batch result older than a single cancel is not shown again once that cancel works", async () => {
    const jobs = [ordered("run", 0, "running"), ordered("a", 1), ordered("b", 2)];
    const states = new Map(jobs.map((value) => [value.id, value]));
    vi.mocked(listJobs).mockResolvedValueOnce(jobs);
    pollStates(states);
    let refuse = true;
    vi.mocked(deleteJob).mockImplementation(async (id) => { if (id === "b" && refuse) throw new ApiError(503, ["refused b"]); });
    await renderPopover();
    await press("Cancel all queued (2)");
    await press("Cancel and delete");
    expect(notice().children[0]?.textContent).toBe("1 job was cancelled; 1 could not be cancelled.");
    // b is cancelled by itself and fails again: the batch’s count goes, the new failure stands alone.
    await act(async () => rowCancel("b").click());
    await press("Cancel and delete");
    await act(async () => { await vi.waitFor(() => expect(popover()).not.toBeNull()); });
    expect([...notice().children].map((line) => line.textContent)).toEqual(["Could not cancel “prompt-b” (preset-b): refused b"]);
    // It works the next time, and reopening the popover shows no result at all.
    refuse = false;
    await act(async () => rowCancel("b").click());
    await press("Cancel and delete");
    await act(async () => badge().click());
    await act(async () => { await vi.waitFor(() => expect(popover()).not.toBeNull()); });
    expect(rowIds()).toEqual(["run"]);
    expect(notice().textContent).toBe("");
    expect(notice().getAttribute("role")).toBeNull();
  });

  it("a failed cancel’s line goes when its job leaves the queue by finishing", async () => {
    const jobs = [ordered("a", 1), ordered("b", 2)];
    const states = new Map(jobs.map((value) => [value.id, value]));
    vi.mocked(listJobs).mockResolvedValueOnce(jobs);
    pollStates(states);
    vi.mocked(deleteJob).mockImplementation(async () => { throw new ApiError(503, ["refused"]); });
    await renderPopover();
    await act(async () => rowCancel("a").click());
    await press("Cancel and delete");
    await act(async () => { await vi.waitFor(() => expect(popover()).not.toBeNull()); });
    expect(notice().textContent).toBe("Could not cancel “prompt-a” (preset-a): refused");
    // The job finishes meanwhile: its line has nothing left to explain, and the other job stays.
    states.set("a", ordered("a", 1, "succeeded"));
    await tick();
    expect(rowIds()).toEqual(["b"]);
    expect(notice().textContent).toBe("");
    expect(notice().getAttribute("role")).toBeNull();
  });

  it("a batch that ends after the queue has emptied shows no result line", async () => {
    const jobs = [ordered("a", 1), ordered("b", 2)];
    const states = new Map(jobs.map((value) => [value.id, value]));
    vi.mocked(listJobs).mockResolvedValueOnce(jobs);
    pollStates(states);
    let failSecond!: (error: unknown) => void;
    const second = new Promise<void>((_resolve, reject) => { failSecond = reject; });
    vi.mocked(deleteJob).mockImplementation(async (id) => {
      if (id === "a") {
        states.set("a", ordered("a", 1, "running"));
        throw new ApiError(409, ["not queued"], "job_not_queued");
      }
      return second;
    });
    await render();
    await act(async () => { await Promise.resolve(); });
    const line = () => queue().querySelector('[aria-live="polite"]')!;
    await press("Cancel all queued (2)");
    await press("Cancel and delete");
    expect(vi.mocked(deleteJob).mock.calls.map(([id]) => id)).toEqual(["a", "b"]);
    // While b's request is under way, a finishes and a poll finds b gone.
    states.set("a", ordered("a", 1, "succeeded"));
    states.delete("b");
    await tick();
    expect(queue().textContent).toContain("Queue (0)");
    // b's request then fails, but b has left the queue, so there is no line to explain and no alert at all.
    await act(async () => failSecond(new ApiError(503, ["backend unavailable; the job was kept"])));
    expect(queue().querySelector('[role="alert"]')).toBeNull();
    expect(line().textContent).toBe("");
  });

  it("unmounting while a kept job is read again sends no further job", async () => {
    const jobs = [ordered("a", 1), ordered("b", 2)];
    vi.mocked(listJobs).mockResolvedValueOnce(jobs);
    const reread = deferred<Job>();
    vi.mocked(getJob).mockReturnValue(reread.promise);
    vi.mocked(deleteJob).mockImplementation(async (id) => {
      if (id === "a") throw new ApiError(409, ["not queued"], "job_not_queued");
    });
    const deleted: string[] = [];
    await renderPopover((id) => deleted.push(id));
    await press("Cancel all queued (2)");
    await press("Cancel and delete");
    expect(vi.mocked(getJob).mock.calls.map(([id]) => id)).toEqual(["a"]);
    await act(async () => root.unmount());
    await act(async () => reread.resolve(ordered("a", 1, "running")));
    expect(vi.mocked(deleteJob).mock.calls.map(([id]) => id)).toEqual(["a"]);
    expect(deleted).toEqual([]);
    root = createRoot(target);
  });

  it("the result line shows in the popover, which the batch leaves open, until the next batch or until the queue has no job left", async () => {
    const jobs = [ordered("a", 1), ordered("b", 2)];
    const states = new Map(jobs.map((value) => [value.id, value]));
    vi.mocked(listJobs).mockResolvedValueOnce(jobs);
    pollStates(states);
    vi.mocked(deleteJob).mockImplementation(async (id) => {
      if (id === "a") {
        states.set("a", ordered("a", 1, "running"));
        throw new ApiError(409, ["not queued"], "job_not_queued");
      }
    });
    await renderPopover();
    await press("Cancel all queued (2)");
    await press("Cancel and delete");
    expect(badge().getAttribute("aria-expanded")).toBe("true");
    expect(notice().textContent).toBe("1 job was cancelled; 1 was no longer queued and was kept.");
    expect(notice().getAttribute("aria-live")).toBe("polite");
    await tick();
    expect(notice().textContent).toBe("1 job was cancelled; 1 was no longer queued and was kept.");
    // Closed and opened again, the popover still says it.
    await act(async () => badge().click());
    expect(badge().getAttribute("aria-expanded")).toBe("false");
    await act(async () => badge().click());
    await act(async () => {
      await vi.waitFor(() => expect(document.body.querySelector('[data-testid="queue-popover"]')).not.toBeNull());
    });
    expect(notice().textContent).toBe("1 job was cancelled; 1 was no longer queued and was kept.");
    states.set("a", ordered("a", 1, "succeeded"));
    await tick();
    expect(rowIds()).toEqual([]);
    expect(notice().textContent).toBe("");
  });

  it("a second batch takes the first batch's result line away as it starts", async () => {
    const jobs = [ordered("a", 1), ordered("b", 2), ordered("c", 3), ordered("d", 4)];
    const states = new Map(jobs.map((value) => [value.id, value]));
    vi.mocked(listJobs).mockResolvedValueOnce(jobs);
    pollStates(states);
    vi.mocked(deleteJob).mockImplementation(async (id) => {
      if (id === "a") {
        states.set("a", ordered("a", 1, "running"));
        throw new ApiError(409, ["not queued"], "job_not_queued");
      }
    });
    await renderPopover();
    await tickBox("prompt-a");
    await tickBox("prompt-b");
    await press("Cancel selected (2)");
    await press("Cancel and delete");
    expect(notice().textContent).toBe("1 job was cancelled; 1 was no longer queued and was kept.");
    // The running job keeps the queue from emptying, so only the next batch can take the line away.
    const pending = deferred<void>();
    vi.mocked(deleteJob).mockReset();
    vi.mocked(deleteJob).mockReturnValueOnce(pending.promise).mockResolvedValue(undefined);
    await press("Cancel all queued (2)");
    await press("Cancel and delete");
    expect(vi.mocked(deleteJob).mock.calls.map(([id]) => id)).toEqual(["c"]);
    expect(notice().textContent).toBe("");
    await act(async () => pending.resolve());
    expect(rowIds()).toEqual(["a"]);
    expect(notice().textContent).toBe("2 jobs were cancelled");
  });

  it("while a batch runs the confirmation is busy and every row Cancel, batch button and checkbox is disabled, and unmounting stops it", async () => {
    const jobs = [ordered("run", 0, "running"), ordered("a", 1), ordered("b", 2)];
    vi.mocked(listJobs).mockResolvedValueOnce(jobs);
    const first = deferred<void>();
    vi.mocked(deleteJob).mockReturnValueOnce(first.promise).mockResolvedValue(undefined);
    const deleted: string[] = [];
    await renderPopover((id) => deleted.push(id));
    await tickBox("prompt-a");
    await press("Cancel all queued (2)");
    await press("Cancel and delete");
    const dialogButtons = [...batchDialog()!.querySelectorAll<HTMLButtonElement>("button")]
      .filter((found) => found.textContent === "Keep jobs" || found.textContent === "Cancel and delete");
    expect(dialogButtons.map((found) => found.disabled)).toEqual([true, true]);
    expect(buttonNamed("Cancel and delete")?.getAttribute("data-loading")).toBe("true");
    // Expanding a row changes nothing a batch is doing, so the details buttons stay available.
    expect([...popover().querySelectorAll("button")].map((found) => [found.textContent, found.disabled])).toEqual([
      ["Cancel selected (1)", true], ["Clear selection", true], ["Cancel all queued (2)", true],
      ["Details", false], ["Cancel generation", true], ["Details", false], ["Cancel generation", true], ["Details", false], ["Cancel generation", true],
    ]);
    expect(checkbox("prompt-a")?.disabled).toBe(true);
    await act(async () => root.unmount());
    await act(async () => first.resolve());
    expect(vi.mocked(deleteJob).mock.calls.map(([id]) => id)).toEqual(["a"]);
    expect(deleted).toEqual([]);
    root = createRoot(target);
  });

  it("closing returns focus to the control that opened it, or to the popover's heading once that control has gone", async () => {
    const jobs = [ordered("run", 0, "running"), ordered("a", 1), ordered("b", 2), ordered("c", 3)];
    const states = new Map(jobs.map((value) => [value.id, value]));
    vi.mocked(listJobs).mockResolvedValueOnce(jobs);
    pollStates(states);
    vi.mocked(deleteJob).mockResolvedValue(undefined);
    giveLayout();
    await renderPopover();
    expect(popover().style.display).not.toBe("none");
    await press("Cancel all queued (3)");
    await press("Keep jobs");
    expect(document.activeElement).toBe(buttonNamed("Cancel all queued (3)"));
    await tickBox("prompt-a");
    await press("Cancel selected (1)");
    await press("Cancel and delete");
    expect(buttonNamed("Cancel selected (1)")).toBeUndefined();
    expect(document.activeElement).toBe(popoverHeading());
    expect(popoverHeading()?.textContent).toBe("Active jobs");
    vi.restoreAllMocks();
  });

  it("Clear selection, and a focused checkbox whose job leaves the queue, hand focus to the popover's heading", async () => {
    const jobs = [ordered("a", 1), ordered("b", 2), ordered("c", 3)];
    const states = new Map(jobs.map((value) => [value.id, value]));
    vi.mocked(listJobs).mockResolvedValueOnce(jobs);
    pollStates(states);
    giveLayout();
    await renderPopover();
    await tickBox("prompt-a");
    // A press focuses the button it lands on, which then leaves with the selection.
    await act(async () => buttonNamed("Clear selection")!.focus());
    await press("Clear selection");
    expect(buttonNamed("Clear selection")).toBeUndefined();
    expect(document.activeElement).toBe(popoverHeading());

    // The checkbox of a job that starts goes, and so does the one of a job that settles.
    await act(async () => checkbox("prompt-b")!.focus());
    expect(document.activeElement).toBe(checkbox("prompt-b"));
    states.set("b", ordered("b", 2, "running"));
    await tick();
    expect(checkbox("prompt-b")).toBeNull();
    expect(document.activeElement).toBe(popoverHeading());
    await act(async () => checkbox("prompt-c")!.focus());
    states.set("c", ordered("c", 3, "succeeded"));
    await tick();
    expect(checkbox("prompt-c")).toBeNull();
    expect(document.activeElement).toBe(popoverHeading());
    vi.restoreAllMocks();
  });

  it("a batch control that leaves while its batch runs leaves focus where it was, so Escape cannot close the popover under the confirmation", async () => {
    const jobs = [ordered("run", 0, "running"), ordered("a", 1), ordered("b", 2)];
    const states = new Map(jobs.map((value) => [value.id, value]));
    vi.mocked(listJobs).mockResolvedValueOnce(jobs);
    pollStates(states);
    const first = deferred<void>();
    let keepSecond!: (error: unknown) => void;
    const second = new Promise<void>((_resolve, reject) => { keepSecond = reject; });
    vi.mocked(deleteJob).mockReturnValueOnce(first.promise).mockReturnValueOnce(second);
    giveLayout();
    await renderPopover();
    // A press focuses the button it lands on.
    await act(async () => buttonNamed("Cancel all queued (2)")!.focus());
    await press("Cancel all queued (2)");
    await press("Cancel and delete");
    // a goes, so one queued job is left and Cancel all queued leaves while b's request runs.
    await act(async () => first.resolve());
    expect(buttonNamed("Cancel all queued (2)")).toBeUndefined();
    expect(batchDialog()).toBeDefined();
    expect(document.activeElement).not.toBe(popoverHeading());
    await act(async () => {
      (document.activeElement ?? document.body).dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    });
    expect(badge().getAttribute("aria-expanded")).toBe("true");
    // The api keeps b; the batch ends with the popover open, its line shown and focus on its heading.
    states.set("b", ordered("b", 2, "running"));
    await act(async () => keepSecond(new ApiError(409, ["not queued"], "job_not_queued")));
    expect(batchDialog()).toBeUndefined();
    expect(badge().getAttribute("aria-expanded")).toBe("true");
    expect(notice().textContent).toBe("1 job was cancelled; 1 was no longer queued and was kept.");
    expect(document.activeElement).toBe(popoverHeading());
    vi.restoreAllMocks();
  });

  it("the batch controls, confirmation and result read in Traditional Chinese", async () => {
    window.localStorage.setItem(LOCALE_STORAGE_KEY, "zh-Hant");
    const jobs = [ordered("run", 0, "running"), ordered("a", 1), ordered("b", 2), ordered("c", 3)];
    vi.mocked(listJobs).mockResolvedValueOnce(jobs);
    vi.mocked(getJob).mockResolvedValue(ordered("a", 1, "running"));
    vi.mocked(deleteJob).mockImplementation(async (id) => {
      if (id === "a") throw new ApiError(409, ["not queued"], "job_not_queued");
      if (id === "c") throw new ApiError(503, ["backend unavailable; the job was kept"]);
    });
    await renderPopover();
    const zhPopover = popover();
    expect(document.getElementById(zhPopover.getAttribute("aria-labelledby") ?? "")?.textContent).toBe("進行中的工作");
    expect([...zhPopover.querySelectorAll('input[type="checkbox"]')].map((box) => box.getAttribute("aria-label")))
      .toEqual(["選取：prompt-a", "選取：prompt-b", "選取：prompt-c"]);
    expect(buttonNamed("取消全部排隊中（3）")).toBeDefined();
    await act(async () => zhPopover.querySelector<HTMLInputElement>('input[aria-label="選取：prompt-a"]')!.click());
    expect(buttonNamed("取消所選工作（1）")).toBeDefined();
    expect(buttonNamed("清除選取")).toBeDefined();
    await press("取消全部排隊中（3）");
    const dialog = batchDialog()!;
    expect(dialog.textContent).toContain("要取消 3 個排隊中的工作嗎？工作會被刪除。");
    expect(dialog.textContent).toContain("保留工作");
    expect(dialog.querySelector('button[aria-label="關閉"]')).not.toBeNull();
    await press("取消並刪除");
    expect([...zhPopover.querySelector(".studio-queue-popover__notice")!.children].map((line) => line.textContent)).toEqual([
      "已取消 1 個工作，1 個已不在排隊中而保留，有 1 個工作無法取消。",
      "無法取消工作「prompt-c」（preset-c）：backend unavailable; the job was kept",
    ]);
    expect(zhPopover.textContent).not.toMatch(/Cancel|Select|queued|running/);
    window.localStorage.removeItem(LOCALE_STORAGE_KEY);
  });

  it("names one job in the singular and the inline queue offers the same controls", async () => {
    vi.mocked(listJobs).mockResolvedValueOnce([ordered("run", 0, "running"), ordered("a", 1), ordered("b", 2)]);
    vi.mocked(deleteJob).mockResolvedValue(undefined);
    await render();
    await act(async () => { await Promise.resolve(); });
    const inline = queue() as HTMLElement;
    expect([...inline.querySelectorAll('input[type="checkbox"]')].map((box) => box.getAttribute("aria-label")))
      .toEqual(["Select: prompt-a", "Select: prompt-b"]);
    expect(inline.querySelectorAll("li")[0]!.querySelector("input")).toBeNull();
    await tickBox("prompt-b");
    await press("Cancel selected (1)");
    expect(batchDialog()?.textContent).toContain("Cancel 1 queued job? It will be deleted.");
    await press("Cancel and delete");
    expect(vi.mocked(deleteJob).mock.calls).toEqual([["b", { onlyIfQueued: true }]]);
    expect(document.activeElement).toBe(inline.querySelector("h3"));
    expect(inline.textContent).toContain("Queue (2)");
  });
});
