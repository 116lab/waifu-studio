import type { CharacterCard, Job, Preset } from "../../api/client";
import type { MessageKey, Notice } from "../../i18n";
import { DEFAULT_CHARACTER_WEIGHT, UNSAVED_CHARACTER_LABEL, newDraftCharacter } from "../character/slots";
import type { DimensionValue } from "./imageSize";

export type ImageSizeValue = { width: DimensionValue; height: DimensionValue };

export function defaultImageSize(preset: Preset | undefined): ImageSizeValue {
  return preset?.size == null
    ? { width: "", height: "" }
    : { width: preset.size.width.default, height: preset.size.height.default };
}

export function reusedImageSize(job: Job, preset: Preset | undefined): ImageSizeValue {
  const defaults = defaultImageSize(preset);
  const width = job.inputs["width"];
  const height = job.inputs["height"];
  return preset?.size != null && job.workflow === preset.workflow
    && typeof width === "number" && typeof height === "number"
    ? { width, height }
    : defaults;
}

/**
 * A recorded name. An unnamed unsaved character is recorded under the built-in label “Unsaved
 * character”, which is interface text rather than a name the user gave, so it is shown translated.
 */
export function recordedName(snapshot: { name: string; draft?: boolean }): string | Notice {
  return snapshot.draft === true && snapshot.name === UNSAVED_CHARACTER_LABEL ? { key: "character.unsaved" } : snapshot.name;
}

/** Names as a list joined with the locale's list separator; tags are prompt text and keep “, ”. */
function nameList(names: readonly string[]): string | Notice {
  return names.slice(0, -1).reduceRight<string | Notice>(
    (rest, first) => ({ key: "generate.reuse.nameList", params: { first, rest } }),
    names.at(-1) ?? "",
  );
}

export function inputText(value: unknown): string {
  return value === null || value === undefined ? "" : String(value);
}

/**
 * The reuse caption's label for each preset parameter it knows. Another parameter is named by its workflow
 * input, which the catalogs cannot know.
 */
export const REUSED_PARAM_LABELS: Readonly<Record<string, MessageKey>> = {
  cfg: "generate.reused.cfg",
  width: "generate.reused.width",
  height: "generate.reused.height",
  sampler: "generate.reused.sampler",
  sampler_name: "generate.reused.sampler",
  scheduler: "generate.reused.scheduler",
};

/** What a recorded slot held besides its card tags; a card that is gone or does not fit would otherwise lose it unseen. */
export function recordedSlotNote(
  snapshot: { weight?: number; extra?: string; tag_groups?: readonly { name: string }[] },
): Notice {
  const weight: Notice | string = snapshot.weight === undefined || snapshot.weight === DEFAULT_CHARACTER_WEIGHT
    ? ""
    : { key: "generate.reuse.weight", params: { weight: snapshot.weight } };
  const extra: Notice | string = (snapshot.extra ?? "").trim() === ""
    ? ""
    : { key: "generate.reuse.extra", params: { extra: snapshot.extra!.trim() } };
  const groups: Notice | string = snapshot.tag_groups === undefined || snapshot.tag_groups.length === 0
    ? ""
    : { key: "generate.reuse.groups", params: { names: nameList(snapshot.tag_groups.map((group) => group.name)) } };
  return { key: "generate.reuse.details", params: { weight, extra, groups } };
}

/** A recorded unsaved character, put back as an unsaved character; the default label means it had no name. */
export function draftFromSnapshot(snapshot: { id: string; name: string; tags: string }): CharacterCard {
  return newDraftCharacter(snapshot.id, snapshot.name === UNSAVED_CHARACTER_LABEL ? "" : snapshot.name, snapshot.tags);
}

function loraSettings(value: unknown): Array<{ name: unknown; strength_model: unknown; strength_clip: unknown }> {
  if (!Array.isArray(value)) return [];
  return value.map((entry) => {
    const lora = typeof entry === "object" && entry !== null
      ? entry as Record<string, unknown>
      : {};
    return {
      name: lora["name"],
      strength_model: lora["strength_model"],
      strength_clip: lora["strength_clip"],
    };
  });
}

export function sameLoraSettings(left: unknown, right: unknown): boolean {
  const leftSettings = loraSettings(left);
  const rightSettings = loraSettings(right);
  return leftSettings.length === rightSettings.length && leftSettings.every((lora, index) => {
    const other = rightSettings[index];
    return other !== undefined
      && Object.is(lora.name, other.name)
      && Object.is(lora.strength_model, other.strength_model)
      && Object.is(lora.strength_clip, other.strength_clip);
  });
}
