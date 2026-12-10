import { act, type ComponentProps } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getPresets, listCharacters, listJobs, listTagGroups, type CreateJobRequest, type Job, type Preset } from "../api/client";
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

const WITHOUT_VARIATION: Preset = {
  name: "plain-preset",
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
  default: false,
};
const preset: Preset = {
  ...WITHOUT_VARIATION,
  name: "variation-preset",
  default: true,
  variation: { seed: { default: 0, min: 0, max: 18446744073709551615 }, strength: { default: 0, min: 0, max: 1 } },
};

let root: Root | undefined;
let container: HTMLDivElement | undefined;
let fetchMock: ReturnType<typeof vi.fn<FetchMock>>;
let closeDrawer: ReturnType<typeof vi.fn<() => void>>;
/** The 1-based post that the fake api refuses, or null. */
let refusePost: number | null;
/** What the form shows in the seed and variation seed fields as each post arrives. */
let seedAtPost: string[];
let variationSeedAtPost: string[];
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
  variationSeedAtPost = [];
  postsWhenClosed = [];
  closeDrawer = vi.fn(() => { postsWhenClosed.push(posts().length); });
  vi.mocked(getPresets).mockResolvedValue([preset, WITHOUT_VARIATION]);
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
    variationSeedAtPost.push(container?.querySelector<HTMLInputElement>("#variation-seed")?.value ?? "");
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

const postedVariationSeeds = () => postedBodies().map((body) => body.inputs?.["variation_seed"]);
const field = (target: HTMLElement, selector: string) => target.querySelector<HTMLInputElement>(selector)!;
const strengthField = (target: HTMLElement) => field(target, "#variation-strength");
const variationSeedField = (target: HTMLElement) => field(target, "#variation-seed");
const group = (target: HTMLElement) => target.querySelector<HTMLElement>('[data-testid="variation-group"]');
const BASE_INPUT_KEYS = ["cfg", "height", "negative_prompt", "prompt", "seed", "steps", "width"];

describe("Variation fields", () => {
  it("are shown in Settings for a preset whose workflow offers variation, off by default, with the variation seed hidden until the strength is above 0", async () => {
    const target = await renderPanel();
    const variation = group(target)!;
    expect(variation).not.toBeNull();
    expect(target.querySelector('[data-testid="toggle-settings"]')!.closest("div")!.contains(variation)).toBe(true);
    expect(variation.querySelector("#variation-heading")?.textContent).toBe("Variation");
    expect(variation.querySelector('label[for="variation-strength"]')?.textContent).toBe("Strength");
    expect(strengthField(target).value).toBe("0");
    expect(strengthField(target).getAttribute("inputmode")).toBe("decimal");
    // Strength 0 is off: the variation seed and its Random and Fixed control are not in the form, not shown disabled.
    expect(variation.querySelector('label[for="variation-seed"]')).toBeNull();
    expect(target.querySelector("#variation-seed")).toBeNull();
    expect(variation.querySelectorAll('input[type="radio"]')).toHaveLength(0);
    expect(settingsSummary(target)).not.toContain("var");
    // Above 0 they appear, enabled and Random, below Seed and Images in the same Settings section.
    await type(strengthField(target), "0.25");
    expect(variation.querySelector('label[for="variation-seed"]')?.textContent).toBe("Variation seed");
    // Below Seed and Images, in the same Settings section.
    const seed = seedField(target);
    expect(seed.compareDocumentPosition(strengthField(target)) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(countField(target).compareDocumentPosition(variationSeedField(target)) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(variationSeedField(target).disabled).toBe(false);
    for (const radio of variation.querySelectorAll<HTMLInputElement>('input[type="radio"]')) expect(radio.disabled).toBe(false);
    expect(variation.querySelector<HTMLInputElement>('input[type="radio"][value="random"]')?.checked).toBe(true);
  });

  it("are not in the form for a preset whose workflow offers none", async () => {
    vi.mocked(getPresets).mockResolvedValue([{ ...WITHOUT_VARIATION, default: true }]);
    const target = await renderPanel();
    expect(group(target)).toBeNull();
    expect(target.querySelector("#variation-strength")).toBeNull();
    expect(target.querySelector("#variation-seed")).toBeNull();
    // Nothing about variation is sent, as before.
    vi.mocked(randomSeed).mockReturnValue(17);
    await submit(target);
    expect(postedBodies()[0]!.inputs).toEqual({
      prompt: expect.any(String), negative_prompt: expect.any(String), seed: 17, steps: 28, cfg: 6, width: 832, height: 1216,
    });
  });

  it("are left out of Retouch, which runs workflows the preset does not describe", async () => {
    const target = await renderPanel();
    expect(group(target)).not.toBeNull();
    await click(target.querySelector('[data-testid="mode-switch"] input[value="retouch"]'));
    expect(group(target)).toBeNull();
    await click(target.querySelector('[data-testid="mode-switch"] input[value="create"]'));
    expect(group(target)).not.toBeNull();
  });

  it("send nothing for variation at strength 0, so the request is the one a preset without variation sends", async () => {
    vi.mocked(randomSeed).mockReturnValue(17);
    const target = await renderPanel();
    await submit(target);
    const sent = postedBodies()[0]!.inputs!;
    expect(Object.keys(sent).sort()).toEqual(BASE_INPUT_KEYS);
    expect(sent["seed"]).toBe(17);
    // A strength typed back to 0 is the same, and a variation seed left in the field is not sent.
    await type(strengthField(target), "0.4");
    await type(variationSeedField(target), "9");
    await type(strengthField(target), "0");
    expect(target.querySelector("#variation-seed")).toBeNull();
    fetchMock.mockClear();
    await submit(target);
    expect(Object.keys(postedBodies()[0]!.inputs!).sort()).toEqual(BASE_INPUT_KEYS);
  });

  it("send the strength and a random variation seed above 0, enable the seed, and show the strength in the summary", async () => {
    const target = await renderPanel();
    await type(strengthField(target), "0.25");
    expect(variationSeedField(target).disabled).toBe(false);
    expect(settingsSummary(target)).toBe("Settingsseed random · 28 steps · var 0.25");
    await submit(target);
    // The base seed is drawn first, then the variation seed; the field shows the one used.
    expect(postedBodies()[0]!.inputs).toMatchObject({ seed: 101, variation_strength: 0.25, variation_seed: 102 });
    expect(variationSeedField(target).value).toBe("102");
    await type(countField(target), "3");
    expect(settingsSummary(target)).toContain("seed random · 28 steps · ×3 · var 0.25");
  });

  it("keep the base seed of the first job for every job of a batch and vary the variation seed: Random draws one per job", async () => {
    const target = await renderPanel();
    await type(strengthField(target), "0.5");
    await type(countField(target), "3");
    await submit(target);

    expect(posts()).toHaveLength(3);
    expect(postedSeeds()).toEqual([101, 101, 101]);
    expect(postedVariationSeeds()).toEqual([102, 103, 104]);
    expect(postedBodies().map((body) => body.inputs?.["variation_strength"])).toEqual([0.5, 0.5, 0.5]);
    expect(randomSeed).toHaveBeenCalledTimes(4);
    expect(postedKeys()).toEqual(["key-1", "key-2", "key-3"]);
    // The base seed field holds the one seed throughout; the variation seed field follows the job being posted.
    expect(seedAtPost).toEqual(["101", "101", "101"]);
    expect(variationSeedAtPost).toEqual(["102", "103", "104"]);
    expect(seedField(target).value).toBe("101");
    expect(variationSeedField(target).value).toBe("104");
    // Nothing but the variation seed differs between the jobs.
    const [first, ...rest] = postedBodies();
    for (const body of rest) expect(body).toEqual({ ...first, inputs: { ...first!.inputs, variation_seed: body.inputs?.["variation_seed"] } });
  });

  it("count a Fixed variation seed up from the one typed, with a Fixed base seed that stays", async () => {
    const target = await renderPanel();
    await type(seedField(target), "50");
    await type(strengthField(target), "0.3");
    await type(variationSeedField(target), "7");
    await type(countField(target), "3");
    await submit(target);

    expect(postedSeeds()).toEqual([50, 50, 50]);
    expect(postedVariationSeeds()).toEqual([7, 8, 9]);
    expect(randomSeed).not.toHaveBeenCalled();
    expect(variationSeedField(target).value).toBe("7");
  });

  it("count a Fixed variation seed up under a Random base seed, which is drawn once", async () => {
    const target = await renderPanel();
    await type(strengthField(target), "0.3");
    await type(variationSeedField(target), "7");
    await type(countField(target), "2");
    await submit(target);
    expect(postedSeeds()).toEqual([101, 101]);
    expect(postedVariationSeeds()).toEqual([7, 8]);
    expect(randomSeed).toHaveBeenCalledTimes(1);
  });

  it("draw a random variation seed for each job under a Fixed base seed", async () => {
    const target = await renderPanel();
    await type(seedField(target), "50");
    await type(strengthField(target), "0.3");
    await type(countField(target), "2");
    await submit(target);
    expect(postedSeeds()).toEqual([50, 50]);
    expect(postedVariationSeeds()).toEqual([101, 102]);
  });

  it("leave a batch at strength 0 as it was: a new random seed for each job, or consecutive Fixed seeds", async () => {
    const target = await renderPanel();
    await type(countField(target), "3");
    await submit(target);
    expect(postedSeeds()).toEqual([101, 102, 103]);
    expect(postedVariationSeeds()).toEqual([undefined, undefined, undefined]);
    fetchMock.mockClear();
    await type(seedField(target), "50");
    await submit(target);
    expect(postedSeeds()).toEqual([50, 51, 52]);
    expect(postedVariationSeeds()).toEqual([undefined, undefined, undefined]);
  });

  it("refuse a strength that is not a number from 0 to 1, a variation seed that is not an integer and a count that would pass the largest seed, posting nothing", async () => {
    const target = await renderPanel();
    for (const value of ["1.5", "abc", "", "."]) {
      await type(strengthField(target), value);
      await submit(target);
      expect(alertText(target), `strength ${JSON.stringify(value)}`).toBe("Variation strength must be a number from 0 to 1.");
    }
    await type(strengthField(target), "0.5");
    await type(variationSeedField(target), "not a seed");
    await submit(target);
    expect(alertText(target)).toBe(`Variation seed must be an integer between 0 and ${MAX}.`);
    await type(variationSeedField(target), String(MAX));
    await type(countField(target), "2");
    await submit(target);
    expect(alertText(target)).toBe(`Counting up from variation seed ${MAX}, the last of 2 images would pass ${MAX}. Use a lower variation seed or fewer images.`);
    expect(posts()).toHaveLength(0);
    // The last of the images is the largest seed, which passes.
    await type(variationSeedField(target), String(MAX - 1));
    await submit(target);
    expect(postedVariationSeeds()).toEqual([MAX - 1, MAX]);
  });

  it("a refused Random variation seed changes nothing in the form", async () => {
    const target = await renderPanel();
    await type(strengthField(target), "9");
    await submit(target);
    expect(randomSeed).not.toHaveBeenCalled();
    // The seed field is hidden while the strength is refused; once it is above 0 the field is empty, as nothing was drawn into it.
    await type(strengthField(target), "0.4");
    expect(variationSeedField(target).value).toBe("");
  });

  it("are named and counted in Traditional Chinese", async () => {
    window.localStorage.setItem(LOCALE_STORAGE_KEY, "zh-Hant");
    const target = await renderPanel();
    expect(target.querySelector("#variation-heading")?.textContent).toBe("變體");
    expect(target.querySelector('label[for="variation-strength"]')?.textContent).toBe("強度");
    expect(target.querySelector('label[for="variation-seed"]')).toBeNull();
    await type(strengthField(target), "0.25");
    expect(target.querySelector('label[for="variation-seed"]')?.textContent).toBe("變體種子");
    expect(settingsSummary(target)).toContain("· 變體 0.25");
    await type(strengthField(target), "2");
    await submit(target);
    expect(alertText(target)).toBe("變體強度必須是 0 到 1 之間的數字。");
  });
});

describe("Generate variations", () => {
  const made = () => makeJob({
    id: "made-1", state: "succeeded", workflow: "create-flow", preset: "variation-preset",
    inputs: { prompt: "1girl", negative_prompt: "", seed: 4242, steps: 30, cfg: 6, width: 832, height: 1216, variation_seed: 0, variation_strength: 0 },
  });

  it("fills the form from a job without a variation: its seed Fixed, strength 0.25, a Random variation seed, four images, and posts nothing", async () => {
    const consumed = vi.fn();
    const job = made();
    const target = await renderPanel({ variations: job, onVariationsConsumed: consumed });
    await vi.waitFor(() => expect(consumed).toHaveBeenCalledWith(job));
    await vi.waitFor(() => expect(seedField(target).value).toBe("4242"));
    expect(target.querySelector<HTMLInputElement>('input[type="radio"][value="fixed"]')?.checked).toBe(true);
    expect(strengthField(target).value).toBe("0.25");
    expect(variationSeedField(target).value).toBe("");
    expect(variationSeedField(target).disabled).toBe(false);
    const variationRadios = group(target)!.querySelectorAll<HTMLInputElement>('input[type="radio"]');
    expect([...variationRadios].find((radio) => radio.checked)?.value).toBe("random");
    expect(countField(target).value).toBe("4");
    expect(field(target, "#steps").value).toBe("30");
    expect(target.querySelector('[data-testid="toggle-settings"]')!.getAttribute("aria-expanded")).toBe("true");
    expect(settingsSummary(target)).toContain("seed fixed · 30 steps · ×4 · var 0.25");
    expect(posts()).toHaveLength(0);
    expect(randomSeed).not.toHaveBeenCalled();

    // Generate then posts four jobs on the one base seed, each with a variation seed of its own.
    await submit(target);
    expect(postedSeeds()).toEqual([4242, 4242, 4242, 4242]);
    expect(postedVariationSeeds()).toEqual([101, 102, 103, 104]);
    expect(postedBodies().every((body) => body.inputs?.["variation_strength"] === 0.25)).toBe(true);
  });

  it("keeps the strength of a job that had a variation", async () => {
    const job = makeJob({ ...made(), inputs: { ...made().inputs, variation_seed: 12, variation_strength: 0.4 } });
    const target = await renderPanel({ variations: job });
    await vi.waitFor(() => expect(strengthField(target).value).toBe("0.4"));
    expect(variationSeedField(target).value).toBe("");
    expect(countField(target).value).toBe("4");
    expect(posts()).toHaveLength(0);
  });
});

describe("Reuse settings and Regenerate of a variation job", () => {
  /** A finished job as the api records the request the form sent: a variation job, or with `strength` 0 a plain one. */
  async function finishedJob(strength: string): Promise<Job> {
    const target = await renderPanel();
    await type(seedField(target), "50");
    await type(strengthField(target), strength);
    if (strength !== "0") await type(variationSeedField(target), "77");
    await submit(target);
    const request = postedBodies()[0]!;
    fetchMock.mockClear();
    vi.mocked(randomSeed).mockClear();
    await act(async () => root?.unmount());
    root = undefined;
    container?.remove();
    return makeJob({
      id: "made-1", state: "succeeded", workflow: request.workflow, preset: request.preset ?? null,
      inputs: request.inputs ?? {}, settings: request.settings ?? null,
    });
  }

  it("Reuse settings puts back the strength and the variation seed, Fixed; a job without a variation puts back strength 0", async () => {
    const job = await finishedJob("0.35");
    const target = await renderPanel({ reuse: job });
    await vi.waitFor(() => expect(strengthField(target).value).toBe("0.35"));
    expect(variationSeedField(target).value).toBe("77");
    expect([...group(target)!.querySelectorAll<HTMLInputElement>('input[type="radio"]')].find((radio) => radio.checked)?.value).toBe("fixed");
    expect(seedField(target).value).toBe("50");
    expect(posts()).toHaveLength(0);

    await rerenderPanel({ reuse: makeJob({ ...job, id: "plain-1", inputs: { ...job.inputs, variation_strength: 0, variation_seed: 0 } }) });
    await vi.waitFor(() => expect(strengthField(target).value).toBe("0"));
    expect(target.querySelector("#variation-seed")).toBeNull();
  });

  it("Regenerate of a variation job keeps its seed and strength and draws a new random variation seed", async () => {
    const job = await finishedJob("0.35");
    vi.mocked(randomSeed).mockReturnValue(9001);
    const consumed = vi.fn();
    const target = await renderPanel({ regenerate: job, onRegenerateConsumed: consumed });
    await vi.waitFor(() => expect(posts()).toHaveLength(1));
    expect(consumed).toHaveBeenCalledWith(job);
    expect(postedBodies()[0]!.inputs).toMatchObject({ seed: 50, variation_strength: 0.35, variation_seed: 9001, steps: 28, cfg: 6, width: 832, height: 1216 });
    expect(job.inputs["variation_seed"]).toBe(77);
    expect(postedKeys()).toEqual(["key-2"]);
    // The one new seed is the variation seed, and the form shows what was sent.
    expect(randomSeed).toHaveBeenCalledTimes(1);
    expect(seedField(target).value).toBe("50");
    expect(strengthField(target).value).toBe("0.35");
    expect(variationSeedField(target).value).toBe("9001");
    expect(target.querySelector('[data-testid="regenerate-stopped"]')).toBeNull();
  });

  it("Regenerate of a job without a variation is what it was: a new random seed and nothing sent for variation", async () => {
    const job = await finishedJob("0");
    vi.mocked(randomSeed).mockReturnValue(9001);
    await renderPanel({ regenerate: job });
    await vi.waitFor(() => expect(posts()).toHaveLength(1));
    const { inputs } = postedBodies()[0]!;
    expect(inputs).toMatchObject({ seed: 9001, steps: 28 });
    expect(Object.keys(inputs!).sort()).toEqual(BASE_INPUT_KEYS);
    expect(randomSeed).toHaveBeenCalledTimes(1);
  });

  it("Regenerate stops, posting nothing, when the job's preset no longer offers the variation the job was made with", async () => {
    const job = await finishedJob("0.35");
    vi.mocked(getPresets).mockResolvedValue([{ ...preset, variation: null }]);
    const target = await renderPanel({ regenerate: job });
    await vi.waitFor(() => expect(target.querySelector('[data-testid="regenerate-stopped"]')).not.toBeNull());
    expect(posts()).toHaveLength(0);
  });
});

describe("Variation with an image input, a preset's bounds and values that must not reach the inputs", () => {
  /** Chooses a source image, as the Retouch tests do. */
  async function attachSource(target: HTMLElement): Promise<void> {
    const input = target.querySelector<HTMLInputElement>("#source-image")!;
    Object.defineProperty(input, "files", { configurable: true, value: [new File(["source-bytes"], "source.png", { type: "image/png" })] });
    await act(async () => input.dispatchEvent(new Event("change", { bubbles: true })));
  }

  it("the group is left out while an image input is set, and nothing is sent for variation, however the strength was set", async () => {
    const target = await renderPanel();
    await type(strengthField(target), "0.4");
    await type(variationSeedField(target), "9");
    expect(group(target)).not.toBeNull();
    await attachSource(target);
    await vi.waitFor(() => expect(group(target)).toBeNull());
    expect(settingsSummary(target)).not.toContain("var");
    await submit(target);
    expect(posts()).toHaveLength(1);
    const { workflow, inputs } = postedBodies()[0]!;
    expect(workflow).toBe("img2img-flow");
    expect(Object.keys(inputs!).filter((key) => key.startsWith("variation_"))).toEqual([]);
  });

  it("takes the strength's bounds and the variation seed's largest value from the preset", async () => {
    vi.mocked(getPresets).mockResolvedValue([{
      ...preset,
      variation: { seed: { default: 0, min: 0, max: 100 }, strength: { default: 0, min: 0, max: 0.5 } },
    }]);
    const target = await renderPanel();
    expect(group(target)!.querySelector('label[for="variation-strength"]')?.closest("div")?.textContent).toContain("up to 0.5");
    await type(strengthField(target), "0.6");
    await submit(target);
    expect(alertText(target)).toBe("Variation strength must be a number from 0 to 0.5.");
    await type(strengthField(target), "0.5");
    await type(variationSeedField(target), "101");
    await submit(target);
    expect(alertText(target)).toBe("Variation seed must be an integer between 0 and 100.");
    await type(variationSeedField(target), "100");
    await type(countField(target), "2");
    await submit(target);
    expect(alertText(target)).toBe("Counting up from variation seed 100, the last of 2 images would pass 100. Use a lower variation seed or fewer images.");
    expect(posts()).toHaveLength(0);
    await type(variationSeedField(target), "99");
    await submit(target);
    expect(postedVariationSeeds()).toEqual([99, 100]);
    expect(postedBodies().map((body) => body.inputs?.["variation_strength"])).toEqual([0.5, 0.5]);
  });

  it("holds a variation seed to the largest safe integer when the contract allows more", async () => {
    const target = await renderPanel();
    await type(strengthField(target), "0.5");
    await type(variationSeedField(target), String(MAX + 1));
    await submit(target);
    expect(alertText(target)).toBe(`Variation seed must be an integer between 0 and ${MAX}.`);
    expect(posts()).toHaveLength(0);
  });

  /** A preset, as the api never lists one, whose params name the variation inputs, and a job that recorded them. */
  const withParams = (base: Preset): Preset => ({ ...base, params: { ...base.params, variation_strength: 0.9, variation_seed: 5 } });
  const reused = () => makeJob({
    id: "made-1", state: "succeeded", workflow: "create-flow", preset: "variation-preset",
    inputs: { prompt: "1girl", negative_prompt: "", seed: 4242, steps: 30, cfg: 6, width: 832, height: 1216, variation_seed: 12, variation_strength: 0.9 },
  });

  it("a value the preset's params or a reused job holds for the variation never reaches the request: the fields alone set it", async () => {
    vi.mocked(getPresets).mockResolvedValue([withParams(preset)]);
    const target = await renderPanel({ reuse: makeJob({ ...reused(), inputs: { ...reused().inputs, variation_strength: 0, variation_seed: 0 } }) });
    await vi.waitFor(() => expect(seedField(target).value).toBe("4242"));
    await submit(target);
    expect(Object.keys(postedBodies()[0]!.inputs!).filter((key) => key.startsWith("variation_"))).toEqual([]);

    fetchMock.mockClear();
    await type(strengthField(target), "0.4");
    await type(variationSeedField(target), "7");
    await submit(target);
    expect(postedBodies()[0]!.inputs).toMatchObject({ variation_strength: 0.4, variation_seed: 7 });
  });

  it("a value a reused job holds for the variation is not sent for a preset that offers none", async () => {
    vi.mocked(getPresets).mockResolvedValue([withParams({ ...WITHOUT_VARIATION, name: "variation-preset", default: true })]);
    const target = await renderPanel({ reuse: reused() });
    await vi.waitFor(() => expect(seedField(target).value).toBe("4242"));
    expect(group(target)).toBeNull();
    await submit(target);
    expect(Object.keys(postedBodies()[0]!.inputs!).filter((key) => key.startsWith("variation_"))).toEqual([]);
  });
});

describe("Settings opened by Generate variations, or as Reuse settings leaves it", () => {
  const made = () => makeJob({
    id: "made-1", state: "succeeded", workflow: "create-flow", preset: "variation-preset",
    inputs: { prompt: "1girl", negative_prompt: "", seed: 4242, steps: 30, cfg: 6, width: 832, height: 1216, variation_seed: 0, variation_strength: 0 },
  });

  /** Counts the calls that scroll the Settings fields into view; the test setup gives jsdom a scrollIntoView that does nothing. */
  function countSettingsScrolls(): () => number {
    const spy = vi.spyOn(HTMLElement.prototype, "scrollIntoView");
    return () => spy.mock.contexts.filter((element) => (element as HTMLElement).dataset["testid"] === "settings-fields").length;
  }

  /** Lets a few animation frames pass, in which Settings' opening ends and anything it starts has run. */
  async function frames(count = 6): Promise<void> {
    await act(async () => {
      for (let index = 0; index < count; index += 1) await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
    });
  }

  async function pressSettings(target: HTMLElement): Promise<void> {
    await click(target.querySelector('[data-testid="toggle-settings"]'));
    await frames();
  }

  it("Generate variations opens Settings without scrolling the form to it, while its row still does", async () => {
    const scrolls = countSettingsScrolls();
    const target = await renderPanel({ variations: made() });
    await vi.waitFor(() => expect(target.querySelector('[data-testid="toggle-settings"]')!.getAttribute("aria-expanded")).toBe("true"));
    await vi.waitFor(() => expect(countField(target).value).toBe("4"));
    await frames();
    expect(scrolls()).toBe(0);
    // The row, closed and opened again, scrolls as before.
    await pressSettings(target);
    await pressSettings(target);
    expect(scrolls()).toBe(1);
  });

  it("Reuse settings leaves Settings as it was and scrolls nothing, also after the row opened and closed it", async () => {
    const scrolls = countSettingsScrolls();
    const target = await renderPanel();
    await pressSettings(target);
    await pressSettings(target);
    expect(scrolls()).toBe(1);
    await rerenderPanel({ reuse: made() });
    await vi.waitFor(() => expect(seedField(target).value).toBe("4242"));
    await frames();
    expect(target.querySelector('[data-testid="toggle-settings"]')!.getAttribute("aria-expanded")).toBe("false");
    expect(scrolls()).toBe(1);
  });
});
