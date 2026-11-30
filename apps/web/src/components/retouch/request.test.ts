import { describe, expect, it } from "vitest";
import type { CharacterCard, Preset } from "../../api/client";
import { makeJob } from "../../test-factories";
import { buildRetouchRequest, defaultMaskDetailValue, restoredMaskDetailValue } from "./request";

const card: CharacterCard = {
  id: "char-1",
  name: "Silver",
  prompt_tags: "silver hair",
  seed: null,
  preset: null,
  album_id: null,
  created_at: "2026-01-01T00:00:00Z",
  updated_at: "2026-01-01T00:00:00Z",
};

function recordedCharacters(request: ReturnType<typeof buildRetouchRequest>) {
  const settings = request.settings;
  if (settings?.version !== 2) throw new Error("expected version 2 settings");
  return settings.characters;
}

describe("buildRetouchRequest", () => {
  it("records each character slot's weight and extra tags with its card tags", () => {
    const preset = {
      name: "inpaint-preset",
      rating: {},
      inpaint: { workflow: "inpaint-flow", params: { cfg: 6 }, denoise: { default: 0.45, min: 0.2, max: 0.8 } },
    } as unknown as Preset;
    const request = buildRetouchRequest({
      preset,
      prompt: "clean lines",
      negativePrompt: "",
      composedPrompt: "(silver hair:1.2), clean lines",
      composedNegativePrompt: "",
      styleTags: [],
      negativeTags: [],
      tagGroups: [],
      selectedGroupIds: [],
      ratingReused: false,
      ratingLevel: "safe",
      characters: [{ card, weight: 1.2, extra: "sitting", groups: [] }],
      seed: 1,
      steps: 20,
      denoise: 0.45,
    });

    expect(request.settings).toMatchObject({
      version: 2,
      mode: "retouch",
      characters: [{ id: "char-1", name: "Silver", tags: "silver hair", weight: 1.2, extra: "sitting" }],
    });
    expect(request.inputs?.["prompt"]).toBe("(silver hair:1.2), clean lines");
    expect(recordedCharacters(request)[0]).not.toHaveProperty("tag_groups");
  });

  it("adds source_origin last only for an Extend source and otherwise leaves the settings unchanged", () => {
    const preset = {
      name: "inpaint-preset",
      rating: {},
      inpaint: { workflow: "inpaint-flow", params: { cfg: 6 }, denoise: { default: 0.45, min: 0.2, max: 0.8 } },
    } as unknown as Preset;
    const base = {
      preset, prompt: "p", negativePrompt: "", composedPrompt: "p", composedNegativePrompt: "",
      styleTags: [], negativeTags: [], tagGroups: [], selectedGroupIds: [], ratingReused: false,
      ratingLevel: "safe", characters: [], seed: 1, steps: 20, denoise: 1,
    };
    const plain = JSON.stringify(buildRetouchRequest(base));
    expect(JSON.stringify(buildRetouchRequest({ ...base, sourceOrigin: null }))).toBe(plain);
    expect(plain).not.toContain("source_origin");
    const extended = buildRetouchRequest({ ...base, sourceOrigin: "extend" });
    expect(Object.keys(extended.settings ?? {}).at(-1)).toBe("source_origin");
    expect(JSON.stringify(extended).replace(',"source_origin":"extend"', "")).toBe(plain);
  });

  it("records a slot's own tag groups inside that character only when it has any", () => {
    const preset = {
      name: "inpaint-preset",
      rating: {},
      inpaint: { workflow: "inpaint-flow", params: {}, denoise: { default: 0.45, min: 0.2, max: 0.8 } },
    } as unknown as Preset;
    const uniform = { id: "outfit-1", name: "White shirt", kind: "style" as const, tags: ["white shirt", "necktie"] };
    const request = buildRetouchRequest({
      preset,
      prompt: "",
      negativePrompt: "",
      composedPrompt: "",
      composedNegativePrompt: "",
      styleTags: [],
      negativeTags: [],
      tagGroups: [],
      selectedGroupIds: [],
      ratingReused: false,
      ratingLevel: "safe",
      characters: [{ card, weight: 1, extra: "", groups: [uniform] }],
      seed: 1,
      steps: 20,
      denoise: 0.45,
    });

    expect(recordedCharacters(request)[0]).toEqual({
      id: "char-1",
      name: "Silver",
      tags: "silver hair",
      weight: 1,
      tag_groups: [uniform],
    });
  });
});

describe("mask detail requests", () => {
  const maskDetail: NonNullable<Preset["mask_detail"]> = {
    workflow: "mask-detail-flow",
    denoise: { default: 0.5, min: 0.05, max: 1 },
    crop_factor: { default: 3, min: 1, max: 10 },
    guide_size: { default: 512, min: 64, max: 2048 },
    feather: { default: 5, min: 0, max: 100 },
    params: { cfg: 5 },
  };
  const preset = {
    name: "mask-preset",
    rating: {},
    inpaint: { workflow: "inpaint-flow", params: { cfg: 6, sampler: "euler" }, denoise: { default: 0.45, min: 0.2, max: 0.8 } },
    mask_detail: maskDetail,
  } as unknown as Preset;
  const base = {
    preset, prompt: "p", negativePrompt: "", composedPrompt: "p", composedNegativePrompt: "n",
    styleTags: [], negativeTags: [], tagGroups: [], selectedGroupIds: [], ratingReused: false,
    ratingLevel: "safe", characters: [], seed: 1, steps: 20, denoise: 0.7,
  };

  it("runs the mask detail workflow with its own params and settings, and the inpaint without them", () => {
    const value = { denoise: 0.4, crop_factor: 2, feather: 9 };
    const request = buildRetouchRequest({ ...base, maskDetail: value });
    expect(request.workflow).toBe("mask-detail-flow");
    expect(request.inputs).toEqual({ cfg: 5, prompt: "p", negative_prompt: "n", seed: 1, steps: 20, denoise: 0.4, crop_factor: 2, feather: 9 });
    // The size the area is enlarged towards is the workflow's own, so the request sends none.
    expect(request.inputs).not.toHaveProperty("guide_size");
    expect(request.settings).toMatchObject({ mode: "retouch" });
    const inpaint = buildRetouchRequest(base);
    expect(inpaint.workflow).toBe("inpaint-flow");
    expect(inpaint.inputs).toEqual({ cfg: 6, sampler: "euler", prompt: "p", negative_prompt: "n", seed: 1, steps: 20, denoise: 0.7 });
    expect(JSON.stringify(buildRetouchRequest({ ...base, maskDetail: null }))).toBe(JSON.stringify(inpaint));
  });

  it("sends no feather for a workflow without one, and refuses mask detail for a preset without it", () => {
    const withoutFeather = { ...preset, mask_detail: { ...maskDetail, feather: null } } as Preset;
    const request = buildRetouchRequest({ ...base, preset: withoutFeather, maskDetail: defaultMaskDetailValue(withoutFeather.mask_detail!) });
    expect(request.inputs).not.toHaveProperty("feather");
    expect(request.inputs).toMatchObject({ denoise: 0.5, crop_factor: 3 });
    // A feather kept from another preset is not sent to a workflow that has none.
    const kept = buildRetouchRequest({ ...base, preset: withoutFeather, maskDetail: { denoise: 0.5, crop_factor: 3, feather: 7 } });
    expect(kept.inputs).not.toHaveProperty("feather");
    expect(() => buildRetouchRequest({ ...base, preset: { ...preset, mask_detail: null } as Preset, maskDetail: defaultMaskDetailValue(maskDetail) }))
      .toThrow("no mask detail workflow");
  });

  it("never records the Extend origin for a mask detail job", () => {
    const value = defaultMaskDetailValue(maskDetail);
    const request = buildRetouchRequest({ ...base, sourceOrigin: "extend", maskDetail: value });
    expect(request.workflow).toBe("mask-detail-flow");
    expect(request.settings).not.toHaveProperty("source_origin");
    expect(buildRetouchRequest({ ...base, sourceOrigin: "extend" }).settings).toMatchObject({ source_origin: "extend" });
  });

  it("restores a recorded mask detail within the preset's bounds, and none for another workflow or no record", () => {
    const recorded = makeJob({
      workflow: "mask-detail-flow",
      inputs: { denoise: 0.3, mask_detail: { workflow: "mask-detail-flow", crop_factor: 20, guide_size: 1024, feather: "soft" } },
    });
    expect(restoredMaskDetailValue(recorded, maskDetail)).toEqual({ denoise: 0.3, crop_factor: 3, feather: 5 });
    expect(restoredMaskDetailValue({ ...recorded, workflow: "inpaint-flow" }, maskDetail)).toBeNull();
    expect(restoredMaskDetailValue(makeJob({ workflow: "mask-detail-flow", inputs: { denoise: 0.3 } }), maskDetail)).toBeNull();
    expect(restoredMaskDetailValue(recorded, { ...maskDetail, feather: null })?.feather).toBeNull();
  });
});
