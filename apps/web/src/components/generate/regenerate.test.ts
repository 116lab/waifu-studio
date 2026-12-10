import { describe, expect, it } from "vitest";
import { makeJob } from "../../test-factories";
import type { Preset } from "../../api/client";
import { canRegenerate, offersVariations } from "../jobs/regenerate";

const SETTINGS = {
  version: 2 as const, prompt: "1girl", negative_prompt: "", style_tags: [], negative_tags: [], tag_groups: [], rating: null,
  characters: [],
};

describe("canRegenerate", () => {
  it("offers a finished generation, detailed or not, but not a retouch or a detail job, which need their source", () => {
    expect(canRegenerate(makeJob({ settings: SETTINGS }))).toBe(true);
    expect(canRegenerate(makeJob({ settings: SETTINGS, inputs: { detail: { detector: "bbox/boxes.pt" } } }))).toBe(true);
    expect(canRegenerate(makeJob({ settings: { ...SETTINGS, mode: "retouch" } }))).toBe(false);
    expect(canRegenerate(makeJob({ settings: { ...SETTINGS, mode: "detail" } }))).toBe(false);
    expect(canRegenerate(makeJob({ settings: SETTINGS, state: "running" }))).toBe(false);
  });
});

describe("offersVariations", () => {
  const VARIATION = { seed: { default: 0, min: 0, max: 18446744073709551615 }, strength: { default: 0, min: 0, max: 1 } };
  const preset = (overrides: Partial<Preset> = {}): Preset => ({
    name: "varied", model: "m.safetensors", workflow: "create-flow", license: "L", source_url: "https://example.test/m",
    style_tags: [], negative_tags: [], rating: {}, params: {}, size: null, default: true, variation: VARIATION, ...overrides,
  });
  const job = (overrides = {}) => makeJob({ preset: "varied", workflow: "create-flow", state: "succeeded", ...overrides });

  it("offers a succeeded generation by a preset whose workflow takes the two inputs", () => {
    expect(offersVariations(job(), [preset()])).toBe(true);
  });

  it("offers nothing without such a preset, a finished job, or the preset's own generation workflow", () => {
    expect(offersVariations(job(), [preset({ variation: null })])).toBe(false);
    expect(offersVariations(job(), [preset({ variation: undefined })])).toBe(false);
    expect(offersVariations(job(), [preset({ name: "other" })])).toBe(false);
    expect(offersVariations(job(), null)).toBe(false);
    expect(offersVariations(job({ preset: null }), [preset()])).toBe(false);
    expect(offersVariations(job({ state: "running" }), [preset()])).toBe(false);
    expect(offersVariations(job({ state: "failed" }), [preset()])).toBe(false);
    expect(offersVariations(job({ workflow: "retouch-flow" }), [preset()])).toBe(false);
  });
});
