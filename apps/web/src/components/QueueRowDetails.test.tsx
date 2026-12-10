import { act, useContext, useEffect } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Job } from "../api/client";
import { LOCALE_STORAGE_KEY } from "../i18n";
import { makeJob } from "../test-factories";
import { AppProviders } from "../theme";
import { CreateRequestsContext } from "./jobs/CreateRequestsContext";
import { GenerationQueueReportContext } from "./queue/GenerationQueueContext";
import Layout from "./shell/Layout";
import { queueReport } from "./queueReportTestKit";

Object.defineProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT", { configurable: true, value: true });

let root: Root | undefined;
let container: HTMLDivElement | undefined;
let requests: string[] = [];
// Whether the album list answers; a failed read leaves the names unknown.
let albumsFail = false;

const LONG_PROMPT = `1girl, silver hair, ${"cherry blossoms, ".repeat(8)}smiling`;
const CREATED = "2026-03-04T05:06:00Z";

function job(id: string, state: Job["state"], overrides: Partial<Job> = {}): Job {
  return makeJob({
    id, state, created_at: CREATED, preset: "anime",
    inputs: { prompt: `prompt ${id}`, negative_prompt: "blurry", seed: 817, steps: 30, width: 832, height: 1216 },
    ...overrides,
  });
}

/** A job whose record holds every field the expanded row shows. */
const FULL = job("full", "queued", {
  album_ids: ["a1", "a-gone"],
  inputs: { prompt: LONG_PROMPT, negative_prompt: "lowres, bad hands", seed: 817, steps: 30, cfg: 6, width: 832, height: 1216 },
  settings: {
    version: 2, prompt: LONG_PROMPT, negative_prompt: "lowres, bad hands", negative_tags: [], style_tags: [], tag_groups: [], rating: "safe",
    characters: [{ id: "c1", name: "Rin", tags: "1girl", weight: 1.2 }],
  },
});

/** Stands in for GeneratePanel: reports the queue it is given through the context the bar reads. */
function Reporter({ jobs }: { jobs: Job[] }) {
  const report = useContext(GenerationQueueReportContext);
  useEffect(() => {
    report?.(queueReport(jobs));
    return () => report?.(null);
  }, [report, jobs]);
  return null;
}

const onReuse = vi.fn<(job: Job) => void>();

async function render(jobs: Job[]): Promise<void> {
  if (container === undefined) {
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
      requests.push(String(input));
      if (String(input) === "/albums" && albumsFail) throw new TypeError("offline");
      if (String(input) === "/albums") return { ok: true, status: 200, json: async () => [{ id: "a1", name: "Keep", item_count: 0, created_at: "2026-01-01", updated_at: "2026-01-01", cover: null }] };
      return { ok: false, status: 503, json: async () => ({ detail: "unavailable" }) };
    }));
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
  }
  await act(async () => {
    root!.render(<AppProviders><CreateRequestsContext.Provider value={{ onReuse }}><Layout gallery={<div />}><Reporter jobs={jobs} /></Layout></CreateRequestsContext.Provider></AppProviders>);
  });
}

afterEach(async () => {
  if (root !== undefined) await act(async () => root?.unmount());
  root = undefined;
  container?.remove();
  container = undefined;
  requests = [];
  albumsFail = false;
  onReuse.mockReset();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  window.localStorage.removeItem(LOCALE_STORAGE_KEY);
});

async function openPopover(): Promise<HTMLElement> {
  await act(async () => container!.querySelector<HTMLElement>('[data-testid="queue-badge"]')!.click());
  await vi.waitFor(() => expect(document.body.querySelector('[data-testid="queue-popover"]')).not.toBeNull());
  return document.body.querySelector<HTMLElement>('[data-testid="queue-popover"]')!;
}

const popover = () => document.body.querySelector<HTMLElement>('[data-testid="queue-popover"]');
const row = (id: string) => document.body.querySelector<HTMLElement>(`[data-popover-row="${id}"]`)!;
const toggle = (id: string) => row(id).querySelector<HTMLButtonElement>("button[aria-expanded]")!;
const heading = () => document.body.querySelector<HTMLElement>(".studio-queue-popover__title")!;
const expanded = () => Array.from(document.body.querySelectorAll<HTMLElement>("[data-popover-row]")).filter(element => element.querySelector("button[aria-expanded='true']") !== null).map(element => element.dataset.popoverRow);

/** jsdom measures every box and its viewport as 0 by 0, where Mantine hides the popover and focus cannot enter it. */
function giveLayout(): void {
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockReturnValue(new DOMRect(10, 10, 100, 30));
  vi.spyOn(document.documentElement, "clientWidth", "get").mockReturnValue(1440);
  vi.spyOn(document.documentElement, "clientHeight", "get").mockReturnValue(900);
}

async function press(element: HTMLElement): Promise<void> {
  await act(async () => { element.click(); });
}

async function settle(): Promise<void> {
  await act(async () => { for (let step = 0; step < 10; step += 1) await Promise.resolve(); });
}

describe("The queue popover's expanded rows", () => {
  it("each row has a Details button named by its prompt that expands the row in place and collapses it again", async () => {
    await render([job("a", "running"), job("b", "queued")]);
    await openPopover();
    expect(toggle("a").getAttribute("aria-label")).toBe("Details: prompt a");
    expect(toggle("b").getAttribute("aria-label")).toBe("Details: prompt b");
    expect(toggle("a").textContent).toBe("Details");
    expect(expanded()).toEqual([]);
    expect(toggle("a").hasAttribute("aria-controls")).toBe(false);

    await press(toggle("b"));
    expect(toggle("b").getAttribute("aria-expanded")).toBe("true");
    const details = row("b").querySelector<HTMLElement>(`#${CSS.escape(toggle("b").getAttribute("aria-controls")!)}`);
    expect(details?.textContent).toContain("State: queued");
    expect(row("a").querySelector(".studio-queue-popover__details")).toBeNull();
    // The row keeps its place and its controls, so the order and Cancel generation are as they were.
    expect(Array.from(document.body.querySelectorAll("[data-popover-row]"), element => (element as HTMLElement).dataset.popoverRow)).toEqual(["a", "b"]);
    expect(Array.from(row("b").querySelectorAll("button"), button => button.textContent)).toContain("Cancel generation");

    await press(toggle("b"));
    expect(toggle("b").getAttribute("aria-expanded")).toBe("false");
    expect(row("b").querySelector(".studio-queue-popover__details")).toBeNull();
  });

  it("expanding another row collapses the first, so at most one is expanded", async () => {
    await render([job("a", "running"), job("b", "queued"), job("c", "queued")]);
    await openPopover();
    await press(toggle("a"));
    expect(expanded()).toEqual(["a"]);
    await press(toggle("c"));
    expect(expanded()).toEqual(["c"]);
    expect(document.body.querySelectorAll(".studio-queue-popover__details")).toHaveLength(1);
    await press(toggle("b"));
    expect(expanded()).toEqual(["b"]);
  });

  it("an expanded row stays expanded across polls while its job is in the queue, as it starts running and as other jobs come and go", async () => {
    await render([job("a", "running"), job("b", "queued")]);
    await openPopover();
    await press(toggle("b"));
    // A poll that changes nothing reports new objects for the same jobs.
    await render([job("a", "running"), job("b", "queued")]);
    expect(expanded()).toEqual(["b"]);
    // The job starts, the one before it finishes and another is submitted.
    await render([job("b", "running"), job("c", "queued")]);
    expect(expanded()).toEqual(["b"]);
    expect(row("b").textContent).toContain("State: running");
    expect(row("c").querySelector(".studio-queue-popover__details")).toBeNull();
  });

  it("when the expanded job leaves the queue while focus is in its row, focus goes to the popover's heading", async () => {
    giveLayout();
    await render([job("a", "running"), job("b", "queued")]);
    await openPopover();
    await press(toggle("b"));
    await act(async () => toggle("b").focus());
    expect(document.activeElement).toBe(toggle("b"));
    await render([job("a", "running")]);
    expect(row("b")).toBeNull();
    expect(expanded()).toEqual([]);
    expect(document.activeElement).toBe(heading());

    // Focus elsewhere in the popover stays where it was when the expanded job goes.
    await render([job("a", "running"), job("c", "queued")]);
    await press(toggle("c"));
    await act(async () => toggle("a").focus());
    await render([job("a", "running")]);
    expect(document.activeElement).toBe(toggle("a"));
  });

  it("shows the job's full prompt and negative prompt, preset, size, seed, steps, characters, target albums, creation time and state", async () => {
    window.localStorage.setItem(LOCALE_STORAGE_KEY, "en");
    await render([FULL]);
    await openPopover();
    // The row's line cuts the prompt short; the details hold all of it.
    expect(row("full").querySelector(".studio-queue-popover__prompt")?.textContent).not.toBe(LONG_PROMPT);
    await press(toggle("full"));
    await vi.waitFor(() => expect(row("full").textContent).toContain("Filed to: Keep, (album deleted)"));
    const text = row("full").querySelector(".studio-queue-popover__details")!.textContent!;
    expect(text).toContain(`Prompt: ${LONG_PROMPT}`);
    expect(text).toContain("Negative prompt: lowres, bad hands");
    expect(text).toContain("Preset: anime");
    expect(text).toContain("Seed: 817");
    expect(text).toContain("Steps: 30");
    expect(text).toContain("Size: 832 × 1216");
    expect(text).toContain("Character: Rin");
    expect(text).toContain("State: queued");
    expect(text).toContain(`Created: ${new Intl.DateTimeFormat("en", { dateStyle: "medium", timeStyle: "short" }).format(new Date(CREATED))}`);
    // The album list was read once, for the one job that has targets.
    expect(requests.filter(request => request === "/albums")).toHaveLength(1);
  });

  it("says the album names are unavailable when the album list cannot be read, and shows the rest of the details", async () => {
    albumsFail = true;
    window.localStorage.setItem(LOCALE_STORAGE_KEY, "en");
    await render([FULL]);
    await openPopover();
    await press(toggle("full"));
    await vi.waitFor(() => expect(row("full").textContent).toContain("Filed to: names unavailable"));
    expect(row("full").textContent).not.toContain("Keep");
    expect(row("full").textContent).toContain("State: queued");
    expect(row("full").textContent).toContain("Seed: 817");
    // The same in Traditional Chinese.
    await act(async () => root!.unmount());
    root = undefined;
    container!.remove();
    container = undefined;
    window.localStorage.setItem(LOCALE_STORAGE_KEY, "zh-Hant");
    await render([FULL]);
    await openPopover();
    await press(toggle("full"));
    await vi.waitFor(() => expect(row("full").textContent).toContain("歸檔到： 無法取得名稱"));
  });

  it("reads no album list for a job without target albums, which it says are none", async () => {
    await render([job("a", "running")]);
    await openPopover();
    await press(toggle("a"));
    await settle();
    expect(row("a").textContent).toContain("Filed to: none");
    expect(requests).not.toContain("/albums");
  });

  it("reads in Traditional Chinese, keeping the album and character names as recorded", async () => {
    window.localStorage.setItem(LOCALE_STORAGE_KEY, "zh-Hant");
    await render([FULL]);
    await openPopover();
    expect(toggle("full").getAttribute("aria-label")).toBe(`詳細資料：${LONG_PROMPT.slice(0, 80)}…`);
    expect(toggle("full").textContent).toBe("詳細資料");
    await press(toggle("full"));
    await vi.waitFor(() => expect(row("full").textContent).toContain("歸檔到： Keep、（相簿已刪除）"));
    const text = row("full").querySelector(".studio-queue-popover__details")!.textContent!;
    expect(text).toContain("狀態： 排隊中");
    expect(text).toContain(`建立時間： ${new Intl.DateTimeFormat("zh-Hant", { dateStyle: "medium", timeStyle: "short" }).format(new Date(CREATED))}`);
    expect(text).toContain("角色： Rin");
    expect(Array.from(row("full").querySelectorAll("button"), button => button.textContent)).toContain("沿用設定");
  });

  it("Reuse settings hands the job to the form, closes the popover and sends no request, the job staying in the queue", async () => {
    const queued = job("b", "queued");
    await render([job("a", "running"), queued]);
    await openPopover();
    requests = [];
    await press(toggle("b"));
    const reuse = Array.from(row("b").querySelectorAll("button")).find(button => button.textContent === "Reuse settings")!;
    await press(reuse);
    expect(onReuse).toHaveBeenCalledExactlyOnceWith(queued);
    await vi.waitFor(() => expect(popover()).toBeNull());
    expect(requests).toEqual([]);
    // The queue still holds both jobs.
    expect(container!.querySelector('[data-testid="queue-badge"]')?.textContent).toBe("2");
    await openPopover();
    expect(Array.from(document.body.querySelectorAll("[data-popover-row]"), element => (element as HTMLElement).dataset.popoverRow)).toEqual(["a", "b"]);
    // The popover opens collapsed again.
    expect(expanded()).toEqual([]);
  });
});
