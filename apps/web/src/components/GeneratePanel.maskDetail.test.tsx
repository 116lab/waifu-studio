import { act, type ComponentProps } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { components } from "../api/schema";
import { getPresets, listCharacters, listJobs, listTagGroups, type Preset } from "../api/client";
import { LOCALE_STORAGE_KEY } from "../i18n";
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


const MASK_DETAIL: NonNullable<Preset["mask_detail"]> = {
  workflow: "mask-detail-flow",
  denoise: { default: 0.5, min: 0.05, max: 1 },
  crop_factor: { default: 3, min: 1, max: 10 },
  guide_size: { default: 512, min: 64, max: 2048 },
  feather: { default: 5, min: 0, max: 100 },
  params: { cfg: 5, steps: 24 },
};
const maskDetailPreset: Preset = { ...preset, mask_detail: MASK_DETAIL };
const OPTION = "Enlarge and redraw the masked area";

function optionSwitch(target: HTMLElement): HTMLInputElement | null {
  return target.querySelector<HTMLInputElement>('[data-testid="mask-detail-block"] input[role="switch"]');
}

/** The slider named `name`, by its accessible name, with its current value. */
function slider(target: HTMLElement, name: string): HTMLElement {
  const found = [...target.querySelectorAll<HTMLElement>('[role="slider"]')].find((element) => element.getAttribute("aria-label") === name);
  if (found === undefined) throw new Error(`Missing slider ${name}`);
  return found;
}

async function paintMask(target: HTMLDivElement) {
  await chooseRetouchFile(target, new File(["source-bytes"], "source.png", { type: "image/png" }));
  await act(async () => target.querySelector<HTMLButtonElement>('[data-testid="paint-mask"]')!.click());
  await act(async () => target.querySelector<HTMLButtonElement>('[data-testid="fake-mask-done"]')!.click());
}

async function turnOn(target: HTMLDivElement) {
  const toggle = optionSwitch(target);
  if (toggle === null) throw new Error("Missing the mask detail option");
  await act(async () => toggle.click());
}

function requestBody(fetchMock: ReturnType<typeof vi.fn<FetchMock>>, call = 0): Record<string, unknown> {
  return JSON.parse(String(fetchMock.mock.calls[call]?.[1]?.body)) as Record<string, unknown>;
}

const recordedSettings = {
  version: 2 as const, mode: "retouch" as const, prompt: "saved prompt", negative_prompt: "saved negative",
  style_tags: [], negative_tags: [], tag_groups: [], rating: null, characters: [],
};

describe("GeneratePanel mask detail", () => {
  it("offers the option in Retouch only for a preset with a mask detail workflow, off by default", async () => {
    setup([preset, { ...maskDetailPreset, name: "mask-detail-preset", default: false }]);
    const target = await renderPanel();
    await chooseMode(target, "retouch");
    expect(target.querySelector('[data-testid="mask-detail-block"]')).toBeNull();
    expect(target.textContent).not.toContain(OPTION);

    await choosePreset(target, "mask-detail-preset");
    const toggle = optionSwitch(target);
    expect(toggle).not.toBeNull();
    expect(toggle!.checked).toBe(false);
    // A native checkbox with the switch role, named by its label, so a keyboard and a screen reader reach it.
    expect(toggle!.type).toBe("checkbox");
    const label = target.querySelector<HTMLLabelElement>(`label[for="${toggle!.id}"]`);
    expect(label?.textContent?.startsWith(OPTION)).toBe(true);
    expect(target.querySelector('[data-testid="mask-detail-fields"]')).toBeNull();
    expect(target.querySelector('[aria-label="Strength value"]')).not.toBeNull();
    await chooseMode(target, "create");
    expect(target.querySelector('[data-testid="mask-detail-block"]')).toBeNull();
  });

  it("shows the preset's settings when on, in place of the inpaint strength", async () => {
    setup([maskDetailPreset]);
    const target = await renderPanel();
    await chooseMode(target, "retouch");
    await turnOn(target);

    expect(optionSwitch(target)?.checked).toBe(true);
    expect(target.querySelector('[aria-label="Strength value"]')).toBeNull();
    const values = Object.fromEntries(["Denoise", "Context", "Edge blend"].map((name) => {
      const thumb = slider(target, name);
      return [name, [thumb.getAttribute("aria-valuenow"), thumb.getAttribute("aria-valuemin"), thumb.getAttribute("aria-valuemax")]];
    }));
    expect(values).toEqual({
      "Denoise": ["0.5", "0.05", "1"],
      "Context": ["3", "1", "10"],
      "Edge blend": ["5", "0", "100"],
    });
    const fields = target.querySelector('[data-testid="mask-detail-fields"]')?.textContent ?? "";
    for (const text of ["Denoise 0.50", "Context 3.0×", "Edge blend 5 px"]) expect(fields).toContain(text);
    // The size the area is enlarged towards is not a setting: the detailer fits the area with its context.
    expect(fields).not.toContain("Enlarge to");
    expect(target.querySelectorAll('[role="slider"]')).toHaveLength(3);
    // Each thumb, which takes focus, is described by the line under its slider.
    const described = (name: string) => document.getElementById(slider(target, name).getAttribute("aria-describedby") ?? "")?.textContent;
    expect(described("Denoise")).toBe("How strongly the masked area is redrawn.");
    expect(described("Context")).toBe("How much of the surroundings is redrawn with it, as a multiple of the masked area. "
      + "The area and its context are enlarged within a size limit (about 1024 px in the template), so a larger context leaves less room to enlarge the area.");
    expect(described("Edge blend")).toBe("How softly the redrawn area's edge blends into the image.");
  });

  it("leaves out Edge blend for a workflow without feather", async () => {
    setup([{ ...maskDetailPreset, mask_detail: { ...MASK_DETAIL, feather: null } }]);
    const target = await renderPanel();
    await chooseMode(target, "retouch");
    await turnOn(target);
    expect([...target.querySelectorAll('[role="slider"]')].map((element) => element.getAttribute("aria-label")))
      .toEqual(["Denoise", "Context"]);
  });

  it("submits a mask detail job with its workflow, params and settings instead of an inpaint", async () => {
    const fetchMock = setup([maskDetailPreset]);
    const target = await renderPanel();
    await chooseMode(target, "retouch");
    await paintMask(target);
    await turnOn(target);
    // Each setting moves by keyboard, by its own step.
    await act(async () => slider(target, "Context").dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true })));
    await act(async () => slider(target, "Denoise").dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowLeft", bubbles: true })));
    await submit(target, fetchMock);

    const request = requestBody(fetchMock);
    expect(request["workflow"]).toBe("mask-detail-flow");
    expect(request["preset"]).toBe(maskDetailPreset.name);
    expect(request["source"]).toEqual({ kind: "upload", data: "c291cmNlLWJ5dGVz" });
    expect(request["mask"]).toEqual({ kind: "upload", data: "cGFpbnRlZA==" });
    expect(request["inputs"]).toEqual({
      cfg: 5, steps: 28, prompt: "1girl, clean lines", negative_prompt: "blurry", seed: 17,
      denoise: 0.45, crop_factor: 3.1, feather: 5,
    });
    expect(request["settings"]).toMatchObject({ version: 2, mode: "retouch" });
    expect(Object.hasOwn(request, "detail")).toBe(false);
  });

  it("sends the inpaint exactly as before while the option is off or turned off again", async () => {
    const fetchMock = setup([maskDetailPreset]);
    const target = await renderPanel();
    await chooseMode(target, "retouch");
    await paintMask(target);
    await submit(target, fetchMock);
    await turnOn(target);
    await turnOn(target);
    fetchMock.mockClear();
    await submit(target, fetchMock);

    const request = requestBody(fetchMock);
    expect(request["workflow"]).toBe("inpaint-flow");
    expect(request["inputs"]).toEqual({ cfg: 6, steps: 28, prompt: "1girl, clean lines", negative_prompt: "blurry", seed: 17, denoise: 0.65 });
  });

  it("reuse turns the option back on with a mask detail job's settings, source and mask, and leaves it off for an inpaint", async () => {
    const fetchMock = setup([maskDetailPreset]);
    const recorded = job({
      id: "mask-detail-job",
      preset: maskDetailPreset.name,
      workflow: "mask-detail-flow",
      inputs: {
        prompt: "saved prompt", negative_prompt: "saved negative", seed: 9, steps: 31, cfg: 5, denoise: 0.35,
        source_image: { kind: "upload", sha256: "source-hash", size: 10, media_type: "image/png" },
        mask: { sha256: "mask-hash", width: 64, height: 64, coverage: 12.3 },
        mask_detail: { workflow: "mask-detail-flow", crop_factor: 2.5, guide_size: 768, feather: 99 },
      },
      settings: recordedSettings,
    });
    const target = await renderPanel({ reuse: recorded });
    await vi.waitFor(() => expect(optionSwitch(target)?.checked).toBe(true));
    expect(slider(target, "Denoise").getAttribute("aria-valuenow")).toBe("0.35");
    expect(slider(target, "Context").getAttribute("aria-valuenow")).toBe("2.5");
    expect(slider(target, "Edge blend").getAttribute("aria-valuenow")).toBe("99");
    expect(target.querySelector('[data-testid="mask-status"]')?.textContent).toBe("Mask: 12.3% painted");
    await submit(target, fetchMock);
    const request = requestBody(fetchMock);
    expect(request["workflow"]).toBe("mask-detail-flow");
    expect(request["source"]).toEqual({ kind: "source", job_id: "mask-detail-job" });
    expect(request["mask"]).toEqual({ kind: "earlier", job_id: "mask-detail-job" });
    expect(request["inputs"]).toMatchObject({ denoise: 0.35, crop_factor: 2.5, feather: 99, seed: 9, steps: 31 });
    // The form has no size setting, so a reuse sends the workflow's own.
    expect(request["inputs"]).not.toHaveProperty("guide_size");

    const inpaint = job({
      id: "inpaint-job", preset: maskDetailPreset.name, workflow: "inpaint-flow",
      inputs: { prompt: "saved prompt", denoise: 0.45, source_image: { kind: "upload", sha256: "s" }, mask: { sha256: "m", coverage: 5 } },
      settings: recordedSettings,
    });
    await rerenderPanel({ reuse: inpaint });
    await vi.waitFor(() => expect(target.querySelector<HTMLInputElement>('[aria-label="Strength value"]')?.value).toBe("0.45"));
    expect(optionSwitch(target)?.checked).toBe(false);
  });

  it("a viewer Retouch starts with the option off and the preset's settings", async () => {
    setup([maskDetailPreset]);
    const recorded = job({
      id: "mask-detail-job", preset: maskDetailPreset.name, workflow: "mask-detail-flow",
      inputs: {
        prompt: "saved prompt", denoise: 0.35, source_image: { kind: "upload", sha256: "s" }, mask: { sha256: "m", coverage: 5 },
        mask_detail: { workflow: "mask-detail-flow", crop_factor: 2.5, guide_size: 768 },
      },
      settings: recordedSettings,
    });
    const target = await renderPanel({ reuse: recorded });
    await vi.waitFor(() => expect(optionSwitch(target)?.checked).toBe(true));
    await rerenderPanel({ reuse: recorded, retouchFromViewer: { kind: "image", job_id: "other-job", index: 0 } });
    await vi.waitFor(() => expect(optionSwitch(target)?.checked).toBe(false));
    await vi.waitFor(() => expect(document.body.querySelector('[data-testid="retouch-entry-cancel"]')).not.toBeNull());
    await act(async () => document.body.querySelector<HTMLButtonElement>('[data-testid="retouch-entry-cancel"]')!.click());
    await turnOn(target);
    expect(slider(target, "Context").getAttribute("aria-valuenow")).toBe("3");
  });

  it("is off and unavailable, with its reason, while the source is an extended image", async () => {
    const fetchMock = setup([maskDetailPreset]);
    const target = await renderPanel();
    await chooseMode(target, "retouch");
    await paintMask(target);
    await turnOn(target);
    await act(async () => target.querySelector<HTMLButtonElement>('[data-testid="extend-image"]')!.click());
    await act(async () => target.querySelector<HTMLButtonElement>('[data-testid="fake-extend-apply"]')!.click());
    const toggle = optionSwitch(target)!;
    expect(toggle.checked).toBe(false);
    expect(toggle.disabled).toBe(true);
    const reason = "Not available for an extended image: its new strip needs a full repaint.";
    // The reason, which stays in sight, and then the option's hint, which is behind its (?).
    const described = (toggle.getAttribute("aria-describedby") ?? "").split(" ").map((id) => document.getElementById(id));
    expect(described.map((element) => element?.textContent)).toEqual([
      reason,
      "Crops the masked area with some of its surroundings, enlarges and redraws it, then pastes it back.",
    ]);
    expect(described[0]?.classList.contains("generate-panel__hint-text")).toBe(false);
    expect(described[1]?.classList.contains("generate-panel__hint-text")).toBe(true);
    expect(target.querySelector('[data-testid="mask-detail-fields"]')).toBeNull();
    await submit(target, fetchMock);
    const request = requestBody(fetchMock);
    expect(request["workflow"]).toBe("inpaint-flow");
    expect(request["settings"]).toMatchObject({ source_origin: "extend" });

    // Another source ends the Extend origin, and the option is offered again.
    await paintMask(target);
    expect(optionSwitch(target)?.disabled).toBe(false);
    expect(target.querySelector('[data-testid="mask-detail-block"]')?.textContent).not.toContain(reason);
  });

  it("is turned off by a preset without mask detail, so it never comes back already on", async () => {
    setup([maskDetailPreset, { ...preset, name: "plain-preset", default: false }]);
    const target = await renderPanel();
    await chooseMode(target, "retouch");
    await turnOn(target);
    await choosePreset(target, "plain-preset");
    expect(target.querySelector('[data-testid="mask-detail-block"]')).toBeNull();
    await choosePreset(target, maskDetailPreset.name);
    expect(optionSwitch(target)?.checked).toBe(false);
    expect(target.querySelector('[aria-label="Strength value"]')).not.toBeNull();
  });

  it("keeps the option on across a preset change and takes the new preset's settings", async () => {
    const other: Preset = {
      ...maskDetailPreset, name: "other-mask-preset", default: false,
      mask_detail: { ...MASK_DETAIL, workflow: "other-mask-flow", crop_factor: { default: 2, min: 1, max: 4 } },
    };
    setup([maskDetailPreset, other]);
    const target = await renderPanel();
    await chooseMode(target, "retouch");
    await turnOn(target);
    await act(async () => slider(target, "Context").dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true })));
    expect(slider(target, "Context").getAttribute("aria-valuenow")).toBe("3.1");
    await choosePreset(target, "other-mask-preset");
    expect(optionSwitch(target)?.checked).toBe(true);
    expect(slider(target, "Context").getAttribute("aria-valuenow")).toBe("2");
    expect(slider(target, "Context").getAttribute("aria-valuemax")).toBe("4");
  });

  it("names the option and its settings in Traditional Chinese and sends the same request", async () => {
    const bodies: unknown[] = [];
    for (const locale of ["en", "zh-Hant"] as const) {
      window.localStorage.setItem(LOCALE_STORAGE_KEY, locale);
      const fetchMock = setup([maskDetailPreset]);
      const target = await renderPanel();
      await chooseMode(target, "retouch");
      await paintMask(target);
      await turnOn(target);
      if (locale === "zh-Hant") {
        const block = target.querySelector('[data-testid="mask-detail-block"]')?.textContent ?? "";
        for (const text of ["放大重畫遮罩區", "重繪幅度 0.50", "周邊範圍 3.0×", "邊緣融合 5 px"]) expect(block).toContain(text);
        expect(block.replaceAll("重繪幅度", "")).not.toContain("重繪");
        const context = slider(target, "周邊範圍");
        expect(document.getElementById(context.getAttribute("aria-describedby") ?? "")?.textContent)
          .toBe("一併重畫的周邊範圍，以遮罩區的倍數計算。遮罩區連同周邊放大後不超過約 1024 px（範本的上限），周邊範圍越大，遮罩區能放大的空間越少。");
      }
      await submit(target, fetchMock);
      bodies.push(requestBody(fetchMock));
      await act(async () => root?.unmount());
      container?.remove();
      root = undefined;
    }
    window.localStorage.clear();
    expect(bodies[1]).toEqual(bodies[0]);
  });
});
