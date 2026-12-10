import { act, Profiler, type ComponentProps } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Job } from "../api/client";
import { makeJob } from "../test-factories";
import { AppProviders } from "../theme";
import App from "../App";
import GeneratePanel from "./GeneratePanel";
import Layout from "./shell/Layout";
import { QueueProvider } from "./queue/QueueProvider";

// How much a polling tick of a long queue renders. The queue's popover rows are counted where they are
// drawn, by their checkbox slot.
let rowRenders = 0;
vi.mock("./queue/GenerationQueueBatch", async (original) => {
  const module = await original<typeof import("./queue/GenerationQueueBatch")>();
  const Real = module.QueueSelectBox;
  return { ...module, QueueSelectBox: (props: ComponentProps<typeof Real>) => { rowRenders += 1; return <Real {...props} />; } };
});

// How many times the Create form renders: its prompt field is drawn on each render of the form. A Profiler would
// not do, since React does not report a commit that a context change drives under it.
let promptFieldRenders = 0;
vi.mock("./generate/PromptField", async (original) => {
  const module = await original<typeof import("./generate/PromptField")>();
  const Real = module.PromptField;
  return { ...module, PromptField: (props: ComponentProps<typeof Real>) => { promptFieldRenders += 1; return <Real {...props} />; } };
});

Object.defineProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT", { configurable: true, value: true });

const COUNT = 60;
const PRESET = {
  rating: {}, license: "x", source_url: "https://example.test/p", name: "preset-one", model: "preset-one.safetensors",
  workflow: "txt2img", style_tags: [], negative_tags: [], params: { steps: 25, cfg: 7, width: 1024, height: 1024 },
  size: { width: { default: 1024, min: 64, max: 2048 }, height: { default: 1024, min: 64, max: 2048 } }, default: true,
};

let active: Job[] = [];
const finished = new Map<string, Job>();
function answer(body: unknown): Response {
  // A fresh object graph per answer, as a parsed response is.
  return { ok: true, status: 200, json: async () => JSON.parse(JSON.stringify(body)) } as Response;
}
async function serve(input: RequestInfo | URL): Promise<Response> {
  const url = new URL(String(input), "http://api.test");
  if (url.pathname === "/presets") return answer([PRESET]);
  if (url.pathname === "/jobs") {
    if (url.searchParams.get("active") !== "true") return answer([]);
    const limit = Number(url.searchParams.get("limit")) || 100;
    const before = url.searchParams.get("before");
    const from = before === null ? 0 : active.findIndex((job) => job.id === before) + 1;
    return answer(active.slice(from, from + limit));
  }
  const one = /^\/jobs\/([^/]+)$/.exec(url.pathname);
  if (one) return answer(active.find((job) => job.id === one[1]) ?? finished.get(one[1]!));
  return answer([]);
}

/** Newest first, as the api lists; the oldest runs, the rest wait. */
function queue(count: number): Job[] {
  return Array.from({ length: count }, (_, index) => {
    const n = count - index;
    return makeJob({
      id: `job-${String(n).padStart(3, "0")}`,
      state: n === 1 ? "running" : "queued",
      created_at: new Date(Date.UTC(2026, 0, 1, 0, 0, n)).toISOString(),
      updated_at: "2026-01-01T00:00:00Z",
      preset: "preset-one",
      inputs: { prompt: `prompt ${n}`, seed: n },
    });
  });
}

/** The running job succeeds and the next oldest starts, as in a queue that is being worked through. */
function workOneOff() {
  const oldest = active[active.length - 1]!;
  active = active.slice(0, -1);
  finished.set(oldest.id, { ...oldest, state: "succeeded", updated_at: "2026-01-01T00:01:00Z" });
  const next = active[active.length - 1]!;
  active[active.length - 1] = { ...next, state: "running", updated_at: "2026-01-01T00:01:00Z" };
}

let appCommits = 0;
let root: Root;
let target: HTMLDivElement;
beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "setTimeout", "clearTimeout"] });
  vi.stubGlobal("fetch", vi.fn(serve));
  vi.stubGlobal("crypto", { randomUUID: () => "key" });
  active = queue(COUNT);
  finished.clear();
  target = document.createElement("div");
  document.body.append(target);
  root = createRoot(target);
  await act(async () => {
    root.render(<AppProviders><Profiler id="app" onRender={() => { appCommits += 1; }}><App /></Profiler></AppProviders>);
  });
  // The restore of the active jobs, and the first tick that reads them again.
  await act(async () => { await vi.advanceTimersByTimeAsync(100); });
  await act(async () => { await vi.advanceTimersByTimeAsync(2000); });
  appCommits = 0;
  rowRenders = 0;
});
afterEach(async () => {
  await act(async () => root.unmount());
  target.remove();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

async function tick() {
  await act(async () => { await vi.advanceTimersByTimeAsync(2000); });
}
const openPopover = async () => {
  await act(async () => { document.querySelector<HTMLElement>('[data-testid="queue-badge"]')!.click(); });
  await act(async () => { await vi.advanceTimersByTimeAsync(400); });
};

describe("a polling tick of a long queue", () => {
  it("that changed nothing renders nothing, with the popover closed or open", async () => {
    await tick(); await tick();
    expect(appCommits).toBe(0);
    await openPopover();
    expect(document.querySelectorAll("[data-popover-row]")).toHaveLength(COUNT);
    appCommits = 0;
    await tick(); await tick();
    expect(appCommits).toBe(0);
  });

  it("that changed nothing renders nothing with a row of the popover expanded, and expanding a row renders that row alone", async () => {
    await openPopover();
    rowRenders = 0;
    const toggle = document.querySelector<HTMLElement>('[data-popover-row="job-010"] button[aria-expanded]')!;
    await act(async () => { toggle.click(); });
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    expect(document.querySelector('[data-popover-row="job-010"]')!.textContent).toContain("Prompt: prompt 10");
    expect(rowRenders).toBeLessThan(COUNT / 4);
    appCommits = 0;
    await tick(); await tick();
    expect(appCommits).toBe(0);
  });

  it("that moved one job on renders that job's row, not the whole queue", async () => {
    await openPopover();
    rowRenders = 0;
    workOneOff();
    await tick();
    expect(document.querySelectorAll("[data-popover-row]")).toHaveLength(COUNT - 1);
    const running = document.querySelector('[data-popover-row="job-002"]')!;
    expect(running.textContent).toContain("· running");
    // One job started; the one that finished has left. Each is drawn a few times at most, never all 60.
    expect(rowRenders).toBeLessThan(COUNT / 4);
  });

  it("that changed a job renders no part of the Create form, while the badge and the popover show it", async () => {
    // The form in the layout and the provider as App mounts them.
    await act(async () => {
      root.render(
        <AppProviders>
          <QueueProvider>
            <Layout gallery={<div />}>
              <GeneratePanel />
            </Layout>
          </QueueProvider>
        </AppProviders>,
      );
    });
    await act(async () => { await vi.advanceTimersByTimeAsync(100); });
    await tick();
    await openPopover();
    expect(document.querySelectorAll("[data-popover-row]")).toHaveLength(COUNT);
    expect(document.querySelector('[data-testid="queue-badge"]')?.getAttribute("aria-label")).toBe(`Generation queue: ${COUNT} active jobs`);
    // The count works: the form was drawn while it loaded.
    expect(promptFieldRenders).toBeGreaterThan(0);
    promptFieldRenders = 0;
    workOneOff();
    await tick();
    expect(document.querySelectorAll("[data-popover-row]")).toHaveLength(COUNT - 1);
    expect(document.querySelector('[data-testid="queue-badge"]')?.getAttribute("aria-label")).toBe(`Generation queue: ${COUNT - 1} active jobs`);
    expect(document.querySelector('[data-popover-row="job-002"]')?.textContent).toContain("· running");
    expect(promptFieldRenders).toBe(0);
  });
});
