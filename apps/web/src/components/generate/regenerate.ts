import type { Job, Preset } from "../../api/client";

/**
 * Whether Regenerate is offered for the job: it has finished, so it is neither queued nor running, it
 * recorded structured settings to restore, and it is not a retouch, which depends on a source and a mask,
 * nor a detail job, which depends on its source.
 */
export function canRegenerate(job: Job): boolean {
  return (job.state === "succeeded" || job.state === "failed" || job.state === "lost")
    && job.settings != null
    && job.settings.mode !== "retouch"
    && job.settings.mode !== "detail";
}

/**
 * Whether Generate variations is offered for the job: it has succeeded, and it was a text-to-image generation by a
 * preset whose workflow takes a variation seed and strength, so the variations can be made by the same workflow.
 */
export function offersVariations(job: Job, presets: readonly Preset[] | null | undefined): boolean {
  if (job.state !== "succeeded" || job.preset === null) return false;
  const preset = presets?.find((candidate) => candidate.name === job.preset);
  return preset?.variation != null && preset.workflow === job.workflow;
}
