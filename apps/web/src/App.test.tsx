import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { components } from "./api/schema";
import type { CreateJobRequest, Preset } from "./api/client";
import { makeJob, makeJobImage } from "./test-factories";
import App from "./App";
import { AppProviders } from "./theme";
import { LOCALE_STORAGE_KEY } from "./i18n";
import { openAlbum } from "./components/galleryNavTestKit";
import { openCreatePanel } from "./components/createPanelTestKit";

vi.mock("./seed", () => ({ randomSeed: vi.fn(() => 0) }));

type Job = components["schemas"]["Job"];
type FetchMock = (
  input: RequestInfo | URL,
  init?: RequestInit,
) => Promise<Response>;

let root: Root | undefined;
let container: HTMLDivElement | undefined;

const appPreset: Preset = {
  default: true,
  img2img: null,
  inpaint: null,
  license: "MIT",
  loras: [],
  model: "fixture.safetensors",
  name: "test-preset",
  negative_tags: [],
  params: { cfg: 7, height: 512, steps: 25, width: 512 },
  size: {
    width: { default: 512, min: 64, max: 2048 },
    height: { default: 512, min: 64, max: 2048 },
  },
  rating: {},
  source_url: "https://example.test/fixture",
  style_tags: [],
  workflow: "txt2img",
};

Object.defineProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT", {
  configurable: true,
  value: true,
});

function job(state: Job["state"], overrides: Partial<Job> = {}): Job {
  return makeJob({ state, ...overrides });
}

function jsonResponse(body: unknown, status = 200): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  } as Response;
}

type RenderAppOptions = {
  // The job list, or one per request, as when the gallery's page and the panel's restore differ.
  jobs?: Job[] | ((input: RequestInfo | URL) => Job[]);
  albums?: Array<{ id: string; name: string; item_count: number; created_at: string }>;
  onJobsRequest?: (input: RequestInfo | URL, init?: RequestInit) => void;
  /** null renders the real App default by omitting initialView entirely. */
  initialView?: "favorites" | "all" | null;
};

async function renderApp({ jobs = [], albums = [], onJobsRequest, initialView = "all" }: RenderAppOptions = {}): Promise<HTMLDivElement> {
  const fetchThroughApi = globalThis.fetch;
  // The tests fill in the form, which at desktop width is the pinned column.
  openCreatePanel();
  let rendering = true;
  vi.stubGlobal(
    "fetch",
    ((input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input).endsWith("/presets")) {
        return Promise.resolve(jsonResponse([appPreset]));
      }
      if (String(input).endsWith("/characters")) return Promise.resolve(jsonResponse([]));
      if (String(input).split("?")[0].endsWith("/albums")) return Promise.resolve(jsonResponse(albums));
      if (String(input).endsWith("/jobs/trash/summary")) return Promise.resolve(jsonResponse({ count: 0, retention_days: 30 }));
      if (
        (init?.method ?? "GET") === "GET" &&
        String(input).split("?")[0].endsWith("/jobs")
      ) {
        onJobsRequest?.(input, init);
        if (typeof jobs === "function") return Promise.resolve(jsonResponse(jobs(input)));
        // The panel's restore, on the first render, reads the active jobs; its polls read the list again,
        // which a test answers empty so each job's own read, mocked by the test, says how it moved on.
        if (isActiveRead(input)) return Promise.resolve(jsonResponse(rendering ? jobs : []));
        return Promise.resolve(jsonResponse(jobs));
      }
      return fetchThroughApi(input, init);
    }) satisfies typeof fetch,
  );
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  await act(async () => {
    root?.render(
      <AppProviders>
        {initialView === null ? <App /> : <App initialView={initialView} />}
      </AppProviders>,
    );
  });
  await flushRequests();
  rendering = false;
  return container;
}

/** A read of the active jobs, as the panel's restore and polls make, not a gallery page. */
function isActiveRead(input: RequestInfo | URL): boolean {
  return new URL(String(input), "https://api.example.test").searchParams.get("active") === "true";
}

async function flushRequests(): Promise<void> {
  await act(async () => {
    for (let index = 0; index < 10; index += 1) {
      await Promise.resolve();
    }
  });
}

async function submitForm(target: HTMLDivElement, prompt = "a little witch"): Promise<void> {
  const form = target.querySelector<HTMLFormElement>("form");
  if (form === null) {
    throw new Error("Expected the job form to render");
  }
  target.querySelector<HTMLTextAreaElement>("#prompt")!.value = prompt;
  target.querySelector<HTMLTextAreaElement>("#negative-prompt")!.value = "blur";

  await act(async () => {
    form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    for (let index = 0; index < 10; index += 1) {
      await Promise.resolve();
    }
  });
}

function enterSeed(target: HTMLDivElement, value: string): void {
  const input = target.querySelector<HTMLInputElement>("#seed")!;
  const setter = Object.getOwnPropertyDescriptor(
    HTMLInputElement.prototype,
    "value",
  )?.set;
  setter?.call(input, value);
  input.dispatchEvent(new Event("input", { bubbles: true }));
}

function enterValue(element: HTMLInputElement | HTMLTextAreaElement, value: string): void {
  const prototype = element instanceof HTMLTextAreaElement
    ? HTMLTextAreaElement.prototype
    : HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(prototype, "value")?.set?.call(element, value);
  element.dispatchEvent(new Event("input", { bubbles: true }));
}

function changeTextField(
  target: HTMLDivElement,
  id: string,
  value: string,
): void {
  const field = target.querySelector<HTMLInputElement | HTMLTextAreaElement>(
    `#${id}`,
  );
  if (field === null) {
    throw new Error(`Expected the ${id} field to render`);
  }
  const prototype =
    field instanceof HTMLTextAreaElement
      ? HTMLTextAreaElement.prototype
      : HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(prototype, "value")?.set?.call(field, value);
  field.dispatchEvent(new Event("input", { bubbles: true }));
}

/** Opens the top bar badge's queue popover and returns it. */
async function openQueuePopover(target: HTMLDivElement): Promise<HTMLElement> {
  const badge = target.querySelector<HTMLButtonElement>('[data-testid="queue-badge"]')!;
  if (badge.getAttribute("aria-expanded") !== "true") await act(async () => badge.click());
  await act(async () => {
    await vi.waitFor(() => expect(document.body.querySelector('[data-testid="queue-popover"]')).not.toBeNull());
  });
  return document.body.querySelector<HTMLElement>('[data-testid="queue-popover"]')!;
}

function dialogContaining(text: string): HTMLElement | null {
  return (
    Array.from(document.body.querySelectorAll<HTMLElement>('[role="dialog"]')).find(
      (dialog) => dialog.textContent?.includes(text),
    ) ?? null
  );
}

function buttonWithText(
  parent: ParentNode | null,
  text: string,
): HTMLButtonElement {
  const button = Array.from(
    parent?.querySelectorAll<HTMLButtonElement>("button") ?? [],
  ).find((candidate) => candidate.textContent?.trim() === text);
  if (button === undefined) {
    throw new Error(`Expected a ${text} button`);
  }
  return button;
}

async function trashGalleryJob(target: HTMLDivElement, jobId: string): Promise<void> {
  const card = target.querySelector<HTMLButtonElement>(
    `button.gallery-tile-action[aria-label^="${jobId} succeeded, "]`,
  );
  if (card === null) {
    throw new Error(`Expected gallery card for ${jobId}`);
  }
  await act(async () => {
    card.click();
    await Promise.resolve();
  });
  await vi.waitFor(() => expect(dialogContaining("Image viewer")).not.toBeNull());
  await act(async () => {
    buttonWithText(dialogContaining("Image viewer"), "Move to trash").click();
    await Promise.resolve();
  });
  await flushRequests();
}

async function reuseGalleryJob(target: HTMLDivElement, id: string): Promise<void> {
  const card = target.querySelector<HTMLButtonElement>(
    `button.gallery-tile-action[aria-label^="${id} succeeded, "]`,
  );
  if (card === null) {
    throw new Error(`Expected gallery card for job ${id}`);
  }
  await act(async () => {
    card.click();
    await Promise.resolve();
  });
  await vi.waitFor(() => expect(dialogContaining("Image viewer")).not.toBeNull());

  const dialog = dialogContaining("Image viewer");
  const reuseButton = Array.from(
    dialog?.querySelectorAll<HTMLButtonElement>("button") ?? [],
  ).find((button) => button.textContent?.trim() === "Reuse settings");
  if (reuseButton === undefined) {
    throw new Error("Expected Reuse settings in the job details dialog");
  }
  await act(async () => {
    reuseButton.click();
    for (let index = 0; index < 10; index += 1) {
      await Promise.resolve();
    }
  });
}

afterEach(async () => {
  if (root !== undefined) {
    await act(async () => {
      root?.unmount();
    });
  }
  root = undefined;
  container?.remove();
  container = undefined;
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("App", () => {
  it("keeps desktop layout when matchMedia is absent", async () => {
    const descriptor = Object.getOwnPropertyDescriptor(window, "matchMedia");
    Reflect.deleteProperty(window, "matchMedia");
    try {
      const target = await renderApp();
      expect(target.querySelector('[data-layout-column="form"]')).not.toBeNull();
      expect(target.querySelector('[data-layout-column="gallery"]')).not.toBeNull();
      expect(target.querySelector('[data-testid="open-create-drawer"]')).toBeNull();
    } finally {
      if (descriptor !== undefined) Object.defineProperty(window, "matchMedia", descriptor);
    }
  });

  it("uses the small-screen gallery-first layout and keeps the create drawer form mounted", async () => {
    vi.stubGlobal("matchMedia", ((media: string) => ({
      matches: media.includes("max-width: 63.999em"),
      media,
      onchange: null,
      addListener: () => undefined,
      removeListener: () => undefined,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
      dispatchEvent: () => false,
    })) as typeof window.matchMedia);
    const fetchMock = vi.fn<FetchMock>(async (_input, init) =>
      init?.method === "POST"
        ? jsonResponse(job("succeeded", { id: "mobile-job" }), 201)
        : jsonResponse({ detail: "unexpected request" }, 404),
    );
    vi.stubGlobal("fetch", fetchMock);
    const target = await renderApp();
    const createButton = target.querySelector<HTMLButtonElement>('[data-testid="open-create-drawer"]')!;
    expect(createButton).not.toBeNull();
    expect(target.querySelector('[data-layout-column="gallery"]')).not.toBeNull();
    expect(target.querySelector('[data-layout-column="form"]')).toBeNull();
    await act(async () => createButton.click());
    expect(createButton.getAttribute("aria-expanded")).toBe("true");
    const drawer = document.body.querySelector<HTMLElement>('[data-testid="create-drawer"]')!;
    const form = drawer.querySelector<HTMLFormElement>("form")!;
    const prompt = form.querySelector<HTMLTextAreaElement>("#prompt")!;
    await act(async () => { enterValue(prompt, "draft prompt"); });
    const close = drawer.querySelector<HTMLButtonElement>('[aria-label="Close"]')!;
    await act(async () => close.click());
    expect(createButton.getAttribute("aria-expanded")).toBe("false");
    expect(drawer.querySelector("form")).toBe(form);
    expect(prompt.value).toBe("draft prompt");

    await act(async () => createButton.click());
    expect(drawer.querySelector("form")).toBe(form);
    expect(prompt.value).toBe("draft prompt");
    const negative = form.querySelector<HTMLTextAreaElement>("#negative-prompt")!;
    await act(async () => { enterValue(negative, "blur"); });
    await act(async () => {
      form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
      await flushRequests();
    });
    expect(fetchMock.mock.calls.some(([, init]) => init?.method === "POST")).toBe(true);
    expect(createButton.getAttribute("aria-expanded")).toBe("false");
    expect(drawer.querySelector("form")).toBe(form);
  });

  it("on small screens the queue is neither above the gallery nor in the create drawer, and the badge counts it before Create is opened", async () => {
    vi.stubGlobal("matchMedia", ((media: string) => ({
      matches: media.includes("max-width: 63.999em"),
      media,
      onchange: null,
      addListener: () => undefined,
      removeListener: () => undefined,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
      dispatchEvent: () => false,
    })) as typeof window.matchMedia);
    const active = job("running", { id: "active-job", inputs: { prompt: "running prompt" } });
    const target = await renderApp({ jobs: [active] });
    const gallery = target.querySelector<HTMLElement>('[data-layout-column="gallery"]')!;
    const drawer = document.body.querySelector<HTMLElement>('[data-testid="create-drawer"]')!;
    expect(document.body.querySelector('[aria-label="Generation queue"]')).toBeNull();
    expect(gallery.querySelector("[data-layout-gallery-content]")?.previousElementSibling ?? null).toBeNull();
    expect(drawer.textContent).not.toContain("running prompt");
    // The panel in the closed drawer has restored the job and reports it to the badge.
    const badge = target.querySelector<HTMLButtonElement>('[data-testid="queue-badge"]')!;
    expect(badge.getAttribute("aria-label")).toBe("Generation queue: 1 active job");
    expect((await openQueuePopover(target)).querySelector('[data-popover-row="active-job"]')?.textContent).toContain("running prompt");
  });

  it("queue cancellation drops the job from the queue and the gallery's copy, and a stale refresh cannot bring it back", async () => {
    const active = job("running", { inputs: { prompt: "cancel me" } });
    // The api's list, which a stale answer shows the cancelled job settled after the cancellation.
    let listed: Job[] = [active];
    const pending = { resolve: (_: Response) => {} };
    const deletion = new Promise<Response>(resolve => { pending.resolve = resolve; });
    const fetchMock = vi.fn<FetchMock>(async (_input, init) => {
      if (init?.method === "DELETE") return deletion;
      return jsonResponse(active);
    });
    vi.stubGlobal("fetch", fetchMock);
    const target = await renderApp({ jobs: (input) => isActiveRead(input) ? listed.filter(value => value.state === "running") : listed });
    const click = async (label: string) => {
      await act(async () => { buttonWithText(document.body, label).click(); });
      await flushRequests();
    };
    await openQueuePopover(target);
    await click("Cancel generation"); await click("Cancel and delete");
    expect(target.querySelector('[data-testid="queue-badge"]')?.getAttribute("aria-label")).toBe("Generation queue: 1 active job");
    await act(async () => pending.resolve(jsonResponse(undefined, 204)));
    await flushRequests();
    expect(target.querySelector('[data-testid="queue-badge"]')?.getAttribute("aria-label")).toBe("Generation queue: nothing generating");
    expect(target.querySelector('[data-testid="job-failure-notice"]')).toBeNull();
    expect(fetchMock.mock.calls.filter(([, init]) => init?.method === "DELETE").map(([url]) => String(url))).toEqual(["/jobs/job-1"]);
    listed = [{ ...active, state: "succeeded" }];
    await click("Refresh");
    expect(target.querySelector('[aria-label^="job-1 "]')).toBeNull();
  });

  it("with active jobs the queue is in the badge popover, not the gallery or Create form", async () => {
    const active = job("running", {
      id: "active-job",
      inputs: { prompt: "running prompt" },
    });
    const target = await renderApp({ jobs: [active] });
    expect(document.body.querySelector('[aria-label="Generation queue"]')).toBeNull();
    const column = target.querySelector<HTMLElement>('[data-layout-column="gallery"]')!;
    const gallery = column.querySelector<HTMLElement>("[data-layout-gallery-content]")!;
    // The gallery is the column's first content, so nothing above it moves it when jobs start or end.
    expect(gallery.previousElementSibling).toBeNull();
    expect(gallery.parentElement?.childElementCount).toBe(1);
    expect(target.querySelector('[data-layout-column="form"] [role="status"]')).toBeNull();
    const popover = await openQueuePopover(target);
    expect(column.contains(popover)).toBe(false);
    const row = popover.querySelector<HTMLElement>('[data-popover-row="active-job"]');
    expect(row?.textContent).toContain("running prompt");
    expect(row?.textContent).toContain("none · running");
  });

  it("a submitted job is acknowledged by the queue badge and popover, not by the Create form", async () => {
    const fetchMock = vi.fn<FetchMock>(async (_input, init) => (
      init?.method === "POST"
        ? jsonResponse(job("queued", { id: "new-job", inputs: { prompt: "a little witch" } }), 201)
        : jsonResponse({ detail: "unexpected request" }, 404)
    ));
    vi.stubGlobal("fetch", fetchMock);
    const target = await renderApp();
    const column = target.querySelector<HTMLElement>('[data-layout-column="gallery"]')!;
    const before = [...column.querySelectorAll("*")].length - column.querySelectorAll("[data-layout-gallery-content] *").length;

    await submitForm(target);
    expect(target.querySelector('[data-testid="queue-badge"]')?.getAttribute("aria-label")).toBe("Generation queue: 1 active job");
    expect(target.querySelector('[data-layout-column="form"] [role="status"]')).toBeNull();
    expect(target.querySelector('[data-layout-column="form"] [role="alert"]')).toBeNull();
    expect(document.body.querySelector('[aria-label="Generation queue"]')).toBeNull();
    // Outside the gallery itself, the column gained nothing.
    expect([...column.querySelectorAll("*")].length - column.querySelectorAll("[data-layout-gallery-content] *").length).toBe(before);
    const row = (await openQueuePopover(target)).querySelector('[data-popover-row="new-job"]');
    expect(row?.textContent).toContain("a little witch");
    expect(row?.textContent).toContain("none · queued");
  });

  it("the queue badge counts only active jobs and is neutral at zero", async () => {
    const empty = await renderApp();
    const idle = empty.querySelector<HTMLButtonElement>('[data-testid="queue-badge"]')!;
    expect(idle.getAttribute("aria-label")).toBe("Generation queue: nothing generating");
    expect(idle.textContent).toBe("0");
    expect(idle.hasAttribute("data-active")).toBe(false);
    // Neutral at zero: a subtle gray button with no fill.
    expect(idle.getAttribute("data-variant")).toBe("subtle");
    expect(idle.style.getPropertyValue("--button-color")).toContain("gray");
    expect(idle.style.getPropertyValue("--button-bg")).toBe("transparent");
    act(() => root?.unmount());
    container?.remove();

    const target = await renderApp({
      jobs: [
        job("running", { id: "badge-running" }),
        job("queued", { id: "badge-queued" }),
        job("succeeded", { id: "badge-done" }),
        job("failed", { id: "badge-failed" }),
      ],
    });
    const badge = target.querySelector<HTMLButtonElement>('[data-testid="queue-badge"]')!;
    expect(badge.getAttribute("aria-label")).toBe("Generation queue: 2 active jobs");
    expect(badge.textContent).toBe("2");
    expect(badge.hasAttribute("data-active")).toBe(true);
    expect(badge.getAttribute("data-variant")).toBe("light");
    expect(badge.style.getPropertyValue("--button-color")).not.toContain("gray");
  });

  it("the queue badge popover lists every active job oldest first and cancels through the same confirmation", async () => {
    // /jobs answers newest first, as the api does.
    const jobs = [
      job("queued", { id: "pop-3", created_at: "2026-01-01T00:00:03Z", inputs: { prompt: "third prompt" } }),
      job("queued", { id: "pop-2", created_at: "2026-01-01T00:00:02Z", inputs: { prompt: "p".repeat(100) } }),
      job("running", { id: "pop-1", created_at: "2026-01-01T00:00:01Z", inputs: { prompt: "first prompt" }, preset: "anime" }),
    ];
    const fetchMock = vi.fn<FetchMock>(async (input, init) => (
      init?.method === "DELETE" ? jsonResponse(undefined, 204)
        : jsonResponse(jobs.find((candidate) => String(input).endsWith(candidate.id)) ?? jobs[0])
    ));
    vi.stubGlobal("fetch", fetchMock);
    const target = await renderApp({ jobs });
    const badge = target.querySelector<HTMLButtonElement>('[data-testid="queue-badge"]')!;
    expect(badge.getAttribute("aria-haspopup")).toBe("dialog");
    const openPopover = async (): Promise<HTMLElement> => {
      await act(async () => badge.click());
      await act(async () => {
        await vi.waitFor(() => expect(document.body.querySelector('[data-testid="queue-popover"]')).not.toBeNull());
      });
      return document.body.querySelector<HTMLElement>('[data-testid="queue-popover"]')!;
    };
    const cancelRow = async (popover: HTMLElement, id: string): Promise<HTMLElement> => {
      const row = popover.querySelector<HTMLElement>(`[data-popover-row="${id}"]`)!;
      await act(async () => buttonWithText(row, "Cancel generation").click());
      await flushRequests();
      expect(badge.getAttribute("aria-expanded")).toBe("false");
      const confirmation = dialogContaining("Cancel this job? It will be deleted.");
      expect(confirmation).not.toBeNull();
      return confirmation!;
    };
    const expectFocusOnBadge = async () => {
      await act(async () => {
        await vi.waitFor(() => expect(document.activeElement).toBe(badge));
      });
    };

    const popover = await openPopover();
    expect(badge.getAttribute("aria-expanded")).toBe("true");
    expect(popover.getAttribute("role")).toBe("dialog");
    expect(document.getElementById(popover.getAttribute("aria-labelledby") ?? "")?.textContent).toBe("Active jobs");
    const rows = [...popover.querySelectorAll<HTMLElement>("[data-popover-row]")];
    // Every job, with no “+N more” collapse.
    expect(rows.map((row) => row.dataset.popoverRow)).toEqual(["pop-1", "pop-2", "pop-3"]);
    expect(popover.textContent).not.toMatch(/more|Show less/);
    expect(rows[0]?.textContent).toContain("first prompt");
    expect(rows[0]?.textContent).toContain("anime · running");
    expect(rows[1]?.textContent).toContain(`${"p".repeat(80)}…`);
    expect(rows[1]?.textContent).toContain("none · queued");
    expect(rows[2]?.textContent).toContain("third prompt");

    // Keep job closes the confirmation and focus comes back to the badge, not the unmounted row button.
    const kept = await cancelRow(popover, "pop-2");
    await act(async () => buttonWithText(kept, "Keep job").click());
    await flushRequests();
    expect(fetchMock.mock.calls.filter(([, init]) => init?.method === "DELETE")).toHaveLength(0);
    await expectFocusOnBadge();

    const confirmation = await cancelRow(await openPopover(), "pop-2");
    await act(async () => buttonWithText(confirmation, "Cancel and delete").click());
    await flushRequests();
    expect(fetchMock.mock.calls.filter(([, init]) => init?.method === "DELETE").map(([url]) => String(url))).toEqual(["/jobs/pop-2"]);
    expect(badge.getAttribute("aria-label")).toBe("Generation queue: 2 active jobs");
    expect(badge.textContent).toBe("2");
    await expectFocusOnBadge();
  });

  it("the queue popover and its cancel confirmation read in the chosen language", async () => {
    window.localStorage.setItem(LOCALE_STORAGE_KEY, "zh-Hant");
    const jobs = [
      job("queued", { id: "zh-3", created_at: "2026-01-01T00:00:03Z", inputs: { prompt: "third" } }),
      job("queued", { id: "zh-2", created_at: "2026-01-01T00:00:02Z", inputs: { prompt: "second" } }),
      job("running", { id: "zh-1", created_at: "2026-01-01T00:00:01Z", inputs: { prompt: "first" } }),
    ];
    const fetchMock = vi.fn<FetchMock>(async (input, init) => (
      init?.method === "DELETE" ? jsonResponse(undefined, 204)
        : jsonResponse(jobs.find((candidate) => String(input).endsWith(candidate.id)) ?? jobs[0])
    ));
    vi.stubGlobal("fetch", fetchMock);
    const target = await renderApp({ jobs });
    expect(document.body.querySelector('[aria-label="生成佇列"]')).toBeNull();
    const popover = await openQueuePopover(target);
    expect(document.getElementById(popover.getAttribute("aria-labelledby") ?? "")?.textContent).toBe("進行中的工作");
    const first = popover.querySelector<HTMLElement>('[data-popover-row="zh-1"]')!;
    expect(first.textContent).toContain("無 · 生成中");
    expect(popover.querySelector('[data-popover-row="zh-2"]')?.textContent).toContain("排隊中");
    expect([...popover.querySelectorAll('input[type="checkbox"]')].map((box) => box.getAttribute("aria-label"))).toEqual(["選取：second", "選取：third"]);
    expect(buttonWithText(popover, "取消全部排隊中（2）")).toBeDefined();
    expect(popover.textContent).not.toMatch(/Cancel|Select|running|queued|none/);

    await act(async () => buttonWithText(first, "取消生成").click());
    const confirmation = dialogContaining("要取消這個工作嗎？工作會被刪除。");
    expect(confirmation).not.toBeNull();
    expect(buttonWithText(confirmation, "保留工作")).toBeDefined();
    await act(async () => buttonWithText(confirmation, "取消並刪除").click());
    await flushRequests();
    expect(fetchMock.mock.calls.filter(([, init]) => init?.method === "DELETE").map(([url]) => String(url))).toEqual(["/jobs/zh-1"]);
    expect(target.querySelector('[data-testid="queue-badge"]')?.getAttribute("aria-label")).toBe("生成佇列：2 個進行中的工作");
  });

  it("cancel from the queue popover confirms before deleting and removes the job", async () => {
    const active = job("running", {
      id: "cancel-job",
      inputs: { prompt: "cancel from popover" },
    });
    const fetchMock = vi.fn<FetchMock>(async (_input, init) => (
      init?.method === "DELETE" ? jsonResponse(undefined, 204) : jsonResponse(active)
    ));
    vi.stubGlobal("fetch", fetchMock);
    const target = await renderApp({ jobs: [active] });
    const popover = await openQueuePopover(target);
    await act(async () => buttonWithText(popover, "Cancel generation").click());
    expect(dialogContaining("Cancel this job? It will be deleted.")).not.toBeNull();
    expect(fetchMock.mock.calls.filter(([, init]) => init?.method === "DELETE")).toHaveLength(0);
    await act(async () => buttonWithText(dialogContaining("Cancel this job? It will be deleted."), "Cancel and delete").click());
    await flushRequests();
    expect(fetchMock.mock.calls.filter(([, init]) => init?.method === "DELETE").map(([url]) => String(url))).toEqual(["/jobs/cancel-job"]);
    expect((await openQueuePopover(target)).querySelector("[data-popover-row]")).toBeNull();
  });

  it("a failed cancel from the popover shows which job and why in the reopened popover, not in the Create form, which stays shut", async () => {
    vi.stubGlobal("matchMedia", ((media: string) => ({
      matches: media.includes("max-width: 63.999em"),
      media,
      onchange: null,
      addListener: () => undefined,
      removeListener: () => undefined,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
      dispatchEvent: () => false,
    })) as typeof window.matchMedia);
    const active = job("queued", { id: "stuck-job", preset: "anime", inputs: { prompt: "a stuck witch" } });
    const fetchMock = vi.fn<FetchMock>(async (_input, init) => (
      init?.method === "DELETE" ? jsonResponse({ detail: { errors: ["comfyui refused the cancel"] } }, 503) : jsonResponse(active)
    ));
    vi.stubGlobal("fetch", fetchMock);
    const target = await renderApp({ jobs: [active] });
    const createButton = () => target.querySelector<HTMLButtonElement>('[data-testid="open-create-drawer"]')!;
    expect(createButton().getAttribute("aria-expanded")).toBe("false");
    const popover = await openQueuePopover(target);
    await act(async () => buttonWithText(popover, "Cancel generation").click());
    await act(async () => buttonWithText(dialogContaining("Cancel this job? It will be deleted."), "Cancel and delete").click());
    await flushRequests();
    expect(fetchMock.mock.calls.filter(([, init]) => init?.method === "DELETE").map(([url]) => String(url))).toEqual(["/jobs/stuck-job"]);
    // The confirmation closed, the popover is open again and says which job could not be cancelled and why.
    await vi.waitFor(() => expect(document.body.querySelector('[data-testid="queue-popover"]')).not.toBeNull());
    const reopened = document.body.querySelector<HTMLElement>('[data-testid="queue-popover"]')!;
    const failure = reopened.querySelector<HTMLElement>('.studio-queue-popover__notice[role="alert"]');
    expect(failure?.textContent).toBe("Could not cancel “a stuck witch” (anime): comfyui refused the cancel");
    expect(reopened.querySelector("[data-popover-row]")).not.toBeNull();
    // Nothing is written to the form, which was never opened.
    expect(createButton().getAttribute("aria-expanded")).toBe("false");
    expect(document.body.querySelector('form [role="alert"]')).toBeNull();
    // The next cancel clears the line: a failure that has been tried again is not still on show.
    fetchMock.mockImplementation(async (_input, init) => (init?.method === "DELETE" ? jsonResponse(undefined, 204) : jsonResponse(active)));
    await act(async () => buttonWithText(reopened, "Cancel generation").click());
    await act(async () => buttonWithText(dialogContaining("Cancel this job? It will be deleted."), "Cancel and delete").click());
    await flushRequests();
    expect(document.body.querySelector('.studio-queue-popover__notice[role="alert"]')).toBeNull();
  });

  it("the queue popover truncates prompt excerpts to 80 characters with an ellipsis", async () => {
    const prompt = "p".repeat(100);
    const active = job("queued", { id: "long-prompt", inputs: { prompt } });
    const target = await renderApp({ jobs: [active] });
    const excerpt = (await openQueuePopover(target)).querySelector<HTMLElement>(".studio-queue-popover__prompt")!;
    expect(excerpt.textContent).toBe(`${"p".repeat(80)}…`);
    expect(excerpt.title).toBe(prompt);
  });

  it("renders the web client", async () => {
    const target = await renderApp();
    expect(target.querySelector("h1")?.textContent).toBe("Waifu Studio");
  });

  it("moving the panel job to Trash preserves the form without adding a job status", async () => {
    const image = makeJobImage(0, { url: "/jobs/panel-job/images/0" });
    const panelJob = job("succeeded", {
      id: "panel-job",
      images: [image],
      inputs: { prompt: "a little witch", negative_prompt: "blur", seed: 0, steps: 25 },
    });
    const fetchMock = vi.fn<FetchMock>().mockImplementation(async (_input, init) => {
      if (init?.method === "POST") {
        return jsonResponse(panelJob, 201);
      }
      if (init?.method === "DELETE") {
        return jsonResponse(undefined, 204);
      }
      throw new Error("Unexpected api request.");
    });
    vi.stubGlobal("fetch", fetchMock);
    vi.stubGlobal("crypto", { randomUUID: () => "random-key" });

    const target = await renderApp({ jobs: [panelJob] });
    await act(async () => {
      changeTextField(target, "prompt", "a little witch");
      changeTextField(target, "negative-prompt", "blur");
      changeTextField(target, "steps", "31");
    });
    await submitForm(target);
    expect(target.querySelector('[data-layout-column="form"] [role="status"]')).toBeNull();

    await trashGalleryJob(target, panelJob.id);

    expect(target.querySelector('[data-layout-column="form"] [role="status"]')).toBeNull();
    expect(target.querySelector<HTMLTextAreaElement>("#prompt")?.value).toBe(
      "a little witch",
    );
    expect(
      target.querySelector<HTMLTextAreaElement>("#negative-prompt")?.value,
    ).toBe("blur");
    expect(target.querySelector<HTMLInputElement>("#seed")?.value).toBe("0");
    expect(target.querySelector<HTMLInputElement>("#steps")?.value).toBe("31");
  });

  it("moving another gallery job to Trash does not add job status to the Create form", async () => {
    const image = makeJobImage(0, { url: "/jobs/panel-job/images/0" });
    const panelJob = job("succeeded", {
      id: "panel-job",
      images: [image],
      inputs: { prompt: "a little witch", negative_prompt: "blur", seed: 0, steps: 25 },
    });
    const otherJob = job("succeeded", { id: "other-job" });
    const fetchMock = vi.fn<FetchMock>().mockImplementation(async (_input, init) => {
      if (init?.method === "POST") {
        return jsonResponse(panelJob, 201);
      }
      if (init?.method === "DELETE") {
        return jsonResponse(undefined, 204);
      }
      throw new Error("Unexpected api request.");
    });
    vi.stubGlobal("fetch", fetchMock);
    vi.stubGlobal("crypto", { randomUUID: () => "random-key" });

    const target = await renderApp({ jobs: [otherJob] });
    await submitForm(target);
    expect(target.querySelector('[data-layout-column="form"] [role="status"]')).toBeNull();

    await trashGalleryJob(target, otherJob.id);

    expect(target.querySelector('[data-layout-column="form"] [role="status"]')).toBeNull();
    expect(
      target.querySelector(
        'button[aria-label^="other-job succeeded, "]',
      ),
    ).toBeNull();
  });

  it("polling stops when the job reaches a terminal state", async () => {
    vi.useFakeTimers();
    const image = makeJobImage(0, { url: "/jobs/job-1/images/0" });
    const fetchMock = vi.fn<FetchMock>();
    fetchMock
      .mockResolvedValueOnce(jsonResponse(job("queued")))
      .mockResolvedValueOnce(jsonResponse(job("running")))
      .mockResolvedValueOnce(jsonResponse(job("succeeded", { images: [image] })));
    vi.stubGlobal("fetch", fetchMock);
    const randomUUID = vi.fn(() => "random-key");
    vi.stubGlobal("crypto", { randomUUID });

    const target = await renderApp();
    await submitForm(target);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(
      new Headers(fetchMock.mock.calls[0]?.[1]?.headers).get("Idempotency-Key"),
    ).toBe("random-key");
    expect(randomUUID).toHaveBeenCalledTimes(1);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(2000);
    });
    expect(target.querySelector('[data-layout-column="form"] [role="status"]')).toBeNull();
    expect(target.querySelector('[data-testid="queue-badge"]')?.getAttribute("aria-label")).toBe("Generation queue: 1 active job");

    await act(async () => {
      await vi.advanceTimersByTimeAsync(2000);
    });
    expect(target.querySelector('[data-layout-column="form"] [role="status"]')).toBeNull();
    expect(target.querySelector('[data-testid="queue-badge"]')?.getAttribute("aria-label")).toBe("Generation queue: nothing generating");
    expect(target.querySelector('img[alt^="Generated image "]')).toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(3);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(6000);
    });
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(target.querySelector<HTMLButtonElement>('button[type="submit"]')?.disabled).toBe(
      false,
    );
  });

  it("a submitted job that succeeds joins the gallery in place, without reloading the job list", async () => {
    vi.useFakeTimers();
    const listRequests: string[] = [];
    const fetchMock = vi.fn<FetchMock>()
      .mockResolvedValueOnce(jsonResponse(job("queued")))
      .mockResolvedValueOnce(jsonResponse(job("succeeded")));
    vi.stubGlobal("fetch", fetchMock);
    vi.stubGlobal("crypto", { randomUUID: () => "random-key" });

    const target = await renderApp({
      // The gallery's page alone: the panel's restore and polls read the active jobs.
      onJobsRequest: (input) => { if (!isActiveRead(input)) listRequests.push(String(input).split("?")[0]); },
    });
    expect(listRequests).toEqual(["/jobs"]);

    await submitForm(target);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2000);
    });
    await flushRequests();

    expect(listRequests).toEqual(["/jobs"]);
    expect(target.querySelector('[aria-label^="job-1 succeeded, "]')).not.toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("a submitted job shows nowhere in the gallery while it is queued or running, and joins the grid once it settles, without reloading the job list", async () => {
    vi.useFakeTimers();
    const listRequests: string[] = [];
    const fetchMock = vi.fn<FetchMock>()
      .mockResolvedValueOnce(jsonResponse(job("queued")))
      .mockResolvedValueOnce(jsonResponse(job("running")))
      .mockResolvedValueOnce(jsonResponse(job("succeeded")));
    vi.stubGlobal("fetch", fetchMock);
    vi.stubGlobal("crypto", { randomUUID: () => "random-key" });

    const target = await renderApp({
      // The gallery's page alone: the panel's restore and polls read the active jobs.
      onJobsRequest: (input) => { if (!isActiveRead(input)) listRequests.push(String(input).split("?")[0]); },
    });
    const badge = () => target.querySelector('[data-testid="queue-badge"]')?.getAttribute("aria-label");
    const jobShown = () => target.querySelector('.gallery-main [aria-label^="job-1 "]') !== null;
    await submitForm(target);
    await flushRequests();
    expect(badge()).toBe("Generation queue: 1 active job");
    expect(jobShown()).toBe(false);

    // The queue's poll moves the job to running, and it joins the grid once it has settled.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2000);
    });
    await flushRequests();
    expect(badge()).toBe("Generation queue: 1 active job");
    expect(jobShown()).toBe(false);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2000);
    });
    await flushRequests();
    expect(badge()).toBe("Generation queue: nothing generating");
    expect(target.querySelector('.gallery-grid [aria-label^="job-1 succeeded, "]')).not.toBeNull();
    expect(listRequests).toEqual(["/jobs"]);
  });

  it("a job that settles between the gallery's first page and the panel's restore stays out of the gallery until Refresh puts it in the grid", async () => {
    vi.useFakeTimers();
    let settled = false;
    const listed: string[] = [];
    const target = await renderApp({
      jobs: (input) => {
        const url = String(input);
        listed.push(url);
        // The gallery's first page lists the job running; it settles before the panel's restore reads
        // the list, which no longer has it active; a later page lists it settled.
        if (url.includes("limit=24")) {
          const answer = settled ? [job("succeeded", { id: "raced", images: [makeJobImage(0, { url: "/jobs/raced/images/0" })] })] : [job("running", { id: "raced" })];
          settled = true;
          return answer;
        }
        return [];
      },
    });
    // Each read once; which is sent first does not matter, only that their answers disagree.
    expect(listed.map(url => url.includes("limit=24") ? "gallery" : "panel").sort()).toEqual(["gallery", "panel"]);
    const raced = () => target.querySelector('.gallery-main [aria-label^="raced "]');
    // The queue never had the job, so no settled report comes, and the list's running copy stays, out of sight.
    expect(target.querySelector('[data-testid="queue-badge"]')?.getAttribute("aria-label")).toBe("Generation queue: nothing generating");
    expect(raced()).toBeNull();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(6000);
    });
    await flushRequests();
    expect(raced()).toBeNull();

    // Refresh merges the first page, whose settled copy takes the running one's place.
    const refresh = target.querySelector<HTMLButtonElement>(".gallery-toolbar-refresh")!;
    await act(async () => { refresh.click(); });
    await flushRequests();
    expect(target.querySelector('.gallery-grid [aria-label^="raced succeeded, "]')).not.toBeNull();
  });

  it("a listed job the queue's poll finds gone leaves the badge's count, without a Refresh", async () => {
    vi.useFakeTimers();
    vi.stubGlobal("fetch", vi.fn<FetchMock>(async () => jsonResponse({ detail: "Job no longer exists.", code: "job_not_found" }, 404)));
    // The gallery lists the job, and the panel restores it from the same list and polls it.
    const target = await renderApp({ jobs: [job("queued", { id: "gone" })] });
    const badge = target.querySelector<HTMLButtonElement>('[data-testid="queue-badge"]')!;
    expect(badge.getAttribute("aria-label")).toBe("Generation queue: 1 active job");
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2000);
    });
    await flushRequests();
    expect(badge.getAttribute("aria-label")).toBe("Generation queue: nothing generating");
    expect(target.querySelector('[aria-label^="gone "]')).toBeNull();
  });

  it("passes a successful settled job to the gallery for album auto-add", async () => {
    vi.useFakeTimers();
    const settled = job("succeeded", {
      id: "generated", images: [makeJobImage(0), makeJobImage(2)],
    });
    const fetchMock = vi.fn<FetchMock>(async (input, init) => {
      const path = new URL(String(input), "https://api.example.test").pathname;
      const method = init?.method ?? "GET";
      if (path === "/jobs" && method === "POST") return jsonResponse(job("queued", { id: "generated" }), 201);
      if (path === "/jobs/generated" && method === "GET") return jsonResponse(settled);
      if (path === "/albums/a/items" && method === "GET") return jsonResponse([]);
      if (/^\/albums\/a\/items\/generated\/\d+$/.test(path) && method === "PUT") return jsonResponse(undefined, 204);
      return jsonResponse({ detail: `unexpected ${method} ${path}` }, 404);
    });
    vi.stubGlobal("fetch", fetchMock);
    const target = await renderApp({ albums: [{ id: "a", name: "Favorites", item_count: 0, created_at: "2026-01-01" }] });
    await openAlbum("Favorites", target);
    await act(async () => { await flushRequests(); });
    const autoAdd = target.querySelector<HTMLInputElement>('input[aria-label="New images go to this album"]')!;
    await act(async () => { autoAdd.click(); await flushRequests(); });
    await submitForm(target);
    await act(async () => { await vi.advanceTimersByTimeAsync(2000); await flushRequests(); });
    expect(fetchMock.mock.calls.filter(([url, init]) => init?.method === "PUT" && String(url).includes("/albums/a/items/generated/")).map(([url]) => String(url))).toEqual([
      "/albums/a/items/generated/0", "/albums/a/items/generated/2",
    ]);
    expect(target.textContent).toContain("Added to Favorites");
  });

  it("reuses settings from a gallery job and switches seed mode to Fixed", async () => {
    const savedJob = job("succeeded", {
      id: "saved-job",
      inputs: {
        negative_prompt: "low contrast",
        prompt: "a fox under the moon",
        seed: 817,
        steps: 42,
      },
    });
    const target = await renderApp({ jobs: [savedJob] });
    await reuseGalleryJob(target, savedJob.id);

    expect(target.querySelector<HTMLTextAreaElement>("#prompt")?.value).toBe(
      "a fox under the moon",
    );
    expect(
      target.querySelector<HTMLTextAreaElement>("#negative-prompt")?.value,
    ).toBe("low contrast");
    expect(target.querySelector<HTMLInputElement>("#steps")?.value).toBe("42");
    expect(target.querySelector<HTMLInputElement>("#seed")?.value).toBe("817");
    expect(target.querySelector<HTMLInputElement>('input[type="radio"][value="fixed"]')?.checked).toBe(true);
  });

  it("reusing the same gallery job again reapplies its settings", async () => {
    const savedJob = job("succeeded", {
      id: "saved-job",
      inputs: {
        negative_prompt: "low contrast",
        prompt: "a fox under the moon",
        seed: 817,
        steps: 42,
      },
    });
    const target = await renderApp({ jobs: [savedJob] });
    await reuseGalleryJob(target, savedJob.id);

    await act(async () => {
      changeTextField(target, "prompt", "edited prompt");
    });
    expect(target.querySelector<HTMLTextAreaElement>("#prompt")?.value).toBe(
      "edited prompt",
    );

    await reuseGalleryJob(target, savedJob.id);

    expect(target.querySelector<HTMLTextAreaElement>("#prompt")?.value).toBe(
      "a fox under the moon",
    );
  });

  it("Reuse settings from a job of the queue popover fills the form as the viewer's Reuse settings does, posts nothing, closes the popover and keeps the job queued", async () => {
    const recipe = {
      negative_prompt: "low contrast", prompt: "a fox under the moon", seed: 817, steps: 42, width: 640, height: 384,
    };
    // The same recipe as a queued job in the queue and as a settled job in the gallery.
    const queued = job("queued", { id: "queued-job", preset: "test-preset", inputs: recipe });
    const settled = job("succeeded", { id: "settled-job", preset: "test-preset", inputs: recipe, images: [makeJobImage(0)] });
    const fetchMock = vi.fn<FetchMock>(async () => jsonResponse({ detail: "unexpected request" }, 404));
    vi.stubGlobal("fetch", fetchMock);
    const target = await renderApp({ jobs: (input) => isActiveRead(input) ? [queued] : [settled] });
    const form = () => ({
      prompt: target.querySelector<HTMLTextAreaElement>("#prompt")?.value,
      negative: target.querySelector<HTMLTextAreaElement>("#negative-prompt")?.value,
      steps: target.querySelector<HTMLInputElement>("#steps")?.value,
      seed: target.querySelector<HTMLInputElement>("#seed")?.value,
      width: target.querySelector<HTMLInputElement>("#width")?.value,
      height: target.querySelector<HTMLInputElement>("#height")?.value,
      seedMode: target.querySelector<HTMLInputElement>('input[type="radio"][value="fixed"]')?.checked,
    });
    const before = form();
    const requestsBefore = fetchMock.mock.calls.length;

    const popover = await openQueuePopover(target);
    await act(async () => popover.querySelector<HTMLButtonElement>('[data-popover-row="queued-job"] button[aria-expanded]')!.click());
    await act(async () => buttonWithText(popover, "Reuse settings").click());
    await flushRequests();
    const fromPopover = form();
    expect(fromPopover).toMatchObject({ prompt: "a fox under the moon", negative: "low contrast", steps: "42", seed: "817", seedMode: true });
    expect(fromPopover).not.toEqual(before);
    await vi.waitFor(() => expect(document.body.querySelector('[data-testid="queue-popover"]')).toBeNull());
    // Nothing was sent, and the job is still queued.
    expect(fetchMock.mock.calls.slice(requestsBefore).filter(([, init]) => (init?.method ?? "GET") !== "GET")).toEqual([]);
    expect(target.querySelector('[data-testid="queue-badge"]')?.getAttribute("aria-label")).toBe("Generation queue: 1 active job");
    expect((await openQueuePopover(target)).querySelector('[data-popover-row="queued-job"]')).not.toBeNull();

    // The same recipe reused from the viewer fills the form with the same values.
    await act(async () => { changeTextField(target, "prompt", "edited prompt"); });
    await act(async () => { changeTextField(target, "negative-prompt", "edited negative"); });
    expect(form()).not.toEqual(fromPopover);
    await act(async () => target.querySelector<HTMLElement>('[data-testid="queue-badge"]')!.click());
    await vi.waitFor(() => expect(document.body.querySelector('[data-testid="queue-popover"]')).toBeNull());
    await reuseGalleryJob(target, settled.id);
    expect(form()).toEqual(fromPopover);
  });

  it("Reuse settings from the queue popover opens the Create drawer on a phone, with the form filled", async () => {
    vi.stubGlobal("matchMedia", ((media: string) => ({
      matches: media.includes("max-width: 63.999em"),
      media,
      onchange: null,
      addListener: () => undefined,
      removeListener: () => undefined,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
      dispatchEvent: () => false,
    })) as typeof window.matchMedia);
    const queued = job("queued", { id: "queued-job", preset: "test-preset", inputs: { prompt: "a fox under the moon", seed: 817, steps: 42 } });
    const target = await renderApp({ jobs: (input) => isActiveRead(input) ? [queued] : [] });
    const createButton = target.querySelector<HTMLButtonElement>('[data-testid="open-create-drawer"]')!;
    expect(createButton.getAttribute("aria-expanded")).toBe("false");
    const popover = await openQueuePopover(target);
    await act(async () => popover.querySelector<HTMLButtonElement>("button[aria-expanded]")!.click());
    await act(async () => buttonWithText(popover, "Reuse settings").click());
    await flushRequests();
    expect(createButton.getAttribute("aria-expanded")).toBe("true");
    const drawer = document.body.querySelector<HTMLElement>('[data-testid="create-drawer"]')!;
    expect(drawer.querySelector<HTMLTextAreaElement>("#prompt")?.value).toBe("a fox under the moon");
    expect(drawer.querySelector<HTMLInputElement>("#steps")?.value).toBe("42");
    await vi.waitFor(() => expect(document.body.querySelector('[data-testid="queue-popover"]')).toBeNull());
  });

  it("one read of the active list per tick with the form shut, open and closed again", async () => {
    vi.stubGlobal("matchMedia", ((media: string) => ({
      matches: media.includes("max-width: 63.999em"),
      media,
      onchange: null,
      addListener: () => undefined,
      removeListener: () => undefined,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
      dispatchEvent: () => false,
    })) as typeof window.matchMedia);
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    const queued = job("queued", { id: "queued-job", preset: "test-preset", inputs: { prompt: "a fox under the moon", seed: 817 } });
    let activeReads = 0;
    const target = await renderApp({
      jobs: (input) => isActiveRead(input) ? [queued] : [],
      onJobsRequest: (input) => { if (isActiveRead(input)) activeReads += 1; },
    });
    const tick = () => act(async () => { await vi.advanceTimersByTimeAsync(2000); });
    // Each tick reads the list once, whether the form is shut, open or shut again, and the badge counts the job throughout.
    const readsInOneTick = async () => {
      const before = activeReads;
      await tick();
      return activeReads - before;
    };
    expect(await readsInOneTick()).toBe(1);
    await act(async () => target.querySelector<HTMLButtonElement>('[data-testid="open-create-drawer"]')!.click());
    await flushRequests();
    expect(document.body.querySelector('[data-testid="create-drawer"] #prompt')).not.toBeNull();
    expect(await readsInOneTick()).toBe(1);
    await act(async () => document.body.querySelector<HTMLButtonElement>('[data-testid="create-drawer"] button[aria-label="Close"]')!.click());
    await flushRequests();
    expect(await readsInOneTick()).toBe(1);
    expect(target.querySelector('[data-testid="queue-badge"]')?.getAttribute("aria-label")).toBe("Generation queue: 1 active job");
  });

  it("routes a gallery source-image action to the panel and shows the no-preset notice", async () => {
    const sourceJob = job("succeeded", {
      id: "source-from-gallery",
      images: [makeJobImage(2, { url: "/jobs/source-from-gallery/images/2" })],
    });
    const target = await renderApp({ jobs: [sourceJob] });
    await act(async () => {
      target.querySelector<HTMLButtonElement>('button[aria-label^="source-from-gallery succeeded, "]')?.click();
      await flushRequests();
    });
    await act(async () => {
      document.body.querySelector<HTMLButtonElement>('[aria-label="Use as source image (image 3)"]')?.click();
      await flushRequests();
    });
    expect(document.body.querySelector('[role="dialog"]')).toBeNull();
    expect(target.querySelector('[role="alert"]')?.textContent)
      .toContain("Choose a model with an image input to use this image as a source.");
  });

  it("a failed submitted job from default Favorites opens its error from the top-bar notice, not the form", async () => {
    vi.useFakeTimers();
    const fetchMock = vi.fn<FetchMock>();
    fetchMock
      .mockResolvedValueOnce(jsonResponse(job("queued")))
      .mockResolvedValueOnce(
        jsonResponse(job("failed", { error: "The prompt was rejected." })),
      );
    vi.stubGlobal("fetch", fetchMock);
    vi.stubGlobal("crypto", { randomUUID: () => "random-key" });

    const failed = job("failed", { id: "job-1", error: "The prompt was rejected." });
    const target = await renderApp({ initialView: null, jobs: input => isActiveRead(input) ? [] : [failed] });
    await submitForm(target);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2000);
    });

    expect(target.querySelector('[data-layout-column="form"] [role="alert"]')).toBeNull();
    expect(target.querySelector('[data-layout-column="form"] [role="status"]')).toBeNull();
    expect(target.querySelector('[data-testid="job-failure-notice"]')?.textContent).toContain("1 job failed");
    expect(target.querySelector('[data-testid="job-failure-announcer"]')?.textContent).toBe("1 job failed");
    expect(target.querySelector('[data-testid="job-failure-notice"]')?.hasAttribute("role")).toBe(false);
    expect(target.querySelector('button[aria-label^="job-1 failed, "]')).toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(2);

    const notice = target.querySelector<HTMLElement>('[data-testid="job-failure-notice"]')!;
    await act(async () => buttonWithText(notice, "View").click());
    await act(async () => { await flushRequests(); });
    await vi.waitFor(() => expect(document.body.textContent).toContain("The prompt was rejected."));
    const viewer = dialogContaining("The prompt was rejected.");
    expect(viewer).not.toBeNull();
    expect(target.querySelector('[data-layout-column="form"] [role="status"]')).toBeNull();
    await act(async () => { buttonWithText(viewer, "Close").click(); await flushRequests(); });
    expect(target.querySelector('button[aria-label^="job-1 failed, "]')).not.toBeNull();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(6000);
    });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("a lost submitted job from default Favorites opens its reason from the top-bar notice", async () => {
    vi.useFakeTimers();
    const fetchMock = vi.fn<FetchMock>()
      .mockResolvedValueOnce(jsonResponse(job("queued", { id: "lost-job" })))
      .mockResolvedValueOnce(jsonResponse(job("lost", { id: "lost-job", error: "The worker disappeared." })));
    vi.stubGlobal("fetch", fetchMock);
    vi.stubGlobal("crypto", { randomUUID: () => "random-key" });
    const lost = job("lost", { id: "lost-job", error: "The worker disappeared." });
    const target = await renderApp({ initialView: null, jobs: input => isActiveRead(input) ? [] : [lost] });
    await submitForm(target);
    await act(async () => { await vi.advanceTimersByTimeAsync(2000); await flushRequests(); });

    expect(target.querySelector('[data-testid="job-failure-notice"]')?.textContent).toContain("1 job failed");
    expect(target.querySelector('[data-layout-column="form"] [role="status"]')).toBeNull();
    await act(async () => buttonWithText(target.querySelector('[data-testid="job-failure-notice"]'), "View").click());
    await vi.waitFor(() => expect(document.body.textContent).toContain("The worker disappeared."));
    expect(dialogContaining("The worker disappeared.")).not.toBeNull();
  });

  it("coalesces nearby failures and View opens the newest while All jobs keeps both tiles", async () => {
    vi.useFakeTimers();
    const fetchMock = vi.fn<FetchMock>()
      .mockResolvedValueOnce(jsonResponse(job("queued", { id: "failure-one" })))
      .mockResolvedValueOnce(jsonResponse(job("queued", { id: "failure-two" })))
      .mockResolvedValueOnce(jsonResponse(job("failed", { id: "failure-one", error: "First reason." })))
      .mockResolvedValueOnce(jsonResponse(job("failed", { id: "failure-two", error: "Newest reason." })));
    vi.stubGlobal("fetch", fetchMock);
    vi.stubGlobal("crypto", { randomUUID: () => `random-${fetchMock.mock.calls.length}` });
    const failures = [
      job("failed", { id: "failure-one", error: "First reason." }),
      job("failed", { id: "failure-two", error: "Newest reason." }),
    ];
    const target = await renderApp({ initialView: null, jobs: input => isActiveRead(input) ? [] : failures });
    await submitForm(target, "first prompt");
    await submitForm(target, "second prompt");
    await act(async () => { await vi.advanceTimersByTimeAsync(2000); await flushRequests(); });

    expect(target.querySelectorAll('[data-testid="job-failure-notice"]')).toHaveLength(1);
    expect(target.querySelector('[data-testid="job-failure-notice"]')?.textContent).toContain("2 jobs failed");
    await act(async () => buttonWithText(target.querySelector('[data-testid="job-failure-notice"]'), "View").click());
    await vi.waitFor(() => expect(document.body.textContent).toContain("Newest reason."));
    expect(target.querySelector('.gallery-view-tab--all[aria-current="true"]')).not.toBeNull();
    expect(dialogContaining("Newest reason.")).not.toBeNull();
    expect(dialogContaining("First reason.")).toBeNull();
    const viewer = dialogContaining("Newest reason.")!;
    await act(async () => { buttonWithText(viewer, "Close").click(); await flushRequests(); });
    await vi.waitFor(() => expect(dialogContaining("Newest reason.")).toBeNull());
    expect(target.querySelector('.gallery-view-tab--all[aria-current="true"]')).not.toBeNull();
    expect(target.querySelector('button[aria-label^="failure-one failed, "]')).not.toBeNull();
    expect(target.querySelector('button[aria-label^="failure-two failed, "]')).not.toBeNull();
  });

  it("a succeeded job adds no top-bar failure notice", async () => {
    vi.useFakeTimers();
    const fetchMock = vi.fn<FetchMock>()
      .mockResolvedValueOnce(jsonResponse(job("queued")))
      .mockResolvedValueOnce(jsonResponse(job("succeeded", { images: [makeJobImage(0)] })));
    vi.stubGlobal("fetch", fetchMock);
    vi.stubGlobal("crypto", { randomUUID: () => "random-key" });
    const target = await renderApp({ initialView: null });
    await submitForm(target);
    await act(async () => { await vi.advanceTimersByTimeAsync(2000); await flushRequests(); });

    expect(target.querySelector('[data-testid="job-failure-notice"]')).toBeNull();
    expect(target.querySelector('[data-layout-column="form"] [role="status"]')).toBeNull();
    expect(target.querySelector('[data-testid="queue-badge"]')?.getAttribute("aria-label"))
      .toBe("Generation queue: nothing generating");
  });

  it("does not notify for a failed job that is already in the initial gallery list", async () => {
    const alreadyFailed = job("failed", { id: "old-failure", error: "Old failure." });
    const target = await renderApp({
      initialView: null,
      jobs: input => isActiveRead(input) ? [] : [alreadyFailed],
    });
    expect(target.querySelector('[data-testid="job-failure-notice"]')).toBeNull();
  });

  it("validation errors from the api are shown", async () => {
    const fetchMock = vi.fn<FetchMock>().mockResolvedValueOnce(
      jsonResponse(
        { detail: { errors: ["steps must be at least 1"] } },
        422,
      ),
    );
    vi.stubGlobal("fetch", fetchMock);
    vi.stubGlobal("crypto", { randomUUID: () => "random-key" });

    const target = await renderApp();
    await submitForm(target);

    expect(target.querySelector('[role="alert"]')?.textContent).toBe(
      "steps must be at least 1",
    );
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("a seed beyond the safe integer range is rejected before submission", async () => {
    const fetchMock = vi
      .fn<FetchMock>()
      .mockResolvedValue(jsonResponse(job("succeeded")));
    vi.stubGlobal("fetch", fetchMock);
    vi.stubGlobal("crypto", { randomUUID: () => "random-key" });

    const target = await renderApp();
    const enteredSeeds: number[] = [Number.MAX_SAFE_INTEGER, 7];
    for (const enteredSeed of enteredSeeds) {
      enterSeed(target, String(enteredSeed));
      await submitForm(target);
    }

    expect(fetchMock).toHaveBeenCalledTimes(enteredSeeds.length);
    for (const [index, [, init]] of fetchMock.mock.calls.entries()) {
      const requestBody = JSON.parse(String(init?.body)) as CreateJobRequest;
      const requestSeed = requestBody.inputs?.["seed"];
      const enteredSeed = enteredSeeds[index];
      expect(typeof requestSeed).toBe("number");
      expect(requestSeed === enteredSeed).toBe(true);
    }

    for (const invalidSeed of [
      "1.5",
      "-1",
      "9007199254740992",
      " ",
      "0x10",
      "+5",
      "1e3",
    ]) {
      const requestCount = fetchMock.mock.calls.length;
      enterSeed(target, invalidSeed);
      await submitForm(target);

      expect(target.querySelector<HTMLInputElement>("#seed")?.value).toBe(
        invalidSeed,
      );
      expect(fetchMock).toHaveBeenCalledTimes(requestCount);
      expect(target.querySelector('[role="alert"]')?.textContent).toBe(
        "Seed must be an integer between 0 and " +
          Number.MAX_SAFE_INTEGER +
          ".",
      );
    }
  });

  it("a lost job stops polling", async () => {
    vi.useFakeTimers();
    const fetchMock = vi.fn<FetchMock>();
    fetchMock
      .mockResolvedValueOnce(jsonResponse(job("queued")))
      .mockResolvedValueOnce(
        jsonResponse(job("lost", { error: "The backend was lost." })),
      );
    vi.stubGlobal("fetch", fetchMock);
    vi.stubGlobal("crypto", { randomUUID: () => "random-key" });

    const target = await renderApp();
    await submitForm(target);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2000);
    });

    expect(target.querySelector('[data-layout-column="form"] [role="alert"]')).toBeNull();
    expect(target.querySelector('[data-layout-column="form"] [role="status"]')).toBeNull();
    expect(target.querySelector('button[aria-label^="job-1 lost, "]')).not.toBeNull();
    expect(target.querySelector('.gallery-grid [data-state="lost"] .mantine-Badge-root')).not.toBeNull();
    const jobReads = () =>
      fetchMock.mock.calls.filter(
        ([input, init]) =>
          init?.method === "GET" && String(input) === "/jobs/job-1",
      ).length;
    expect(jobReads()).toBe(1);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(6000);
    });
    expect(jobReads()).toBe(1);
  });

  it("Add to Prompt in the Reverse tags drawer appends the tags to the form's Prompt through the context, and the drawer stays open", async () => {
    const target = await renderApp();
    const throughForm = globalThis.fetch;
    vi.stubGlobal("fetch", ((input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input).endsWith("/tags/analyze")) {
        return Promise.resolve(jsonResponse({
          character: [{ tag: "saber_(fate)", score: 0.9 }],
          general: [{ tag: "long_hair", score: 0.8 }, { tag: "smile", score: 0.7 }],
          rating: { general: 0.9, sensitive: 0.05, questionable: 0.03, explicit: 0.02 },
          model: "my-tagger.onnx",
        }));
      }
      return throughForm(input, init);
    }) satisfies typeof fetch);
    URL.createObjectURL = vi.fn(() => "blob:preview");
    URL.revokeObjectURL = vi.fn();
    const prompt = () => target.querySelector<HTMLTextAreaElement>("#prompt")!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set?.call(prompt(), "1girl, long hair");
      prompt().dispatchEvent(new Event("input", { bubbles: true }));
    });

    const opener = Array.from(target.querySelectorAll<HTMLButtonElement>("header button")).find((button) => button.textContent?.trim() === "Reverse tags")!;
    await act(async () => opener.click());
    await vi.waitFor(() => expect(document.body.querySelector('[data-testid="reverse-tags-drawer"] input[type="file"]')).not.toBeNull());
    const input = document.body.querySelector<HTMLInputElement>('[data-testid="reverse-tags-drawer"] input[type="file"]')!;
    Object.defineProperty(input, "files", { configurable: true, value: [new File(["PNGDATA"], "picture.png", { type: "image/png" })] });
    await act(async () => { input.dispatchEvent(new Event("change", { bubbles: true })); });
    const drawer = () => document.body.querySelector<HTMLElement>('[data-testid="reverse-tags-drawer"]')!;
    await vi.waitFor(() => expect(drawer().querySelector('[data-testid="reverse-tags-result"]')).not.toBeNull());

    await act(async () => buttonWithText(drawer(), "Add to Prompt").click());
    // The tags the form held are not repeated, and the one with parentheses is escaped for the prompt.
    expect(prompt().value).toBe("1girl, long hair, saber \\(fate\\), smile");
    expect(drawer().querySelector('[role="status"]')?.textContent).toBe("Added the tags to Prompt");
    expect(drawer().querySelector('[data-testid="reverse-tags-result"]')).not.toBeNull();
    expect(drawer().getAttribute("aria-hidden")).toBeNull();
  });
});
