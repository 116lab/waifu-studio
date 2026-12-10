import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  getPresets, listCharacters, listJobs, listPromptModules, listTagGroups,
  type CharacterCard, type CreateJobRequest, type Job, type Preset, type TagGroup,
} from "../api/client";
import App from "../App";
import GalleryArea from "./gallery/GalleryArea";
import { LOCALE_STORAGE_KEY } from "../i18n";
import { randomSeed } from "../seed";
import { makeJob, makeJobImage } from "../test-factories";
import { AppProviders } from "../theme";
import { namesNotStartingWithVisibleText } from "./localeTestKit";
import { openCreatePanel } from "./createPanelTestKit";

vi.mock("../api/client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../api/client")>()),
  getPresets: vi.fn(),
  listJobs: vi.fn(),
  listCharacters: vi.fn(),
  listPromptModules: vi.fn(),
  listTagGroups: vi.fn(),
}));
vi.mock("../seed", () => ({ randomSeed: vi.fn(() => 9001) }));

Object.defineProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT", { configurable: true, value: true });

type FetchMock = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;

const LORA = { name: "soft-light.safetensors", license: "Lantern Licence", source_url: "https://example.test/lora", strength_model: 0.8, strength_clip: 0.6 };
const PRESET: Preset = {
  name: "style-preset", model: "style-model.safetensors", workflow: "anime",
  license: "Test licence", source_url: "https://example.test/style",
  style_tags: ["masterpiece"], negative_tags: ["low quality"], rating: {},
  params: { steps: 28, cfg: 5, width: 832, height: 1216 },
  size: { width: { default: 832, min: 64, max: 2048 }, height: { default: 1216, min: 64, max: 2048 } },
  img2img: null, inpaint: null, loras: [LORA], default: true,
};
const OTHER_PRESET: Preset = { ...PRESET, name: "other-preset", model: "other.safetensors", loras: [], default: false };
const CARD: CharacterCard = {
  id: "card-a", name: "Card A", prompt_tags: "silver hair", seed: null, preset: null, album_id: null,
  created_at: "2026-01-01T00:00:00Z", updated_at: "2026-01-01T00:00:00Z",
};
const GROUP: TagGroup = {
  id: "tg-glow", name: "Glow", kind: "style", category: "lighting", group: "", description: "",
  tags: ["warm glow"], created_at: "2026-01-01T00:00:00Z", updated_at: "2026-01-01T00:00:00Z",
};
const PACK_GROUP = { id: "pack:lighting/rim", name: "Rim light", kind: "style" as const, tags: ["rim light"] };
const PACK_MODULE = {
  id: PACK_GROUP.id, name: PACK_GROUP.name, label: "Rim light", kind: "style" as const, category: "lighting", group: "light",
  group_label: "Light", tags: PACK_GROUP.tags, description: "", pick: null, pack: "lighting", pack_title: "Lighting", source: "pack" as const,
};
const EDITED_PRESET: Preset = { ...PRESET, loras: [{ ...LORA, strength_model: 0.5 }] };
const SEED = 4242;
const NEW_SEED = 9001;
const TITLE = "Generate the same image again?";

/** A job with no tag groups or characters, so its restore runs no checks, whose prompt holds `word`. */
function plain(id: string, word: string, overrides: Partial<Job> = {}): Job {
  const made = original();
  return original({
    id,
    inputs: { ...made.inputs, prompt: `1girl, ${word}, masterpiece` },
    settings: { ...made.settings!, prompt: `1girl, ${word}`, tag_groups: [], characters: [] } as Job["settings"],
    ...overrides,
  });
}

/**
 * A finished job as the api records what the form sends for these settings: the preset's parameters as the job
 * had them, the composed prompts, the seed, and the preset's LoRAs recorded beside them.
 */
function original(overrides: Partial<Job> = {}): Job {
  return makeJob({
    id: "made-1",
    state: "succeeded",
    workflow: "anime",
    preset: "style-preset",
    images: [makeJobImage(0, { url: "/jobs/made-1/images/0" })],
    created_at: "2026-11-01T10:00:00Z",
    updated_at: "2026-11-01T10:00:00Z",
    inputs: {
      steps: 30, cfg: 6, width: 896, height: 1152,
      prompt: "1girl, silver hair, smile, masterpiece, warm glow, rim light",
      negative_prompt: "blurry, low quality",
      seed: SEED,
      loras: [{ name: LORA.name, sha256: "lock-soft-light", strength_model: LORA.strength_model, strength_clip: LORA.strength_clip }],
    },
    settings: {
      version: 2,
      prompt: "1girl, {characters}, smile",
      negative_prompt: "blurry",
      style_tags: ["masterpiece"],
      negative_tags: ["low quality"],
      tag_groups: [
        { id: GROUP.id, name: GROUP.name, kind: "style", tags: [...GROUP.tags] },
        { ...PACK_GROUP, tags: [...PACK_GROUP.tags] },
      ],
      rating: null,
      characters: [{ id: CARD.id, name: CARD.name, tags: CARD.prompt_tags, weight: 1 }],
    },
    ...overrides,
  });
}

let root: Root | undefined;
let container: HTMLDivElement | undefined;
let fetchMock: ReturnType<typeof vi.fn<FetchMock>>;
let galleryJobs: Job[];
/** Holds each job post until it is let through, when set. */
let postGate: Promise<void> | null;

function jsonResponse(body: unknown, status = 200): Response {
  return { ok: status >= 200 && status < 300, status, json: async () => body } as Response;
}

function gate(): { wait: Promise<void>; open: () => void } {
  let open = () => {};
  const wait = new Promise<void>((resolve) => { open = resolve; });
  return { wait, open };
}

/** The api as it stands when the job was made: its preset, card, tag group and pack module unchanged. */
function unchangedApi() {
  vi.mocked(getPresets).mockResolvedValue([PRESET, OTHER_PRESET]);
  vi.mocked(listCharacters).mockResolvedValue([CARD]);
  vi.mocked(listTagGroups).mockResolvedValue([GROUP]);
  vi.mocked(listPromptModules).mockResolvedValue({ modules: [PACK_MODULE], errors: [], error_count: 0 });
}

beforeEach(() => {
  galleryJobs = [original()];
  postGate = null;
  unchangedApi();
  // The queue's restore and polls read the jobs still queued or running, as the api stores them.
  vi.mocked(listJobs).mockImplementation(async (options = {}) => options.trashed ? []
    : options.active ? galleryJobs.filter((job) => job.state === "queued" || job.state === "running") : galleryJobs);
  let created = 0;
  fetchMock = vi.fn<FetchMock>(async (input, init) => {
    const url = String(input).split("?")[0]!;
    if (init?.method === "POST" && url.endsWith("/jobs")) {
      created += 1;
      const id = `regenerated-${created}`;
      if (postGate !== null) await postGate;
      const request = JSON.parse(String(init.body)) as CreateJobRequest;
      return jsonResponse(makeJob({ id, state: "queued", workflow: request.workflow, preset: request.preset ?? null, inputs: request.inputs, settings: request.settings ?? null }), 201);
    }
    if (url.endsWith("/albums")) return jsonResponse([]);
    if (url.endsWith("/jobs/trash/summary")) return jsonResponse({ count: 0, retention_days: 30 });
    const id = decodeURIComponent(url.split("/jobs/")[1] ?? "");
    return jsonResponse(galleryJobs.find((candidate) => candidate.id === id) ?? makeJob({ id, state: "queued" }));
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
  vi.mocked(randomSeed).mockReturnValue(NEW_SEED);
  vi.useRealTimers();
});

/** Types into a text field as the user does. */
async function typeInto(field: HTMLInputElement | HTMLTextAreaElement | null, value: string): Promise<void> {
  if (field === null) throw new Error("Expected a field");
  await act(async () => {
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field), "value")?.set?.call(field, value);
    field.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText", data: value }));
    await flush();
  });
}

async function flush(): Promise<void> {
  for (let index = 0; index < 30; index++) await Promise.resolve();
}

async function renderApp(): Promise<HTMLDivElement> {
  openCreatePanel();
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  await act(async () => {
    root?.render(<AppProviders><App initialView="all" /></AppProviders>);
    await flush();
  });
  return container;
}

async function click(element: Element | null | undefined, times = 1): Promise<void> {
  if (!(element instanceof HTMLElement)) throw new Error("Expected an element to click");
  await act(async () => {
    for (let index = 0; index < times; index++) element.click();
    await flush();
  });
  await vi.waitFor(() => expect(document.querySelector("[data-lazy-surface-pending]")).toBeNull());
}

const posts = () => fetchMock.mock.calls.filter(([input, init]) => String(input).endsWith("/jobs") && init?.method === "POST");
const postedBodies = () => posts().map(([, init]) => JSON.parse(String(init?.body)) as CreateJobRequest);
const postedKeys = () => posts().map(([, init]) => new Headers(init?.headers).get("Idempotency-Key"));
const repeatReads = () => vi.mocked(listJobs).mock.calls.filter(([options]) => options?.limit === 5);
const presetReads = () => vi.mocked(getPresets).mock.calls.length;
const footerText = () => byTestId("generate-footer")?.textContent ?? "";
const byTestId = (id: string) => document.body.querySelector<HTMLElement>(`[data-testid="${id}"]`);
const buttonNamed = (scope: ParentNode | null, name: string) => [...(scope?.querySelectorAll<HTMLButtonElement>("button") ?? [])]
  .find((button) => button.textContent?.trim() === name) ?? null;

function dialogTitled(title: string): HTMLElement | null {
  return [...document.body.querySelectorAll<HTMLElement>('[role="dialog"]')].find((dialog) => {
    const labelledBy = dialog.getAttribute("aria-labelledby");
    return labelledBy !== null && document.getElementById(labelledBy)?.textContent === title;
  }) ?? null;
}

/** Opens the viewer from the job's tile and returns it once its details have loaded. */
async function openViewer(target: HTMLElement, id: string, title = "Image viewer"): Promise<HTMLElement> {
  await click(target.querySelector(`[data-tile-key="job:${id}"] .gallery-tile-action`));
  const viewer = dialogTitled(title);
  if (viewer === null) throw new Error("The viewer did not open");
  await vi.waitFor(() => expect(viewer.textContent).not.toContain("Loading job details"));
  return viewer;
}

/** Opens the job tile's More actions menu and returns its entries. */
async function openMenu(target: HTMLElement, id: string): Promise<HTMLElement[]> {
  const button = target.querySelector<HTMLElement>(`[data-tile-key="job:${id}"] .gallery-tile-menu`);
  if (button === null) throw new Error(`No More actions for ${id}`);
  button.focus();
  await click(button);
  const menu = document.getElementById(button.getAttribute("aria-controls") ?? "");
  if (menu === null) throw new Error(`The menu of ${id} did not open`);
  return [...menu.querySelectorAll<HTMLElement>('[role="menuitem"]')];
}

const entryNamed = (entries: HTMLElement[], name: string) => entries.find((entry) => entry.textContent?.trim() === name) ?? null;

async function regenerateFromViewer(target: HTMLElement, id = "made-1", times = 1): Promise<void> {
  const viewer = await openViewer(target, id);
  await click(buttonNamed(viewer, "Regenerate"), times);
  await act(flush);
}

async function regenerateFromMenu(target: HTMLElement, id = "made-1", times = 1): Promise<void> {
  await click(entryNamed(await openMenu(target, id), "Regenerate"), times);
  await act(flush);
}

/** The posted request matches the job in all but the seed, which is new, under a key of its own. */
function expectRegenerated(body: CreateJobRequest | undefined) {
  const job = original();
  expect(body?.workflow).toBe(job.workflow);
  expect(body?.preset).toBe(job.preset);
  expect(body?.settings).toMatchObject({
    prompt: job.settings!.prompt,
    negative_prompt: job.settings!.negative_prompt,
    style_tags: job.settings!.style_tags,
    negative_tags: job.settings!.negative_tags,
    tag_groups: job.settings!.tag_groups,
    characters: [{ id: CARD.id, name: CARD.name, tags: CARD.prompt_tags, weight: 1 }],
  });
  const { loras: _loras, seed: _seed, ...sent } = job.inputs;
  expect(body?.inputs).toEqual({ ...sent, seed: NEW_SEED });
  expect(NEW_SEED).not.toBe(SEED);
}

/** The form shows the job's settings, with the seed in Random mode. */
function expectRestoredInRandomMode(target: HTMLElement) {
  expect(target.querySelector<HTMLTextAreaElement>("#prompt")?.value).toBe("1girl, {characters}, smile");
  expect(target.querySelector<HTMLTextAreaElement>("#negative-prompt")?.value).toBe("blurry");
  expect(target.querySelector<HTMLInputElement>("#steps")?.value).toBe("30");
  expect(target.querySelector<HTMLInputElement>('input[type="radio"][value="random"]')?.checked).toBe(true);
  expect(target.querySelector<HTMLInputElement>('input[type="radio"][value="fixed"]')?.checked).toBe(false);
}

describe("Regenerate", () => {
  it("from the viewer posts one job with the original's settings and a new random seed under a fresh key, without asking, and closes the viewer", async () => {
    const target = await renderApp();
    const readsAtLoad = presetReads();
    await regenerateFromViewer(target);
    expect(dialogTitled("Image viewer")).toBeNull();
    await vi.waitFor(() => expect(posts()).toHaveLength(1));
    expectRegenerated(postedBodies()[0]);
    expect(postedKeys()).toEqual(["key-1"]);
    expect(dialogTitled(TITLE)).toBeNull();
    expect(repeatReads()).toHaveLength(0);
    expect(byTestId("regenerate-stopped")).toBeNull();
    // The presets are read again before the submit, and once only: a random seed reads none for the repeat confirmation.
    expect(presetReads()).toBe(readsAtLoad + 1);
    expectRestoredInRandomMode(target);
  });

  it("posts one job whatever the Images count in the form says, and leaves the count as it was", async () => {
    const target = await renderApp();
    await typeInto(target.querySelector<HTMLInputElement>("#batch-count"), "4");
    await regenerateFromViewer(target);
    await vi.waitFor(() => expect(posts()).toHaveLength(1));
    expectRegenerated(postedBodies()[0]);
    expect(postedKeys()).toEqual(["key-1"]);
    expect(byTestId("regenerate-stopped")).toBeNull();
    // Not even a count the form would refuse changes it: the Regenerate is one job.
    await typeInto(target.querySelector<HTMLInputElement>("#batch-count"), "0");
    await regenerateFromMenu(target);
    await vi.waitFor(() => expect(posts()).toHaveLength(2));
    expect(byTestId("regenerate-stopped")).toBeNull();
    expect(target.querySelector<HTMLInputElement>("#batch-count")?.value).toBe("0");
  });

  it("from a job tile's More actions in All jobs posts one job the same way", async () => {
    const target = await renderApp();
    await regenerateFromMenu(target);
    await vi.waitFor(() => expect(posts()).toHaveLength(1));
    expectRegenerated(postedBodies()[0]);
    expect(postedKeys()).toEqual(["key-1"]);
    expect(dialogTitled(TITLE)).toBeNull();
    expect(repeatReads()).toHaveLength(0);
    expectRestoredInRandomMode(target);
  });

  it("waits for the tag group and character card checks before it submits", async () => {
    const groups = gate();
    const cards = gate();
    vi.mocked(listTagGroups).mockImplementation(async () => { await groups.wait; return [GROUP]; });
    vi.mocked(listCharacters).mockImplementation(async () => { await cards.wait; return [CARD]; });
    const target = await renderApp();
    await regenerateFromMenu(target);
    expect(posts()).toHaveLength(0);
    await act(async () => { cards.open(); await flush(); });
    expect(posts()).toHaveLength(0);
    await act(async () => { groups.open(); await flush(); });
    await vi.waitFor(() => expect(posts()).toHaveLength(1));
    expectRegenerated(postedBodies()[0]);
  });

  type Difference = { name: string; arrange: () => void; notice: string | null; line?: string };
  const differences: Difference[] = [
    { name: "a deleted tag group", arrange: () => vi.mocked(listTagGroups).mockResolvedValue([]), notice: "reuse-group-notice" },
    { name: "an edited tag group", arrange: () => vi.mocked(listTagGroups).mockResolvedValue([{ ...GROUP, tags: ["cold glow"] }]), notice: "reuse-group-notice" },
    { name: "a tag group that changed kind", arrange: () => vi.mocked(listTagGroups).mockResolvedValue([{ ...GROUP, kind: "negative" }]), notice: "reuse-group-notice" },
    { name: "a deleted pack module", arrange: () => vi.mocked(listPromptModules).mockResolvedValue({ modules: [], errors: [], error_count: 0 }), notice: "reuse-group-notice" },
    { name: "an edited pack module", arrange: () => vi.mocked(listPromptModules).mockResolvedValue({ modules: [{ ...PACK_MODULE, tags: ["hard light"] }], errors: [], error_count: 0 }), notice: "reuse-group-notice" },
    { name: "groups that cannot be loaded", arrange: () => vi.mocked(listTagGroups).mockRejectedValue(new TypeError("Failed to fetch")), notice: "reuse-group-notice" },
    { name: "a missing character card", arrange: () => vi.mocked(listCharacters).mockResolvedValue([]), notice: "reuse-cast-notice" },
    { name: "an edited character card", arrange: () => vi.mocked(listCharacters).mockResolvedValue([{ ...CARD, prompt_tags: "silver hair, smile" }]), notice: "reuse-cast-notice" },
    {
      name: "a missing preset", arrange: () => vi.mocked(getPresets).mockResolvedValue([OTHER_PRESET]), notice: null,
      line: "The job's preset style-preset is not available now.",
    },
    { name: "LoRAs that differ", arrange: () => vi.mocked(getPresets).mockResolvedValue([EDITED_PRESET, OTHER_PRESET]), notice: null },
    // No restore notice covers a preset whose workflow changed; the request it would send differs from the job's.
    { name: "a preset whose workflow changed", arrange: () => vi.mocked(getPresets).mockResolvedValue([{ ...PRESET, workflow: "anime-v2" }, OTHER_PRESET]), notice: null },
  ];
  it("posts nothing and says Regenerate stopped, with the settings restored, for each kind of difference from the job", async () => {
    for (const { name, arrange, notice, line } of differences) {
      unchangedApi();
      arrange();
      const target = await renderApp();
      await regenerateFromViewer(target);
      await vi.waitFor(() => expect(byTestId("regenerate-stopped"), name).not.toBeNull());
      await act(flush);
      expect(posts(), name).toHaveLength(0);
      const stopped = byTestId("regenerate-stopped")!;
      expect(stopped.getAttribute("role"), name).toBe("alert");
      expect(stopped.textContent, name).toContain("Regenerate stopped and sent nothing: the settings could not be restored exactly as this job had them. Check them, then press Generate.");
      if (line !== undefined) expect(stopped.textContent, name).toContain(line);
      if (notice !== null) expect(byTestId(notice), name).not.toBeNull();
      expect(target.querySelector<HTMLTextAreaElement>("#prompt")?.value, name).toBe("1girl, {characters}, smile");
      expect(target.querySelector<HTMLInputElement>('input[type="radio"][value="random"]')?.checked, name).toBe(true);
      await act(async () => root?.unmount());
      root = undefined;
      container?.remove();
      document.body.replaceChildren();
    }
  });

  it("the stop notice goes with the next Generate, which posts what the form shows", async () => {
    vi.mocked(listTagGroups).mockResolvedValue([]);
    const target = await renderApp();
    await regenerateFromViewer(target);
    await vi.waitFor(() => expect(byTestId("regenerate-stopped")).not.toBeNull());
    await click(buttonNamed(target, "Generate"));
    await vi.waitFor(() => expect(posts()).toHaveLength(1));
    expect(byTestId("regenerate-stopped")).toBeNull();
  });

  it("is offered only for finished jobs with structured settings that are not retouches", async () => {
    const retouch = original({ id: "retouch-1", settings: { ...original().settings!, mode: "retouch" } as Job["settings"] });
    galleryJobs = [
      original({ id: "queued-1", state: "queued", images: [] }),
      original({ id: "running-1", state: "running", images: [] }),
      retouch,
      original({ id: "legacy-1", settings: null }),
      original({ id: "succeeded-1" }),
      original({ id: "failed-1", state: "failed", images: [], error: "boom" }),
      original({ id: "lost-1", state: "lost", images: [] }),
    ];
    const target = await renderApp();
    const offered: Record<string, { viewer: boolean; menu: boolean }> = {};
    for (const { id, state } of galleryJobs) {
      // A queued or running job has no tile, so neither the viewer nor the menu is there to offer it.
      if (state === "queued" || state === "running") {
        expect(target.querySelector(`[data-tile-key="job:${id}"]`), id).toBeNull();
        offered[id] = { viewer: false, menu: false };
        continue;
      }
      const viewer = await openViewer(target, id);
      const inViewer = buttonNamed(viewer, "Regenerate") !== null;
      await click(buttonNamed(viewer, "Close"));
      offered[id] = { viewer: inViewer, menu: entryNamed(await openMenu(target, id), "Regenerate") !== null };
      await act(async () => {
        document.body.querySelector('[role="menu"]')?.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
        await flush();
      });
    }
    const both = { viewer: true, menu: true };
    const neither = { viewer: false, menu: false };
    expect(offered).toEqual({
      "queued-1": neither, "running-1": neither, "retouch-1": neither, "legacy-1": neither,
      "succeeded-1": both, "failed-1": both, "lost-1": both,
    });
  });

  it("pressed twice posts once, from the viewer and from the menu", async () => {
    const target = await renderApp();
    await regenerateFromViewer(target, "made-1", 2);
    await vi.waitFor(() => expect(posts()).toHaveLength(1));
    await act(flush);
    expect(posts()).toHaveLength(1);
    await regenerateFromMenu(target, "made-1", 2);
    await vi.waitFor(() => expect(posts()).toHaveLength(2));
    await act(flush);
    expect(posts()).toHaveLength(2);
  });

  it("adds nothing while its submit is under way, and a later press posts again under a new key", async () => {
    const held = gate();
    postGate = held.wait;
    const target = await renderApp();
    await regenerateFromMenu(target);
    await vi.waitFor(() => expect(posts()).toHaveLength(1));
    await regenerateFromMenu(target);
    await regenerateFromViewer(target);
    expect(posts()).toHaveLength(1);
    expect(byTestId("regenerate-stopped")).toBeNull();
    await act(async () => { held.open(); await flush(); });
    postGate = null;
    await regenerateFromMenu(target);
    await vi.waitFor(() => expect(posts()).toHaveLength(2));
    expect(postedKeys()).toEqual(["key-1", "key-2"]);
  });

  it("adds nothing while the checks of an earlier press are under way, which then posts its own job once", async () => {
    const frown = original({
      id: "made-2",
      inputs: { ...original().inputs, prompt: "1girl, silver hair, frown, masterpiece, warm glow, rim light" },
      settings: { ...original().settings!, prompt: "1girl, {characters}, frown" } as Job["settings"],
    });
    galleryJobs = [original(), frown];
    const groups = gate();
    vi.mocked(listTagGroups).mockImplementation(async () => { await groups.wait; return [GROUP]; });
    const target = await renderApp();
    await regenerateFromMenu(target);
    await regenerateFromViewer(target, "made-2");
    await regenerateFromMenu(target, "made-2");
    expect(posts()).toHaveLength(0);
    expect(target.querySelector<HTMLTextAreaElement>("#prompt")?.value).toBe("1girl, {characters}, smile");
    await act(async () => { groups.open(); await flush(); });
    await vi.waitFor(() => expect(posts()).toHaveLength(1));
    await act(flush);
    expect(posts()).toHaveLength(1);
    expectRegenerated(postedBodies()[0]);
  });

  it("Reuse settings pressed while Regenerate waits for its checks takes over, and nothing is posted", async () => {
    const groups = gate();
    vi.mocked(listTagGroups).mockImplementation(async () => { await groups.wait; return [GROUP]; });
    const target = await renderApp();
    await regenerateFromMenu(target);
    const viewer = await openViewer(target, "made-1");
    await click(buttonNamed(viewer, "Reuse settings"));
    await act(async () => { groups.open(); await flush(); });
    await act(flush);
    expect(posts()).toHaveLength(0);
    expect(repeatReads()).toHaveLength(0);
    expect(dialogTitled(TITLE)).toBeNull();
    expect(byTestId("regenerate-stopped")).toBeNull();
    expect(target.querySelector<HTMLInputElement>('input[type="radio"][value="fixed"]')?.checked).toBe(true);
  });

  it("reads the presets again before it submits, and stops when the job's LoRAs differ from that answer, its preset is no longer listed or the read fails", async () => {
    const cases: { name: string; later: () => void; line: string }[] = [
      { name: "LoRAs edited since the page loaded", later: () => vi.mocked(getPresets).mockResolvedValue([EDITED_PRESET, OTHER_PRESET]), line: "This job used different LoRAs than the selected preset has now." },
      { name: "the preset no longer listed", later: () => vi.mocked(getPresets).mockResolvedValue([OTHER_PRESET]), line: "The job's preset style-preset is not available now." },
      { name: "a failed read", later: () => vi.mocked(getPresets).mockRejectedValue(new TypeError("Failed to fetch")), line: "The presets could not be read to confirm the job's LoRAs." },
    ];
    for (const { name, later, line } of cases) {
      unchangedApi();
      const target = await renderApp();
      const readsAtLoad = presetReads();
      // The form loaded the presets as the job had them; the api's catalog changes while the page is open.
      later();
      await regenerateFromMenu(target);
      await vi.waitFor(() => expect(byTestId("regenerate-stopped"), name).not.toBeNull());
      await act(flush);
      expect(presetReads(), name).toBe(readsAtLoad + 1);
      expect(posts(), name).toHaveLength(0);
      expect(byTestId("regenerate-stopped")!.textContent, name).toContain(line);
      await act(async () => root?.unmount());
      root = undefined;
      container?.remove();
      document.body.replaceChildren();
    }
  });

  it("a submit the form's own validation blocks stops Regenerate, and the next Generate posts as Generate", async () => {
    const groups = gate();
    vi.mocked(listTagGroups).mockImplementation(async () => { await groups.wait; return [GROUP]; });
    const target = await renderApp();
    await regenerateFromMenu(target);
    const steps = target.querySelector<HTMLInputElement>("#steps")!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(steps, "");
      steps.dispatchEvent(new Event("input", { bubbles: true }));
      await flush();
    });
    await act(async () => { groups.open(); await flush(); });
    await vi.waitFor(() => expect(byTestId("regenerate-stopped")).not.toBeNull());
    expect(posts()).toHaveLength(0);
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(steps, "31");
      steps.dispatchEvent(new Event("input", { bubbles: true }));
      await flush();
    });
    await click(buttonNamed(target, "Generate"));
    await vi.waitFor(() => expect(posts()).toHaveLength(1));
    expect(byTestId("regenerate-stopped")).toBeNull();
    expect(postedBodies()[0]?.inputs?.["steps"]).toBe(31);
  });

  it("a submit that returns early, for a size error, no model deployed or a disabled preset, stops with the form's own reason", async () => {
    const cases: { name: string; arrange: () => void; reason: string }[] = [
      {
        name: "a size the preset no longer allows",
        arrange: () => vi.mocked(getPresets).mockResolvedValue([{ ...PRESET, size: { ...PRESET.size!, height: { default: 1024, min: 64, max: 1024 } } }, OTHER_PRESET]),
        reason: "1024",
      },
      {
        name: "no model deployed",
        arrange: () => {
          galleryJobs = [plain("made-1", "smile", { preset: null, inputs: { ...plain("x", "smile").inputs, loras: [] } })];
          vi.mocked(getPresets).mockResolvedValue([]);
        },
        reason: "Generate is off until a model is set up.",
      },
      {
        name: "a disabled image-to-image preset",
        arrange: () => {
          const source = { kind: "image", job_id: "earlier", index: 0, sha256: "abc", size: 3, media_type: "image/png" };
          galleryJobs = [plain("made-1", "smile", { preset: null, inputs: { ...plain("x", "smile").inputs, loras: [], source_image: source } })];
        },
        reason: "This job used an image-to-image preset that is not enabled. Choose a preset to continue.",
      },
    ];
    for (const { name, arrange, reason } of cases) {
      unchangedApi();
      galleryJobs = [original()];
      arrange();
      const target = await renderApp();
      await regenerateFromMenu(target);
      await vi.waitFor(() => expect(byTestId("regenerate-stopped"), name).not.toBeNull());
      await act(flush);
      expect(posts(), name).toHaveLength(0);
      expect(footerText(), name).toContain(reason);
      await act(async () => root?.unmount());
      root = undefined;
      container?.remove();
      document.body.replaceChildren();
    }
  });

  it("stops for settings that differ only in the snapshot, as a style tag added while the checks ran that the prompt already holds", async () => {
    const groups = gate();
    vi.mocked(listTagGroups).mockImplementation(async () => { await groups.wait; return [GROUP]; });
    const target = await renderApp();
    await regenerateFromMenu(target);
    const styleTags = target.querySelector<HTMLInputElement>("#style-tags")!;
    await click(byTestId("toggle-style-tags"));
    const collapse = styleTags.closest<HTMLElement>('[style*="display"]')!;
    await vi.waitFor(() => expect(collapse.style.display).not.toBe("none"));
    await act(async () => { styleTags.focus(); });
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(styleTags, "warm glow");
      styleTags.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText", data: "warm glow" }));
    });
    await act(async () => { styleTags.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", code: "Enter", bubbles: true })); });
    await click(byTestId("toggle-style-tags"));
    expect(byTestId("style-tags-summary")?.textContent?.trim()).toBe("masterpiece, warm glow");
    await act(async () => { groups.open(); await flush(); });
    await vi.waitFor(() => expect(byTestId("regenerate-stopped")).not.toBeNull());
    await act(flush);
    expect(posts()).toHaveLength(0);
  });

  it("regenerating a failed job and a lost job posts the same request as for a succeeded one", async () => {
    galleryJobs = [
      original({ id: "failed-1", state: "failed", images: [], error: "boom" }),
      original({ id: "lost-1", state: "lost", images: [] }),
    ];
    const target = await renderApp();
    await regenerateFromMenu(target, "failed-1");
    await vi.waitFor(() => expect(posts()).toHaveLength(1));
    await regenerateFromMenu(target, "lost-1");
    await vi.waitFor(() => expect(posts()).toHaveLength(2));
    for (const body of postedBodies()) expectRegenerated(body);
  });

  it("adds nothing while the repeat confirmation is open", async () => {
    const target = await renderApp();
    const viewer = await openViewer(target, "made-1");
    await click(buttonNamed(viewer, "Reuse settings"));
    await act(flush);
    await click(buttonNamed(target, "Generate"));
    await vi.waitFor(() => expect(dialogTitled(TITLE)).not.toBeNull());
    await regenerateFromMenu(target);
    expect(posts()).toHaveLength(0);
    expect(dialogTitled(TITLE)).not.toBeNull();
    expect(byTestId("regenerate-stopped")).toBeNull();
    expect(target.querySelector<HTMLInputElement>('input[type="radio"][value="fixed"]')?.checked).toBe(true);
    await click(buttonNamed(dialogTitled(TITLE), "Cancel"));
    expect(posts()).toHaveLength(0);
  });

  it("adds nothing while an earlier press waits for the presets to load, with no checks to wait for", async () => {
    galleryJobs = [plain("smile-1", "smile"), plain("frown-1", "frown")];
    const presets = gate();
    vi.mocked(getPresets).mockImplementationOnce(async () => { await presets.wait; return [PRESET, OTHER_PRESET]; });
    const target = await renderApp();
    await regenerateFromMenu(target, "smile-1");
    await regenerateFromMenu(target, "frown-1");
    expect(posts()).toHaveLength(0);
    await act(async () => { presets.open(); await flush(); });
    await vi.waitFor(() => expect(posts()).toHaveLength(1));
    await act(flush);
    expect(posts()).toHaveLength(1);
    expect(postedBodies()[0]?.settings?.prompt).toBe("1girl, smile");
  });

  it("Reuse settings or Regenerate takes the stop notice away", async () => {
    vi.mocked(listTagGroups).mockResolvedValue([]);
    const target = await renderApp();
    await regenerateFromMenu(target);
    await vi.waitFor(() => expect(byTestId("regenerate-stopped")).not.toBeNull());
    const viewer = await openViewer(target, "made-1");
    await click(buttonNamed(viewer, "Reuse settings"));
    await act(flush);
    expect(byTestId("regenerate-stopped")).toBeNull();
    await regenerateFromMenu(target);
    await vi.waitFor(() => expect(byTestId("regenerate-stopped")).not.toBeNull());
    vi.mocked(listTagGroups).mockResolvedValue([GROUP]);
    await regenerateFromMenu(target);
    await vi.waitFor(() => expect(posts()).toHaveLength(1));
    expect(byTestId("regenerate-stopped")).toBeNull();
  });

  it("a Regenerate stop notice stays visible and dismissible while an earlier job is polled", async () => {
    // Only the panel's two-second poll runs on fake time.
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    const target = await renderApp();
    await regenerateFromMenu(target);
    await vi.waitFor(() => expect(posts()).toHaveLength(1));
    vi.mocked(listTagGroups).mockResolvedValue([]);
    await regenerateFromMenu(target);
    await vi.waitFor(() => expect(byTestId("regenerate-stopped")).not.toBeNull());
    expect(byTestId("generate-footer")?.querySelector('[role="status"]')).toBeNull();
    const polls = () => fetchMock.mock.calls.filter(([input, init]) => String(input).endsWith("/jobs/regenerated-1") && (init?.method ?? "GET") === "GET").length;
    const pollsBefore = polls();
    await act(async () => { vi.advanceTimersByTime(3000); await flush(); });
    expect(polls()).toBeGreaterThan(pollsBefore);
    await act(flush);
    expect(byTestId("regenerate-stopped")).not.toBeNull();
    expect(byTestId("generate-footer")?.querySelector('[role="status"]')).toBeNull();
    await click(byTestId("regenerate-stopped")!.querySelector('button[aria-label="Close"]'));
    expect(byTestId("regenerate-stopped")).toBeNull();
    expect(byTestId("generate-footer")?.querySelector('[role="status"]')).toBeNull();
  });

  it("decides on the presets read again: a workflow changed since the page loaded stops with its line, and changed size limits stop as the form's own size check", async () => {
    const cases: { name: string; later: Preset; text: string }[] = [
      { name: "workflow", later: { ...PRESET, workflow: "anime-v2" }, text: "The job's preset style-preset now runs another workflow." },
      { name: "size", later: { ...PRESET, size: { ...PRESET.size!, height: { default: 1024, min: 64, max: 1024 } } }, text: "1024" },
    ];
    for (const { name, later, text } of cases) {
      unchangedApi();
      const target = await renderApp();
      // The form loaded the preset as the job had it; the api's catalog changes while the page is open.
      vi.mocked(getPresets).mockResolvedValue([later, OTHER_PRESET]);
      await regenerateFromMenu(target);
      await vi.waitFor(() => expect(byTestId("regenerate-stopped"), name).not.toBeNull());
      await act(flush);
      expect(posts(), name).toHaveLength(0);
      expect(footerText(), name).toContain(text);
      await act(async () => root?.unmount());
      root = undefined;
      container?.remove();
      document.body.replaceChildren();
    }
  });

  it("an earlier job failure does not appear in the form while the Regenerate stop notice remains dismissible", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    const target = await renderApp();
    await regenerateFromMenu(target);
    await vi.waitFor(() => expect(posts()).toHaveLength(1));
    vi.mocked(listTagGroups).mockResolvedValue([]);
    await regenerateFromMenu(target);
    await vi.waitFor(() => expect(byTestId("regenerate-stopped")).not.toBeNull());
    galleryJobs = [...galleryJobs, makeJob({ id: "regenerated-1", state: "failed", error: "The renderer stopped." })];
    await act(async () => { vi.advanceTimersByTime(3000); await flush(); });
    await act(flush);
    expect(fetchMock.mock.calls.some(([input]) => String(input).endsWith("/jobs/regenerated-1"))).toBe(true);
    expect(footerText()).not.toContain("The renderer stopped.");
    expect(byTestId("regenerate-stopped")).not.toBeNull();
    await click(byTestId("regenerate-stopped")!.querySelector('button[aria-label="Close"]'));
    expect(footerText()).not.toContain("The renderer stopped.");
    expect(byTestId("generate-footer")?.querySelector('[role="status"]')).toBeNull();
  });

  it("while Regenerate reads the presets, Generate is held with its reason, and Reuse settings ends that Regenerate so Generate works", async () => {
    let reads = 0;
    vi.mocked(getPresets).mockImplementation(async () => {
      reads += 1;
      // The read Regenerate makes never answers.
      if (reads === 2) await new Promise(() => {});
      return [PRESET, OTHER_PRESET];
    });
    const target = await renderApp();
    await regenerateFromMenu(target);
    await vi.waitFor(() => expect(reads).toBe(2));
    await act(flush);
    const generate = target.querySelector<HTMLButtonElement>('button[type="submit"]')!;
    expect(generate.disabled).toBe(true);
    expect(footerText()).toContain("Checking the presets for Regenerate…");
    const viewer = await openViewer(target, "made-1");
    await click(buttonNamed(viewer, "Reuse settings"));
    await act(flush);
    expect(generate.disabled).toBe(false);
    expect(footerText()).not.toContain("Checking the presets for Regenerate…");
    await typeInto(target.querySelector<HTMLInputElement>("#steps"), "31");
    await click(generate);
    await vi.waitFor(() => expect(posts()).toHaveLength(1));
    expect(postedBodies()[0]?.inputs?.["steps"]).toBe(31);
    expect(byTestId("regenerate-stopped")).toBeNull();
  });

  it("a Regenerate pressed while an earlier one reads the presets takes over and posts once", async () => {
    let reads = 0;
    vi.mocked(getPresets).mockImplementation(async () => {
      reads += 1;
      if (reads === 2) await new Promise(() => {});
      return [PRESET, OTHER_PRESET];
    });
    const target = await renderApp();
    await regenerateFromMenu(target);
    await vi.waitFor(() => expect(reads).toBe(2));
    await regenerateFromViewer(target);
    await vi.waitFor(() => expect(posts()).toHaveLength(1));
    await act(flush);
    expect(posts()).toHaveLength(1);
    expectRegenerated(postedBodies()[0]);
    expect(footerText()).not.toContain("Checking the presets for Regenerate…");
  });

  it("Generate or Ctrl+Enter pressed while Regenerate reads the presets again adds nothing, and Regenerate posts once", async () => {
    const read = gate();
    let reads = 0;
    vi.mocked(getPresets).mockImplementation(async () => {
      reads += 1;
      if (reads === 2) await read.wait;
      return [PRESET, OTHER_PRESET];
    });
    const target = await renderApp();
    await regenerateFromMenu(target);
    await vi.waitFor(() => expect(reads).toBe(2));
    await click(buttonNamed(target, "Generate"));
    const prompt = target.querySelector<HTMLTextAreaElement>("#prompt")!;
    await act(async () => {
      prompt.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", ctrlKey: true, bubbles: true }));
      await flush();
    });
    expect(posts()).toHaveLength(0);
    await act(async () => { read.open(); await flush(); });
    await vi.waitFor(() => expect(posts()).toHaveLength(1));
    await act(flush);
    expect(posts()).toHaveLength(1);
    expectRegenerated(postedBodies()[0]);
    expect(postedKeys()).toEqual(["key-1"]);
  });

  it("a prompt respaced during the checks still posts the job's prompt, while another item stops", async () => {
    for (const { typed, posts: expected } of [
      { typed: "  1girl ,{characters},smile , smile", posts: 1 },
      { typed: "1girl, {characters}, frown", posts: 0 },
    ]) {
      unchangedApi();
      fetchMock.mockClear();
      const groups = gate();
      vi.mocked(listTagGroups).mockImplementation(async () => { await groups.wait; return [GROUP]; });
      const target = await renderApp();
      await regenerateFromMenu(target);
      await typeInto(target.querySelector<HTMLTextAreaElement>("#prompt"), typed);
      await act(async () => { groups.open(); await flush(); });
      if (expected === 1) {
        await vi.waitFor(() => expect(posts(), typed).toHaveLength(1));
        expect(postedBodies()[0]?.inputs?.["prompt"], typed).toBe(original().inputs["prompt"]);
        expect(byTestId("regenerate-stopped"), typed).toBeNull();
      } else {
        await vi.waitFor(() => expect(byTestId("regenerate-stopped"), typed).not.toBeNull());
        await act(flush);
        expect(posts(), typed).toHaveLength(0);
      }
      await act(async () => root?.unmount());
      root = undefined;
      container?.remove();
      document.body.replaceChildren();
    }
  });

  it("the tile menu's Regenerate puts focus on the tile's More actions before it asks to regenerate, which opens the create drawer", async () => {
    let focused: Element | null = null;
    const onRegenerate = vi.fn(() => { focused = document.activeElement; });
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
    await act(async () => {
      root?.render(<AppProviders><GalleryArea initialView="all" onRegenerate={onRegenerate} /></AppProviders>);
      await flush();
    });
    const entry = entryNamed(await openMenu(container, "made-1"), "Regenerate")!;
    // On a phone a tap on the entry leaves focus off the More actions button, where the drawer would take it from.
    await act(async () => { (document.activeElement as HTMLElement | null)?.blur(); });
    expect(document.activeElement).toBe(document.body);
    await click(entry);
    expect(onRegenerate).toHaveBeenCalledOnce();
    expect(focused).toBe(container.querySelector('[data-tile-key="job:made-1"] .gallery-tile-menu'));
  });

  it("the job tile's More actions lists Regenerate after Add to album… and before Move to trash", async () => {
    const target = await renderApp();
    const entries = await openMenu(target, "made-1");
    expect(entries.map((entry) => entry.textContent?.trim())).toEqual(["Select", "Open", "Add to album…", "Add to favorites", "Regenerate", "Move to trash"]);
  });
});

describe("Regenerate in Traditional Chinese", () => {
  it("names the viewer button, the menu entry and the stop notice in Traditional Chinese, each name starting with its visible text", async () => {
    window.localStorage.setItem(LOCALE_STORAGE_KEY, "zh-Hant");
    vi.mocked(getPresets).mockResolvedValue([OTHER_PRESET]);
    const target = await renderApp();
    const viewer = await openViewer(target, "made-1", "圖片檢視器");
    const button = buttonNamed(viewer, "重新生成");
    expect(button).not.toBeNull();
    expect(button!.getAttribute("aria-disabled")).toBeNull();
    expect(namesNotStartingWithVisibleText(viewer)).toEqual([]);
    await click(button);
    await vi.waitFor(() => expect(byTestId("regenerate-stopped")).not.toBeNull());
    expect(byTestId("regenerate-stopped")!.textContent).toContain("「重新生成」已停止，未送出任何工作：無法完整還原這個工作的設定。請檢查設定後再按「生成」。");
    expect(byTestId("regenerate-stopped")!.textContent).toContain("這個工作使用的預設集「style-preset」目前無法使用。");
    const entries = await openMenu(target, "made-1");
    expect(entryNamed(entries, "重新生成")).not.toBeNull();
    expect(posts()).toHaveLength(0);
  });
});
