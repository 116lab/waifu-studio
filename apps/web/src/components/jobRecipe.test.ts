import { afterEach, describe, expect, it, vi } from "vitest";
import { makeJob } from "../test-factories";
import { PROMPT_LINE_LENGTH, recipeText, tilePromptLine } from "./jobs/jobRecipe";

const FAMILY = "👨‍👩‍👧‍👦";

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("recipeText", () => {
  it("copies a source image record of an unknown kind as its key and JSON, never as an upload, without its hash, size or media type", () => {
    const text = recipeText(makeJob({
      inputs: {
        prompt: "p", negative_prompt: "",
        source_image: { kind: "camera", job_id: "a1", sha256: "abc", size: 3, media_type: "image/png" },
      },
    }));
    expect(text).not.toContain("uploaded image");
    expect(text).not.toContain("Source image:");
    expect(text.split("\n")).toContain('source_image: {"kind":"camera","job_id":"a1"}');
    expect(text).not.toMatch(/abc|image\/png|"size"/);
  });

  it("falls back to the key and JSON for a known input whose record cannot be read, so nothing recorded is dropped", () => {
    const text = recipeText(makeJob({
      inputs: {
        prompt: { text: "p" }, negative_prompt: "n", seed: { value: 7 }, mask: { sha256: "def" },
        regions: { layout: "side_by_side", parts: ["only one"] }, loras: ["detail"],
      },
    }));
    expect(text.split("\n")).toEqual([
      "Preset: none",
      "Workflow: txt2img",
      "Prompt:",
      "Negative prompt: n",
      "loras: [\"detail\"]",
      "mask: {}",
      'prompt: {"text":"p"}',
      'regions: {"layout":"side_by_side","parts":["only one"]}',
      'seed: {"value":7}',
    ]);
  });

  it("leaves out the internal fields only of a source image, mask or LoRA record, and keeps fields of the same names in any other input", () => {
    const text = recipeText(makeJob({
      inputs: {
        prompt: "p", negative_prompt: "", size: 2, tiling: { size: 64, sha256: "kept" },
        reference: { kind: "image", job_id: "a1", sha256: "abc", size: 3, media_type: "image/png" },
        mask: { sha256: "def", size: 9 },
        // A LoRA record without a name cannot be read, so it is copied as JSON.
        loras: [{ file: "detail", sha256: "f00d", strength_model: 0.8 }],
      },
    }));
    expect(text.split("\n")).toEqual([
      "Preset: none",
      "Workflow: txt2img",
      "Prompt: p",
      "Negative prompt:",
      'loras: [{"file":"detail","strength_model":0.8}]',
      'mask: {"size":9}',
      'reference: {"kind":"image","job_id":"a1","sha256":"abc","size":3,"media_type":"image/png"}',
      "size: 2",
      'tiling: {"size":64,"sha256":"kept"}',
    ]);
  });
});

describe("tilePromptLine", () => {
  const job = (prompt: string) => makeJob({ inputs: { prompt } });

  it("cuts by what a reader sees as one character, so an emoji sequence is kept whole", () => {
    const before = "a".repeat(PROMPT_LINE_LENGTH - 1);
    const { line, whole } = tilePromptLine(job(`${before}${FAMILY}tail`), " · ");
    expect(whole).toBe(`${before}${FAMILY}tail`);
    expect(line).toBe(`${before}${FAMILY}…`);
  });

  it("cuts by code points where the browser cannot segment text", () => {
    vi.stubGlobal("Intl", { ...Intl, Segmenter: undefined });
    const before = "a".repeat(PROMPT_LINE_LENGTH - 1);
    const { line } = tilePromptLine(job(`${before}${FAMILY}tail`), " · ");
    expect(line).toBe(`${before}${Array.from(FAMILY)[0]}…`);
  });

  it("drops only a whole {characters} item, keeping a bracketed group that holds one whole, and leaves other text as typed", () => {
    expect(tilePromptLine(job("1girl,(x,{characters},y), {characters} ,smile"), " · ").whole).toBe("1girl,(x,{characters},y),smile");
    expect(tilePromptLine(job("1girl,smile,  {characters}"), " · ").whole).toBe("1girl,smile");
  });
});
