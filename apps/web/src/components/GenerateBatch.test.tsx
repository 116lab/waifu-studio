import { act, type ComponentProps } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getPresets, listCharacters, listJobs, listTagGroups, type CreateJobRequest, type Preset } from "../api/client";
import { LOCALE_STORAGE_KEY } from "../i18n";
import { AppProviders } from "../theme";
import { randomSeed } from "../seed";
import { makeJob } from "../test-factories";
import { CreateDrawerContext } from "./CreateDrawerContext";
import GeneratePanel from "./GeneratePanel";
import { withQueue } from "./generatePanelTestKit";

const PanelWithQueue = withQueue(GeneratePanel);
type PanelWithQueueProps = ComponentProps<typeof PanelWithQueue>;

vi.mock("../api/client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../api/client")>()),
  getPresets: vi.fn(async () => []),
  listJobs: vi.fn(async () => []),
  addAlbumItem: vi.fn(async () => ({})),
  listCharacters: vi.fn(async () => []),
  listPromptModules: vi.fn(async () => ({ modules: [], errors: [], error_count: 0 })),
  listTagGroups: vi.fn(async () => []),
}));
vi.mock("../seed", () => ({ randomSeed: vi.fn() }));
vi.mock("./retouch/MaskEditor", () => ({
  MaskEditor: ({ opened, onDone }: { opened: boolean; onDone: (blob: Blob, coverage: number) => void }) => opened
    ? <button type="button" data-testid="fake-mask-done" onClick={() => onDone(new Blob(["painted"], { type: "image/png" }), 12.3)}>Finish mask</button>
    : null,
}));

Object.defineProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT", { configurable: true, value: true });

type FetchMock = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;

const preset: Preset = {
  name: "batch-preset",
  model: "test-model.safetensors",
  workflow: "create-flow",
  license: "Test licence",
  source_url: "https://example.test/model",
  style_tags: ["clean lines"],
  negative_tags: ["blurry"],
  rating: {},
  params: { steps: 28, cfg: 6, width: 832, height: 1216 },
  size: { width: { default: 832, min: 64, max: 2048 }, height: { default: 1216, min: 64, max: 2048 } },
  inpaint: { workflow: "inpaint-flow", denoise: { default: 0.65, min: 0.2, max: 0.8 }, params: { cfg: 6, steps: 28 } },
  img2img: { workflow: "img2img-flow", denoise: { default: 0.65, min: 0.2, max: 0.9 }, params: { cfg: 6, steps: 28 } },
  default: true,
};

let root: Root | undefined;
let container: HTMLDivElement | undefined;
let fetchMock: ReturnType<typeof vi.fn<FetchMock>>;
let closeDrawer: ReturnType<typeof vi.fn<() => void>>;
/** The 1-based post that the fake api refuses, or null. */
let refusePost: number | null;
/** What the form shows in the seed field as each post arrives. */
let seedAtPost: string[];
/** How many jobs the fake api had recorded when the drawer was asked to close. */
let postsWhenClosed: number[];

function jsonResponse(body: unknown, status = 200): Response {
  return { ok: status >= 200 && status < 300, status, json: async () => body } as Response;
}

async function flush(): Promise<void> {
  for (let index = 0; index < 20; index++) await Promise.resolve();
}

beforeEach(() => {
  refusePost = null;
  seedAtPost = [];
  postsWhenClosed = [];
  closeDrawer = vi.fn(() => { postsWhenClosed.push(posts().length); });
  vi.mocked(getPresets).mockResolvedValue([preset]);
  vi.mocked(listJobs).mockResolvedValue([]);
  vi.mocked(listCharacters).mockResolvedValue([]);
  vi.mocked(listTagGroups).mockResolvedValue([]);
  let created = 0;
  const postedJobs = new Map<string, ReturnType<typeof makeJob>>();
  fetchMock = vi.fn<FetchMock>(async (input, init) => {
    // The panel reads each job it holds every two seconds of real time, so on a slow run a read can come
    // between a post and the test's look at the posts; it is answered with the job as posted and is no post.
    if (init?.method !== "POST") {
      const job = postedJobs.get(decodeURIComponent(String(input).split("/").at(-1) ?? ""));
      return job === undefined ? jsonResponse({ detail: "job not found", code: "job_not_found" }, 404) : jsonResponse(job);
    }
    created += 1;
    seedAtPost.push(container?.querySelector<HTMLInputElement>("#seed")?.value ?? "");
    if (created === refusePost) return jsonResponse({ detail: { errors: ["the queue is full"] } }, 422);
    const request = JSON.parse(String(init?.body)) as CreateJobRequest;
    const job = makeJob({ id: `job-${created}`, state: "queued", workflow: request.workflow, inputs: request.inputs ?? {} });
    postedJobs.set(job.id, job);
    return jsonResponse(job, 201);
  });
  vi.stubGlobal("fetch", fetchMock);
  let key = 0;
  vi.stubGlobal("crypto", { randomUUID: () => `key-${++key}` });
  let drawn = 100;
  vi.mocked(randomSeed).mockImplementation(() => ++drawn);
});

afterEach(async () => {
  if (root !== undefined) await act(async () => root?.unmount());
  root = undefined;
  container?.remove();
  container = undefined;
  document.body.replaceChildren();
  window.localStorage.clear();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.clearAllMocks();
});

function panel(props: PanelWithQueueProps) {
  return <AppProviders>
    <CreateDrawerContext.Provider value={closeDrawer}><PanelWithQueue {...props} /></CreateDrawerContext.Provider>
  </AppProviders>;
}

async function renderPanel(props: PanelWithQueueProps = {}): Promise<HTMLDivElement> {
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  await act(async () => {
    root?.render(panel(props));
    await flush();
  });
  await vi.waitFor(() => expect(container?.querySelector("#preset")).not.toBeNull());
  return container;
}

async function rerenderPanel(props: PanelWithQueueProps): Promise<void> {
  await act(async () => {
    root?.render(panel(props));
    await flush();
  });
}

async function type(element: HTMLInputElement | HTMLTextAreaElement | null, value: string): Promise<void> {
  if (element === null) throw new Error("Expected a field");
  await act(async () => {
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(element), "value")?.set?.call(element, value);
    element.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText", data: value }));
    await flush();
  });
}

/** Submits the form and returns at once, while a batch it started may still be posting. */
async function pressGenerate(target: HTMLElement): Promise<void> {
  await act(async () => {
    target.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    await flush();
  });
}

/** Submits the form and waits until the lock lets go of Generate, which is when the last post has settled. */
async function submit(target: HTMLElement): Promise<void> {
  await pressGenerate(target);
  const generate = target.querySelector<HTMLButtonElement>('button[type="submit"]')!;
  await vi.waitFor(() => expect(generate.disabled).toBe(false));
}

/** Retouch with an uploaded source and a painted mask, ready to submit. */
async function prepareRetouch(target: HTMLElement): Promise<void> {
  await click(target.querySelector('[data-testid="mode-switch"] input[value="retouch"]'));
  const input = target.querySelector<HTMLInputElement>("[data-testid='retouch-source-file']")!;
  Object.defineProperty(input, "files", { configurable: true, value: [new File(["source-bytes"], "source.png", { type: "image/png" })] });
  await act(async () => input.dispatchEvent(new Event("change", { bubbles: true })));
  await click(target.querySelector('[data-testid="paint-mask"]'));
  await click(document.body.querySelector('[data-testid="fake-mask-done"]'));
}

async function click(element: Element | null): Promise<void> {
  if (!(element instanceof HTMLElement)) throw new Error("Expected an element to click");
  await act(async () => { element.click(); await flush(); });
}

async function chooseSeedMode(target: HTMLElement, mode: "random" | "fixed"): Promise<void> {
  await click(target.querySelector(`input[type="radio"][value="${mode}"]`));
}

/** The jobs posted, and not the reads of the jobs the panel holds. */
const posts = () => fetchMock.mock.calls.filter(([, init]) => init?.method === "POST");
const postedBodies = () => posts().map(([, init]) => JSON.parse(String(init?.body)) as CreateJobRequest);
const postedSeeds = () => postedBodies().map((body) => body.inputs?.["seed"]);
const postedKeys = () => posts().map(([, init]) => new Headers(init?.headers).get("Idempotency-Key"));
const countField = (target: HTMLElement) => target.querySelector<HTMLInputElement>("#batch-count")!;
const seedField = (target: HTMLElement) => target.querySelector<HTMLInputElement>("#seed")!;
const settingsSummary = (target: HTMLElement) => target.querySelector('[data-testid="toggle-settings"]')!.textContent;
const alertText = (target: HTMLElement) => target.querySelector('[role="alert"]')?.textContent ?? "";
const MAX = Number.MAX_SAFE_INTEGER;

describe("Batch count", () => {
  it("is 1 by default, sits in Settings beside Seed and Steps, and posts exactly one job as before", async () => {
    vi.mocked(randomSeed).mockReturnValue(17);
    const target = await renderPanel();
    const field = countField(target);
    expect(field.value).toBe("1");
    expect(target.querySelector<HTMLLabelElement>('label[for="batch-count"]')?.textContent).toBe("Images");
    const row = field.closest(".generate-panel__settings-row")!;
    expect(row.contains(seedField(target))).toBe(true);
    expect(row.contains(target.querySelector("#steps"))).toBe(true);
    expect(settingsSummary(target)).toContain("seed random · 28 steps");
    expect(settingsSummary(target)).not.toContain("×");

    await submit(target);
    expect(posts()).toHaveLength(1);
    expect(postedSeeds()).toEqual([17]);
    expect(postedKeys()).toEqual(["key-1"]);
    expect(closeDrawer).toHaveBeenCalledTimes(1);
  });

  it("queues one job per image, each with its own random seed and key in seed order, and the seed field ends on the last", async () => {
    const target = await renderPanel();
    await type(countField(target), "4");
    expect(settingsSummary(target)).toContain("seed random · 28 steps · ×4");
    await submit(target);

    expect(postedSeeds()).toEqual([101, 102, 103, 104]);
    expect(new Set(postedKeys()).size).toBe(4);
    expect(postedKeys()).toEqual(["key-1", "key-2", "key-3", "key-4"]);
    expect(randomSeed).toHaveBeenCalledTimes(4);
    // Nothing but the seed differs between the jobs.
    const [first, ...rest] = postedBodies();
    for (const body of rest) expect(body).toEqual({ ...first, inputs: { ...first!.inputs, seed: body.inputs?.["seed"] } });
    expect(seedAtPost).toEqual(["101", "102", "103", "104"]);
    expect(seedField(target).value).toBe("104");
    // The count stays for the next submit, like Steps.
    expect(countField(target).value).toBe("4");
    // The drawer closes once, after the last job has posted.
    expect(closeDrawer).toHaveBeenCalledTimes(1);
    expect(postsWhenClosed).toEqual([4]);
  });

  it("counts up from a fixed seed and leaves the seed field on the seed typed", async () => {
    const target = await renderPanel();
    await chooseSeedMode(target, "fixed");
    await type(seedField(target), "500");
    await type(countField(target), "3");
    expect(settingsSummary(target)).toContain("seed fixed · 28 steps · ×3");
    await submit(target);

    expect(postedSeeds()).toEqual([500, 501, 502]);
    expect(new Set(postedKeys()).size).toBe(3);
    expect(seedField(target).value).toBe("500");
    expect(randomSeed).not.toHaveBeenCalled();
  });

  it("accepts a fixed seed whose last job is the largest safe integer, and refuses one past it without posting", async () => {
    const target = await renderPanel();
    await chooseSeedMode(target, "fixed");
    await type(countField(target), "3");
    await type(seedField(target), String(MAX - 2));
    await submit(target);
    expect(postedSeeds()).toEqual([MAX - 2, MAX - 1, MAX]);

    fetchMock.mockClear();
    await type(seedField(target), String(MAX - 1));
    await submit(target);
    expect(posts()).toHaveLength(0);
    expect(alertText(target)).toBe(`Counting up from seed ${MAX - 1}, the last of 3 images would pass ${MAX}. Use a lower seed or fewer images.`);
    expect(seedField(target).value).toBe(String(MAX - 1));
  });

  it("refuses a count that is empty, 0, 9, fractional, negative, an exponent or not a number, in Create and in Retouch, with a validation error and nothing posted", async () => {
    const target = await renderPanel();
    for (const value of ["", "0", "9", "2.5", "-1", "1e1", "1e", "e", "-", ".", "--", "three"]) {
      await type(countField(target), value);
      await submit(target);
      expect(posts(), `count ${JSON.stringify(value)}`).toHaveLength(0);
      expect(alertText(target), `count ${JSON.stringify(value)}`).toBe("Images must be a whole number from 1 to 8.");
      // Nothing was drawn, so the seed field is as it was, and the drawer stays.
      expect(randomSeed).not.toHaveBeenCalled();
      expect(closeDrawer).not.toHaveBeenCalled();
    }
    // The ends of the range post, and the error goes.
    for (const [value, jobs] of [["1", 1], ["8", 8]] as const) {
      fetchMock.mockClear();
      await type(countField(target), value);
      await submit(target);
      expect(posts()).toHaveLength(jobs);
      expect(alertText(target)).toBe("");
    }

    // Retouch refuses it as well, rather than posting one job, and draws no seed for it.
    await prepareRetouch(target);
    fetchMock.mockClear();
    vi.mocked(randomSeed).mockClear();
    await type(countField(target), "0");
    await submit(target);
    expect(posts()).toHaveLength(0);
    expect(alertText(target)).toBe("Images must be a whole number from 1 to 8.");
    expect(randomSeed).not.toHaveBeenCalled();
  });

  it("leaves the count as it is when Reuse settings refills the form", async () => {
    const target = await renderPanel();
    await type(countField(target), "4");
    await rerenderPanel({
      reuse: makeJob({
        id: "reused", state: "succeeded", workflow: "create-flow", preset: preset.name,
        inputs: { prompt: "reused prompt", negative_prompt: "", seed: 5, steps: 20, cfg: 6 },
      }),
    });
    // The form took the job's settings ...
    expect(target.querySelector<HTMLTextAreaElement>("#prompt")!.value).toBe("reused prompt");
    expect(seedField(target).value).toBe("5");
    expect(target.querySelector<HTMLInputElement>("#steps")!.value).toBe("20");
    // ... and left the count and the summary line's ×4 alone.
    expect(countField(target).value).toBe("4");
    expect(settingsSummary(target)).toContain("seed fixed · 20 steps · ×4");
  });

  it("takes the whole batch under one lock: Generate stays disabled until the last post settles", async () => {
    const releases: Array<() => void> = [];
    fetchMock.mockImplementation(async (input, init) => {
      // A read of a job the panel holds is answered at once, as no post.
      if (init?.method !== "POST") return jsonResponse(makeJob({ id: String(input).split("/").at(-1)!, state: "queued" }));
      await new Promise<void>((resolve) => releases.push(resolve));
      const request = JSON.parse(String(init?.body)) as CreateJobRequest;
      return jsonResponse(makeJob({ id: `job-${releases.length}`, state: "queued", inputs: request.inputs ?? {} }), 201);
    });
    const target = await renderPanel();
    const generate = target.querySelector<HTMLButtonElement>('button[type="submit"]')!;
    await type(countField(target), "3");
    await pressGenerate(target);
    for (let posted = 1; posted <= 3; posted++) {
      await vi.waitFor(() => expect(releases).toHaveLength(posted));
      expect(generate.disabled).toBe(true);
      // Another submit meanwhile adds nothing.
      await pressGenerate(target);
      expect(posts()).toHaveLength(posted);
      expect(closeDrawer).not.toHaveBeenCalled();
      await act(async () => { releases[posted - 1]!(); await flush(); });
    }
    await vi.waitFor(() => expect(generate.disabled).toBe(false));
    expect(closeDrawer).toHaveBeenCalledTimes(1);
  });

  it("stops at the post that fails and says how many were queued and how many were not sent", async () => {
    refusePost = 3;
    const target = await renderPanel();
    await type(countField(target), "5");
    await submit(target);

    expect(posts()).toHaveLength(3);
    expect(postedSeeds()).toEqual([101, 102, 103]);
    const alert = target.querySelector('[role="alert"]')!;
    expect([...alert.querySelectorAll("li")].map((item) => item.textContent)).toEqual([
      "the queue is full",
      "2 of 5 images were queued and 3 were not sent. Check the queue before pressing Generate again.",
    ]);
    expect(closeDrawer).not.toHaveBeenCalled();
    expect(target.querySelector<HTMLButtonElement>('button[type="submit"]')!.disabled).toBe(false);
  });

  it("uses the singular when one image was not sent, and adds nothing to a failure of the first post", async () => {
    refusePost = 4;
    const target = await renderPanel();
    await type(countField(target), "4");
    await submit(target);
    expect(alertText(target)).toContain("3 of 4 images were queued and 1 was not sent.");

    fetchMock.mockClear();
    // The next post, the fifth, is refused, whatever reads of the held jobs come before it.
    refusePost = 5;
    await submit(target);
    expect(posts()).toHaveLength(1);
    expect(alertText(target)).toBe("the queue is full");
  });

  it("sends a Retouch job per image with the upload read once and the same data in each request", async () => {
    const readAsDataURL = vi.spyOn(FileReader.prototype, "readAsDataURL");
    const target = await renderPanel();
    await prepareRetouch(target);
    await type(countField(target), "2");
    await submit(target);
    expect(posts()).toHaveLength(2);

    const [first, second] = postedBodies();
    expect(first!.source).toEqual({ kind: "upload", data: "c291cmNlLWJ5dGVz" });
    expect(first!.mask).toEqual({ kind: "upload", data: "cGFpbnRlZA==" });
    expect(second!.source).toEqual(first!.source);
    expect(second!.mask).toEqual(first!.mask);
    expect(postedSeeds()).toEqual([101, 102]);
    expect(postedKeys()).toEqual(["key-1", "key-2"]);
    // Once for the source and once for the mask, whatever the count.
    expect(readAsDataURL).toHaveBeenCalledTimes(2);
    expect(seedField(target).value).toBe("102");
  });

  it("is named and counted in Traditional Chinese", async () => {
    window.localStorage.setItem(LOCALE_STORAGE_KEY, "zh-Hant");
    refusePost = 2;
    const target = await renderPanel();
    expect(target.querySelector<HTMLLabelElement>('label[for="batch-count"]')?.textContent).toBe("張數");
    await type(countField(target), "3");
    expect(settingsSummary(target)).toContain("· ×3");
    await submit(target);
    expect([...target.querySelectorAll('[role="alert"] li')].map((item) => item.textContent).at(-1))
      .toBe("3 張中已排入 1 張，2 張未送出。再按「生成」之前，請先查看佇列。");
    await type(countField(target), "0");
    await submit(target);
    expect(alertText(target)).toBe("張數必須是 1 到 8 的整數。");
  });
});

describe("Batch count, one submit at a time", () => {
  it("posts one batch for a click, a second click and Ctrl+Enter made in one tick, before the form shows it is submitting", async () => {
    const target = await renderPanel();
    await type(countField(target), "3");
    const generate = target.querySelector<HTMLButtonElement>('button[type="submit"]')!;
    const prompt = target.querySelector<HTMLTextAreaElement>("#prompt")!;
    await act(async () => {
      // Nothing renders between these: Generate is still enabled for each of them.
      generate.click();
      generate.click();
      prompt.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", code: "Enter", ctrlKey: true, bubbles: true, cancelable: true }));
      target.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
      await flush();
    });
    await vi.waitFor(() => expect(generate.disabled).toBe(false));

    expect(posts()).toHaveLength(3);
    expect(postedSeeds()).toEqual([101, 102, 103]);
    expect(new Set(postedKeys())).toEqual(new Set(["key-1", "key-2", "key-3"]));
    expect(closeDrawer).toHaveBeenCalledTimes(1);
  });

  it("does not count the panel's reads of the jobs it holds as posts", async () => {
    // Only the panel's two-second reads are faked, so the test does not wait for one in real time.
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    try {
      const target = await renderPanel();
      await submit(target);
      await act(async () => { vi.advanceTimersByTime(2000); await flush(); });
      await vi.waitFor(() => expect(fetchMock.mock.calls.map(([input, init]) => `${init?.method} ${String(input)}`))
        .toEqual(["POST /jobs", "GET /jobs/job-1"]));
      expect(posts()).toHaveLength(1);
      expect(alertText(target)).toBe("");
    } finally {
      vi.useRealTimers();
    }
  });
});
