import { act, type ComponentProps } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getPresets, listCharacters, listJobs, listTagGroups, type CharacterCard, type CreateJobRequest, type Job, type Preset } from "../api/client";
import { LOCALE_STORAGE_KEY } from "../i18n";
import { AppProviders } from "../theme";
import { randomSeed } from "../seed";
import { makeJob } from "../test-factories";
import GeneratePanel from "./GeneratePanel";
import { withQueue } from "./generatePanelTestKit";
import { namesNotStartingWithVisibleText } from "./localeTestKit";
import { expectConfirmLayout } from "./confirmDialogTestKit";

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
vi.mock("../seed", () => ({ randomSeed: vi.fn(() => 17) }));
vi.mock("./retouch/MaskEditor", () => ({
  MaskEditor: ({ opened, onDone }: { opened: boolean; onDone: (blob: Blob, coverage: number) => void }) => opened
    ? <button type="button" data-testid="fake-mask-done" onClick={() => onDone(new Blob(["painted"], { type: "image/png" }), 12.3)}>Finish mask</button>
    : null,
}));

Object.defineProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT", { configurable: true, value: true });

type FetchMock = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;

const PRESET: Preset = {
  name: "style-preset", model: "style-model.safetensors", workflow: "anime",
  license: "Test licence", source_url: "https://example.test/style",
  style_tags: ["masterpiece"], negative_tags: ["low quality"], rating: {},
  params: { steps: 28, cfg: 5, width: 832, height: 1216 },
  size: { width: { default: 832, min: 64, max: 2048 }, height: { default: 1216, min: 64, max: 2048 } },
  img2img: { workflow: "anime-img2img", denoise: { default: 0.65, min: 0.2, max: 0.9 }, params: { steps: 28, cfg: 5 } },
  inpaint: { workflow: "anime-inpaint", denoise: { default: 0.65, min: 0.2, max: 0.8 }, params: { steps: 28, cfg: 5 } },
  loras: [{ name: "soft-light.safetensors", license: "Lantern Licence", source_url: "https://example.test/lora", strength_model: 0.8, strength_clip: 0.6 }],
  default: true,
};
const OTHER_PRESET: Preset = { ...PRESET, name: "other-preset", model: "other.safetensors", default: false };
/** The same preset after its LoRA was edited and the api restarted. */
const EDITED_PRESET: Preset = { ...PRESET, loras: [{ ...PRESET.loras![0]!, name: "new-light.safetensors", strength_model: 0.5 }] };
const CARD: CharacterCard = {
  id: "card-a", name: "Card A", prompt_tags: "silver hair", seed: null, preset: null, album_id: null,
  created_at: "2026-01-01T00:00:00Z", updated_at: "2026-01-01T00:00:00Z",
};
const GROUP = {
  id: "tg-glow", name: "Glow", kind: "style" as const, category: "lighting", group: "", description: "",
  tags: ["warm glow"], created_at: "2026-01-01T00:00:00Z", updated_at: "2026-01-01T00:00:00Z",
};
const TITLE = "Generate the same image again?";

let root: Root | undefined;
let container: HTMLDivElement | undefined;
let fetchMock: ReturnType<typeof vi.fn<FetchMock>>;
/** Every job the fake api has recorded, by id. */
let recorded: Map<string, Job>;
/** The state a new job is recorded in. */
let createdState: Job["state"];
/** What `GET /jobs?limit=…` answers at submit; by default every recorded job, newest first. */
let listed: (() => Promise<Job[]>) | null;

function jsonResponse(body: unknown, status = 200): Response {
  return { ok: status >= 200 && status < 300, status, json: async () => body } as Response;
}

/** The LoRAs as the api records them from its preset catalog, with the digest the model lock gives each file. */
function recordedLoras(preset: Preset | undefined) {
  return (preset?.loras ?? []).map(({ name, strength_model, strength_clip }) => ({ name, sha256: `lock-${name}`, strength_model, strength_clip }));
}

/** The job as the api records the request: its inputs with the source, mask, regions and LoRA records beside them. */
function recordJob(request: CreateJobRequest, id: string, createdAt: string, state: Job["state"]): Job {
  const inputs: Record<string, unknown> = { ...request.inputs };
  const source = request.source;
  if (source != null) {
    inputs["source_image"] = source.kind === "upload"
      ? { kind: "upload", sha256: `upload-${id}`, size: 3, media_type: "image/png" }
      : { ...source, sha256: source.kind === "source" ? sourceDigest(source.job_id) : `image-${source.job_id}-${source.index}`, size: 3, media_type: "image/png" };
  }
  const mask = request.mask;
  if (mask != null) {
    const digest = mask.kind === "upload" ? `mask-${id}` : String((recorded.get(mask.job_id)?.inputs["mask"] as Record<string, unknown>)["sha256"]);
    inputs["mask"] = { sha256: digest, width: 64, height: 64, coverage: 12.3 };
  }
  if (request.regions != null) inputs["regions"] = request.regions;
  const loras = recordedLoras([PRESET, OTHER_PRESET].find((preset) => preset.name === request.preset));
  if (loras.length > 0) inputs["loras"] = loras;
  return makeJob({
    id, state, created_at: createdAt, updated_at: createdAt,
    workflow: request.workflow, preset: request.preset ?? null, inputs, settings: request.settings ?? null,
  });
}

function sourceDigest(jobId: string): string {
  return String((recorded.get(jobId)?.inputs["source_image"] as Record<string, unknown> | undefined)?.["sha256"] ?? `source-${jobId}`);
}

function remember(job: Job): Job {
  recorded.set(job.id, job);
  return job;
}

beforeEach(() => {
  recorded = new Map();
  createdState = "queued";
  listed = null;
  vi.mocked(getPresets).mockResolvedValue([PRESET, OTHER_PRESET]);
  vi.mocked(listJobs).mockImplementation(async (options = {}) => {
    // The queue's restore and polls read the active jobs; the repeat check reads the newest few.
    if (options.active) return [];
    if (listed !== null) return listed();
    return [...recorded.values()].reverse().slice(0, options.limit);
  });
  let created = 0;
  fetchMock = vi.fn<FetchMock>(async (input, init) => {
    const url = String(input);
    if (init?.method === "POST" && url.endsWith("/jobs")) {
      created += 1;
      const request = JSON.parse(String(init.body)) as CreateJobRequest;
      return jsonResponse(remember(recordJob(request, `job-${created}`, `2026-11-03T10:00:${String(created).padStart(2, "0")}Z`, createdState)));
    }
    const id = decodeURIComponent(url.split("/jobs/")[1] ?? "");
    return jsonResponse(recorded.get(id) ?? makeJob({ id }));
  });
  vi.stubGlobal("fetch", fetchMock);
  let key = 0;
  vi.stubGlobal("crypto", { randomUUID: () => `key-${++key}` });
});

afterEach(async () => {
  if (root !== undefined) await act(async () => root?.unmount());
  root = undefined;
  container?.remove();
  container = undefined;
  document.body.replaceChildren();
  window.localStorage.clear();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
  vi.mocked(randomSeed).mockReturnValue(17);
});

async function flush(): Promise<void> {
  for (let index = 0; index < 20; index++) await Promise.resolve();
}

function panel(props: PanelWithQueueProps) {
  return <AppProviders><PanelWithQueue {...props} /></AppProviders>;
}

async function renderPanel(props: PanelWithQueueProps = {}): Promise<HTMLDivElement> {
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  await act(async () => {
    root?.render(panel(props));
    await flush();
  });
  return container;
}

async function rerenderPanel(props: PanelWithQueueProps): Promise<void> {
  await act(async () => {
    root?.render(panel(props));
    await flush();
  });
}

async function click(element: Element | null | undefined): Promise<void> {
  if (!(element instanceof HTMLElement)) throw new Error("Expected an element to click");
  await act(async () => {
    element.click();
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

async function submit(target: HTMLElement): Promise<void> {
  await act(async () => {
    target.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    await flush();
  });
}

const posts = () => fetchMock.mock.calls.filter(([input, init]) => String(input).endsWith("/jobs") && init?.method === "POST");
/** How many times the newest-job read of the repeat check has run. */
const repeatReads = () => vi.mocked(listJobs).mock.calls.filter(([options]) => !options?.active).length;
const postedBodies = () => posts().map(([, init]) => JSON.parse(String(init?.body)) as CreateJobRequest);
const byTestId = (id: string) => document.body.querySelector<HTMLElement>(`[data-testid="${id}"]`);
const submitButton = (target: HTMLElement) => target.querySelector<HTMLButtonElement>('button[type="submit"]')!;
const buttonNamed = (scope: ParentNode, name: string) => [...scope.querySelectorAll<HTMLButtonElement>("button")]
  .find((button) => button.textContent === name);

/** The confirmation, found by the title that labels it. */
function repeatDialog(title = TITLE): HTMLElement | null {
  return [...document.body.querySelectorAll<HTMLElement>('[role="dialog"]')].find((dialog) => {
    const labelledBy = dialog.getAttribute("aria-labelledby");
    return labelledBy !== null && document.getElementById(labelledBy)?.textContent === title;
  }) ?? null;
}

/** A panel with a fixed seed whose first job has been posted and recorded. */
async function afterFirstFixedSubmit(props: PanelWithQueueProps = {}): Promise<HTMLDivElement> {
  const target = await renderPanel(props);
  await type(target.querySelector<HTMLInputElement>("#seed"), "77");
  await submit(target);
  expect(posts()).toHaveLength(1);
  expect(repeatDialog()).toBeNull();
  return target;
}

describe("Repeat confirmation", () => {
  it("a fixed-seed request equal to the newest job asks first, a second submit adds nothing, and Generate anyway posts it once", async () => {
    const target = await afterFirstFixedSubmit();
    await submit(target);
    const dialog = repeatDialog();
    expect(dialog).not.toBeNull();
    expect(dialog!.textContent).toContain("The seed and every setting match the newest job, so this would generate the same image again.");
    expect(posts()).toHaveLength(1);

    // A second Enter or submit while the confirmation is open neither posts nor asks again, even when a
    // jobs read would now fail and so skip the check.
    listed = async () => { throw new TypeError("Failed to fetch"); };
    await submit(target);
    expect(posts()).toHaveLength(1);
    expect(document.body.querySelectorAll('[role="dialog"]')).toHaveLength(1);

    expectConfirmLayout(dialog, { safe: "Cancel", confirm: "Generate anyway", destructive: false });
    const generateAnyway = buttonNamed(dialog!, "Generate anyway")!;
    await act(async () => {
      generateAnyway.click();
      generateAnyway.click();
      await flush();
    });
    expect(posts()).toHaveLength(2);
    const [first, second] = postedBodies();
    expect(second).toEqual(first);
    // Each post keeps its own Idempotency-Key.
    expect(posts().map(([, init]) => new Headers(init?.headers).get("Idempotency-Key"))).toEqual(["key-1", "key-2"]);
    await vi.waitFor(() => expect(repeatDialog()).toBeNull());
  });

  it("Cancel, Escape and the close button post nothing, keep the form's values and return focus to Generate", async () => {
    const target = await afterFirstFixedSubmit();
    await type(target.querySelector<HTMLTextAreaElement>("#prompt"), "1girl, rooftop");
    await submit(target);
    await submit(target);
    expect(posts()).toHaveLength(2);
    expect(repeatDialog()).not.toBeNull();

    await click(buttonNamed(repeatDialog()!, "Cancel"));
    await vi.waitFor(() => expect(repeatDialog()).toBeNull());
    await vi.waitFor(() => expect(document.activeElement).toBe(submitButton(target)));
    expect(posts()).toHaveLength(2);
    expect(target.querySelector<HTMLTextAreaElement>("#prompt")!.value).toBe("1girl, rooftop");
    expect(target.querySelector<HTMLInputElement>("#seed")!.value).toBe("77");

    // Ask again from a field, so focus starts elsewhere, and leave with Escape.
    target.querySelector<HTMLTextAreaElement>("#prompt")!.focus();
    await submit(target);
    const dialog = repeatDialog();
    expect(dialog).not.toBeNull();
    await act(async () => {
      dialog!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", code: "Escape", bubbles: true }));
      await flush();
    });
    await vi.waitFor(() => expect(repeatDialog()).toBeNull());
    await vi.waitFor(() => expect(document.activeElement).toBe(submitButton(target)));
    expect(posts()).toHaveLength(2);
    expect(target.querySelector<HTMLTextAreaElement>("#prompt")!.value).toBe("1girl, rooftop");

    // And once more from the field, leaving by the close button.
    target.querySelector<HTMLTextAreaElement>("#prompt")!.focus();
    await submit(target);
    await click(repeatDialog()!.querySelector('button[aria-label="Close"]'));
    await vi.waitFor(() => expect(repeatDialog()).toBeNull());
    await vi.waitFor(() => expect(document.activeElement).toBe(submitButton(target)));
    expect(posts()).toHaveLength(2);
    expect(target.querySelector<HTMLTextAreaElement>("#prompt")!.value).toBe("1girl, rooftop");
  });

  it("a random seed never asks, even when it draws the newest job's seed again", async () => {
    const target = await renderPanel();
    await submit(target);
    await submit(target);
    expect(repeatDialog()).toBeNull();
    expect(posts()).toHaveLength(2);
    const [first, second] = postedBodies();
    expect(second).toEqual(first);
  });

  it("asks once for a batch, on its first request, and Generate anyway posts every job of it", async () => {
    const target = await afterFirstFixedSubmit();
    await type(target.querySelector<HTMLInputElement>("#batch-count"), "3");
    const readsBefore = repeatReads();
    await submit(target);
    // Seed 77 again, with every setting as the newest job has them: the first request would repeat it.
    expect(repeatDialog()).not.toBeNull();
    expect(posts()).toHaveLength(1);
    expect(repeatReads()).toBe(readsBefore + 1);

    await click(buttonNamed(repeatDialog()!, "Generate anyway"));
    await vi.waitFor(() => expect(posts()).toHaveLength(4));
    expect(postedBodies().slice(1).map((body) => body.inputs?.["seed"])).toEqual([77, 78, 79]);
    expect(posts().map(([, init]) => new Headers(init?.headers).get("Idempotency-Key"))).toEqual(["key-1", "key-2", "key-3", "key-4"]);
    // The later requests were not asked about: the first one's answer stood for the batch.
    expect(repeatReads()).toBe(readsBefore + 1);
    expect(repeatDialog()).toBeNull();
    expect(target.querySelector<HTMLInputElement>("#seed")!.value).toBe("77");
  });

  it("posts none of a batch when Cancel answers the confirmation", async () => {
    const target = await afterFirstFixedSubmit();
    await type(target.querySelector<HTMLInputElement>("#batch-count"), "3");
    await submit(target);
    await click(buttonNamed(repeatDialog()!, "Cancel"));
    await vi.waitFor(() => expect(repeatDialog()).toBeNull());
    expect(posts()).toHaveLength(1);
    expect(target.querySelector<HTMLInputElement>("#batch-count")!.value).toBe("3");
  });

  /** Posts a first fixed-seed job, makes one change in the form and expects the next submit to post without asking. */
  async function expectPostedAfter(change: (target: HTMLDivElement) => Promise<void>): Promise<void> {
    vi.mocked(listCharacters).mockResolvedValue([CARD]);
    vi.mocked(listTagGroups).mockResolvedValue([GROUP]);
    const target = await afterFirstFixedSubmit();
    await change(target);
    await submit(target);
    expect(repeatDialog()).toBeNull();
    expect(posts()).toHaveLength(2);
    const [first, second] = postedBodies();
    expect(second).not.toEqual(first);
  }

  describe("with a variation", () => {
    const VARIED: Preset = {
      ...PRESET,
      variation: { seed: { default: 0, min: 0, max: 18446744073709551615 }, strength: { default: 0, min: 0, max: 1 } },
    };
    const strengthField = (target: HTMLElement) => target.querySelector<HTMLInputElement>("#variation-strength");
    const variationSeedField = (target: HTMLElement) => target.querySelector<HTMLInputElement>("#variation-seed");

    /** A panel with a fixed seed and a fixed variation whose first job has been posted and recorded. */
    async function afterFirstVariationSubmit(): Promise<HTMLDivElement> {
      vi.mocked(getPresets).mockResolvedValue([VARIED]);
      const target = await renderPanel();
      await type(target.querySelector<HTMLInputElement>("#seed"), "77");
      await type(strengthField(target), "0.3");
      await type(variationSeedField(target), "7");
      await submit(target);
      expect(posts()).toHaveLength(1);
      expect(postedBodies()[0]!.inputs).toMatchObject({ seed: 77, variation_seed: 7, variation_strength: 0.3 });
      expect(repeatDialog()).toBeNull();
      return target;
    }

    it("the same seed at strength 0 after a job made with a variation is another image, so it is posted without asking", async () => {
      const target = await afterFirstVariationSubmit();
      await type(strengthField(target), "0");
      await submit(target);
      expect(repeatDialog()).toBeNull();
      expect(posts()).toHaveLength(2);
      expect(Object.keys(postedBodies()[1]!.inputs!).filter((key) => key.startsWith("variation_"))).toEqual([]);
    });

    it("the same seed, strength and variation seed asks, and another variation seed does not", async () => {
      const target = await afterFirstVariationSubmit();
      await type(variationSeedField(target), "8");
      await submit(target);
      expect(repeatDialog()).toBeNull();
      expect(posts()).toHaveLength(2);
      await type(variationSeedField(target), "8");
      await submit(target);
      expect(repeatDialog()).not.toBeNull();
      expect(posts()).toHaveLength(2);
    });

    it("a fixed seed with a Random variation seed never asks", async () => {
      const target = await afterFirstVariationSubmit();
      await click(target.querySelector('[data-testid="variation-group"] input[type="radio"][value="random"]'));
      await submit(target);
      expect(repeatDialog()).toBeNull();
      expect(posts()).toHaveLength(2);
    });
  });

  it("a request that differs from the newest job in the prompt is posted without asking", async () => {
    await expectPostedAfter(async (target) => {
      await type(target.querySelector<HTMLTextAreaElement>("#prompt"), "1girl, {characters}, rooftop");
    });
  });

  it("a request that differs from the newest job in the seed is posted without asking", async () => {
    await expectPostedAfter(async (target) => {
      await type(target.querySelector<HTMLInputElement>("#seed"), "78");
    });
  });

  it("a request that differs from the newest job in the steps is posted without asking", async () => {
    await expectPostedAfter(async (target) => {
      await type(target.querySelector<HTMLInputElement>("#steps"), "29");
    });
  });

  it("a request that differs from the newest job in the size is posted without asking", async () => {
    await expectPostedAfter(async (target) => {
      const chips = [...target.querySelectorAll<HTMLButtonElement>('[data-testid="size-chip"]')];
      await click(chips.find((chip) => chip.getAttribute("aria-pressed") !== "true" && chip.getAttribute("data-active") !== "true") ?? chips.at(-1));
    });
  });

  it("a request that differs from the newest job in the preset is posted without asking", async () => {
    await expectPostedAfter(async (target) => {
      await click(target.querySelector<HTMLInputElement>("#preset"));
      await click([...document.body.querySelectorAll('[role="option"]')].find((option) => option.textContent?.includes(OTHER_PRESET.name)));
      await type(target.querySelector<HTMLInputElement>("#seed"), "77");
    });
  });

  it("a request that differs from the newest job in a tag group is posted without asking", async () => {
    await expectPostedAfter(async (target) => {
      await click(target.querySelector('[data-testid="btn-toggle-tag-groups"]'));
      await vi.waitFor(() => expect(byTestId(`tag-group-${GROUP.id}`)).not.toBeNull());
      await click(byTestId(`tag-group-${GROUP.id}`));
    });
  });

  it("a request that differs from the newest job in a character is posted without asking", async () => {
    await expectPostedAfter(async () => {
      await click(byTestId("btn-open-character-drawer"));
      await vi.waitFor(() => expect(byTestId(`character-toggle-${CARD.id}`)).not.toBeNull());
      await click(byTestId(`character-toggle-${CARD.id}`));
    });
  });

  it("a request that differs from the newest job in its source image is posted without asking", async () => {
    const target = await renderPanel();
    await rerenderPanel({ useSource: { kind: "image", job_id: "origin", index: 0 } });
    await type(target.querySelector<HTMLInputElement>("#seed"), "77");
    await submit(target);
    await submit(target);
    expect(repeatDialog()).not.toBeNull();
    await click(buttonNamed(repeatDialog()!, "Cancel"));

    await rerenderPanel({ useSource: { kind: "image", job_id: "origin", index: 1 } });
    await submit(target);
    expect(repeatDialog()).toBeNull();
    expect(posts()).toHaveLength(2);
    expect(postedBodies()[1]!.source).toEqual({ kind: "image", job_id: "origin", index: 1 });
  });

  /** Posts a first fixed-seed job recorded in the given state and expects the same request to ask. */
  async function expectAskedWhileNewestIs(state: Job["state"]): Promise<void> {
    createdState = state;
    const target = await afterFirstFixedSubmit();
    await submit(target);
    expect(repeatDialog()).not.toBeNull();
    expect(posts()).toHaveLength(1);
  }

  it("the newest job counts while it is queued", async () => {
    await expectAskedWhileNewestIs("queued");
  });

  it("the newest job counts while it is running", async () => {
    await expectAskedWhileNewestIs("running");
  });

  it("the newest job counts once it has finished and only the jobs read lists it", async () => {
    await expectAskedWhileNewestIs("succeeded");
  });

  it("an active job the jobs read does not return still counts", async () => {
    const target = await afterFirstFixedSubmit();
    listed = async () => [];
    await submit(target);
    expect(repeatDialog()).not.toBeNull();
    expect(posts()).toHaveLength(1);
  });

  it("an active job that settles while the jobs read is in flight, and that the read does not return, still counts", async () => {
    const target = await afterFirstFixedSubmit();
    // The panel polls the job, finds it finished and drops it from its active jobs during the read.
    recorded.set("job-1", { ...recorded.get("job-1")!, state: "succeeded" });
    let release: (jobs: Job[]) => void = () => {};
    listed = () => new Promise((resolve) => { release = resolve; });
    await submit(target);
    await vi.waitFor(() => expect(fetchMock.mock.calls.some(([input]) => String(input).endsWith("/jobs/job-1"))).toBe(true), { timeout: 4000 });
    await act(flush);
    expect(target.querySelector('[data-layout-column="form"] [role="status"]')).toBeNull();
    expect(repeatDialog()).toBeNull();
    await act(async () => {
      release([]);
      await flush();
    });
    expect(repeatDialog()).not.toBeNull();
    expect(posts()).toHaveLength(1);
  });

  /** Posts a first fixed-seed job, then has the api hold it with other LoRAs than the preset applies now. */
  async function expectPostedAfterLorasChanged(change: (lora: Record<string, unknown>) => Record<string, unknown>): Promise<void> {
    createdState = "succeeded";
    const target = await afterFirstFixedSubmit();
    const first = recorded.get("job-1")!;
    recorded.set("job-1", { ...first, inputs: { ...first.inputs, loras: recordedLoras(PRESET).map(change) } });
    await submit(target);
    expect(repeatDialog()).toBeNull();
    expect(posts()).toHaveLength(2);
    expect(postedBodies()[1]).toEqual(postedBodies()[0]);
  }

  it("the same request asks no more once the preset's LoRA differs by name from the one the newest job recorded", async () => {
    await expectPostedAfterLorasChanged((lora) => ({ ...lora, name: "old-light.safetensors" }));
  });

  it("the same request asks no more once the preset's LoRA differs in strength from the one the newest job recorded", async () => {
    await expectPostedAfterLorasChanged((lora) => ({ ...lora, strength_model: 0.5 }));
  });

  it("a newest job that failed or was lost made no image, so the same request does not ask", async () => {
    for (const state of ["failed", "lost"] as const) {
      createdState = state;
      const target = await afterFirstFixedSubmit();
      await submit(target);
      expect(repeatDialog()).toBeNull();
      expect(posts()).toHaveLength(2);
      await act(async () => root?.unmount());
      root = undefined;
      container?.remove();
      fetchMock.mockClear();
      recorded.clear();
    }
  });

  /** The form loaded the preset before its LoRA was edited; the presets read at submit gives the edited one. */
  async function afterFirstSubmitWithPresetEdited(): Promise<HTMLDivElement> {
    createdState = "succeeded";
    vi.mocked(getPresets).mockReset().mockResolvedValueOnce([PRESET, OTHER_PRESET]).mockResolvedValue([EDITED_PRESET, OTHER_PRESET]);
    return afterFirstFixedSubmit();
  }

  it("the LoRAs come from the presets read at submit, so a job recorded with the edited LoRA asks", async () => {
    const target = await afterFirstSubmitWithPresetEdited();
    const first = recorded.get("job-1")!;
    recorded.set("job-1", { ...first, inputs: { ...first.inputs, loras: recordedLoras(EDITED_PRESET) } });
    await submit(target);
    expect(repeatDialog()).not.toBeNull();
    expect(posts()).toHaveLength(1);
    expect(vi.mocked(getPresets).mock.calls.length).toBeGreaterThanOrEqual(3);
  });

  it("the LoRAs come from the presets read at submit, so a job recorded with the LoRA the form loaded does not ask", async () => {
    const target = await afterFirstSubmitWithPresetEdited();
    expect(recorded.get("job-1")!.inputs["loras"]).toEqual(recordedLoras(PRESET));
    await submit(target);
    expect(repeatDialog()).toBeNull();
    expect(posts()).toHaveLength(2);
  });

  it("the presets are read while the jobs read is still in flight, not after it", async () => {
    createdState = "succeeded";
    const target = await afterFirstFixedSubmit();
    const presetReads = vi.mocked(getPresets).mock.calls.length;
    const jobs = [...recorded.values()];
    let release: (jobs: Job[]) => void = () => {};
    listed = () => new Promise((resolve) => { release = resolve; });
    await submit(target);
    // The jobs answer is held, yet the presets have been asked for.
    expect(vi.mocked(getPresets).mock.calls.length).toBe(presetReads + 1);
    expect(repeatDialog()).toBeNull();
    await act(async () => {
      release(jobs);
      await flush();
    });
    expect(repeatDialog()).not.toBeNull();
    expect(posts()).toHaveLength(1);
  });

  it("a failed presets read does not block the submit, which is posted without asking", async () => {
    createdState = "succeeded";
    const target = await afterFirstFixedSubmit();
    vi.mocked(getPresets).mockRejectedValue(new TypeError("Failed to fetch"));
    await submit(target);
    expect(repeatDialog()).toBeNull();
    expect(posts()).toHaveLength(2);
    expect(target.querySelector('[role="alert"]')).toBeNull();
  });

  it("a preset the presets read no longer lists cannot be matched, so the same request does not ask", async () => {
    createdState = "succeeded";
    const target = await afterFirstFixedSubmit();
    // The job recorded no LoRAs, so only the missing preset tells it apart.
    const first = recorded.get("job-1")!;
    recorded.set("job-1", { ...first, inputs: Object.fromEntries(Object.entries(first.inputs).filter(([key]) => key !== "loras")) });
    vi.mocked(getPresets).mockResolvedValue([OTHER_PRESET]);
    await submit(target);
    expect(repeatDialog()).toBeNull();
    expect(posts()).toHaveLength(2);
  });

  it("the list's record of a job wins over the active one taken before the read", async () => {
    // The panel still knows the job as running; the list reports that it failed.
    createdState = "running";
    const target = await afterFirstFixedSubmit();
    recorded.set("job-1", { ...recorded.get("job-1")!, state: "failed", error: "out of memory" });
    await submit(target);
    expect(repeatDialog()).toBeNull();
    expect(posts()).toHaveLength(2);
  });

  it("an identical succeeded job behind a newer failed one does not ask", async () => {
    createdState = "succeeded";
    const target = await afterFirstFixedSubmit();
    const identical = recorded.get("job-1")!;
    remember({ ...identical, id: "retry-me", state: "failed", error: "out of memory", created_at: "2026-11-03T11:00:00Z" });
    await submit(target);
    expect(repeatDialog()).toBeNull();
    expect(posts()).toHaveLength(2);
  });

  it("an identical job behind a newer different one does not ask, whichever list holds them", async () => {
    const target = await afterFirstFixedSubmit();
    const identical = recorded.get("job-1")!;
    const newer = makeJob({ ...identical, id: "newer", state: "succeeded", created_at: "2026-11-03T11:00:00Z", inputs: { ...identical.inputs, seed: 5 } });
    // The identical job is still active in the panel; the newer one comes only from the list.
    listed = async () => [newer];
    await submit(target);
    expect(repeatDialog()).toBeNull();
    expect(posts()).toHaveLength(2);
  });

  it("a failed jobs read does not block the submit, which is posted without asking", async () => {
    const target = await afterFirstFixedSubmit();
    listed = async () => { throw new TypeError("Failed to fetch"); };
    // The first job is recorded but no longer active, so only the failed read could have found it.
    createdState = "succeeded";
    recorded.set("job-1", { ...recorded.get("job-1")!, state: "succeeded" });
    await submit(target);
    expect(repeatDialog()).toBeNull();
    expect(posts()).toHaveLength(2);
    expect(target.querySelector('[role="alert"]')).toBeNull();
  });

  it("a request with an uploaded source never asks and does not read the jobs for it", async () => {
    const target = await renderPanel();
    const input = target.querySelector<HTMLInputElement>("#source-image")!;
    Object.defineProperty(input, "files", { configurable: true, value: [new File(["abc"], "source.png", { type: "image/png" })] });
    await act(async () => {
      input.dispatchEvent(new Event("change", { bubbles: true }));
      await flush();
    });
    await type(target.querySelector<HTMLInputElement>("#seed"), "77");
    await submit(target);
    await vi.waitFor(() => expect(posts()).toHaveLength(1));
    await submit(target);
    await vi.waitFor(() => expect(posts()).toHaveLength(2));
    expect(repeatDialog()).toBeNull();
    expect(postedBodies()[1]!.source).toEqual(postedBodies()[0]!.source);
    expect(vi.mocked(listJobs).mock.calls.filter(([options]) => !options?.active)).toHaveLength(0);
  });

  it("a Retouch request with a reused job's earlier source and mask asks before repeating the newest job, and a newly painted mask neither asks nor reads the jobs", async () => {
    const retouch = remember(makeJob({
      id: "retouch-job", preset: PRESET.name, workflow: "anime-inpaint", created_at: "2026-11-03T09:00:00Z",
      inputs: {
        prompt: "saved prompt", negative_prompt: "", seed: 9, steps: 31, cfg: 5, denoise: 0.45,
        source_image: { kind: "upload", sha256: "source-hash", size: 3, media_type: "image/png" },
        mask: { sha256: "mask-hash", width: 64, height: 64, coverage: 12.3 },
        loras: recordedLoras(PRESET),
      },
      settings: {
        version: 2, mode: "retouch", prompt: "saved prompt", negative_prompt: "",
        style_tags: [], negative_tags: [], tag_groups: [], rating: null, characters: [],
      },
    }));
    const target = await renderPanel({ reuse: retouch });
    await vi.waitFor(() => expect(target.querySelector('[data-testid="retouch-block"]')).not.toBeNull());
    // Reusing the newest job with its seed, source and mask repeats it exactly.
    await submit(target);
    expect(repeatDialog()).not.toBeNull();
    expect(posts()).toHaveLength(0);
    await click(buttonNamed(repeatDialog()!, "Generate anyway"));
    await vi.waitFor(() => expect(posts()).toHaveLength(1));
    expect(postedBodies()[0]!.source).toEqual({ kind: "source", job_id: "retouch-job" });
    expect(postedBodies()[0]!.mask).toEqual({ kind: "earlier", job_id: "retouch-job" });

    // The new job is now the newest; its mask, taken from the reused job, is the same image.
    await submit(target);
    expect(repeatDialog()).not.toBeNull();
    expect(posts()).toHaveLength(1);
    await click(buttonNamed(repeatDialog()!, "Cancel"));
    await vi.waitFor(() => expect(repeatDialog()).toBeNull());

    await click(target.querySelector('[data-testid="paint-mask"]'));
    await click(byTestId("fake-mask-done"));
    const reads = vi.mocked(listJobs).mock.calls.filter(([options]) => !options?.active).length;
    await submit(target);
    await vi.waitFor(() => expect(posts()).toHaveLength(2));
    expect(repeatDialog()).toBeNull();
    expect(postedBodies()[1]!.mask?.kind).toBe("upload");
    // A painted mask cannot be compared, so the submit reads no jobs for it.
    expect(vi.mocked(listJobs).mock.calls.filter(([options]) => !options?.active)).toHaveLength(reads);
  });

  it("reads in Traditional Chinese, with every button named by its visible text first", async () => {
    window.localStorage.setItem(LOCALE_STORAGE_KEY, "zh-Hant");
    const target = await afterFirstFixedSubmit();
    await submit(target);
    const dialog = repeatDialog("要再生成同一張圖片嗎？");
    expect(dialog).not.toBeNull();
    expect(dialog!.textContent).toContain("種子與所有設定都和最近一筆工作相同，因此會再生成一張相同的圖片。若要產生不同的圖片，請更改種子或任一設定。");
    expect([...dialog!.querySelectorAll("button")].map((button) => button.textContent)).toEqual(expect.arrayContaining(["取消", "仍要生成"]));
    // The close button shows only an icon, so its name is all it has.
    expect(dialog!.querySelector('button[aria-label="關閉"]')).not.toBeNull();
    expect(namesNotStartingWithVisibleText(dialog!)).toEqual([]);
    await click(buttonNamed(dialog!, "仍要生成"));
    expect(posts()).toHaveLength(2);
  });
});
