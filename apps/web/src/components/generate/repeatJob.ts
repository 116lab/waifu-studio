import type { CreateJobRequest, Job, Preset } from "../../api/client";
import { CHARACTERS_MARKER, splitAtMarker } from "../character/promptMarker";
import { detailStepRecords } from "../jobs/jobRecipe";

/** The LoRAs a preset applies now, as `GET /presets` gives them. */
export type PresetLoras = NonNullable<Preset["loras"]>;

/** How many of the newest jobs a fixed-seed submit reads to find the newest one. */
export const REPEAT_CHECK_LIMIT = 5;

/**
 * Inputs the api records for the source, the mask, the regions, the preset's LoRAs and a generation's detail
 * rather than taking them from `inputs`.
 */
const RECORDED_INPUTS = new Set(["source_image", "mask", "regions", "loras", "detail"]);

/**
 * The LoRAs the request's preset applies, as the presets read gives them: none without a preset, and null
 * when the preset is not among them, so it cannot be matched.
 */
export function presetLorasFor(presetName: string | null | undefined, presets: readonly Preset[]): PresetLoras | null {
  if (presetName == null) return [];
  const preset = presets.find((candidate) => candidate.name === presetName);
  return preset === undefined ? null : preset.loras ?? [];
}

/** The newest job by creation time, or null when none is known. */
export function newestJob(jobs: Iterable<Job>): Job | null {
  let newest: Job | null = null;
  for (const candidate of jobs) {
    if (newest === null || Date.parse(candidate.created_at) > Date.parse(newest.created_at)) newest = candidate;
  }
  return newest;
}

/** Whether a request carries an image the client sends as bytes, which a stored job cannot be compared with. */
export function sendsUpload(request: CreateJobRequest): boolean {
  return request.source?.kind === "upload" || request.mask?.kind === "upload";
}

/**
 * Whether the request would generate the same image as the job: the job made an image or may still make one,
 * and it has the same workflow and preset, the LoRAs the preset applies now, every input the request sends
 * equal to the job's, the same regions and the same source image and mask. Inputs the request does not send
 * take the workflow's defaults, as the job's did when it did not send them, so they are not compared.
 * `presetLoras` is null when the request's preset is not among the presets read, and then nothing matches.
 * `known` holds the jobs the client has read, to find the image a source or mask reference points at.
 */
export function repeatsJob(
  request: CreateJobRequest,
  job: Job,
  known: readonly Job[],
  presetLoras: PresetLoras | null,
): boolean {
  return job.state !== "failed" && job.state !== "lost" && sendsJob(request, job, known, presetLoras);
}

/**
 * Whether the request sends what the job was made from, by the rules of `repeatsJob` but whatever the
 * job's state: Regenerate posts only a request that sends what its job did, with the seed as the job's.
 */
export function sendsJob(
  request: CreateJobRequest,
  job: Job,
  known: readonly Job[],
  presetLoras: PresetLoras | null,
): boolean {
  if (sendsUpload(request)) return false;
  if (request.workflow !== job.workflow || (request.preset ?? null) !== job.preset) return false;
  if (presetLoras === null || !sameLoras(presetLoras, job.inputs["loras"])) return false;
  for (const [key, value] of Object.entries(request.inputs ?? {})) {
    if (RECORDED_INPUTS.has(key) || !Object.hasOwn(job.inputs, key) || !sameValue(value, job.inputs[key])) return false;
  }
  // The form sends no variation at strength 0, which the job took as the workflow's default, no variation; a job
  // made with one is another image.
  const recordedStrength = job.inputs["variation_strength"];
  if (request.inputs?.["variation_strength"] === undefined && typeof recordedStrength === "number" && recordedStrength > 0) return false;
  return sameValue(request.regions ?? null, job.inputs["regions"] ?? null)
    && sameDetail(request.detail ?? null, job.inputs["detail"])
    && sameSource(request.source ?? null, job, known)
    && sameMask(request.mask ?? null, job, known);
}

/**
 * The api records a preset's LoRAs from its catalog when the job is posted, and records none when it has none.
 * Names and strengths are compared in order; the file digest the api adds comes from the model lock, which
 * the presets do not report, so it is not compared.
 */
export function sameLoras(current: PresetLoras, recorded: unknown): boolean {
  const recordedLoras = recorded === undefined ? [] : recorded;
  return Array.isArray(recordedLoras) && recordedLoras.length === current.length
    && current.every((lora, index) => {
      const other = record(recordedLoras[index]);
      return other !== null && other["name"] === lora.name
        && other["strength_model"] === lora.strength_model && other["strength_clip"] === lora.strength_clip;
    });
}

type JobSettings = NonNullable<Job["settings"]>;

/**
 * A typed prompt as the form composes it: its trimmed, non-empty items with the marker where it first stood, each
 * item once, by its first spelling in any letter case, so spacing and repeats that compose the same prompt match.
 */
function composedTokens(text: string): string[] {
  const { tokens, markerIndex } = splitAtMarker(text);
  const items = markerIndex === null ? tokens : [...tokens.slice(0, markerIndex), CHARACTERS_MARKER, ...tokens.slice(markerIndex)];
  const seen = new Set<string>();
  return items.filter((item) => {
    const key = item.toLowerCase();
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/**
 * What of a settings snapshot makes the image: the typed prompts as the form composes them, the style and negative tags, the tag groups
 * by id, kind and tags, the content level, the layout and each character by id, with its card tags, weight,
 * extra tags and own groups. Names, the version and the mode are left out. A version 1 snapshot records its
 * card by id alone, so against one only the characters' ids are compared.
 */
function imageSettings(settings: JobSettings, idsOnly: boolean) {
  const groups = (list: readonly { id: string; kind: string; tags: readonly string[] }[]) =>
    list.map(({ id, kind, tags }) => ({ id, kind, tags: [...tags] }));
  const characters = settings.version === 1
    ? settings.character === null ? [] : [{ id: settings.character.id }]
    : settings.characters.map((character) => idsOnly ? { id: character.id } : {
      id: character.id,
      tags: character.tags,
      weight: character.weight ?? 1,
      extra: (character.extra ?? "").trim() === "" ? "" : character.extra,
      tag_groups: groups(character.tag_groups ?? []),
      draft: character.draft === true,
    });
  return {
    prompt: composedTokens(settings.prompt),
    negative_prompt: composedTokens(settings.negative_prompt),
    style_tags: settings.style_tags,
    negative_tags: settings.negative_tags,
    tag_groups: groups(settings.tag_groups),
    rating: settings.rating ?? null,
    layout: (settings.version === 2 ? settings.layout : undefined) ?? "blend",
    characters,
  };
}

/** Whether two settings snapshots make the same image, by `imageSettings`; a missing snapshot matches only another. */
export function sameImageSettings(sent: Job["settings"] | undefined, recorded: Job["settings"] | undefined): boolean {
  if (sent == null || recorded == null) return sent == null && recorded == null;
  const idsOnly = sent.version === 1 || recorded.version === 1;
  return sameValue(imageSettings(sent, idsOnly), imageSettings(recorded, idsOnly));
}

/**
 * Whether a generation's detail asks for what the job's ran with: none against none, or as many steps in the
 * same order, each setting a step sends equal to the recorded one; a setting it leaves out took the
 * workflow's default, as recorded. One step sent as an object is that one step.
 */
function sameDetail(detail: NonNullable<CreateJobRequest["detail"]> | null, recorded: unknown): boolean {
  const sent = detail === null ? [] : Array.isArray(detail) ? detail : [detail];
  const steps = detailStepRecords(recorded) ?? [];
  return sent.length === steps.length && sent.every((step, position) => Object.entries(step)
    .every(([key, value]) => value === null || value === undefined || sameValue(value, steps[position]![key])));
}

function sameSource(source: NonNullable<CreateJobRequest["source"]> | null, job: Job, known: readonly Job[]): boolean {
  const recorded = record(job.inputs["source_image"]);
  if (source === null) return recorded === null;
  if (recorded === null) return false;
  if (source.kind === "image") {
    return recorded["kind"] === "image" && recorded["job_id"] === source.job_id && recorded["index"] === source.index;
  }
  if (source.kind !== "source") return false;
  if (recorded["kind"] === "source" && recorded["job_id"] === source.job_id) return true;
  // The source of another job is the same image when its recorded digest is.
  return sameDigest(known.find((candidate) => candidate.id === source.job_id)?.inputs["source_image"], recorded);
}

function sameMask(mask: NonNullable<CreateJobRequest["mask"]> | null, job: Job, known: readonly Job[]): boolean {
  const recorded = record(job.inputs["mask"]);
  if (mask === null) return recorded === null;
  if (recorded === null || mask.kind !== "earlier") return false;
  if (mask.job_id === job.id) return true;
  return sameDigest(known.find((candidate) => candidate.id === mask.job_id)?.inputs["mask"], recorded);
}

function sameDigest(value: unknown, recorded: Record<string, unknown>): boolean {
  const digest = record(value)?.["sha256"];
  return typeof digest === "string" && digest !== "" && digest === recorded["sha256"];
}

function record(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

/** Equal JSON values: arrays in order, objects by their keys whatever their order. */
export function sameValue(left: unknown, right: unknown): boolean {
  if (Object.is(left, right)) return true;
  if (Array.isArray(left) || Array.isArray(right)) {
    return Array.isArray(left) && Array.isArray(right) && left.length === right.length
      && left.every((item, index) => sameValue(item, right[index]));
  }
  const leftRecord = record(left);
  const rightRecord = record(right);
  if (leftRecord === null || rightRecord === null) return false;
  const keys = Object.keys(leftRecord);
  return keys.length === Object.keys(rightRecord).length
    && keys.every((key) => Object.hasOwn(rightRecord, key) && sameValue(leftRecord[key], rightRecord[key]));
}
