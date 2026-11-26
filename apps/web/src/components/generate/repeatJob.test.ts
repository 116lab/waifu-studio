import { describe, expect, it } from "vitest";
import type { CreateJobRequest } from "../../api/client";
import { makeJob } from "../../test-factories";
import { newestJob, presetLorasFor, repeatsJob, sameImageSettings, sendsJob, type PresetLoras } from "./repeatJob";

const REQUEST: CreateJobRequest = {
  workflow: "anime",
  preset: "style-preset",
  settings: { version: 2, prompt: "1girl", negative_prompt: "", style_tags: [], negative_tags: [], tag_groups: [], rating: null, characters: [] },
  regions: { layout: "side_by_side", parts: ["silver hair", "black hair"] },
  inputs: { prompt: "1girl, masterpiece", negative_prompt: "low quality", seed: 77, steps: 28, cfg: 5, width: 832, height: 1216 },
};
const LORAS: PresetLoras = [
  { name: "soft.safetensors", license: "Lantern Licence", source_url: "https://example.test/lora", strength_model: 0.8, strength_clip: 0.6 },
];
const JOB = makeJob({
  id: "newest", workflow: "anime", preset: "style-preset",
  // The api records the inputs in its own order, the defaults it filled in, the regions and the preset's LoRAs.
  inputs: {
    height: 1216, width: 832, cfg: 5, steps: 28, seed: 77, negative_prompt: "low quality", prompt: "1girl, masterpiece",
    sampler: "euler", regions: { parts: ["silver hair", "black hair"], layout: "side_by_side" },
    loras: [{ name: "soft.safetensors", sha256: "abc", strength_model: 0.8, strength_clip: 0.6 }],
  },
});

describe("repeatsJob", () => {
  it("compares values whatever their key order, and ignores what the request does not send and the settings", () => {
    expect(repeatsJob(REQUEST, JOB, [JOB], LORAS)).toBe(true);
    expect(repeatsJob({ ...REQUEST, settings: { ...REQUEST.settings!, prompt: "other" } }, JOB, [JOB], LORAS)).toBe(true);
  });

  it("a different workflow, preset, input or region order is a different image", () => {
    expect(repeatsJob({ ...REQUEST, workflow: "anime-img2img" }, JOB, [JOB], LORAS)).toBe(false);
    expect(repeatsJob({ ...REQUEST, preset: null }, JOB, [JOB], LORAS)).toBe(false);
    expect(repeatsJob({ ...REQUEST, inputs: { ...REQUEST.inputs, cfg: 6 } }, JOB, [JOB], LORAS)).toBe(false);
    expect(repeatsJob({ ...REQUEST, inputs: { ...REQUEST.inputs, denoise: 0.5 } }, JOB, [JOB], LORAS)).toBe(false);
    expect(repeatsJob({ ...REQUEST, regions: { layout: "side_by_side", parts: ["black hair", "silver hair"] } }, JOB, [JOB], LORAS)).toBe(false);
    expect(repeatsJob({ ...REQUEST, regions: null }, JOB, [JOB], LORAS)).toBe(false);
  });

  it("the preset's current LoRAs must match the ones the job recorded, by name and strengths", () => {
    expect(repeatsJob(REQUEST, JOB, [JOB], [{ ...LORAS[0]!, name: "other.safetensors" }])).toBe(false);
    expect(repeatsJob(REQUEST, JOB, [JOB], [{ ...LORAS[0]!, strength_model: 0.7 }])).toBe(false);
    expect(repeatsJob(REQUEST, JOB, [JOB], [{ ...LORAS[0]!, strength_clip: 0.5 }])).toBe(false);
    expect(repeatsJob(REQUEST, JOB, [JOB], [])).toBe(false);
    expect(repeatsJob(REQUEST, JOB, [JOB], [...LORAS, { ...LORAS[0]!, name: "extra.safetensors" }])).toBe(false);
    // A preset that is not among the loaded presets cannot be matched.
    expect(repeatsJob(REQUEST, JOB, [JOB], null)).toBe(false);
    // A job without LoRAs has no record of them, which matches a preset that has none.
    const withoutLoras = makeJob({ ...JOB, inputs: Object.fromEntries(Object.entries(JOB.inputs).filter(([key]) => key !== "loras")) });
    expect(repeatsJob(REQUEST, withoutLoras, [withoutLoras], [])).toBe(true);
    expect(repeatsJob(REQUEST, withoutLoras, [withoutLoras], LORAS)).toBe(false);
  });

  it("LoRAs in another order than the job recorded them are a different image", () => {
    const second = { ...LORAS[0]!, name: "rim.safetensors", strength_model: 0.4, strength_clip: 0.3 };
    const recordedLoras = (loras: PresetLoras) => loras.map(({ name, strength_model, strength_clip }) => ({ name, sha256: `lock-${name}`, strength_model, strength_clip }));
    const job = makeJob({ ...JOB, inputs: { ...JOB.inputs, loras: recordedLoras([LORAS[0]!, second]) } });
    expect(repeatsJob(REQUEST, job, [job], [LORAS[0]!, second])).toBe(true);
    expect(repeatsJob(REQUEST, job, [job], [second, LORAS[0]!])).toBe(false);
  });

  it("a newest job that failed or was lost made no image, so it is not repeated", () => {
    expect(repeatsJob(REQUEST, { ...JOB, state: "failed" }, [JOB], LORAS)).toBe(false);
    expect(repeatsJob(REQUEST, { ...JOB, state: "lost" }, [JOB], LORAS)).toBe(false);
    for (const state of ["queued", "running", "succeeded"] as const) {
      expect(repeatsJob(REQUEST, { ...JOB, state }, [JOB], LORAS)).toBe(true);
    }
  });

  it("a source is the same image by its reference, or by the digest the api recorded for the job it names", () => {
    const withSource = makeJob({ ...JOB, inputs: { ...REQUEST.inputs, source_image: { kind: "image", job_id: "a", index: 0, sha256: "s1" } } });
    const request = { ...REQUEST, regions: null, workflow: "anime" };
    expect(repeatsJob({ ...request, source: { kind: "image", job_id: "a", index: 0 } }, withSource, [withSource], [])).toBe(true);
    expect(repeatsJob({ ...request, source: { kind: "image", job_id: "a", index: 1 } }, withSource, [withSource], [])).toBe(false);
    expect(repeatsJob(request, withSource, [withSource], [])).toBe(false);
    expect(repeatsJob({ ...request, source: { kind: "source", job_id: "newest" } }, withSource, [withSource], [])).toBe(true);
    const other = makeJob({ id: "other", inputs: { source_image: { kind: "upload", sha256: "s2" } } });
    expect(repeatsJob({ ...request, source: { kind: "source", job_id: "other" } }, withSource, [withSource, other], [])).toBe(false);
    expect(repeatsJob({ ...request, source: { kind: "source", job_id: "unknown" } }, withSource, [withSource], [])).toBe(false);
    expect(repeatsJob({ ...request, source: { kind: "upload", data: "AAAA" } }, withSource, [withSource], [])).toBe(false);
  });

  it("an earlier mask is the same image only by the digest recorded for the job it names", () => {
    const source = { kind: "source" as const, job_id: "newest" };
    const withMask = makeJob({
      ...JOB,
      inputs: { ...REQUEST.inputs, source_image: { kind: "source", job_id: "newest", sha256: "s1" }, mask: { sha256: "m1", coverage: 12.3 } },
    });
    const request = { ...REQUEST, regions: null, source };
    const sameMask = makeJob({ id: "same-mask", inputs: { mask: { sha256: "m1", coverage: 12.3 } } });
    const otherMask = makeJob({ id: "other-mask", inputs: { mask: { sha256: "m2", coverage: 40 } } });
    const known = [withMask, sameMask, otherMask];
    expect(repeatsJob({ ...request, mask: { kind: "earlier", job_id: "newest" } }, withMask, known, [])).toBe(true);
    expect(repeatsJob({ ...request, mask: { kind: "earlier", job_id: "same-mask" } }, withMask, known, [])).toBe(true);
    expect(repeatsJob({ ...request, mask: { kind: "earlier", job_id: "other-mask" } }, withMask, known, [])).toBe(false);
    expect(repeatsJob({ ...request, mask: { kind: "earlier", job_id: "unknown" } }, withMask, known, [])).toBe(false);
    expect(repeatsJob(request, withMask, known, [])).toBe(false);
  });
});

describe("presetLorasFor", () => {
  const presets = [
    { name: "style-preset", loras: LORAS },
    { name: "plain-preset" },
  ] as unknown as Parameters<typeof presetLorasFor>[1];

  it("gives the LoRAs of the request's preset as the presets read lists them, none for a preset without any", () => {
    expect(presetLorasFor("style-preset", presets)).toEqual(LORAS);
    expect(presetLorasFor("plain-preset", presets)).toEqual([]);
  });

  it("cannot match a preset the presets read does not list", () => {
    expect(presetLorasFor("gone-preset", presets)).toBeNull();
    const withoutLoras = makeJob({ ...JOB, preset: "gone-preset", inputs: Object.fromEntries(Object.entries(JOB.inputs).filter(([key]) => key !== "loras")) });
    expect(repeatsJob({ ...REQUEST, preset: "gone-preset" }, withoutLoras, [withoutLoras], presetLorasFor("gone-preset", presets))).toBe(false);
  });

  it("a request without a preset matches a job that recorded no LoRAs", () => {
    expect(presetLorasFor(null, presets)).toEqual([]);
    expect(presetLorasFor(undefined, presets)).toEqual([]);
    const fallback = makeJob({ ...JOB, preset: null, inputs: Object.fromEntries(Object.entries(JOB.inputs).filter(([key]) => key !== "loras")) });
    expect(repeatsJob({ ...REQUEST, preset: undefined }, fallback, [fallback], presetLorasFor(undefined, presets))).toBe(true);
  });
});

describe("newestJob", () => {
  it("picks the newest by creation time, not by list order", () => {
    const older = makeJob({ id: "older", created_at: "2026-11-03T10:00:00Z" });
    const newer = makeJob({ id: "newer", created_at: "2026-11-03T10:00:01Z" });
    expect(newestJob([newer, older])?.id).toBe("newer");
    expect(newestJob([older, newer])?.id).toBe("newer");
    expect(newestJob([])).toBeNull();
  });
});

describe("sendsJob", () => {
  it("matches a failed or lost job as repeatsJob matches a succeeded one", () => {
    for (const state of ["failed", "lost"] as const) {
      expect(sendsJob(REQUEST, { ...JOB, state }, [JOB], LORAS), state).toBe(true);
      expect(repeatsJob(REQUEST, { ...JOB, state }, [JOB], LORAS), state).toBe(false);
    }
  });
});

describe("sameImageSettings", () => {
  const GLOW = { id: "tg-glow", name: "Glow", kind: "style" as const, tags: ["warm glow"] };
  const RECORDED: NonNullable<CreateJobRequest["settings"]> = {
    version: 2, prompt: "1girl", negative_prompt: "blurry", style_tags: ["masterpiece"], negative_tags: ["low quality"],
    tag_groups: [GLOW], rating: null,
    characters: [{ id: "card-a", name: "Card A", tags: "silver hair", weight: 1.2, extra: "red scarf", tag_groups: [GLOW] }],
    layout: "side_by_side",
  };

  it("compares the typed prompts as the form composes them: spacing and repeats match, another item does not", () => {
    const spaced = { ...RECORDED, prompt: "  1girl ,, 1GIRL ", negative_prompt: " blurry,blurry " };
    expect(sameImageSettings(spaced, RECORDED)).toBe(true);
    const marked = { ...RECORDED, prompt: "1girl, {characters}, smile" };
    expect(sameImageSettings({ ...marked, prompt: "1girl,{Characters} ,smile" }, marked)).toBe(true);
    expect(sameImageSettings({ ...marked, prompt: "1girl, smile, {characters}" }, marked)).toBe(false);
    expect(sameImageSettings({ ...RECORDED, prompt: "1girl, smile" }, RECORDED)).toBe(false);
  });

  it("a tag group of another id, with the same kind and tags, differs", () => {
    expect(sameImageSettings({ ...RECORDED, tag_groups: [{ ...GLOW, id: "tg-other" }] }, RECORDED)).toBe(false);
    const card = RECORDED.characters[0]!;
    expect(sameImageSettings({ ...RECORDED, characters: [{ ...card, tag_groups: [{ ...GLOW, id: "tg-other" }] }] }, RECORDED)).toBe(false);
  });

  it("another negative prompt differs", () => {
    expect(sameImageSettings({ ...RECORDED, negative_prompt: "blurry, lowres" }, RECORDED)).toBe(false);
  });

  it("ignores names, the version's defaults and blank extra tags", () => {
    expect(sameImageSettings(RECORDED, RECORDED)).toBe(true);
    expect(sameImageSettings(
      { ...RECORDED, tag_groups: [{ ...GLOW, name: "Renamed" }], characters: [{ ...RECORDED.characters[0]!, name: "Renamed" }] },
      RECORDED,
    )).toBe(true);
    const plain = { ...RECORDED, layout: undefined, characters: [{ id: "card-a", name: "Card A", tags: "silver hair" }] };
    expect(sameImageSettings({ ...plain, layout: "blend", characters: [{ ...plain.characters[0]!, weight: 1, extra: "  " }] }, plain)).toBe(true);
  });

  it("a group deselected with its tags typed as plain tags, or another weight, extra, group tag, layout or level differs", () => {
    const changes: Partial<NonNullable<CreateJobRequest["settings"]>>[] = [
      { tag_groups: [], style_tags: ["masterpiece", "warm glow"] },
      { tag_groups: [{ ...GLOW, tags: ["cold glow"] }] },
      { negative_tags: [] },
      { layout: "blend" },
      { rating: "safe" },
      { prompt: "1boy" },
      { characters: [{ ...RECORDED.characters[0]!, weight: 1 }] },
      { characters: [{ ...RECORDED.characters[0]!, extra: "" }] },
      { characters: [{ ...RECORDED.characters[0]!, tag_groups: [] }] },
      { characters: [] },
    ];
    for (const change of changes) {
      expect(sameImageSettings({ ...RECORDED, ...change } as typeof RECORDED, RECORDED), JSON.stringify(change)).toBe(false);
    }
  });

  it("against a version 1 snapshot compares the characters by id alone, and a missing snapshot matches only another", () => {
    const v1 = {
      version: 1 as const, prompt: "1girl", negative_prompt: "blurry", style_tags: ["masterpiece"], negative_tags: ["low quality"],
      tag_groups: [GLOW], rating: null, character: { id: "card-a", name: "Card A" },
    };
    const v2 = { ...RECORDED, layout: undefined, characters: [{ id: "card-a", name: "Card A", tags: "silver hair", weight: 1 }] };
    expect(sameImageSettings(v2, v1)).toBe(true);
    expect(sameImageSettings({ ...v2, characters: [] }, v1)).toBe(false);
    expect(sameImageSettings(null, null)).toBe(true);
    expect(sameImageSettings(v2, null)).toBe(false);
  });
});

describe("repeatsJob with detail", () => {
  const DETAIL = { detector: "bbox/boxes.pt", denoise: 0.4, threshold: 0.5 };
  const DETAILED = makeJob({
    ...JOB,
    inputs: { ...JOB.inputs, detail: { workflow: "detail-anime", ...DETAIL, crop_factor: 3, guide_size: 512 } },
  });

  it("a generation's detail matches the recorded detail it ran, and nothing else", () => {
    expect(repeatsJob({ ...REQUEST, detail: DETAIL }, DETAILED, [DETAILED], LORAS)).toBe(true);
    expect(repeatsJob({ ...REQUEST, detail: { ...DETAIL, threshold: 0.3 } }, DETAILED, [DETAILED], LORAS)).toBe(false);
    expect(repeatsJob({ ...REQUEST, detail: { ...DETAIL, detector: "segm/masks.pt" } }, DETAILED, [DETAILED], LORAS)).toBe(false);
    expect(repeatsJob(REQUEST, DETAILED, [DETAILED], LORAS)).toBe(false);
    expect(repeatsJob({ ...REQUEST, detail: DETAIL }, JOB, [JOB], LORAS)).toBe(false);
  });
});

describe("repeatsJob with detail steps", () => {
  const FIRST = { detector: "bbox/boxes.pt", denoise: 0.4, threshold: 0.5 };
  const SECOND = { detector: "segm/masks.pt", denoise: 0.3, threshold: 0.4 };
  const recorded = (steps: object[]) => makeJob({
    ...JOB,
    inputs: { ...JOB.inputs, detail: { workflow: "detail-anime", steps: steps.map(step => ({ ...step, crop_factor: 3, guide_size: 512 })) } },
  });

  it("matches the recorded steps in order, and nothing else", () => {
    const detailed = recorded([FIRST, SECOND]);
    expect(repeatsJob({ ...REQUEST, detail: [FIRST, SECOND] }, detailed, [detailed], LORAS)).toBe(true);
    expect(repeatsJob({ ...REQUEST, detail: [SECOND, FIRST] }, detailed, [detailed], LORAS)).toBe(false);
    expect(repeatsJob({ ...REQUEST, detail: [FIRST] }, detailed, [detailed], LORAS)).toBe(false);
    expect(repeatsJob({ ...REQUEST, detail: [FIRST, SECOND, FIRST] }, detailed, [detailed], LORAS)).toBe(false);
    expect(repeatsJob({ ...REQUEST, detail: [FIRST, { ...SECOND, threshold: 0.6 }] }, detailed, [detailed], LORAS)).toBe(false);
    expect(repeatsJob({ ...REQUEST, detail: [] }, JOB, [JOB], LORAS)).toBe(true);
  });

  it("reads one step sent as an object, and a single-step record from before steps, as one step", () => {
    const single = recorded([FIRST]);
    const older = makeJob({ ...JOB, inputs: { ...JOB.inputs, detail: { workflow: "detail-anime", ...FIRST, crop_factor: 3 } } });
    expect(repeatsJob({ ...REQUEST, detail: FIRST }, single, [single], LORAS)).toBe(true);
    expect(repeatsJob({ ...REQUEST, detail: [FIRST] }, older, [older], LORAS)).toBe(true);
    expect(repeatsJob({ ...REQUEST, detail: [FIRST, SECOND] }, older, [older], LORAS)).toBe(false);
  });
});

describe("repeatsJob and a variation", () => {
  const plain = { ...REQUEST, regions: null };
  const jobWith = (variation: Record<string, unknown>) => makeJob({
    ...JOB,
    inputs: { ...JOB.inputs, regions: undefined, ...variation },
  });
  const variationJob = jobWith({ variation_seed: 7, variation_strength: 0.3 });

  it("a request that sends no variation, as the form does at strength 0, is not a repeat of a job made with one", () => {
    expect(repeatsJob(plain, variationJob, [variationJob], LORAS)).toBe(false);
    expect(sendsJob(plain, variationJob, [variationJob], LORAS)).toBe(false);
  });

  it("a request that sends no variation repeats a job that recorded none, or a strength of 0, whatever its variation seed", () => {
    for (const recorded of [{}, { variation_seed: 0, variation_strength: 0 }, { variation_seed: 7, variation_strength: 0 }]) {
      const job = jobWith(recorded);
      expect(repeatsJob(plain, job, [job], LORAS), JSON.stringify(recorded)).toBe(true);
    }
  });

  it("a request that sends the variation the job was made with repeats it, and one that differs does not", () => {
    const same = { ...plain, inputs: { ...plain.inputs, variation_seed: 7, variation_strength: 0.3 } };
    expect(repeatsJob(same, variationJob, [variationJob], LORAS)).toBe(true);
    expect(repeatsJob({ ...same, inputs: { ...same.inputs, variation_seed: 8 } }, variationJob, [variationJob], LORAS)).toBe(false);
    expect(repeatsJob({ ...same, inputs: { ...same.inputs, variation_strength: 0.4 } }, variationJob, [variationJob], LORAS)).toBe(false);
    // A job that recorded no variation is another image than a request for one.
    const none = jobWith({});
    expect(repeatsJob(same, none, [none], LORAS)).toBe(false);
  });
});
