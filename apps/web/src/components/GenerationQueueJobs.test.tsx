import { act, useContext } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Job } from "../api/client";
import { makeJob } from "../test-factories";
import { AppProviders } from "../theme";
import Layout from "./Layout";
import { GenerationQueueJobsContext, GenerationQueueReportContext, steadyQueueJobs, type GenerationQueueReport } from "./GenerationQueueContext";
import { queueReport } from "./queueReportTestKit";

Object.defineProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT", { configurable: true, value: true });

let root: Root | undefined;
let container: HTMLDivElement | undefined;
// What the gallery's place in the layout read on each of its renders.
let seen: (Job[] | null)[] = [];
let report: ((value: GenerationQueueReport | null) => void) | null = null;

function job(id: string, state: Job["state"]): Job {
  return makeJob({ id, state });
}

/** Stands in for the gallery: it records the queue's jobs each time it renders. */
function GalleryProbe() {
  seen.push(useContext(GenerationQueueJobsContext));
  return null;
}

/** Stands in for the generate panel: it hands the test the layout's report function. */
function PanelProbe() {
  report = useContext(GenerationQueueReportContext);
  return null;
}

async function send(jobs: Job[]): Promise<void> {
  await act(async () => report!(queueReport(jobs)));
}

afterEach(async () => {
  if (root) await act(async () => root!.unmount());
  container?.remove();
  root = undefined;
  container = undefined;
  seen = [];
  report = null;
  vi.unstubAllGlobals();
});

describe("the queue's jobs for the gallery", () => {
  it("a report with the same jobs, order and states hands the gallery the same value and renders it no more, while a change of state or job does", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => ({ ok: false, status: 503, json: async () => ({ detail: "offline" }) }) as Response));
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
    // The gallery element is made once, as the app makes it, so only the context can render it again.
    const gallery = <GalleryProbe />;
    await act(async () => root!.render(<AppProviders><Layout gallery={gallery}><PanelProbe /></Layout></AppProviders>));
    await send([job("a", "running"), job("b", "queued")]);
    const first = seen.at(-1);
    expect(first?.map(value => value.id)).toEqual(["a", "b"]);
    const renders = seen.length;

    // A poll that changed nothing reports new objects with the same ids and states.
    await send([job("a", "running"), job("b", "queued")]);
    expect(seen).toHaveLength(renders);
    expect(seen.at(-1)).toBe(first);

    await send([job("b", "running")]);
    expect(seen.at(-1)?.map(value => [value.id, value.state])).toEqual([["b", "running"]]);
    await send([job("b", "queued")]);
    expect(seen.at(-1)?.map(value => [value.id, value.state])).toEqual([["b", "queued"]]);
  });

  it("keeps the previous jobs only for the same ids in the same order with the same states", () => {
    const previous = [job("a", "running"), job("b", "queued")];
    expect(steadyQueueJobs(previous, [job("a", "running"), job("b", "queued")])).toBe(previous);
    for (const next of [[job("a", "running")], [job("b", "queued"), job("a", "running")], [job("a", "running"), job("b", "running")], [job("a", "running"), job("c", "queued")]]) {
      expect(steadyQueueJobs(previous, next)).toBe(next);
    }
    expect(steadyQueueJobs(previous, null)).toBeNull();
    const next = [job("a", "queued")];
    expect(steadyQueueJobs(null, next)).toBe(next);
  });
});
