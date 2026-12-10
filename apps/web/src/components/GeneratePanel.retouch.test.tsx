import { act, type ComponentProps } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { components } from "../api/schema";
import { getPresets, listCharacters, listJobs, listTagGroups, maskUrl, sourceUrl, type Preset } from "../api/client";
import GeneratePanel from "./GeneratePanel";
import { withQueue } from "./generatePanelTestKit";
import { AppProviders } from "../theme";
import { makeJob } from "../test-factories";
import { OpenCreateDrawerContext } from "./CreateDrawerContext";

const PanelWithQueue = withQueue(GeneratePanel);
type PanelWithQueueProps = ComponentProps<typeof PanelWithQueue>;

vi.mock("../api/client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../api/client")>()),
  getPresets: vi.fn(async () => []),
  listJobs: vi.fn(async () => []),
  addAlbumItem: vi.fn(async () => ({})),
  listCharacters: vi.fn(async () => []),
  listTagGroups: vi.fn(async () => []),
  listPromptModules: vi.fn(async () => ({ modules: [], errors: [], error_count: 0 })),
}));
vi.mock("../seed", () => ({ randomSeed: vi.fn(() => 17) }));
vi.mock("./retouch/MaskEditor", () => ({
  MaskEditor: ({ opened, initialMaskUrl, onDone, onCancel }: {
    opened: boolean;
    initialMaskUrl?: string | null;
    onDone: (blob: Blob, coverage: number) => void;
    onCancel: () => void;
  }) => opened ? <div>
    <span data-testid="editor-initial-mask">{initialMaskUrl ?? "none"}</span>
    <button type="button" data-testid="fake-mask-done" onClick={() => onDone(new Blob(["painted"], { type: "image/png" }), 12.3)}>Finish mask</button>
    <button type="button" data-testid="fake-mask-cancel" onClick={onCancel}>Cancel mask</button>
  </div> : null,
}));
vi.mock("./retouch/ExtendDialog", () => ({
  ExtendDialog: ({ opened, maskExists, onApply, onClose }: {
    opened: boolean;
    maskExists: boolean;
    onApply: (result: { file: File; mask: Blob; coverage: number }) => void;
    onClose: () => void;
  }) => opened ? <div>
    <span data-testid="fake-extend-mask-exists">{String(maskExists)}</span>
    <button type="button" data-testid="fake-extend-apply" onClick={() => {
      onApply({
        file: new File(["extended-source"], "extended.png", { type: "image/png" }),
        mask: new Blob(["extension-mask"], { type: "image/png" }),
        coverage: 33.3,
      });
      onClose();
    }}>Apply extension</button>
  </div> : null,
}));

/** Answers the question a viewer Retouch asks: paint a mask, extend, or cancel. It stands in a portal, outside the panel. */
async function answerEntry(choice: "paint" | "extend" | "cancel") {
  const button = () => document.body.querySelector<HTMLButtonElement>(`[data-testid="retouch-entry-${choice}"]`);
  await vi.waitFor(() => expect(button()).not.toBeNull());
  await act(async () => button()!.click());
}

type Job = components["schemas"]["Job"];
type FetchMock = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;
let root: Root | undefined;
let container: HTMLDivElement | undefined;
let currentOpenCreateDrawer: () => void = () => {};

Object.defineProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT", { configurable: true, value: true });

function jsonResponse(body: unknown, status = 200): Response {
  return { ok: status >= 200 && status < 300, status, json: async () => body } as Response;
}

function job(overrides: Partial<Job> = {}): Job {
  return makeJob({ state: "succeeded", ...overrides });
}

const preset: Preset = {
  name: "retouch-preset",
  model: "test-model.safetensors",
  workflow: "create-flow",
  license: "Test licence",
  source_url: "https://example.test/model",
  style_tags: ["clean lines"],
  negative_tags: ["blurry"],
  rating: {},
  params: { steps: 28, cfg: 6, width: 832, height: 1216 },
  size: {
    width: { default: 832, min: 64, max: 2048 },
    height: { default: 1216, min: 64, max: 2048 },
  },
  inpaint: {
    workflow: "inpaint-flow",
    denoise: { default: 0.65, min: 0.2, max: 0.8 },
    params: { cfg: 6, steps: 28 },
  },
  img2img: {
    workflow: "img2img-flow",
    denoise: { default: 0.65, min: 0.2, max: 0.9 },
    params: { cfg: 6, steps: 28 },
  },
  default: true,
};

const noInpaintPreset: Preset = { ...preset, inpaint: null };
const alternatePreset: Preset = {
  ...preset,
  name: "alternate-retouch-preset",
  workflow: "alternate-create-flow",
  default: false,
  params: { steps: 28, cfg: 6, width: 640, height: 960 },
  size: {
    width: { default: 640, min: 64, max: 2048 },
    height: { default: 960, min: 64, max: 2048 },
  },
  inpaint: {
    workflow: "alternate-inpaint-flow",
    denoise: { default: 0.7, min: 0.2, max: 0.8 },
    params: { cfg: 6, steps: 28 },
  },
  img2img: {
    workflow: "alternate-img2img-flow",
    denoise: { default: 0.65, min: 0.2, max: 0.9 },
    params: { cfg: 6, steps: 28 },
  },
};

function setup(presets: Preset[] = [preset]) {
  vi.mocked(getPresets).mockResolvedValue(presets);
  vi.mocked(listJobs).mockResolvedValue([]);
  vi.mocked(listCharacters).mockResolvedValue([]);
  vi.mocked(listTagGroups).mockResolvedValue([]);
  vi.stubGlobal("crypto", { randomUUID: () => "request-key" });
  const fetchMock = vi.fn<FetchMock>().mockResolvedValue(jsonResponse(job(), 201));
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

async function renderPanel(
  props: PanelWithQueueProps = {},
  onOpenCreateDrawer: () => void = vi.fn(),
): Promise<HTMLDivElement> {
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  currentOpenCreateDrawer = onOpenCreateDrawer;
  await act(async () => {
    root?.render(<AppProviders>
      <OpenCreateDrawerContext.Provider value={() => { currentOpenCreateDrawer(); return false; }}>
        <PanelWithQueue {...props} />
      </OpenCreateDrawerContext.Provider>
    </AppProviders>);
  });
  await vi.waitFor(() => expect(container?.querySelector("#preset")).not.toBeNull());
  return container;
}

async function rerenderPanel(props: PanelWithQueueProps): Promise<void> {
  if (root === undefined) throw new Error("GeneratePanel has not been rendered");
  await act(async () => {
    root?.render(<AppProviders>
      <OpenCreateDrawerContext.Provider value={() => { currentOpenCreateDrawer(); return false; }}>
        <PanelWithQueue {...props} />
      </OpenCreateDrawerContext.Provider>
    </AppProviders>);
  });
}

async function choosePreset(target: HTMLDivElement, name: string): Promise<void> {
  await act(async () => { target.querySelector<HTMLInputElement>("#preset")!.click(); });
  const option = [...document.querySelectorAll<HTMLElement>('[role="option"]')]
    .find((element) => element.textContent?.includes(name));
  expect(option).toBeDefined();
  await act(async () => { option!.click(); });
}

function setField(element: HTMLTextAreaElement | HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(element), "value")?.set;
  setter?.call(element, value);
  element.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText", data: value }));
}

async function chooseMode(target: HTMLDivElement, mode: "create" | "retouch") {
  const input = target.querySelector<HTMLInputElement>(`[data-testid="mode-switch"] input[value="${mode}"]`);
  if (!input) throw new Error(`Missing ${mode} mode control`);
  await act(async () => input.click());
}

async function submit(target: HTMLDivElement, fetchMock: ReturnType<typeof vi.fn<FetchMock>>) {
  await act(async () => {
    target.querySelector<HTMLFormElement>("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalled());
  });
}

async function chooseRetouchFile(target: HTMLDivElement, file: File) {
  const input = target.querySelector<HTMLInputElement>("[data-testid='retouch-source-file']")!;
  Object.defineProperty(input, "files", { configurable: true, value: [file] });
  await act(async () => input.dispatchEvent(new Event("change", { bubbles: true })));
}

async function chooseCreateSourceFile(target: HTMLDivElement, file: File) {
  const input = target.querySelector<HTMLInputElement>("#source-image")!;
  Object.defineProperty(input, "files", { configurable: true, value: [file] });
  await act(async () => input.dispatchEvent(new Event("change", { bubbles: true })));
}

beforeEach(() => { setup(); });
afterEach(async () => {
  if (root) await act(async () => root?.unmount());
  container?.remove();
  root = undefined;
  container = undefined;
  currentOpenCreateDrawer = () => {};
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe("GeneratePanel Retouch mode", () => {
  it("shows one Choose image control beside the uploaded source name", async () => {
    setup();
    const target = await renderPanel();
    await chooseMode(target, "retouch");
    const input = target.querySelector<HTMLInputElement>("[data-testid='retouch-source-file']");
    expect(input?.classList.contains("retouch-block__file-input")).toBe(true);
    const click = vi.spyOn(input!, "click");
    await chooseRetouchFile(target, new File(["image"], "src-small.png", { type: "image/png" }));
    const block = target.querySelector<HTMLElement>('[data-testid="retouch-block"]');
    expect(block?.querySelector('[data-testid="retouch-source-name"]')?.textContent).toBe("src-small.png");
    const chooseButtons = [...(block?.querySelectorAll<HTMLButtonElement>("button") ?? [])]
      .filter((button) => button.textContent?.trim() === "Choose image");
    expect(chooseButtons).toHaveLength(1);
    await act(async () => chooseButtons[0]?.click());
    expect(click).toHaveBeenCalledTimes(1);
  });

  it("starts in Create and keeps shared prompt state while switching modes", async () => {
    setup();
    const target = await renderPanel();
    expect(target.querySelector<HTMLInputElement>('[data-testid="mode-switch"] input[value="create"]')?.checked).toBe(true);
    setField(target.querySelector<HTMLTextAreaElement>("#prompt")!, "shared prompt");
    await chooseCreateSourceFile(target, new File(["create-source"], "source.png", { type: "image/png" }));
    await chooseMode(target, "retouch");
    expect(target.querySelector<HTMLTextAreaElement>("#prompt")?.value).toBe("shared prompt");
    expect(target.querySelector('[data-testid="retouch-block"]')).not.toBeNull();
    expect(target.querySelector<HTMLButtonElement>('[data-testid="paint-mask"]')?.disabled).toBe(true);
    await chooseMode(target, "create");
    expect(target.querySelector<HTMLTextAreaElement>("#prompt")?.value).toBe("shared prompt");
    expect(target.querySelector('[data-testid="retouch-block"]')).toBeNull();
    await vi.waitFor(() => expect(target.querySelector('img[alt="Chosen source image"]')).not.toBeNull());
  });

  it("disables Retouch with its reason when the selected preset has no inpaint workflow", async () => {
    setup([noInpaintPreset]);
    const target = await renderPanel();
    expect(target.querySelector('[data-testid="mode-switch-reason"]')?.textContent)
      .toBe("This model has no retouch workflow. See docs/adding-models.md.");
    expect(target.querySelector<HTMLInputElement>('[data-testid="mode-switch"] input[value="retouch"]')?.disabled).toBe(true);
  });

  it("keeps Retouch disabled with a visible reason while presets are loading", async () => {
    let finish!: (loaded: Preset[]) => void;
    vi.mocked(getPresets).mockReturnValue(new Promise((resolve) => { finish = resolve; }));
    const target = await renderPanel();
    expect(target.querySelector<HTMLInputElement>('[data-testid="mode-switch"] input[value="retouch"]')?.disabled).toBe(true);
    expect(target.querySelector('[data-testid="mode-switch-reason"]')?.textContent)
      .toBe("Retouch is unavailable while presets load.");
    await act(async () => { finish([preset]); });
    await vi.waitFor(() => expect(target.querySelector('[data-testid="mode-switch-reason"]')).toBeNull());
  });

  it("leaves a Create request without a mode key and with the existing create workflow", async () => {
    const fetchMock = setup();
    const target = await renderPanel();
    setField(target.querySelector<HTMLTextAreaElement>("#prompt")!, "cat");
    await submit(target, fetchMock);
    const request = JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body)) as Record<string, unknown>;
    expect(request["workflow"]).toBe("create-flow");
    expect(Object.hasOwn(request, "mode")).toBe(false);
    expect(Object.hasOwn(request["settings"] as object, "mode")).toBe(false);
    expect(request["inputs"]).toMatchObject({ prompt: "cat, clean lines", negative_prompt: "blurry", seed: 17, steps: 28, cfg: 6, width: 832, height: 1216 });
  });

  it("requires a source and mask, then submits the editor blob as base64 with retouch settings", async () => {
    const fetchMock = setup();
    const target = await renderPanel();
    await chooseMode(target, "retouch");
    expect(target.querySelector('[data-testid="generate-disabled-reason"]')?.textContent).toBe("Choose a source image.");
    await chooseRetouchFile(target, new File(["source-bytes"], "source.png", { type: "image/png" }));
    expect(target.querySelector('[data-testid="generate-disabled-reason"]')?.textContent).toBe("Paint a mask.");
    expect(target.querySelector('[data-testid="mask-clear-note"]')).toBeNull();
    await act(async () => target.querySelector<HTMLButtonElement>('[data-testid="paint-mask"]')!.click());
    await act(async () => target.querySelector<HTMLButtonElement>('[data-testid="fake-mask-done"]')!.click());
    expect(target.querySelector('[data-testid="mask-clear-note"]')?.textContent).toBe("Changing or removing the source image clears this mask.");
    const strengthField = target.querySelector<HTMLInputElement>('[aria-label="Strength value"]');
    expect(target.querySelector('[data-testid="retouch-block"]')?.textContent).toContain("Allowed: 0.2 to 0.8");
    const replaceButton = [...target.querySelectorAll<HTMLButtonElement>("button")]
      .find((button) => button.textContent?.trim() === "Replace 1.0");
    expect(replaceButton?.disabled).toBe(true);
    const retouchStrengthButton = [...target.querySelectorAll<HTMLButtonElement>("button")]
      .find((button) => button.textContent?.trim() === "Retouch 0.45");
    if (!retouchStrengthButton) throw new Error("Missing Retouch strength button");
    await act(async () => retouchStrengthButton.click());
    expect(strengthField?.value).toBe("0.45");
    await submit(target, fetchMock);
    const request = JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body)) as Record<string, unknown>;
    expect(request["workflow"]).toBe("inpaint-flow");
    expect(request["source"]).toEqual({ kind: "upload", data: "c291cmNlLWJ5dGVz" });
    expect(request["mask"]).toEqual({ kind: "upload", data: "cGFpbnRlZA==" });
    expect(request["inputs"]).toMatchObject({ cfg: 6, steps: 28, denoise: 0.45, prompt: "1girl, clean lines", negative_prompt: "blurry", seed: 17 });
    expect(request["settings"]).toMatchObject({ version: 2, mode: "retouch" });
    expect(Object.hasOwn(request, "mode")).toBe(false);
  });

  // The requests below were recorded from the form before Source & mask moved ahead of Characters, Style tags moved under
  // Tag groups and the hints moved behind (?) controls, which change where fields stand and nothing that is posted.
  it("posts the same Create and Retouch requests as the form did before its fields were reordered", async () => {
    const fetchMock = setup();
    const target = await renderPanel();
    await act(async () => {
      setField(target.querySelector<HTMLTextAreaElement>("#prompt")!, "1girl, {characters}, rooftop");
      setField(target.querySelector<HTMLTextAreaElement>("#negative-prompt")!, "blurry");
      setField(target.querySelector<HTMLInputElement>("#seed")!, "4242");
      setField(target.querySelector<HTMLInputElement>("#steps")!, "30");
    });
    await submit(target, fetchMock);
    const create = JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body)) as Record<string, unknown>;
    expect(create).toMatchInlineSnapshot(`
      {
        "inputs": {
          "cfg": 6,
          "height": 1216,
          "negative_prompt": "blurry",
          "prompt": "1girl, rooftop, clean lines",
          "seed": 4242,
          "steps": 30,
          "width": 832,
        },
        "preset": "retouch-preset",
        "settings": {
          "characters": [],
          "negative_prompt": "blurry",
          "negative_tags": [
            "blurry",
          ],
          "prompt": "1girl, {characters}, rooftop",
          "rating": null,
          "style_tags": [
            "clean lines",
          ],
          "tag_groups": [],
          "version": 2,
        },
        "workflow": "create-flow",
      }
    `);

    await chooseMode(target, "retouch");
    await chooseRetouchFile(target, new File(["source-bytes"], "source.png", { type: "image/png" }));
    await act(async () => target.querySelector<HTMLButtonElement>('[data-testid="paint-mask"]')!.click());
    await act(async () => target.querySelector<HTMLButtonElement>('[data-testid="fake-mask-done"]')!.click());
    const change = [...target.querySelectorAll<HTMLButtonElement>("button")].find((button) => button.textContent?.trim() === "Change 0.7")!;
    await act(async () => change.click());
    fetchMock.mockClear();
    await submit(target, fetchMock);
    const retouch = JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body)) as Record<string, unknown>;
    expect(retouch).toMatchInlineSnapshot(`
      {
        "inputs": {
          "cfg": 6,
          "denoise": 0.7,
          "negative_prompt": "blurry",
          "prompt": "1girl, rooftop, clean lines",
          "seed": 4242,
          "steps": 30,
        },
        "mask": {
          "data": "cGFpbnRlZA==",
          "kind": "upload",
        },
        "preset": "retouch-preset",
        "settings": {
          "characters": [],
          "mode": "retouch",
          "negative_prompt": "blurry",
          "negative_tags": [
            "blurry",
          ],
          "prompt": "1girl, {characters}, rooftop",
          "rating": null,
          "style_tags": [
            "clean lines",
          ],
          "tag_groups": [],
          "version": 2,
        },
        "source": {
          "data": "c291cmNlLWJ5dGVz",
          "kind": "upload",
        },
        "workflow": "inpaint-flow",
      }
    `);
  });

  it("adds a slot's tag groups to the retouch prompt and records them on that character", async () => {
    const fetchMock = setup();
    const card = {
      id: "char-fix", name: "Fix", prompt_tags: "silver hair", seed: null, preset: null, album_id: null,
      created_at: "2026-01-01T00:00:00Z", updated_at: "2026-01-01T00:00:00Z",
    };
    vi.mocked(listCharacters).mockResolvedValue([card]);
    vi.mocked(listTagGroups).mockResolvedValue([{
      id: "tg-outfit-1", name: "White shirt", kind: "style", category: "outfit", group: "", description: "",
      tags: ["white shirt", "necktie"], created_at: "2026-01-01T00:00:00Z", updated_at: "2026-01-01T00:00:00Z",
    }]);
    const target = await renderPanel();
    await chooseMode(target, "retouch");
    await chooseRetouchFile(target, new File(["source-bytes"], "source.png", { type: "image/png" }));
    await act(async () => target.querySelector<HTMLButtonElement>('[data-testid="paint-mask"]')!.click());
    await act(async () => target.querySelector<HTMLButtonElement>('[data-testid="fake-mask-done"]')!.click());
    expect(target.querySelector('[data-testid="character-slot-A"]')?.textContent).toBe("A · empty");
    await act(async () => target.querySelector<HTMLButtonElement>('[data-testid="btn-open-character-drawer"]')!.click());
    await vi.waitFor(() => expect(document.body.querySelector('[data-testid="character-drawer"]')).not.toBeNull());
    await act(async () => document.body.querySelector<HTMLButtonElement>('[data-testid="character-toggle-char-fix"]')!.click());
    await act(async () => {
      target.querySelector<HTMLButtonElement>('[data-testid="btn-toggle-tag-groups"]')!.click();
      for (let index = 0; index < 10; index += 1) await Promise.resolve();
    });
    await act(async () => document.body.querySelector<HTMLInputElement>('[data-testid="tag-target"] input[value="A"]')!.click());
    await vi.waitFor(() => expect(document.body.querySelector('[data-testid="tag-group-tg-outfit-1"]')).not.toBeNull());
    await act(async () => document.body.querySelector<HTMLButtonElement>('[data-testid="tag-group-tg-outfit-1"]')!.click());
    fetchMock.mockClear();
    await submit(target, fetchMock);

    const request = JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body)) as {
      inputs: { prompt: string };
      settings: { characters: Array<{ tag_groups?: unknown }> };
    };
    expect(request.inputs.prompt).toContain("silver hair, white shirt, necktie");
    expect(request.settings.characters[0]?.tag_groups).toEqual([
      { id: "tg-outfit-1", name: "White shirt", kind: "style", tags: ["white shirt", "necktie"] },
    ]);
  });

  it("places the characters' tags where {characters} stands in the retouch prompt and records the typed text", async () => {
    const fetchMock = setup();
    const card = {
      id: "char-fix", name: "Fix", prompt_tags: "silver hair", seed: null, preset: null, album_id: null,
      created_at: "2026-01-01T00:00:00Z", updated_at: "2026-01-01T00:00:00Z",
    };
    vi.mocked(listCharacters).mockResolvedValue([card]);
    const target = await renderPanel();
    await chooseMode(target, "retouch");
    await chooseRetouchFile(target, new File(["source-bytes"], "source.png", { type: "image/png" }));
    await act(async () => target.querySelector<HTMLButtonElement>('[data-testid="paint-mask"]')!.click());
    await act(async () => target.querySelector<HTMLButtonElement>('[data-testid="fake-mask-done"]')!.click());
    await act(async () => target.querySelector<HTMLButtonElement>('[data-testid="btn-open-character-drawer"]')!.click());
    await vi.waitFor(() => expect(document.body.querySelector('[data-testid="character-drawer"]')).not.toBeNull());
    await act(async () => document.body.querySelector<HTMLButtonElement>('[data-testid="character-toggle-char-fix"]')!.click());
    setField(target.querySelector<HTMLTextAreaElement>("#prompt")!, "1girl, {characters}, standing");
    fetchMock.mockClear();
    await submit(target, fetchMock);

    const request = JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body)) as {
      inputs: { prompt: string };
      settings: { prompt: string };
    };
    expect(request.inputs.prompt).toContain("1girl, silver hair, standing");
    expect(request.inputs.prompt).not.toContain("{characters}");
    expect(request.settings.prompt).toBe("1girl, {characters}, standing");
  });

  it("shows the removed-card note once in Create and in Retouch", async () => {
    setup();
    const card = {
      id: "char-fix", name: "Fix", prompt_tags: "silver hair", seed: null, preset: null, album_id: null,
      created_at: "2026-01-01T00:00:00Z", updated_at: "2026-01-01T00:00:00Z",
    };
    vi.mocked(listCharacters).mockResolvedValue([card]);
    const target = await renderPanel();
    const notes = () => target.querySelectorAll('[data-testid="character-removed-note"]');
    await act(async () => target.querySelector<HTMLButtonElement>('[data-testid="btn-open-character-drawer"]')!.click());
    await vi.waitFor(() => expect(document.body.querySelector('[data-testid="character-drawer"]')).not.toBeNull());
    await act(async () => document.body.querySelector<HTMLButtonElement>('[data-testid="character-toggle-char-fix"]')!.click());
    await act(async () => document.body.querySelector<HTMLElement>('[data-testid="character-drawer"]')?.closest('[role="dialog"]')?.querySelector<HTMLButtonElement>('[aria-label="Close"]')?.click());
    setField(target.querySelector<HTMLTextAreaElement>('[data-testid="character-extra-A"]')!, "smile");
    await act(async () => target.querySelector<HTMLButtonElement>('[aria-label="Remove Fix"]')!.click());
    expect(notes()).toHaveLength(1);
    await chooseMode(target, "retouch");
    expect(notes()).toHaveLength(1);
    expect(notes()[0]?.getAttribute("role")).toBe("status");
  });

  it("puts an unsaved character's tags in the retouch prompt like a card's and records it as a draft", async () => {
    const fetchMock = setup();
    const target = await renderPanel();
    await chooseMode(target, "retouch");
    await chooseRetouchFile(target, new File(["source-bytes"], "source.png", { type: "image/png" }));
    await act(async () => target.querySelector<HTMLButtonElement>('[data-testid="paint-mask"]')!.click());
    await act(async () => target.querySelector<HTMLButtonElement>('[data-testid="fake-mask-done"]')!.click());
    await act(async () => target.querySelector<HTMLButtonElement>('[data-testid="btn-open-character-drawer"]')!.click());
    await vi.waitFor(() => expect(document.body.querySelector('[data-testid="character-drawer"]')).not.toBeNull());
    await act(async () => document.body.querySelector<HTMLButtonElement>('[data-testid="btn-add-draft-character"]')!.click());
    await vi.waitFor(() => expect(document.body.querySelector('[data-testid="character-modal"]')).not.toBeNull());
    await vi.waitFor(() => expect(document.body.querySelector('[data-testid="character-modal"] [data-testid="tag-btn-pink-hair"]')).not.toBeNull());
    await act(async () => document.body.querySelector<HTMLButtonElement>('[data-testid="character-modal"] [data-testid="tag-btn-pink-hair"]')!.click());
    await act(async () => document.body.querySelector<HTMLButtonElement>('[data-testid="btn-apply-draft"]')!.click());
    await act(async () => document.body.querySelector<HTMLElement>('[data-testid="character-drawer"]')?.closest('[role="dialog"]')?.querySelector<HTMLButtonElement>('[aria-label="Close"]')?.click());
    setField(target.querySelector<HTMLTextAreaElement>('[data-testid="character-extra-A"]')!, "smile");
    setField(target.querySelector<HTMLTextAreaElement>("#prompt")!, "1girl, {characters}, standing");
    fetchMock.mockClear();
    await submit(target, fetchMock);

    const request = JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body)) as {
      inputs: { prompt: string };
      settings: { characters: unknown[] };
    };
    expect(request.inputs.prompt).toContain("1girl, pink hair, smile, standing");
    expect(request.settings.characters).toEqual([
      { id: "draft-request-key", name: "Unsaved character", tags: "pink hair", weight: 1, extra: "smile", draft: true },
    ]);
  });

  it("keeps the character hint in Retouch free of Side by side, which Retouch does not offer, and still names the marker", async () => {
    setup();
    const cards = ["char-one", "char-two"].map((id, index) => ({
      id, name: `Card ${index + 1}`, prompt_tags: `tag ${index + 1}`, seed: null, preset: null, album_id: null,
      created_at: "2026-01-01T00:00:00Z", updated_at: "2026-01-01T00:00:00Z",
    }));
    vi.mocked(listCharacters).mockResolvedValue(cards);
    const target = await renderPanel();
    await act(async () => target.querySelector<HTMLButtonElement>('[data-testid="btn-open-character-drawer"]')!.click());
    await vi.waitFor(() => expect(document.body.querySelector('[data-testid="character-drawer"]')).not.toBeNull());
    for (const card of cards) {
      await act(async () => document.body.querySelector<HTMLButtonElement>(`[data-testid="character-toggle-${card.id}"]`)!.click());
    }
    expect(target.querySelector('[data-testid="character-layout-hint"]')?.textContent).toContain("Side by side keeps them apart");
    const hintButtons = () => Array.from(target.querySelectorAll('[data-testid="character-selection-row"] .generate-panel__hint'), (button) => button.getAttribute("aria-label"));
    // In Create the (?) explains the layout control it stands beside.
    expect(hintButtons()).toEqual(["About Character layout"]);
    expect(target.querySelector('[data-testid="character-layout-group"] .generate-panel__hint')).not.toBeNull();
    await chooseMode(target, "retouch");

    const hint = target.querySelector('[data-testid="character-layout-hint"]')?.textContent ?? "";
    expect(target.querySelector('[data-testid="character-layout"]')).toBeNull();
    expect(hint).not.toContain("Side by side");
    expect(hint).toContain("{characters}");
    // Retouch has no layout control, so its (?), beside Swap A and B, is about the characters.
    expect(hintButtons()).toEqual(["About Characters"]);
    expect(target.querySelector('[data-testid="character-swap"]')?.nextElementSibling?.getAttribute("aria-label")).toBe("About Characters");
  });

  it("says in Retouch that two characters can be blended, without offering Side by side", async () => {
    setup();
    vi.mocked(listCharacters).mockResolvedValue([]);
    const target = await renderPanel();
    expect(target.querySelector('[data-testid="character-second-hint"]')).toBeNull();
    const add = () => target.querySelector<HTMLButtonElement>('[data-testid="btn-open-character-drawer"]');
    const described = () => (add()?.getAttribute("aria-describedby") ?? "").split(" ")
      .map((id) => document.getElementById(id)?.textContent ?? "").join(" ");
    expect(add()?.hasAttribute("aria-description")).toBe(false);
    expect(described()).toBe("With two characters you can blend them or keep them apart side by side.");
    await chooseMode(target, "retouch");

    expect(target.querySelector('[data-testid="character-second-hint"]')).toBeNull();
    expect(add()?.hasAttribute("aria-description")).toBe(false);
    expect(described()).toBe("With two characters you can blend them.");
  });

  it("opens the Create drawer when a job is reused, a source image is used, or a viewer Retouch is refused", async () => {
    const openCreateDrawer = vi.fn();
    const reused = job({
      id: "reuse-opens-drawer",
      inputs: { prompt: "p", negative_prompt: "", seed: 1, steps: 20 },
      settings: { version: 2, prompt: "p", negative_prompt: "", style_tags: [], negative_tags: [], tag_groups: [], rating: null, characters: [] },
    });
    await renderPanel({ reuse: reused }, openCreateDrawer);
    expect(openCreateDrawer).toHaveBeenCalledTimes(1);

    const sourceCalls = vi.fn();
    setup([{ ...preset, img2img: null }]);
    await renderPanel({ useSource: { kind: "image", job_id: "source-job", index: 0 } }, sourceCalls);
    expect(sourceCalls).toHaveBeenCalledTimes(1);

    const refusedCalls = vi.fn();
    setup([{ ...preset, inpaint: null }]);
    const target = await renderPanel({ retouchFromViewer: { kind: "image", job_id: "source-job", index: 2 } }, refusedCalls);
    expect(refusedCalls).toHaveBeenCalledTimes(1);
    expect(target.textContent).toContain("This model has no retouch workflow");
  });

  it("restores retouch mode, earlier source and mask, and recorded strength from reuse", async () => {
    const fetchMock = setup();
    const recorded = job({
      id: "retouch-job",
      preset: preset.name,
      workflow: "inpaint-flow",
      inputs: {
        prompt: "saved prompt", negative_prompt: "saved negative", seed: 9, steps: 31, cfg: 6, denoise: 0.45,
        source_image: { sha256: "source-hash", width: 64, height: 64 },
        mask: { sha256: "mask-hash", width: 64, height: 64, coverage: 12.3 },
      },
      settings: {
        version: 2, mode: "retouch", prompt: "saved prompt", negative_prompt: "saved negative",
        style_tags: [], negative_tags: [], tag_groups: [], rating: null, characters: [],
      },
    });
    const target = await renderPanel({ reuse: recorded });
    await vi.waitFor(() => expect(target.querySelector('[data-testid="retouch-block"]')).not.toBeNull());
    expect(target.querySelector('[data-testid="mask-status"]')?.textContent).toBe("Mask: 12.3% painted");
    expect(target.querySelector<HTMLInputElement>('[aria-label="Strength value"]')?.value).toBe("0.45");
    await act(async () => target.querySelector<HTMLButtonElement>('[data-testid="paint-mask"]')!.click());
    expect(target.querySelector('[data-testid="editor-initial-mask"]')?.textContent).toBe("/jobs/retouch-job/mask");
    await submit(target, fetchMock);
    const request = JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body)) as Record<string, unknown>;
    expect(request["source"]).toEqual({ kind: "source", job_id: "retouch-job" });
    expect(request["mask"]).toEqual({ kind: "earlier", job_id: "retouch-job" });
    expect((request["inputs"] as Record<string, unknown>)["denoise"]).toBe(0.45);
    expect((request["settings"] as Record<string, unknown>)["mode"]).toBe("retouch");
  });

  it("a missing earlier mask or source, which the api reports only by its invalid_inputs text, shows its own notice", async () => {
    const fetchMock = setup();
    const recorded = job({
      id: "retouch-job",
      preset: preset.name,
      workflow: "inpaint-flow",
      inputs: {
        prompt: "saved prompt", negative_prompt: "", seed: 9, steps: 31, cfg: 6, denoise: 0.45,
        source_image: { sha256: "source-hash", width: 64, height: 64 },
        mask: { sha256: "mask-hash", width: 64, height: 64, coverage: 12.3 },
      },
      settings: {
        version: 2, mode: "retouch", prompt: "saved prompt", negative_prompt: "",
        style_tags: [], negative_tags: [], tag_groups: [], rating: null, characters: [],
      },
    });
    const target = await renderPanel({ reuse: recorded });
    await vi.waitFor(() => expect(target.querySelector('[data-testid="retouch-block"]')).not.toBeNull());
    const alert = () => target.querySelector('[role="alert"]')?.textContent;
    const refuse = async (errors: string[]) => {
      fetchMock.mockResolvedValueOnce(jsonResponse({ detail: { errors }, code: "invalid_inputs" }, 422));
      await submit(target, fetchMock);
    };
    await refuse(["mask not found"]);
    await vi.waitFor(() => expect(alert()).toBe("That mask is no longer available. Paint another mask."));
    await refuse(["source image not found"]);
    await vi.waitFor(() => expect(alert()).toBe("That image is no longer available. Remove it or choose another source image."));
    await refuse(["mask requires a source image"]);
    await vi.waitFor(() => expect(alert()).toBe("mask requires a source image"));
  });

  it("uses a viewer source, asks, and Paint mask opens the editor only when the selected preset supports retouch", async () => {
    setup();
    const supported = await renderPanel({ retouchFromViewer: { kind: "image", job_id: "source-job", index: 2 } });
    await answerEntry("paint");
    await vi.waitFor(() => expect(supported.querySelector('[data-testid="fake-mask-done"]')).not.toBeNull());
    expect(supported.querySelector('[data-testid="retouch-block"]')?.textContent).toContain("Paint mask");
    await act(async () => root?.unmount());
    root = undefined;
    container?.remove();
    container = undefined;
    setup([noInpaintPreset, alternatePreset]);
    const unsupported = await renderPanel({ retouchFromViewer: { kind: "image", job_id: "source-job", index: 2 } });
    await vi.waitFor(() => expect(unsupported.querySelector('[data-testid="mode-switch-reason"]')).not.toBeNull());
    expect(unsupported.querySelector('[data-testid="retouch-block"]')).toBeNull();
    expect(unsupported.querySelector<HTMLInputElement>('[data-testid="mode-switch"] input[value="create"]')?.checked).toBe(true);
    expect(unsupported.textContent).toContain("This model has no retouch workflow. See docs/adding-models.md.");
    // A refused request never asks: not now, and not later when the user switches to Retouch by hand.
    expect(document.body.querySelector('[role="dialog"]')).toBeNull();
    await choosePreset(unsupported, alternatePreset.name);
    await chooseMode(unsupported, "retouch");
    expect(unsupported.querySelector('[data-testid="retouch-block"]')).not.toBeNull();
    expect(unsupported.querySelector('[data-testid="retouch-source-name"]')?.textContent).toBe("No image selected");
    // The closed question leaves an empty modal root behind, so look for an open dialog.
    expect(document.body.querySelector('[role="dialog"]')).toBeNull();
  });

  it("asks before opening anything: Extend… opens the Extend dialog with the source kept, and the mask editor never opens", async () => {
    setup([preset, alternatePreset]);
    const target = await renderPanel({ retouchFromViewer: { kind: "image", job_id: "viewer-job", index: 1 } });
    await vi.waitFor(() => expect(document.body.querySelector('[role="dialog"]')).not.toBeNull());
    expect(target.querySelector<HTMLInputElement>('[data-testid="mode-switch"] input[value="retouch"]')?.checked).toBe(true);
    expect(target.querySelector('[data-testid="retouch-source-name"]')?.textContent).toBe("Selected image");
    expect(target.querySelector('[data-testid="fake-mask-done"]')).toBeNull();
    expect(target.querySelector('[data-testid="fake-extend-apply"]')).toBeNull();

    await answerEntry("extend");
    await vi.waitFor(() => expect(target.querySelector('[data-testid="fake-extend-apply"]')).not.toBeNull());
    expect(document.body.querySelector('[role="dialog"]')).toBeNull();
    expect(target.querySelector('[data-testid="fake-mask-done"]')).toBeNull();
    expect(target.querySelector('[data-testid="fake-mask-cancel"]')).toBeNull();
    await act(async () => target.querySelector<HTMLButtonElement>('[data-testid="fake-extend-apply"]')!.click());
    expect(target.querySelector('[data-testid="retouch-source-name"]')?.textContent).toBe("extended.png");
    expect(target.querySelector('[data-testid="mask-status"]')?.textContent).toBe("Mask: 33.3% painted");
  });

  it("Cancel on the question keeps Retouch mode and the source, opens nothing, and leaves the focus on Paint mask", async () => {
    const target = await renderPanel({ retouchFromViewer: { kind: "image", job_id: "viewer-job", index: 1 } });
    await answerEntry("cancel");
    await vi.waitFor(() => expect(document.body.querySelector('[role="dialog"]')).toBeNull());
    expect(target.querySelector<HTMLInputElement>('[data-testid="mode-switch"] input[value="retouch"]')?.checked).toBe(true);
    expect(target.querySelector('[data-testid="retouch-source-name"]')?.textContent).toBe("Selected image");
    expect(target.querySelector<HTMLImageElement>('img[alt="Retouch source image"]')?.src).toContain("viewer-job");
    expect(target.querySelector('[data-testid="fake-mask-done"]')).toBeNull();
    expect(target.querySelector('[data-testid="fake-extend-apply"]')).toBeNull();
    await vi.waitFor(() => expect(document.activeElement).toBe(target.querySelector('[data-testid="paint-mask"]')));
  });

  it("opens the Create surface before acting on an answer given while the form is out of sight, such as after the window narrowed", async () => {
    const hidden = vi.fn(() => false);
    Object.defineProperty(HTMLElement.prototype, "checkVisibility", { configurable: true, value: hidden });
    try {
      const openCreateDrawer = vi.fn();
      const target = await renderPanel({ retouchFromViewer: { kind: "image", job_id: "viewer-job", index: 1 } }, openCreateDrawer);
      expect(openCreateDrawer).toHaveBeenCalledTimes(1);
      await answerEntry("paint");
      expect(openCreateDrawer).toHaveBeenCalledTimes(2);
      await vi.waitFor(() => expect(target.querySelector('[data-testid="fake-mask-done"]')).not.toBeNull(), { timeout: 4000 });
    } finally {
      delete (HTMLElement.prototype as { checkVisibility?: unknown }).checkVisibility;
    }
  });

  it("asks once per viewer request: not again on a re-render or a preset change, nor after an answer", async () => {
    setup([preset, alternatePreset]);
    const viewerSource = { kind: "image" as const, job_id: "viewer-job", index: 1 };
    const target = await renderPanel({ retouchFromViewer: viewerSource });
    await answerEntry("cancel");
    await vi.waitFor(() => expect(document.body.querySelector('[role="dialog"]')).toBeNull());
    await rerenderPanel({ retouchFromViewer: viewerSource });
    await choosePreset(target, alternatePreset.name);
    expect(document.body.querySelector('[role="dialog"]')).toBeNull();
    await act(async () => target.querySelector<HTMLButtonElement>('[data-testid="paint-mask"]')!.click());
    await vi.waitFor(() => expect(target.querySelector('[data-testid="fake-mask-done"]')).not.toBeNull());
    expect(document.body.querySelector('[role="dialog"]')).toBeNull();
  });

  it("tells the viewer whether the selected preset can retouch: yes while loading, no for one without a workflow, and again on a change", async () => {
    const plain: Preset = { ...preset, name: "plain-preset", workflow: "plain-create-flow", default: false, inpaint: null };
    setup([noInpaintPreset, alternatePreset]);
    const offered = vi.fn();
    const target = await renderPanel({ onRetouchOffered: offered });
    await vi.waitFor(() => expect(offered).toHaveBeenLastCalledWith(false));
    expect(offered.mock.calls.map(([value]) => value)).toEqual([true, false]);
    await choosePreset(target, "alternate-retouch-preset");
    await vi.waitFor(() => expect(offered).toHaveBeenLastCalledWith(true));
    await act(async () => root?.unmount());
    root = undefined;
    container?.remove();
    container = undefined;

    setup([preset, plain]);
    const again = vi.fn();
    const second = await renderPanel({ onRetouchOffered: again });
    await vi.waitFor(() => expect(again).toHaveBeenCalled());
    expect(again.mock.calls.map(([value]) => value)).toEqual([true]);
    await choosePreset(second, "plain-preset");
    await vi.waitFor(() => expect(again).toHaveBeenLastCalledWith(false));
    expect(again.mock.calls.map(([value]) => value)).toEqual([true, false]);
  });

  it("keeps the viewer retouch source, mask, strength, and closed editor when the preset changes", async () => {
    setup([preset, alternatePreset]);
    const viewerSource = { kind: "image" as const, job_id: "viewer-job", index: 1 };
    const target = await renderPanel({ retouchFromViewer: viewerSource });
    await answerEntry("paint");
    await vi.waitFor(() => expect(target.querySelector('[data-testid="fake-mask-done"]')).not.toBeNull());
    await chooseRetouchFile(target, new File(["replacement"], "replacement.png", { type: "image/png" }));
    await act(async () => target.querySelector<HTMLButtonElement>('[data-testid="fake-mask-done"]')!.click());
    const strength = [...target.querySelectorAll<HTMLButtonElement>("button")]
      .find((button) => button.textContent?.trim() === "Retouch 0.45");
    expect(strength).toBeDefined();
    await act(async () => strength!.click());

    await choosePreset(target, alternatePreset.name);

    expect(target.querySelector<HTMLInputElement>('[data-testid="mode-switch"] input[value="retouch"]')?.checked).toBe(true);
    expect(target.querySelector('[data-testid="retouch-source-name"]')?.textContent).toBe("replacement.png");
    expect(target.querySelector('[data-testid="mask-status"]')?.textContent).toBe("Mask: 12.3% painted");
    expect(target.querySelector<HTMLInputElement>('[aria-label="Strength value"]')?.value).toBe("0.45");
    expect(target.querySelector('[data-testid="fake-mask-done"]')).toBeNull();
    expect(target.querySelector('[data-testid="fake-mask-cancel"]')).toBeNull();
  });

  it("restores a reused Retouch job after cancelling the viewer mask editor", async () => {
    setup([preset, alternatePreset]);
    const viewerSource = { kind: "image" as const, job_id: "viewer-job", index: 1 };
    const target = await renderPanel({ retouchFromViewer: viewerSource });
    await answerEntry("paint");
    await vi.waitFor(() => expect(target.querySelector('[data-testid="fake-mask-cancel"]')).not.toBeNull());
    await act(async () => target.querySelector<HTMLButtonElement>('[data-testid="fake-mask-cancel"]')!.click());
    expect(target.querySelector('[data-testid="fake-mask-cancel"]')).toBeNull();

    const recorded = job({
      id: "retouch-job",
      preset: alternatePreset.name,
      workflow: alternatePreset.inpaint!.workflow,
      inputs: {
        prompt: "saved prompt", negative_prompt: "saved negative", seed: 9, steps: 31, cfg: 6, denoise: 0.45,
        source_image: { sha256: "source-hash", width: 64, height: 64 },
        mask: { sha256: "mask-hash", width: 64, height: 64, coverage: 6.4 },
      },
      settings: {
        version: 2, mode: "retouch", prompt: "saved prompt", negative_prompt: "saved negative",
        style_tags: [], negative_tags: [], tag_groups: [], rating: null, characters: [],
      },
    });
    await rerenderPanel({ retouchFromViewer: viewerSource, reuse: recorded });

    await vi.waitFor(() => expect(target.querySelector('[data-testid="retouch-block"]')).not.toBeNull());
    expect(target.querySelector<HTMLInputElement>('[data-testid="mode-switch"] input[value="retouch"]')?.checked).toBe(true);
    expect(target.querySelector<HTMLImageElement>('img[alt="Retouch source image"]')?.src).toContain(sourceUrl("retouch-job"));
    expect(target.querySelector<HTMLImageElement>('img[alt="Mask preview"]')?.src).toContain(maskUrl("retouch-job"));
    expect(target.querySelector('[data-testid="mask-status"]')?.textContent).toBe("Mask: 6.4% painted");
    expect(target.querySelector<HTMLInputElement>('[aria-label="Strength value"]')?.value).toBe("0.45");
    expect(target.querySelector('[data-testid="fake-mask-done"]')).toBeNull();
    expect(target.querySelector('[data-testid="fake-mask-cancel"]')).toBeNull();
  });

  it("applies a viewer Retouch request once after presets finish loading", async () => {
    let finish!: (loaded: Preset[]) => void;
    vi.mocked(getPresets).mockReturnValue(new Promise((resolve) => { finish = resolve; }));
    const openCreateDrawer = vi.fn();
    const viewerSource = { kind: "image" as const, job_id: "viewer-job", index: 1 };
    const target = await renderPanel({ retouchFromViewer: viewerSource }, openCreateDrawer);
    expect(target.querySelector('[data-testid="fake-mask-done"]')).toBeNull();

    await act(async () => { finish([preset, alternatePreset]); });
    await answerEntry("paint");
    await vi.waitFor(() => expect(target.querySelector('[data-testid="fake-mask-cancel"]')).not.toBeNull());
    expect(openCreateDrawer).toHaveBeenCalledTimes(1);
    expect(target.querySelector<HTMLInputElement>('[data-testid="mode-switch"] input[value="retouch"]')?.checked).toBe(true);
    await act(async () => target.querySelector<HTMLButtonElement>('[data-testid="fake-mask-cancel"]')!.click());
    await choosePreset(target, alternatePreset.name);
    expect(openCreateDrawer).toHaveBeenCalledTimes(1);
    expect(target.querySelector('[data-testid="fake-mask-cancel"]')).toBeNull();
  });

  it("restores Create mode, source, and size when reusing an ordinary job after viewer Retouch", async () => {
    setup([preset, alternatePreset]);
    const viewerSource = { kind: "image" as const, job_id: "viewer-job", index: 1 };
    const target = await renderPanel({ retouchFromViewer: viewerSource });
    await answerEntry("paint");
    await vi.waitFor(() => expect(target.querySelector('[data-testid="fake-mask-cancel"]')).not.toBeNull());
    await act(async () => target.querySelector<HTMLButtonElement>('[data-testid="fake-mask-cancel"]')!.click());

    const ordinary = job({
      id: "create-job",
      preset: alternatePreset.name,
      workflow: alternatePreset.img2img!.workflow,
      inputs: {
        prompt: "ordinary prompt", negative_prompt: "", seed: 19, steps: 28, cfg: 6, denoise: 0.55,
        source_image: { sha256: "create-source-hash", width: 640, height: 960 },
      },
      settings: null,
    });
    await rerenderPanel({ retouchFromViewer: viewerSource, reuse: ordinary });

    await vi.waitFor(() => expect(target.querySelector<HTMLInputElement>('[data-testid="mode-switch"] input[value="create"]')?.checked).toBe(true));
    expect(target.querySelector('[data-testid="retouch-block"]')).toBeNull();
    expect(target.querySelector<HTMLInputElement>("#source-image")).not.toBeNull();
    expect(target.querySelector<HTMLImageElement>('img[alt="Source image preview"]')?.src).toContain(sourceUrl("create-job"));
    expect(target.querySelector('[data-testid="size-readout"]')?.textContent).toContain("640 × 960");
    expect(target.querySelector('[data-testid="fake-mask-done"]')).toBeNull();
    expect(target.querySelector('[data-testid="fake-mask-cancel"]')).toBeNull();
  });

  it("extends a Retouch source into uploads, replaces its mask, and selects Replace strength", async () => {
    const fetchMock = setup();
    const target = await renderPanel();
    await chooseMode(target, "retouch");
    const extendButton = target.querySelector<HTMLButtonElement>('[data-testid="extend-image"]')!;
    expect(extendButton.disabled).toBe(true);

    await chooseRetouchFile(target, new File(["original"], "original.png", { type: "image/png" }));
    await vi.waitFor(() => expect(extendButton.disabled).toBe(false));
    await act(async () => extendButton.click());
    await act(async () => target.querySelector<HTMLButtonElement>('[data-testid="fake-extend-apply"]')!.click());

    expect(target.querySelector('[data-testid="retouch-source-name"]')?.textContent).toBe("extended.png");
    expect(target.querySelector('[data-testid="mask-status"]')?.textContent).toBe("Mask: 33.3% painted");
    expect(target.querySelector<HTMLInputElement>('[aria-label="Strength value"]')?.value).toBe("1");
    await submit(target, fetchMock);

    const request = JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body)) as Record<string, unknown>;
    expect(request["source"]).toEqual({ kind: "upload", data: "ZXh0ZW5kZWQtc291cmNl" });
    expect(request["mask"]).toEqual({ kind: "upload", data: "ZXh0ZW5zaW9uLW1hc2s=" });
    expect(request["inputs"]).toMatchObject({ denoise: 1 });
    expect((request["settings"] as Record<string, unknown>)["mode"]).toBe("retouch");
  });

  it("tells the Extend dialog whether a mask already exists", async () => {
    setup();
    const target = await renderPanel();
    await chooseMode(target, "retouch");
    await chooseRetouchFile(target, new File(["original"], "original.png", { type: "image/png" }));
    const extendButton = target.querySelector<HTMLButtonElement>('[data-testid="extend-image"]')!;
    await vi.waitFor(() => expect(extendButton.disabled).toBe(false));
    await act(async () => extendButton.click());
    expect(target.querySelector('[data-testid="fake-extend-mask-exists"]')?.textContent).toBe("false");
    await act(async () => target.querySelector<HTMLButtonElement>('[data-testid="fake-extend-apply"]')!.click());
    await act(async () => extendButton.click());
    expect(target.querySelector('[data-testid="fake-extend-mask-exists"]')?.textContent).toBe("true");
  });

  async function extendCurrentSource(target: HTMLDivElement) {
    const extendButton = target.querySelector<HTMLButtonElement>('[data-testid="extend-image"]')!;
    await vi.waitFor(() => expect(extendButton.disabled).toBe(false));
    await act(async () => extendButton.click());
    await act(async () => target.querySelector<HTMLButtonElement>('[data-testid="fake-extend-apply"]')!.click());
  }

  async function paintMask(target: HTMLDivElement) {
    await act(async () => target.querySelector<HTMLButtonElement>('[data-testid="paint-mask"]')!.click());
    await act(async () => target.querySelector<HTMLButtonElement>('[data-testid="fake-mask-done"]')!.click());
  }

  function sentSettings(fetchMock: ReturnType<typeof vi.fn<FetchMock>>, call: number): Record<string, unknown> {
    const request = JSON.parse(String(fetchMock.mock.calls[call]?.[1]?.body)) as Record<string, unknown>;
    return request["settings"] as Record<string, unknown>;
  }

  it("records the Extend origin while the extended image is the source and drops it once the source is replaced or removed", async () => {
    const fetchMock = setup();
    const target = await renderPanel();
    await chooseMode(target, "retouch");
    await chooseRetouchFile(target, new File(["original"], "original.png", { type: "image/png" }));
    await extendCurrentSource(target);
    await paintMask(target);
    await submit(target, fetchMock);
    expect(sentSettings(fetchMock, 0)["source_origin"]).toBe("extend");

    await chooseRetouchFile(target, new File(["other"], "other.png", { type: "image/png" }));
    await paintMask(target);
    await submit(target, fetchMock);
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    expect(Object.hasOwn(sentSettings(fetchMock, 1), "source_origin")).toBe(false);

    await extendCurrentSource(target);
    const remove = [...target.querySelectorAll<HTMLButtonElement>("button")]
      .find((button) => button.textContent?.trim() === "Remove source")!;
    await act(async () => remove.click());
    await chooseRetouchFile(target, new File(["third"], "third.png", { type: "image/png" }));
    await paintMask(target);
    await submit(target, fetchMock);
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(3));
    expect(Object.hasOwn(sentSettings(fetchMock, 2), "source_origin")).toBe(false);
  });

  it("drops the Extend origin when a viewer Retouch replaces the extended source", async () => {
    const fetchMock = setup();
    const target = await renderPanel();
    await chooseMode(target, "retouch");
    await chooseRetouchFile(target, new File(["original"], "original.png", { type: "image/png" }));
    await extendCurrentSource(target);
    await rerenderPanel({ retouchFromViewer: { kind: "image", job_id: "source-job", index: 2 } });
    await answerEntry("paint");
    await vi.waitFor(() => expect(target.querySelector('[data-testid="fake-mask-done"]')).not.toBeNull());
    await act(async () => target.querySelector<HTMLButtonElement>('[data-testid="fake-mask-done"]')!.click());
    await submit(target, fetchMock);
    const request = JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body)) as Record<string, unknown>;
    expect(request["source"]).toEqual({ kind: "image", job_id: "source-job", index: 2 });
    expect(Object.hasOwn(request["settings"] as object, "source_origin")).toBe(false);
  });

  it("reuse restores the Extend origin with that job's own extended source, and only for a job that recorded it", async () => {
    const recordedSettings = {
      version: 2 as const, mode: "retouch" as const, prompt: "saved", negative_prompt: "",
      style_tags: [], negative_tags: [], tag_groups: [], rating: null, characters: [],
    };
    const recordedInputs = {
      prompt: "saved", negative_prompt: "", seed: 9, steps: 31, cfg: 6, denoise: 1,
      source_image: { sha256: "source-hash", width: 64, height: 64 },
      mask: { sha256: "mask-hash", width: 64, height: 64, coverage: 12.3 },
    };
    for (const [origin, expected] of [["extend", true], [null, false]] as const) {
      const fetchMock = setup();
      const recorded = job({
        id: "retouch-job", preset: preset.name, workflow: "inpaint-flow", inputs: recordedInputs,
        settings: { ...recordedSettings, ...(origin === null ? {} : { source_origin: origin }) },
      });
      const target = await renderPanel({ reuse: recorded });
      await vi.waitFor(() => expect(target.querySelector('[data-testid="retouch-block"]')).not.toBeNull());
      await submit(target, fetchMock);
      const request = JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body)) as Record<string, unknown>;
      expect(request["source"]).toEqual({ kind: "source", job_id: "retouch-job" });
      expect(Object.hasOwn(request["settings"] as object, "source_origin")).toBe(expected);
      if (expected) expect((request["settings"] as Record<string, unknown>)["source_origin"]).toBe("extend");
      await act(async () => root?.unmount());
      root = undefined;
      container?.remove();
      container = undefined;
    }
  });

  function recordedRetouchJob(id: string, origin: "extend" | null): Job {
    return job({
      id, preset: preset.name, workflow: "inpaint-flow",
      inputs: {
        prompt: "saved", negative_prompt: "", seed: 9, steps: 31, cfg: 6, denoise: 1,
        source_image: { sha256: "source-hash", width: 64, height: 64 },
        mask: { sha256: "mask-hash", width: 64, height: 64, coverage: 12.3 },
      },
      settings: {
        version: 2, mode: "retouch", prompt: "saved", negative_prompt: "",
        style_tags: [], negative_tags: [], tag_groups: [], rating: null, characters: [],
        ...(origin === null ? {} : { source_origin: origin }),
      },
    });
  }

  it("a reuse in the same panel restores the Extend origin of a job that recorded it", async () => {
    const fetchMock = setup();
    const target = await renderPanel();
    await chooseMode(target, "retouch");
    await chooseRetouchFile(target, new File(["original"], "original.png", { type: "image/png" }));
    await rerenderPanel({ reuse: recordedRetouchJob("extended-job", "extend") });
    await vi.waitFor(() => expect(target.querySelector('[data-testid="mask-status"]')?.textContent).toBe("Mask: 12.3% painted"));
    await submit(target, fetchMock);
    const request = JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body)) as Record<string, unknown>;
    expect(request["source"]).toEqual({ kind: "source", job_id: "extended-job" });
    expect((request["settings"] as Record<string, unknown>)["source_origin"]).toBe("extend");
  });

  it("a reuse in the same panel that brings another source clears an Extend origin", async () => {
    const fetchMock = setup();
    const target = await renderPanel();
    await chooseMode(target, "retouch");
    await chooseRetouchFile(target, new File(["original"], "original.png", { type: "image/png" }));
    await extendCurrentSource(target);
    await rerenderPanel({ reuse: recordedRetouchJob("plain-job", null) });
    await vi.waitFor(() => expect(target.querySelector('[data-testid="mask-status"]')?.textContent).toBe("Mask: 12.3% painted"));
    await submit(target, fetchMock);
    const request = JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body)) as Record<string, unknown>;
    expect(request["source"]).toEqual({ kind: "source", job_id: "plain-job" });
    expect(Object.hasOwn(request["settings"] as object, "source_origin")).toBe(false);
  });
});
