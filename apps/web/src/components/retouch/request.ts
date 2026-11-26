import type { CreateJobRequest, Job, Preset, TagGroup } from "../../api/client";
import { slotSnapshot, type CharacterSlot } from "../character/slots";
import { NoticeError } from "../../i18n";

/** What a preset offers for mask detail, as `GET /presets` gives it. */
export type MaskDetailOptions = NonNullable<Preset["mask_detail"]>;

/**
 * The settings of a mask detail the form shows: its denoise, its context as a multiple of the masked area, and
 * its edge blend, null when the workflow has none. The size the area is enlarged towards is the workflow's own:
 * the detailer fits the area with its context into its largest size, so that setting rarely changes anything.
 */
export type MaskDetailValue = { denoise: number; crop_factor: number; feather: number | null };

/** The preset's own mask detail settings. */
export function defaultMaskDetailValue(maskDetail: MaskDetailOptions): MaskDetailValue {
  return {
    denoise: maskDetail.denoise.default,
    crop_factor: maskDetail.crop_factor.default,
    feather: maskDetail.feather?.default ?? null,
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * The mask detail settings a job recorded, for a preset whose mask detail workflow ran it, or null for a job
 * that ran none: each recorded setting within the preset's bounds, the preset's own setting otherwise.
 */
export function restoredMaskDetailValue(job: Job, maskDetail: MaskDetailOptions): MaskDetailValue | null {
  const recorded = job.inputs["mask_detail"];
  if (job.workflow !== maskDetail.workflow || !isRecord(recorded)) return null;
  const defaults = defaultMaskDetailValue(maskDetail);
  const number = (value: unknown, bounds: MaskDetailOptions["denoise"] | null | undefined, fallback: number) =>
    typeof value === "number" && bounds != null && (bounds.min === null || value >= bounds.min)
      && (bounds.max === null || value <= bounds.max) ? value : fallback;
  return {
    denoise: number(job.inputs["denoise"], maskDetail.denoise, defaults.denoise),
    crop_factor: number(recorded["crop_factor"], maskDetail.crop_factor, defaults.crop_factor),
    feather: defaults.feather === null ? null : number(recorded["feather"], maskDetail.feather, defaults.feather),
  };
}

export function buildRetouchRequest({
  preset,
  prompt,
  negativePrompt,
  composedPrompt,
  composedNegativePrompt,
  styleTags,
  negativeTags,
  tagGroups,
  selectedGroupIds,
  ratingReused,
  ratingLevel,
  characters,
  seed,
  steps,
  denoise,
  sourceOrigin = null,
  maskDetail = null,
}: {
  preset: Preset;
  prompt: string;
  negativePrompt: string;
  composedPrompt: string;
  composedNegativePrompt: string;
  styleTags: string[];
  negativeTags: string[];
  tagGroups: Pick<TagGroup, "id" | "name" | "kind" | "tags">[];
  selectedGroupIds: string[];
  ratingReused: boolean;
  ratingLevel: string;
  characters: CharacterSlot[];
  seed: number;
  steps: number;
  denoise: number;
  sourceOrigin?: "extend" | null;
  /** Mask detail's settings when it redraws the masked area enlarged, or null for an inpaint. */
  maskDetail?: MaskDetailValue | null;
}): CreateJobRequest {
  const inpaint = preset.inpaint;
  if (inpaint == null) throw new Error("The selected preset has no retouch workflow.");
  const options = preset.mask_detail ?? null;
  if (maskDetail !== null && options === null) throw new Error("The selected preset has no mask detail workflow.");
  // Mask detail runs its own workflow with its params; its denoise stands for the strength.
  const path = maskDetail !== null && options !== null
    ? {
      workflow: options.workflow,
      params: options.params,
      settings: {
        denoise: maskDetail.denoise,
        crop_factor: maskDetail.crop_factor,
        ...(maskDetail.feather === null || options.feather == null ? {} : { feather: maskDetail.feather }),
      },
    }
    : { workflow: inpaint.workflow, params: inpaint.params, settings: { denoise } };
  return {
    workflow: path.workflow,
    preset: preset.name,
    settings: {
      version: 2,
      mode: "retouch",
      prompt,
      negative_prompt: negativePrompt,
      style_tags: styleTags,
      negative_tags: negativeTags,
      tag_groups: tagGroups
        .filter((group) => selectedGroupIds.includes(group.id))
        .map(({ id, name, kind, tags }) => ({ id, name, kind, tags: [...tags] })),
      rating: ratingReused || Object.keys(preset.rating ?? {}).length === 0
        ? null
        : ratingLevel as "safe" | "sensitive" | "unrestricted",
      characters: characters.map(slotSnapshot),
      // Mask detail is not offered for an extended source, so a mask detail job never records that origin.
      ...(sourceOrigin === null || maskDetail !== null ? {} : { source_origin: sourceOrigin }),
    },
    inputs: {
      ...path.params,
      prompt: composedPrompt,
      negative_prompt: composedNegativePrompt,
      seed,
      steps,
      ...path.settings,
    },
  };
}

export function readBlobBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result !== "string") {
        reject(new NoticeError({ key: "generate.mask.readFailed" }));
        return;
      }
      const separator = reader.result.indexOf(",");
      if (separator < 0) {
        reject(new NoticeError({ key: "generate.mask.readFailed" }));
        return;
      }
      resolve(reader.result.slice(separator + 1));
    };
    reader.onerror = () => reject(new NoticeError({ key: "generate.mask.readFailed" }));
    reader.readAsDataURL(blob);
  });
}
