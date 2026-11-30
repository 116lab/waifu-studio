import { ApiError, type CreateJobRequest, type Job } from "../../api/client";
import type { Notice } from "../../i18n";
import { apiErrorNotices, requestError } from "../requestError";
import type { PresetLoras } from "./repeatJob";

const VARIATION_INPUTS = ["variation_seed", "variation_strength"];

/** A job ready to post, with the albums its images go to and the notices a failure shows. */
export type PreparedSubmit = {
  request: CreateJobRequest;
  targetAlbumIds: string[];
  failure: (error: unknown) => Notice[];
  closeOnSuccess: boolean;
  restoreGenerateFocus: boolean;
  /** The seed of each job to post, in order; the request carries the first. */
  seeds: number[];
  /** Whether the seed field follows the job being posted, as it does for a Random seed. */
  showSeeds: boolean;
  /** The variation seed of each job to post, in order, or null for a batch without variation. */
  variationSeeds?: number[] | null;
  /** Whether the variation seed field follows the job being posted, as it does for a Random variation seed. */
  showVariationSeeds?: boolean;
};

/** Whether the job was made with a variation: it recorded a variation strength above 0. */
export function isVariationJob(job: Job): boolean {
  const strength = job.inputs["variation_strength"];
  return typeof strength === "number" && strength > 0;
}

/** The inputs of a record other than the two the Variation fields set. */
export function withoutVariation<T extends Record<string, unknown>>(inputs: T): Partial<T> {
  return Object.fromEntries(Object.entries(inputs).filter(([key]) => !VARIATION_INPUTS.includes(key))) as Partial<T>;
}

/** A batch whose post failed after `queued` of its `total` jobs were queued; `cause` is the failed post's error. */
export class BatchStopped extends Error {
  constructor(readonly cause: unknown, readonly queued: number, readonly total: number) {
    super("batch stopped");
  }
}

/** The notices a failed submit shows: the failure's own, and for a batch that queued some jobs, how many were not sent. */
export function failureNotices(failure: (error: unknown) => Notice[], error: unknown): Notice[] {
  if (!(error instanceof BatchStopped)) return failure(error);
  return [
    ...failure(error.cause),
    { key: "generate.images.stopped", params: { queued: error.queued, total: error.total, count: error.total - error.queued } },
  ];
}

/** The seed of each of `count` jobs counting up from `first`, or null when the last would pass `max`, by default the largest safe integer. */
export function consecutiveSeeds(first: number, count: number, max = Number.MAX_SAFE_INTEGER): number[] | null {
  // Not `first + count - 1 > max`: near 2^53 the sum rounds, and a last seed one past the maximum would pass.
  if (count - 1 > max - first) return null;
  return Array.from({ length: count }, (_, index) => first + index);
}

/** A Regenerate of a job, waiting for the restore that `applyVersion` numbers to settle. */
export type PendingRegenerate = { job: Job; applyVersion: number; closeOnSuccess: boolean };
/** A Regenerate handed to the form's submit, with the LoRAs the presets read just before it gives its preset. */
export type RegenerateSubmit = { job: Job; presetLoras: PresetLoras; closeOnSuccess: boolean };

export function isTerminal(state: Job["state"]): boolean {
  return state === "succeeded" || state === "failed" || state === "lost";
}

/**
 * What to show for a failed request: an API error's message chosen by its code or each of its own
 * error texts as returned, as apiErrorNotices decides, the notice a NoticeError carries, or a
 * translated message when the API could not be reached or an error has nothing to show.
 */
export function errorMessages(error: unknown): Notice[] {
  const notices = error instanceof ApiError ? apiErrorNotices(error) : [];
  if (notices.length > 0) return notices;
  // fetch rejects with a TypeError when the request never reaches the API.
  if (error instanceof TypeError || !(error instanceof Error)) return [{ key: "generate.unreachable" }];
  return [requestError(error)];
}

/** Records viewer input that moves focus during a Generate POST, excluding the browser's focus fallbacks. */
export function observeGenerateSubmitFocus(generate: HTMLButtonElement | null): { moved: () => boolean; stop: () => void } {
  let viewerMoved = false;
  const onPointerDown = (event: PointerEvent) => {
    if (!(event.target instanceof Node) || !generate?.contains(event.target)) viewerMoved = true;
  };
  const onFocusIn = (event: FocusEvent) => {
    if (!(event.target instanceof Node) || generate?.contains(event.target)) return;
    if (event.target === document.body || event.target === document.documentElement) return;
    viewerMoved = true;
  };
  document.addEventListener("pointerdown", onPointerDown, true);
  document.addEventListener("focusin", onFocusIn, true);
  return {
    moved: () => viewerMoved,
    stop: () => {
      document.removeEventListener("pointerdown", onPointerDown, true);
      document.removeEventListener("focusin", onFocusIn, true);
    },
  };
}

/** A tag list as recorded, or “none” when it is empty. */
export function tagsOrNone(tags: string): string | Notice {
  return tags === "" ? { key: "common.none" } : tags;
}
