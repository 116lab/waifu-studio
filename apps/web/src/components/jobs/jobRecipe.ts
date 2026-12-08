import type { Job } from "../../api/client";
import { loraEntries } from "./loraText";
import { isCharactersMarker, splitPromptSegments } from "../character/promptMarker";
import { UNSAVED_CHARACTER_LABEL } from "../character/slots";

/** A job tile's prompt line keeps at most this many characters, then an ellipsis; its title keeps the whole. */
export const PROMPT_LINE_LENGTH = 120;

/**
 * The prompt the user typed, from the job's settings, or the composed prompt of a job without settings,
 * on one line and without the Prompt marker, which is not a tag.
 */
export function typedPrompt(job: Job): string {
  const value = job.settings != null ? job.settings.prompt : job.inputs["prompt"];
  if (typeof value !== "string") return "";
  return splitPromptSegments(value).filter(token => !isCharactersMarker(token)).join(",")
    .replace(/\s+/g, " ").trim().replace(/^,\s*|\s*,$/g, "").trim();
}

/** A job tile's prompt line: its preset, if any, and its typed prompt, if any, joined by `separator`. */
export function tilePromptLine(job: Job, separator: string): { line: string; whole: string } {
  const whole = [job.preset ?? "", typedPrompt(job)].filter(part => part !== "").join(separator);
  const characters = graphemes(whole);
  return { whole, line: characters.length > PROMPT_LINE_LENGTH ? `${characters.slice(0, PROMPT_LINE_LENGTH).join("")}…` : whole };
}

/**
 * The characters a reader sees, so a cut never splits an emoji sequence such as a family or a flag:
 * grapheme clusters where the browser can segment text, else code points.
 */
export function graphemes(text: string): string[] {
  if (typeof Intl.Segmenter !== "function") return Array.from(text);
  return Array.from(new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(text), part => part.segment);
}

/** Whether a recorded character has a name the user gave: a draft without one records only its label. */
export function characterHasName(character: { name: string; draft?: boolean }): boolean {
  return character.name.trim() !== "" && !(character.draft === true && character.name === UNSAVED_CHARACTER_LABEL);
}

/** The left and right prompts of a side by side job, or null for any other job. */
export function regionParts(job: Job): [string, string] | null {
  const regions = job.inputs["regions"];
  if (typeof regions !== "object" || regions === null) return null;
  const parts = (regions as { parts?: unknown }).parts;
  return Array.isArray(parts) && parts.length === 2 && parts.every((part) => typeof part === "string")
    ? [parts[0] as string, parts[1] as string]
    : null;
}

/** A recorded input as text, or null when it is not a string or a number. */
export function inputValue(job: Job, key: string): string | null {
  const value = job.inputs[key];
  return typeof value === "string" || typeof value === "number" ? String(value) : null;
}

/** The recorded width and height, or null unless both are recorded. */
export function recordedSize(job: Job): { width: string; height: string } | null {
  const width = inputValue(job, "width");
  const height = inputValue(job, "height");
  return width === null || height === null ? null : { width, height };
}

/** Whether the job recorded a source image of its own, which gives it a denoise. */
export function hasSourceImage(job: Job): boolean {
  return Object.hasOwn(job.inputs, "source_image");
}

/**
 * Where a job's source image came from, as its record says: an image of a job, a job's own source, or
 * an upload; null for a record of another kind or shape.
 */
export function sourceImageText(job: Job): string | null {
  const source = job.inputs["source_image"];
  if (typeof source !== "object" || source === null) return null;
  const { kind, job_id: jobId, index } = source as Record<string, unknown>;
  if (kind === "image" && typeof jobId === "string" && typeof index === "number") return `image ${index + 1} of job ${jobId}`;
  if (kind === "source" && typeof jobId === "string") return `the source image of job ${jobId}`;
  if (kind === "upload") return "uploaded image";
  return null;
}

/** A retouch job's mask: its size and how much of the image it covers, as recorded. */
function maskText(job: Job): string | null {
  const mask = job.inputs["mask"];
  if (typeof mask !== "object" || mask === null) return null;
  const { width, height, coverage } = mask as Record<string, unknown>;
  const parts = [
    typeof width === "number" && typeof height === "number" ? `${width} × ${height}` : null,
    typeof coverage === "number" ? `${coverage}% covered` : null,
  ].filter(part => part !== null);
  return parts.length === 0 ? null : parts.join(", ");
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * The detail steps a job recorded in `inputs.detail`, in the order they ran, or null when it recorded none:
 * each of its `steps`, or the record itself when it holds the one step of a job recorded before detail had
 * steps.
 */
export function detailStepRecords(recorded: unknown): Record<string, unknown>[] | null {
  if (!isRecord(recorded)) return null;
  if (!Object.hasOwn(recorded, "steps")) return [recorded];
  const steps = recorded["steps"];
  const records = Array.isArray(steps) ? steps.filter(isRecord) : [];
  return records.length === 0 ? null : records;
}

/** A mask detail job's record of its settings, or null for a job that ran none. */
export function maskDetailRecord(job: Job): Record<string, unknown> | null {
  const recorded = job.inputs["mask_detail"];
  return job.settings?.mode === "retouch" && isRecord(recorded) ? recorded : null;
}

/**
 * A mask detail's settings as recorded, by the names the form gives them; the size it enlarged towards, which the
 * form does not show, by its own name, and the workflow left out since the recipe names the job's own.
 */
function maskDetailText(record: Record<string, unknown>): string | null {
  const labels: [string, string][] = [["crop_factor", "context"], ["feather", "edge blend"], ["guide_size", "guide size"]];
  const parts = labels.filter(([key]) => typeof record[key] === "number").map(([key, label]) => `${label} ${String(record[key])}`);
  return parts.length === 0 ? null : parts.join(", ");
}

/**
 * One detail step as recorded: its detector and each setting by name, the workflow left out since the line
 * already names the job's own.
 */
function detailStepText(record: Record<string, unknown>): string | null {
  const labels: [string, string][] = [
    ["detector", "detector"], ["denoise", "denoise"], ["threshold", "threshold"],
    ["crop_factor", "crop factor"], ["guide_size", "guide size"],
  ];
  const parts = labels.filter(([key]) => typeof record[key] === "string" || typeof record[key] === "number")
    .map(([key, label]) => `${label} ${String(record[key])}`);
  return parts.length === 0 ? null : parts.join(", ");
}

// What the api's own records hold for itself, by the input that holds the record: nobody sets it, and
// it says nothing of the image. Every other input is copied whole, whatever its fields are called.
const INTERNAL_RECORD_KEYS: Record<string, readonly string[]> = {
  source_image: ["sha256", "size", "media_type"],
  mask: ["sha256"],
  loras: ["sha256"],
};

/** A record without its internal fields. */
function withoutInternal(record: unknown, internal: readonly string[]): unknown {
  if (record === null || typeof record !== "object" || Array.isArray(record)) return record;
  return Object.fromEntries(Object.entries(record).filter(([field]) => !internal.includes(field)));
}

/**
 * Any other recorded input as text: a string, a number or a boolean as it is, anything else as JSON,
 * a source image, mask or LoRA record without its internal fields.
 */
function otherInputText(key: string, value: unknown): string {
  if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") return String(value);
  const internal = INTERNAL_RECORD_KEYS[key];
  if (internal === undefined) return JSON.stringify(value);
  return JSON.stringify(Array.isArray(value) ? value.map(entry => withoutInternal(entry, internal)) : withoutInternal(value, internal));
}

type TagGroup = { name: string; kind: "style" | "negative"; tags: string[] };

function groupText(group: Pick<TagGroup, "name" | "tags">): string {
  return group.tags.length === 0 ? group.name : `${group.name}: ${group.tags.join(", ")}`;
}

/**
 * The job's settings as plain text, with English labels so the text reads the same wherever it is
 * pasted, one field per line. The inputs Copy settings knows come first in their order, then every
 * other recorded input by its key, in key order; then the content level, the tag groups by kind and
 * the characters. A field the job did not record is left out; the prompts are always given. Only the
 * hashes, sizes and media types inside the source image, mask and LoRA records are left out, since
 * nobody sets them.
 */
export function recipeText(job: Job): string {
  const lines: string[] = [];
  const field = (label: string, value: string | null) => { if (value !== null) lines.push(`${label}: ${value}`.trimEnd()); };
  // The inputs given under a label of their own; every other one, a known input whose record could not
  // be read among them, follows by its key.
  const named = new Set<string>();
  const input = (label: string, key: string, value: string | null) => {
    if (value !== null) named.add(key);
    field(label, value);
  };
  const settings = job.settings ?? null;
  const size = recordedSize(job);
  if (size !== null) named.add("width").add("height");
  field("Preset", job.preset ?? "none");
  input("Model", "model", inputValue(job, "model"));
  field("Workflow", job.workflow);
  if (settings?.mode === "retouch") field("Kind", settings.version === 2 && settings.source_origin === "extend" ? "Extend" : "Retouch");
  if (settings?.mode === "detail") field("Kind", "Detail");
  input("Seed", "seed", inputValue(job, "seed"));
  input("Steps", "steps", inputValue(job, "steps"));
  input("CFG", "cfg", inputValue(job, "cfg"));
  field("Size", size === null ? null : `${size.width} × ${size.height}`);
  input("Denoise", "denoise", inputValue(job, "denoise"));
  input("Detector", "detector", inputValue(job, "detector"));
  input("Threshold", "threshold", inputValue(job, "threshold"));
  // One Detail line for one step, else a numbered line for each step in the order they ran.
  const detailSteps = detailStepRecords(job.inputs["detail"]);
  detailSteps?.forEach((step, position) => {
    input(detailSteps.length === 1 ? "Detail" : `Detail ${position + 1}`, "detail", detailStepText(step));
  });
  const maskDetail = maskDetailRecord(job);
  input("Enlarge and redraw", "mask_detail", maskDetail === null ? null : maskDetailText(maskDetail));
  input("Source image", "source_image", sourceImageText(job));
  input("Mask", "mask", maskText(job));
  // The prompts are always given, empty where they were not recorded as text.
  input("Prompt", "prompt", inputValue(job, "prompt"));
  if (!named.has("prompt")) field("Prompt", "");
  const regions = regionParts(job);
  if (regions !== null) {
    named.add("regions");
    field("Left prompt (A)", regions[0]);
    field("Right prompt (B)", regions[1]);
  }
  input("Negative prompt", "negative_prompt", inputValue(job, "negative_prompt"));
  if (!named.has("negative_prompt")) field("Negative prompt", "");
  const loras = loraEntries(job.inputs["loras"]);
  input("LoRAs", "loras", loras === null ? null : loras.map(lora => `${lora.name} (model ${lora.model}, CLIP ${lora.clip})`).join(", "));
  const others = Object.keys(job.inputs).filter(key => !named.has(key)).sort();
  for (const key of others) field(key, otherInputText(key, job.inputs[key]));
  if (settings === null) return lines.join("\n");
  field("Content level", settings.rating ?? "none");
  for (const kind of ["style", "negative"] as const) {
    const groups = settings.tag_groups.filter(group => group.kind === kind);
    if (groups.length === 0) continue;
    lines.push(`Tag groups (${kind}):`);
    for (const group of groups) lines.push(`- ${groupText(group)}`);
  }
  if (settings.version === 1) {
    if (settings.character !== null) lines.push("Characters:", `- ${settings.character.name}`);
  } else if (settings.characters.length > 0) {
    lines.push("Characters:");
    for (const character of settings.characters) {
      const extra = character.extra?.trim() ?? "";
      lines.push(`- ${character.name}: weight ${character.weight ?? 1}${extra === "" ? "" : `; extra tags: ${extra}`}`);
      for (const group of character.tag_groups ?? []) lines.push(`  - ${groupText({ ...group, name: `${group.name} (${group.kind})` })}`);
    }
  }
  return lines.join("\n");
}
