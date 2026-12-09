import { describe, expect, it, vi } from "vitest";
import type { Job, Preset } from "../../api/client";
import { makeJob } from "../../test-factories";
import { restoreFromJob, type RestoreSetters } from "./useReuseRestore";

function setters() {
  return {
    setPresetName: vi.fn(), setImageSize: vi.fn(), setDenoise: vi.fn(), setSource: vi.fn(), setDetailOn: vi.fn(),
    setDetailSteps: vi.fn(), setRatingLevel: vi.fn(), setRatingReused: vi.fn(), setMode: vi.fn(),
    restoreRetouchSource: vi.fn(), setRetouchMask: vi.fn(), setRetouchDenoise: vi.fn(), setMaskDetailOn: vi.fn(),
    setMaskDetail: vi.fn(),
  } satisfies Record<keyof RestoreSetters, unknown>;
}

const detailOptions = {
  detector: "face", detectors: ["face", "hand"], denoise: { default: 0.4, min: 0, max: 1 },
  threshold: { default: 0.5, min: 0, max: 1 }, workflow: "detail",
};
const PRESET = {
  name: "style", workflow: "anime", default: false, params: {}, rating: { safe: { style: [], negative: [] } },
  size: { width: { default: 832, min: 64, max: 2048, step: 64 }, height: { default: 1216, min: 64, max: 2048, step: 64 } },
  img2img: { workflow: "anime-i2i", denoise: { default: 0.6, min: 0, max: 1 }, params: {} },
  inpaint: { workflow: "anime-inpaint", denoise: { default: 0.9, min: 0, max: 1 } },
  detail: detailOptions,
} as unknown as Preset;

const settings = (overrides: Record<string, unknown> = {}) => ({
  version: 2, prompt: "1girl", negative_prompt: "", style_tags: [], negative_tags: [], tag_groups: [], rating: null,
  characters: [], ...overrides,
}) as unknown as Job["settings"];

describe("restoreFromJob", () => {
  it("puts a text-to-image job back: its preset and size, the preset's own denoise, no source, no retouch", () => {
    const s = setters();
    const job = makeJob({ id: "j1", workflow: "anime", preset: "style", inputs: { width: 640, height: 960, steps: 20 }, settings: settings({ rating: "sensitive" }) });
    restoreFromJob(job, [PRESET], s);
    expect(s.setPresetName).toHaveBeenCalledWith("style");
    expect(s.setImageSize).toHaveBeenCalledWith({ width: 640, height: 960 });
    expect(s.setDenoise).toHaveBeenCalledWith(0.6);
    expect(s.setSource).toHaveBeenCalledWith(null);
    expect(s.setMode).toHaveBeenCalledWith("create");
    expect(s.restoreRetouchSource).toHaveBeenCalledWith(null, [PRESET]);
    expect(s.setRetouchMask).toHaveBeenCalledWith(null);
    expect(s.setRetouchDenoise).toHaveBeenCalledWith(null);
    expect(s.setMaskDetailOn).toHaveBeenCalledWith(false);
    expect(s.setDetailOn).toHaveBeenCalledWith(false);
    expect(s.setDetailSteps).toHaveBeenCalledWith([{ detector: "face", denoise: 0.4, threshold: 0.5 }]);
    expect(s.setRatingLevel).toHaveBeenCalledWith("sensitive");
    expect(s.setRatingReused).toHaveBeenCalledWith(false);
  });

  it("puts an image-to-image job back with its source and its recorded denoise", () => {
    const s = setters();
    const job = makeJob({ id: "j2", workflow: "anime-i2i", preset: "style", inputs: { source_image: "x", denoise: 0.33 }, settings: settings() });
    restoreFromJob(job, [PRESET], s);
    expect(s.setSource).toHaveBeenCalledWith({ kind: "source", job_id: "j2" });
    expect(s.setDenoise).toHaveBeenCalledWith(0.33);
    expect(s.setImageSize).toHaveBeenCalledWith({ width: 832, height: 1216 });
  });

  it("puts a retouch job back in Retouch with its earlier mask and the recorded denoise", () => {
    const s = setters();
    const job = makeJob({
      id: "j3", workflow: "anime-inpaint", preset: "style",
      inputs: { source_image: "x", mask: { coverage: 0.25 }, denoise: 0.7 }, settings: settings({ mode: "retouch" }),
    });
    restoreFromJob(job, [PRESET], s);
    expect(s.setMode).toHaveBeenCalledWith("retouch");
    expect(s.restoreRetouchSource).toHaveBeenCalledWith(job, [PRESET]);
    expect(s.setRetouchMask).toHaveBeenCalledWith({ kind: "earlier", job_id: "j3", coverage: 0.25 });
    expect(s.setRetouchDenoise).toHaveBeenCalledWith(0.7);
    // A retouch job's denoise is the inpaint workflow's, not img2img's: the Create form keeps the preset's own img2img denoise.
    expect(s.setDenoise).toHaveBeenCalledWith(0.6);
  });

  it("falls back to the preset's retouch denoise when the job recorded none", () => {
    const s = setters();
    const job = makeJob({ id: "j4", workflow: "anime-inpaint", preset: "style", inputs: { mask: { coverage: 0.1 } }, settings: settings({ mode: "retouch" }) });
    restoreFromJob(job, [PRESET], s);
    expect(s.setRetouchDenoise).toHaveBeenCalledWith(0.9);
  });

  it("restores the detail steps a job recorded", () => {
    const s = setters();
    const job = makeJob({ id: "j5", workflow: "anime", preset: "style", inputs: { detail: { steps: [{ detector: "hand", denoise: 0.2, threshold: 0.3 }] } }, settings: settings() });
    restoreFromJob(job, [PRESET], s);
    expect(s.setDetailOn).toHaveBeenCalledWith(true);
    expect(s.setDetailSteps).toHaveBeenCalledWith([{ detector: "hand", denoise: 0.2, threshold: 0.3 }]);
  });

  it("leaves no preset, no denoise and the defaults when the job's preset is gone, and takes a job without settings as safe and reused", () => {
    const s = setters();
    const job = makeJob({ id: "j6", workflow: "anime", preset: "gone", inputs: { width: 640, height: 960 }, settings: null });
    restoreFromJob(job, [PRESET], s);
    expect(s.setPresetName).toHaveBeenCalledWith(null);
    expect(s.setImageSize).toHaveBeenCalledWith({ width: "", height: "" });
    expect(s.setDenoise).toHaveBeenCalledWith(null);
    expect(s.setSource).toHaveBeenCalledWith(null);
    expect(s.setDetailSteps).toHaveBeenCalledWith(null);
    expect(s.setRatingLevel).toHaveBeenCalledWith("safe");
    expect(s.setRatingReused).toHaveBeenCalledWith(true);
  });

  it("marks the content level as the job's own when it recorded none and the preset has levels", () => {
    const s = setters();
    restoreFromJob(makeJob({ workflow: "anime", preset: "style", settings: settings({ rating: null }) }), [PRESET], s);
    expect(s.setRatingLevel).toHaveBeenCalledWith("safe");
    expect(s.setRatingReused).toHaveBeenCalledWith(true);
  });
});
