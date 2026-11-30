import type { components } from "../src/api/schema";

type Schemas = components["schemas"];

export type Analysis = Schemas["TagAnalysisResponse"];

export const LONG_TAG = "averyveryverylongtagwithoutanyspaceorunderscorethatmustwrapinsidethedrawer";
export const MODEL = "a-rather-long-user-tagger-file-name-without-spaces-v3-2026-11-09.onnx";

/** What the tagger answers: one invented character tag, then general tags, so no real character is named. */
export const ANALYSIS: Analysis = {
  character: [{ tag: "sample_character", score: 0.97 }],
  general: [
    { tag: "long_hair", score: 0.99 },
    { tag: LONG_TAG, score: 0.8 },
    ...Array.from({ length: 30 }, (_, index) => ({ tag: `general_tag_${index}`, score: 0.7 - index / 100 })),
  ],
  rating: { general: 0.81, sensitive: 0.15, questionable: 0.03, explicit: 0.01 },
  model: MODEL,
};

/** The prompt the Copy tags button writes: the character first, then the general tags with spaces for underscores. */
export const COPIED = ["sample character", "long hair", LONG_TAG, ...ANALYSIS.general.slice(2).map((item) => item.tag.replaceAll("_", " "))].join(", ");

const createdAt = "2026-10-01T00:00:00Z";

// The page behind the drawer: one preset, one finished job and no tag groups, all of them written for this spec.
const PRESET: Schemas["PresetResponse"] = {
  name: "sample",
  workflow: "sample",
  model: "sample-model.safetensors",
  license: "Example licence",
  source_url: "https://example.test/sample",
  style_tags: ["sample style"],
  negative_tags: ["sample negative"],
  rating: {},
  params: { steps: 28, cfg: 5, width: 832, height: 1216, sampler: "euler" },
  size: {
    width: { default: 832, min: 64, max: 2048 },
    height: { default: 1216, min: 64, max: 2048 },
  },
  inpaint: null,
  default: true,
};

const JOB: Schemas["Job"] = {
  id: "sample-job",
  workflow: "sample",
  preset: "sample",
  contract_version: 1,
  inputs: { prompt: "sample prompt" },
  settings: null,
  state: "succeeded",
  images: [{
    index: 0,
    url: "/jobs/sample-job/images/0",
    thumbnail_url: "/jobs/sample-job/images/0/thumbnail",
    width: null,
    height: null,
    favorite: false,
  }],
  error: null,
  created_at: createdAt,
  updated_at: createdAt,
  trashed_at: null,
  purge_at: null,
};

/** The options this spec gives `mockApi`, so none of the page's presets, jobs or tag groups comes from the shared fixtures. */
export const PAGE_FIXTURES = { presets: [PRESET], finished: [JOB], tagGroups: [] };
