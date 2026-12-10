import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Preset } from "../api/client";
import GalleryImageViewer from "./viewer/GalleryImageViewer";
import { LOCALE_STORAGE_KEY } from "../i18n";
import { AppProviders } from "../theme";
import { makeJob, makeJobImage } from "../test-factories";
import { recipeText } from "./jobs/jobRecipe";

type FetchMock = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;
let root: Root | undefined;
let container: HTMLDivElement | undefined;
Object.defineProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT", { configurable: true, value: true });

const detail: NonNullable<Preset["detail"]> = {
  workflow: "detail-flow",
  denoise: { default: 0.4, min: 0.05, max: 1 },
  threshold: { default: 0.5, min: 0.05, max: 1 },
  detector: "bbox/boxes.pt",
  detectors: ["bbox/boxes.pt", "segm/masks.pt"],
  params: { steps: 28, cfg: 6 },
};
const basePreset: Preset = {
  name: "detailed", model: "m.safetensors", workflow: "txt2img-flow", license: "Test", source_url: "https://example.test/m",
  style_tags: [], negative_tags: [], rating: {}, params: {}, size: null, default: true, detail,
};
const plainPreset: Preset = { ...basePreset, name: "plain", detail: null, default: false };

const sourceJob = makeJob({
  id: "source-job",
  preset: "detailed",
  workflow: "txt2img-flow",
  images: [makeJobImage(0, { url: "/jobs/source-job/images/0" }), makeJobImage(1, { url: "/jobs/source-job/images/1" })],
  inputs: { prompt: "a lighthouse, night", negative_prompt: "blurry", seed: 42, steps: 34, cfg: 5.5, width: 832, height: 1216 },
  settings: {
    version: 2, prompt: "a lighthouse", negative_prompt: "blurry", style_tags: ["night"], negative_tags: [], tag_groups: [],
    rating: null, characters: [], mode: "create",
  },
});

function jsonResponse(body: unknown, status = 200): Response {
  return { ok: status >= 200 && status < 300, status, json: async () => body } as Response;
}

async function renderViewer(job = sourceJob, presets: Preset[] | null = [basePreset, plainPreset], imageIndex = 1) {
  const onDetailCreated = vi.fn();
  const onClose = vi.fn();
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  await act(async () => {
    root?.render(<AppProviders><GalleryImageViewer
      sessionId={1} entries={[{ jobId: job.id, imageIndex, job }]} index={0} sourceView="all" albums={[]}
      onIndexChange={vi.fn()} onClose={onClose} onChanged={vi.fn()} onRetouch={vi.fn()}
      onTrash={async () => undefined} onRestore={async () => undefined} onDelete={async () => undefined}
      presets={presets} onDetailCreated={onDetailCreated}
    /></AppProviders>);
  });
  return { onDetailCreated, onClose };
}

function button(name: string): HTMLButtonElement | null {
  return document.body.querySelector<HTMLButtonElement>(`button[aria-label="${name}"]`);
}

afterEach(async () => {
  if (root) await act(async () => root?.unmount());
  container?.remove();
  root = undefined;
  container = undefined;
  vi.unstubAllGlobals();
  window.localStorage.clear();
});

describe("GalleryImageViewer Detail action", () => {
  it("is hidden until some preset has a detail workflow", async () => {
    await renderViewer(sourceJob, [plainPreset]);
    expect(button("Detail image 2")).toBeNull();
    expect(button("Retouch image 2")).not.toBeNull();
  });

  it("is disabled with its reason for a job whose preset has no detail workflow", async () => {
    await renderViewer({ ...sourceJob, preset: "plain" });
    const action = button("Detail image 2")!;
    // Unavailable but focusable, so a keyboard user reaches it and hears why.
    expect(action.disabled).toBe(false);
    expect(action.getAttribute("aria-disabled")).toBe("true");
    action.focus();
    expect(document.activeElement).toBe(action);
    const reason = document.body.querySelector('[data-testid="detail-unavailable"]')!;
    expect(reason.textContent).toBe("Detail needs a preset with a detail workflow; this job's preset has none.");
    expect(action.getAttribute("aria-describedby")).toBe(reason.id);
    await act(async () => { action.click(); });
    expect(document.body.querySelector('[data-testid="detail-dialog"]')).toBeNull();
  });

  it("opens a form with the preset's settings and submits a detail job for the shown image", async () => {
    const created = makeJob({ id: "detail-job", state: "queued" });
    const fetchMock = vi.fn<FetchMock>().mockResolvedValue(jsonResponse(created, 201));
    vi.stubGlobal("fetch", fetchMock);
    vi.stubGlobal("crypto", { randomUUID: () => "detail-key" });
    const { onDetailCreated, onClose } = await renderViewer();

    await act(async () => { button("Detail image 2")!.click(); });
    const dialog = document.body.querySelector('[data-testid="detail-dialog"]')!;
    expect(dialog.textContent).toContain("Denoise 0.40");
    expect(dialog.textContent).toContain("Threshold 0.50");
    expect(dialog.querySelector<HTMLSelectElement>("select")!.value).toBe("bbox/boxes.pt");
    const submit = [...dialog.querySelectorAll("button")].find(element => element.textContent === "Detail")!;
    await act(async () => { submit.click(); });

    await vi.waitFor(() => expect(onDetailCreated).toHaveBeenCalledWith(created));
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(String(url)).toMatch(/\/jobs$/);
    expect(new Headers(init!.headers).get("Idempotency-Key")).toBe("detail-key");
    expect(JSON.parse(String(init!.body))).toEqual({
      workflow: "detail-flow",
      preset: "detailed",
      source: { kind: "image", job_id: "source-job", index: 1 },
      inputs: {
        // The job's own steps and cfg, not the preset's 28 and 6.
        steps: 34, cfg: 5.5, prompt: "a lighthouse, night", negative_prompt: "blurry", seed: 42,
      },
      detail: [{ detector: "bbox/boxes.pt", denoise: 0.4, threshold: 0.5 }],
      settings: { ...sourceJob.settings, mode: "detail" },
    });
    expect(onClose).toHaveBeenCalled();
  });

  it("takes the preset's steps and cfg for a job that recorded none", async () => {
    const fetchMock = vi.fn<FetchMock>().mockResolvedValue(jsonResponse(makeJob({ id: "detail-job", state: "queued" }), 201));
    vi.stubGlobal("fetch", fetchMock);
    vi.stubGlobal("crypto", { randomUUID: () => "detail-key" });
    const bare = { ...sourceJob, inputs: { prompt: "a lighthouse", seed: 42 }, settings: null };
    await renderViewer(bare);

    await act(async () => { button("Detail image 2")!.click(); });
    const dialog = document.body.querySelector('[data-testid="detail-dialog"]')!;
    await act(async () => { [...dialog.querySelectorAll("button")].find(element => element.textContent === "Detail")!.click(); });

    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalled());
    const body = JSON.parse(String(fetchMock.mock.calls[0]![1]!.body)) as { inputs: Record<string, unknown>; settings: Record<string, unknown> };
    expect(body.inputs).toMatchObject({ steps: 28, cfg: 6, prompt: "a lighthouse", negative_prompt: "", seed: 42 });
    expect(body.settings).toMatchObject({ version: 2, prompt: "a lighthouse", mode: "detail" });
  });

  it("closes only the form on Escape, and on Cancel, giving the focus back to the Detail action", async () => {
    const { onClose } = await renderViewer();
    for (const close of ["Escape", "Cancel"] as const) {
      const action = button("Detail image 2")!;
      action.focus();
      await act(async () => { action.click(); });
      const dialog = document.body.querySelector<HTMLElement>('[data-testid="detail-dialog"]')!;
      const cancel = [...dialog.querySelectorAll("button")].find(element => element.textContent === "Cancel")!;
      cancel.focus();
      await act(async () => {
        if (close === "Escape") cancel.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
        else cancel.click();
      });
      expect(document.body.querySelector('[data-testid="detail-dialog"]'), close).toBeNull();
      expect(onClose, close).not.toHaveBeenCalled();
      expect(document.activeElement, close).toBe(button("Detail image 2"));
    }
  });

  it("keeps the form open with the api's reason when the job is refused", async () => {
    const fetchMock = vi.fn<FetchMock>().mockResolvedValue(jsonResponse({
      detail: { errors: ["detector 'bbox/boxes.pt' is not a registered detector"] }, code: "invalid_inputs",
    }, 422));
    vi.stubGlobal("fetch", fetchMock);
    vi.stubGlobal("crypto", { randomUUID: () => "detail-key" });
    const { onDetailCreated } = await renderViewer();

    await act(async () => { button("Detail image 2")!.click(); });
    const dialog = document.body.querySelector('[data-testid="detail-dialog"]')!;
    await act(async () => { [...dialog.querySelectorAll("button")].find(element => element.textContent === "Detail")!.click(); });

    await vi.waitFor(() => expect(dialog.querySelector('[role="alert"]')?.textContent).toContain("is not a registered detector"));
    expect(onDetailCreated).not.toHaveBeenCalled();
    expect(document.body.querySelector('[data-testid="detail-dialog"]')).not.toBeNull();
  });

  it("shows a detail job's and a detailed generation's settings, which Copy settings includes", async () => {
    const detailJob = makeJob({
      id: "detail-job", preset: "detailed", workflow: "detail-flow", images: [makeJobImage(0, { url: "/jobs/detail-job/images/0" })],
      inputs: {
        prompt: "a lighthouse", negative_prompt: "", seed: 42, steps: 28, cfg: 6, denoise: 0.45, threshold: 0.3,
        detector: "segm/masks.pt", crop_factor: 3, guide_size: 512,
        source_image: { kind: "image", job_id: "source-job", index: 1, sha256: "a".repeat(64), size: 10, media_type: "image/png" },
      },
      settings: { ...sourceJob.settings!, mode: "detail" },
    });
    await renderViewer(detailJob, [basePreset], 0);
    const details = document.body.querySelector('[aria-label="Generation parameters"]')!;
    expect(details.textContent).toContain("Kind: Detail");
    expect(details.textContent).toContain("Detector: segm/masks.pt");
    expect(details.textContent).toContain("Threshold: 0.3");
    expect(details.textContent).toContain("Denoise: 0.45");
    const copied = recipeText(detailJob);
    expect(copied).toContain("Kind: Detail");
    expect(copied).toContain("Denoise: 0.45\nDetector: segm/masks.pt\nThreshold: 0.3");
    expect(copied).toContain("Source image: image 2 of job source-job");

    const generated = makeJob({
      ...sourceJob,
      inputs: {
        ...sourceJob.inputs,
        detail: { workflow: "detail-flow", detector: "bbox/boxes.pt", denoise: 0.35, threshold: 0.5, crop_factor: 3, guide_size: 512 },
      },
    });
    await act(async () => root?.unmount());
    container?.remove();
    await renderViewer(generated, [basePreset], 0);
    expect(document.body.querySelector('[aria-label="Generation parameters"]')!.textContent)
      .toContain("Detail: detector bbox/boxes.pt, denoise 0.35, threshold 0.5");
    expect(recipeText(generated)).toContain("Detail: detector bbox/boxes.pt, denoise 0.35, threshold 0.5, crop factor 3, guide size 512");
  });

  it("names the action, its form and the recorded settings in Traditional Chinese", async () => {
    window.localStorage.setItem(LOCALE_STORAGE_KEY, "zh-Hant");
    await renderViewer({ ...sourceJob, preset: "plain" });
    expect(button("細修（第 2 張）")!.textContent).toBe("細修");
    expect(document.body.querySelector('[data-testid="detail-unavailable"]')!.textContent)
      .toBe("細修需要設有細修工作流的預設集，這個工作的預設集沒有。");

    await act(async () => root?.unmount());
    container?.remove();
    await renderViewer();
    await act(async () => { button("細修（第 2 張）")!.click(); });
    const dialog = document.body.querySelector('[data-testid="detail-dialog"]')!;
    expect(dialog.closest('[role="dialog"]')?.textContent).toContain("細修（第 2 張）");
    expect(dialog.textContent).toContain("用偵測模型找出區域，逐一放大重繪，再貼回圖片的副本，成為一個新的工作。");
    expect(dialog.textContent).toContain("重繪幅度 0.40");
    expect(dialog.textContent).toContain("信心門檻 0.50");
    expect([...dialog.querySelectorAll("button")].map(element => element.textContent)).toEqual(["新增細修", "取消", "細修"]);
  });
});

describe("GalleryImageViewer detail steps", () => {
  it("submits every step of the form in order as the detail job's steps", async () => {
    const created = makeJob({ id: "detail-job", state: "queued" });
    const fetchMock = vi.fn<FetchMock>().mockResolvedValue(jsonResponse(created, 201));
    vi.stubGlobal("fetch", fetchMock);
    vi.stubGlobal("crypto", { randomUUID: () => "detail-key" });
    const { onDetailCreated } = await renderViewer();

    await act(async () => { button("Detail image 2")!.click(); });
    const dialog = document.body.querySelector<HTMLElement>('[data-testid="detail-dialog"]')!;
    const add = [...dialog.querySelectorAll("button")].find(element => element.textContent === "Add detail")!;
    await act(async () => { add.click(); });
    const second = dialog.querySelectorAll<HTMLSelectElement>('[data-testid="detail-step"] select')[1]!;
    // The preset's default detector starts each new step.
    expect(second.value).toBe("bbox/boxes.pt");
    await act(async () => {
      second.value = "segm/masks.pt";
      second.dispatchEvent(new Event("change", { bubbles: true }));
    });
    await act(async () => { button("Move detail 2 up")!.click(); });
    await act(async () => { [...dialog.querySelectorAll("button")].find(element => element.textContent === "Detail")!.click(); });

    await vi.waitFor(() => expect(onDetailCreated).toHaveBeenCalledWith(created));
    const body = JSON.parse(String(fetchMock.mock.calls[0]![1]!.body)) as Record<string, unknown>;
    expect(body["detail"]).toEqual([
      { detector: "segm/masks.pt", denoise: 0.4, threshold: 0.5 },
      { detector: "bbox/boxes.pt", denoise: 0.4, threshold: 0.5 },
    ]);
    expect(body["inputs"]).not.toHaveProperty("detector");
    // The multi-step job samples with the source job's own steps and cfg, as a single step does.
    expect(body["inputs"]).toMatchObject({ steps: 34, cfg: 5.5, seed: 42 });
  });

  it("shows each recorded step on its own numbered line, which Copy settings lists in order", async () => {
    const steps = [
      { detector: "segm/masks.pt", denoise: 0.45, threshold: 0.3, crop_factor: 3, guide_size: 512 },
      { detector: "bbox/boxes.pt", denoise: 0.35, threshold: 0.5, crop_factor: 3, guide_size: 384 },
    ];
    const detailJob = makeJob({
      id: "detail-job", preset: "detailed", workflow: "detail-flow", images: [makeJobImage(0, { url: "/jobs/detail-job/images/0" })],
      inputs: {
        prompt: "a lighthouse", negative_prompt: "", seed: 42, steps: 28, cfg: 6,
        detail: { workflow: "detail-flow", steps },
        source_image: { kind: "image", job_id: "source-job", index: 1, sha256: "a".repeat(64), size: 10, media_type: "image/png" },
      },
      settings: { ...sourceJob.settings!, mode: "detail" },
    });
    await renderViewer(detailJob, [basePreset], 0);
    const details = document.body.querySelector('[aria-label="Generation parameters"]')!.textContent;
    expect(details).toContain("Kind: Detail");
    expect(details).toContain("Detail 1: detector segm/masks.pt, denoise 0.45, threshold 0.3");
    expect(details).toContain("Detail 2: detector bbox/boxes.pt, denoise 0.35, threshold 0.5");
    // A detail job with steps records no denoise of its own to show beside its source.
    expect(details).not.toContain("Denoise:");
    const copied = recipeText(detailJob);
    expect(copied).toContain("Kind: Detail");
    expect(copied).toContain([
      "Detail 1: detector segm/masks.pt, denoise 0.45, threshold 0.3, crop factor 3, guide size 512",
      "Detail 2: detector bbox/boxes.pt, denoise 0.35, threshold 0.5, crop factor 3, guide size 384",
    ].join("\n"));
    expect(copied).not.toContain("\ndetail:");

    const generated = makeJob({ ...sourceJob, inputs: { ...sourceJob.inputs, detail: { workflow: "detail-flow", steps: steps.slice(1) } } });
    expect(recipeText(generated)).toContain("Detail: detector bbox/boxes.pt, denoise 0.35, threshold 0.5, crop factor 3, guide size 384");

    await act(async () => root?.unmount());
    container?.remove();
    window.localStorage.setItem(LOCALE_STORAGE_KEY, "zh-Hant");
    await renderViewer(detailJob, [basePreset], 0);
    const translated = document.body.textContent!;
    expect(translated).toContain("細修 1： 偵測模型 segm/masks.pt，重繪幅度 0.45，信心門檻 0.3");
    expect(translated).toContain("細修 2： 偵測模型 bbox/boxes.pt，重繪幅度 0.35，信心門檻 0.5");
  });
});

describe("GalleryImageViewer mask detail", () => {
  const maskDetailJob = makeJob({
    id: "mask-detail-job", preset: "detailed", workflow: "mask-detail-flow", images: [makeJobImage(0, { url: "/jobs/mask-detail-job/images/0" })],
    inputs: {
      prompt: "a lighthouse", negative_prompt: "", seed: 42, steps: 28, cfg: 6, denoise: 0.45,
      source_image: { kind: "image", job_id: "source-job", index: 1, sha256: "a".repeat(64), size: 10, media_type: "image/png" },
      mask: { sha256: "b".repeat(64), width: 8, height: 6, coverage: 50 },
      mask_detail: { workflow: "mask-detail-flow", crop_factor: 2.5, guide_size: 768, feather: 8 },
    },
    settings: { ...sourceJob.settings!, mode: "retouch" },
  });

  it("shows a mask detail job's settings on one line, which Copy settings gives by name beside its kind", async () => {
    await renderViewer(maskDetailJob, [basePreset], 0);
    const details = document.body.querySelector('[aria-label="Generation parameters"]')!;
    expect(details.textContent).toContain("Enlarge and redraw: context 2.5×, edge blend 8 px");
    // The form has no size setting, so the details show none either.
    expect(details.textContent).not.toMatch(/768|enlarge to/i);
    expect(details.textContent).toContain("Denoise: 0.45");
    expect(details.textContent).not.toContain("Kind: Detail");
    const copied = recipeText(maskDetailJob).split("\n");
    expect(copied).toContain("Kind: Retouch");
    expect(copied).toContain("Denoise: 0.45");
    // The form's names first; the recorded size, which the form does not show, last by its own name.
    expect(copied).toContain("Enlarge and redraw: context 2.5, edge blend 8, guide size 768");
    expect(copied).toContain("Source image: image 2 of job source-job");
    expect(copied.some(line => line.startsWith("mask_detail:"))).toBe(false);
  });

  it("names a mask detail job's settings in Traditional Chinese, without feather when it recorded none", async () => {
    window.localStorage.setItem(LOCALE_STORAGE_KEY, "zh-Hant");
    const withoutFeather = makeJob({
      ...maskDetailJob,
      inputs: { ...maskDetailJob.inputs, mask_detail: { workflow: "mask-detail-flow", crop_factor: 2.5, guide_size: 768 } },
    });
    await renderViewer(withoutFeather, [basePreset], 0);
    expect(document.body.querySelector('[aria-label="生成參數"]')!.textContent)
      .toContain("放大重畫： 周邊範圍 2.5×");
    expect(document.body.querySelector('[aria-label="生成參數"]')!.textContent).not.toContain("768");
    expect(recipeText(withoutFeather)).toContain("Enlarge and redraw: context 2.5, guide size 768\n");
  });
});
