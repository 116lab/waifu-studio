import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getPresets, listCharacters, listJobs, listTagGroups, type Job, type Preset } from "../api/client";
import { LOCALE_STORAGE_KEY } from "../i18n";
import { AppProviders } from "../theme";
import { makeJob } from "../test-factories";
import GeneratePanel from "./GeneratePanel";
import { withQueue } from "./generatePanelTestKit";
import { MAX_DETAIL_STEPS } from "./detail/DetailFields";
import openapi from "../api/openapi.json";

const PanelWithQueue = withQueue(GeneratePanel);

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

type FetchMock = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;
let root: Root | undefined;
let container: HTMLDivElement | undefined;
Object.defineProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT", { configurable: true, value: true });

const plainPreset: Preset = {
  name: "plain",
  model: "plain.safetensors",
  workflow: "txt2img-plain",
  license: "Test licence",
  source_url: "https://example.test/model",
  style_tags: [],
  negative_tags: [],
  rating: {},
  params: { steps: 28, cfg: 6, width: 832, height: 1216 },
  size: { width: { default: 832, min: 64, max: 2048 }, height: { default: 1216, min: 64, max: 2048 } },
  img2img: { workflow: "img2img-plain", denoise: { default: 0.6, min: 0.05, max: 1 }, params: { steps: 28, cfg: 6 } },
  default: true,
};
const detailPreset: Preset = {
  ...plainPreset,
  name: "detailed",
  workflow: "txt2img-detailed",
  default: false,
  detail: {
    workflow: "detail-detailed",
    denoise: { default: 0.4, min: 0.05, max: 1 },
    threshold: { default: 0.5, min: 0.05, max: 1 },
    detector: null,
    detectors: ["bbox/boxes.pt", "segm/masks.pt"],
    params: { steps: 28, cfg: 6 },
  },
};

function jsonResponse(body: unknown, status = 200): Response {
  return { ok: status >= 200 && status < 300, status, json: async () => body } as Response;
}

function setup(presets: Preset[]) {
  vi.mocked(getPresets).mockResolvedValue(presets);
  vi.mocked(listJobs).mockResolvedValue([]);
  vi.mocked(listCharacters).mockResolvedValue([]);
  vi.mocked(listTagGroups).mockResolvedValue([]);
  vi.stubGlobal("crypto", { randomUUID: () => "request-key" });
  const fetchMock = vi.fn<FetchMock>().mockResolvedValue(jsonResponse(makeJob({ state: "queued" }), 201));
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

async function renderPanel(): Promise<HTMLDivElement> {
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  await act(async () => { root?.render(<AppProviders><PanelWithQueue /></AppProviders>); });
  await vi.waitFor(() => expect(container?.querySelector("#preset")).not.toBeNull());
  return container;
}

async function choosePreset(target: HTMLDivElement, name: string): Promise<void> {
  await act(async () => { target.querySelector<HTMLInputElement>("#preset")!.click(); });
  const option = [...document.querySelectorAll<HTMLElement>('[role="option"]')].find((element) => element.textContent?.includes(name));
  expect(option).toBeDefined();
  await act(async () => { option!.click(); });
}

function detailSwitch(target: HTMLElement): HTMLInputElement | null {
  return target.querySelector<HTMLInputElement>('[data-testid="detail-block"] input[type="checkbox"]');
}

async function chooseDetector(target: HTMLDivElement, detector: string) {
  const select = target.querySelector<HTMLSelectElement>('[data-testid="detail-block"] select')!;
  expect([...select.options].map((option) => option.value)).toContain(detector);
  await act(async () => {
    select.value = detector;
    select.dispatchEvent(new Event("change", { bubbles: true }));
  });
}

async function submit(target: HTMLDivElement) {
  await act(async () => {
    target.querySelector<HTMLFormElement>("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
  });
}

function postedJob(fetchMock: ReturnType<typeof vi.fn<FetchMock>>): Record<string, unknown> {
  const call = fetchMock.mock.calls.find(([url, init]) => String(url).endsWith("/jobs") && init?.method === "POST");
  expect(call).toBeDefined();
  return JSON.parse(String(call![1]!.body)) as Record<string, unknown>;
}

beforeEach(() => { window.localStorage.clear(); });
afterEach(async () => {
  if (root) await act(async () => root?.unmount());
  container?.remove();
  root = undefined;
  container = undefined;
  vi.unstubAllGlobals();
  window.localStorage.clear();
});

describe("GeneratePanel Detail switch", () => {
  it("shows the switch only for a preset with a detail workflow, off by default", async () => {
    setup([plainPreset, detailPreset]);
    const target = await renderPanel();

    expect(target.querySelector('[data-testid="detail-block"]')).toBeNull();
    await choosePreset(target, "detailed");
    const toggle = detailSwitch(target);
    expect(toggle).not.toBeNull();
    expect(toggle!.checked).toBe(false);
    expect(target.querySelector('[data-testid="detail-block"]')!.textContent).toContain("Detail");
    // Off, the settings stay hidden.
    expect(target.querySelector('[data-testid="detail-block"] select')).toBeNull();
    await choosePreset(target, "plain");
    expect(target.querySelector('[data-testid="detail-block"]')).toBeNull();
  });

  it("sends no detail while the switch is off", async () => {
    const fetchMock = setup([{ ...detailPreset, default: true }]);
    const target = await renderPanel();
    await submit(target);

    const body = postedJob(fetchMock);
    expect(body["workflow"]).toBe("txt2img-detailed");
    expect(body).not.toHaveProperty("detail");
  });

  it("sends the chosen detector, denoise and threshold with the generation when on", async () => {
    const fetchMock = setup([{ ...detailPreset, default: true }]);
    const target = await renderPanel();
    await act(async () => { detailSwitch(target)!.click(); });
    expect(target.textContent).toContain("Threshold 0.50");
    expect(target.textContent).toContain("Denoise 0.40");
    // With no detector chosen, Generate says why and is disabled.
    const generate = target.querySelector<HTMLButtonElement>('button[type="submit"]')!;
    expect(generate.disabled).toBe(true);
    expect(target.querySelector('[data-testid="generate-disabled-reason"]')?.textContent).toBe("Choose a detector.");

    await chooseDetector(target, "segm/masks.pt");
    expect(generate.disabled).toBe(false);
    await submit(target);

    const body = postedJob(fetchMock);
    expect(body["workflow"]).toBe("txt2img-detailed");
    expect(body["detail"]).toEqual([{ detector: "segm/masks.pt", denoise: 0.4, threshold: 0.5 }]);
    expect(body).not.toHaveProperty("source");
  });

  it("names the only registered detector at once and says when none is registered", async () => {
    const single = { ...detailPreset, default: true, detail: { ...detailPreset.detail!, detectors: ["bbox/boxes.pt"] } };
    const fetchMock = setup([single]);
    const target = await renderPanel();
    await act(async () => { detailSwitch(target)!.click(); });
    await submit(target);
    expect(postedJob(fetchMock)["detail"]).toEqual([{ detector: "bbox/boxes.pt", denoise: 0.4, threshold: 0.5 }]);

    await act(async () => root?.unmount());
    root = undefined;
    container?.remove();
    setup([{ ...single, detail: { ...single.detail, detectors: [] } }]);
    const empty = await renderPanel();
    await act(async () => { detailSwitch(empty)!.click(); });
    expect(empty.textContent).toContain("No detector is registered.");
    expect(empty.querySelector<HTMLButtonElement>('button[type="submit"]')!.disabled).toBe(true);
  });

  it("restores a generation's recorded detail with Reuse settings", async () => {
    const fetchMock = setup([{ ...detailPreset, default: true }]);
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
    const reused = makeJob({
      id: "detailed-job",
      preset: "detailed",
      workflow: "txt2img-detailed",
      inputs: {
        prompt: "a lighthouse", seed: 3, steps: 28,
        detail: { workflow: "detail-detailed", detector: "bbox/boxes.pt", denoise: 0.35, threshold: 0.3, crop_factor: 3, guide_size: 512 },
      },
    });
    await act(async () => { root?.render(<AppProviders><PanelWithQueue reuse={reused} /></AppProviders>); });
    await vi.waitFor(() => expect(detailSwitch(container!)?.checked).toBe(true));
    expect(container.textContent).toContain("Denoise 0.35");
    expect(container.textContent).toContain("Threshold 0.30");
    await submit(container);
    expect(postedJob(fetchMock)["detail"]).toEqual([{ detector: "bbox/boxes.pt", denoise: 0.35, threshold: 0.3 }]);
  });

  it("is put aside while a source image is chosen", async () => {
    const fetchMock = setup([{ ...detailPreset, default: true }]);
    const target = await renderPanel();
    await act(async () => { detailSwitch(target)!.click(); });
    await chooseDetector(target, "bbox/boxes.pt");
    const input = target.querySelector<HTMLInputElement>("#source-image")!;
    Object.defineProperty(input, "files", { configurable: true, value: [new File(["png"], "source.png", { type: "image/png" })] });
    await act(async () => input.dispatchEvent(new Event("change", { bubbles: true })));

    expect(detailSwitch(target)!.disabled).toBe(true);
    expect(target.textContent).toContain("Detail runs with text-to-image generation");
    await submit(target);
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalled());
    const body = postedJob(fetchMock);
    expect(body["workflow"]).toBe("img2img-plain");
    expect(body).not.toHaveProperty("detail");
  });

  it("follows a job created elsewhere, such as the viewer's detail job, in its queue", async () => {
    setup([detailPreset]);
    const onJobSettled = vi.fn();
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
    const detailJob = makeJob({ id: "viewer-detail", state: "succeeded", workflow: "detail-detailed" });
    await act(async () => { root?.render(<AppProviders><PanelWithQueue onJobSettled={onJobSettled} /></AppProviders>); });
    expect(onJobSettled).not.toHaveBeenCalled();
    await act(async () => {
      root?.render(<AppProviders><PanelWithQueue onJobSettled={onJobSettled} receivedJob={detailJob} /></AppProviders>);
    });
    expect(onJobSettled).toHaveBeenCalledWith(detailJob);
  });

  it("consumes a viewer detail job so a form remount does not report it settled again", async () => {
    setup([detailPreset]);
    const onJobSettled = vi.fn();
    const detailJob = makeJob({ id: "viewer-detail", state: "succeeded", workflow: "detail-detailed" });
    function Harness() {
      const [receivedJob, setReceivedJob] = useState<Job | null>(detailJob);
      const [mounted, setMounted] = useState(true);
      return <AppProviders>
        <button data-testid="unmount-form" onClick={() => setMounted(false)}>Unmount</button>
        <button data-testid="remount-form" onClick={() => setMounted(true)}>Remount</button>
        {mounted && <PanelWithQueue receivedJob={receivedJob} onReceivedJobConsumed={() => setReceivedJob(null)} onJobSettled={onJobSettled} />}
      </AppProviders>;
    }
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
    await act(async () => { root?.render(<Harness />); });
    await vi.waitFor(() => expect(onJobSettled).toHaveBeenCalledTimes(1));
    await act(async () => container?.querySelector<HTMLButtonElement>("[data-testid=unmount-form]")?.click());
    await act(async () => container?.querySelector<HTMLButtonElement>("[data-testid=remount-form]")?.click());
    expect(onJobSettled).toHaveBeenCalledTimes(1);
  });

  it("labels the switch and its settings in Traditional Chinese", async () => {
    window.localStorage.setItem(LOCALE_STORAGE_KEY, "zh-Hant");
    setup([{ ...detailPreset, default: true }]);
    const target = await renderPanel();
    await act(async () => { detailSwitch(target)!.click(); });
    const block = target.querySelector('[data-testid="detail-block"]')!;

    expect(block.textContent).toContain("細修");
    expect(block.textContent).toContain("生成後，把偵測模型找到的區域放大重繪。");
    expect(block.textContent).toContain("偵測模型");
    expect(block.textContent).toContain("重繪幅度 0.40");
    expect(block.textContent).toContain("信心門檻 0.50");
    expect(target.querySelector('[data-testid="generate-disabled-reason"]')?.textContent).toBe("請選擇偵測模型。");
  });
});

function stepCards(target: HTMLElement): HTMLElement[] {
  return [...target.querySelectorAll<HTMLElement>('[data-testid="detail-step"]')];
}

async function chooseStepDetector(target: HTMLElement, position: number, detector: string) {
  const select = stepCards(target)[position]!.querySelector<HTMLSelectElement>("select")!;
  await act(async () => {
    select.value = detector;
    select.dispatchEvent(new Event("change", { bubbles: true }));
  });
}

function labelled(name: string): HTMLButtonElement | null {
  return document.body.querySelector<HTMLButtonElement>(`button[aria-label="${name}"]`);
}

function addButton(target: HTMLElement): HTMLButtonElement {
  return [...target.querySelectorAll<HTMLButtonElement>("button")].find(button => button.textContent === "Add detail")!;
}

describe("GeneratePanel detail steps", () => {
  it("allows as many steps as the api's detail list", () => {
    const request = openapi.components.schemas.CreateJobRequest.properties.detail.anyOf
      .find((schema) => "type" in schema && schema.type === "array") as { maxItems: number };
    expect(request.maxItems).toBe(MAX_DETAIL_STEPS);
  });

  it("adds, reorders and removes steps, and Generate sends them in order", async () => {
    const fetchMock = setup([{ ...detailPreset, default: true }]);
    const target = await renderPanel();
    await act(async () => { detailSwitch(target)!.click(); });
    // One step shows no move or remove buttons; the switch turns detail off.
    expect(stepCards(target).map(card => card.getAttribute("aria-labelledby") && document.getElementById(card.getAttribute("aria-labelledby")!)?.textContent))
      .toEqual(["Detail 1"]);
    expect(labelled("Remove detail 1")).toBeNull();
    await chooseStepDetector(target, 0, "segm/masks.pt");

    await act(async () => { addButton(target).click(); });
    expect(stepCards(target)).toHaveLength(2);
    // The new step takes the preset's settings, and its detector list has focus.
    expect(document.activeElement).toBe(stepCards(target)[1]!.querySelector("select"));
    expect(target.querySelector('[data-testid="generate-disabled-reason"]')?.textContent).toBe("Choose a detector for detail 2.");
    await chooseStepDetector(target, 1, "bbox/boxes.pt");
    expect(labelled("Move detail 1 up")!.disabled).toBe(true);
    expect(labelled("Move detail 2 down")!.disabled).toBe(true);

    await act(async () => { labelled("Move detail 2 up")!.click(); });
    expect(stepCards(target).map(card => card.querySelector("select")!.value)).toEqual(["bbox/boxes.pt", "segm/masks.pt"]);
    // Focus follows the step that moved, to the button that can still move it.
    expect(document.activeElement).toBe(labelled("Move detail 1 down"));

    await act(async () => { addButton(target).click(); });
    await act(async () => { addButton(target).click(); });
    expect(stepCards(target)).toHaveLength(4);
    expect(addButton(target).disabled).toBe(true);
    expect(target.textContent).toContain("Runs from top to bottom, each on the image the one above made; up to 4.");
    await act(async () => { labelled("Remove detail 4")!.click(); });
    await act(async () => { labelled("Remove detail 3")!.click(); });
    expect(stepCards(target)).toHaveLength(2);
    expect(document.activeElement).toBe(addButton(target));
    expect(addButton(target).disabled).toBe(false);

    await submit(target);
    expect(postedJob(fetchMock)["detail"]).toEqual([
      { detector: "bbox/boxes.pt", denoise: 0.4, threshold: 0.5 },
      { detector: "segm/masks.pt", denoise: 0.4, threshold: 0.5 },
    ]);
  });

  it("restores every recorded step in order with Reuse settings, and an older single-step record as one", async () => {
    const fetchMock = setup([{ ...detailPreset, default: true }]);
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
    const reused = makeJob({
      id: "detailed-steps-job",
      preset: "detailed",
      workflow: "txt2img-detailed",
      inputs: {
        prompt: "a lighthouse", seed: 3, steps: 28,
        detail: {
          workflow: "detail-detailed",
          steps: [
            { detector: "segm/masks.pt", denoise: 0.35, threshold: 0.3, crop_factor: 3, guide_size: 512 },
            { detector: "bbox/boxes.pt", denoise: 0.6, threshold: 0.5, crop_factor: 3, guide_size: 512 },
          ],
        },
      },
    });
    await act(async () => { root?.render(<AppProviders><PanelWithQueue reuse={reused} /></AppProviders>); });
    await vi.waitFor(() => expect(detailSwitch(container!)?.checked).toBe(true));
    expect(stepCards(container).map(card => card.querySelector("select")!.value)).toEqual(["segm/masks.pt", "bbox/boxes.pt"]);
    expect(stepCards(container)[1]!.textContent).toContain("Denoise 0.60");
    await submit(container);
    expect(postedJob(fetchMock)["detail"]).toEqual([
      { detector: "segm/masks.pt", denoise: 0.35, threshold: 0.3 },
      { detector: "bbox/boxes.pt", denoise: 0.6, threshold: 0.5 },
    ]);
  });

  it("names the steps and their buttons in Traditional Chinese", async () => {
    window.localStorage.setItem(LOCALE_STORAGE_KEY, "zh-Hant");
    setup([{ ...detailPreset, default: true }]);
    const target = await renderPanel();
    await act(async () => { detailSwitch(target)!.click(); });
    await chooseStepDetector(target, 0, "segm/masks.pt");
    const add = [...target.querySelectorAll<HTMLButtonElement>("button")].find(button => button.textContent === "新增細修")!;
    await act(async () => { add.click(); });

    const block = target.querySelector('[data-testid="detail-block"]')!;
    expect(block.textContent).toContain("細修 1");
    expect(block.textContent).toContain("細修 2");
    expect(block.textContent).toContain("由上而下依序執行，每一個都接著上一個的結果；最多 4 個。");
    expect(labelled("細修 2 上移")).not.toBeNull();
    expect(labelled("細修 1 下移")).not.toBeNull();
    expect(labelled("移除細修 2")).not.toBeNull();
    expect(target.querySelector('[data-testid="generate-disabled-reason"]')?.textContent).toBe("請為細修 2 選擇偵測模型。");
  });
});
