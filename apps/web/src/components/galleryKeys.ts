import { ApiError, type AlbumItem, type Job } from "../api/client";
import type { Translate } from "../i18n";

/** An image an album action targets. */
export type ImageTarget = { jobId: string; imageIndex: number };
/** The tile a menu action came from and the view's tiles in order, so focus can go to a neighbour. */
// `control` is the tile control focus goes back to while the tile is shown, More actions unless named.
export type TileFocus = { key: string; order: string[]; control?: string };

// The band is at least this wide, in rem, for the notices to stand beside the tabs.
export const NOTICES_BESIDE_TABS_REM = 52;

// What an open album is called while its name is not known: never its id.
export const UNKNOWN_ALBUM_NAME = "…";

// How many images the empty Favorites shows below its guidance, and how many more each Load more adds.
export const RECENT_PAGE = 24;

// How many requests in a row may delete nothing before Empty trash stops while jobs are left.
export const EMPTY_TRASH_IDLE_LIMIT = 3;

// The filter key of no search, and the list key of All jobs without one; see useGalleryJobPages.
export const NO_FILTERS = JSON.stringify({});
export const PLAIN_LIST = JSON.stringify([false, false, NO_FILTERS]);

const JOB_STATES: readonly string[] = ["queued", "running", "succeeded", "failed", "lost"] satisfies Job["state"][];

/** A queued or running job: it has no image yet, and it cannot be selected or moved to the trash. */
export function isActiveJob(job: Job): boolean {
  return job.state === "queued" || job.state === "running";
}

/** The Generating row's order, the queue's: the running job first, then the queued jobs oldest first. */
export function generatingOrder(left: Job, right: Job): number {
  return Number(right.state === "running") - Number(left.state === "running") || Date.parse(left.created_at) - Date.parse(right.created_at);
}

/**
 * How a guarded permanent delete lost a race: the job was deleted elsewhere (`job_not_found`) or
 * restored elsewhere (`job_not_trashed`). An error without a code is read by its 404 or 409 status.
 */
export function deleteRace(error: unknown): "deleted" | "restored" | null {
  if (!(error instanceof ApiError)) return null;
  const code = error.code ?? (error.status === 404 ? "job_not_found" : error.status === 409 ? "job_not_trashed" : undefined);
  return code === "job_not_found" ? "deleted" : code === "job_not_trashed" ? "restored" : null;
}

/** The translated name of a job state; a state the client does not know is shown as the API sent it. */
export function jobStateLabel(state: string, t: Translate): string {
  return JOB_STATES.includes(state) ? t(`job.state.${state as Job["state"]}`) : state;
}

export function remainingDays(purgeAt: string): number {
  return Math.max(0, Math.ceil((Date.parse(purgeAt) - Date.now()) / 86_400_000));
}

export function jobSelectionKey(jobId: string): string {
  return `job:${jobId}`;
}

function imageSelectionPrefix(jobId: string): string {
  return `image:${jobId}:`;
}

export function albumItemSelectionKey(item: Pick<AlbumItem, "job_id" | "image_index">): string {
  return `${imageSelectionPrefix(item.job_id)}${item.image_index}`;
}

export function imageTargetKey(target: ImageTarget): string {
  return `${imageSelectionPrefix(target.jobId)}${target.imageIndex}`;
}

/** The job a tile key names: `job:{id}` or `image:{id}:{index}`. */
export function tileJobId(key: string): string {
  return key.startsWith("job:") ? key.slice("job:".length) : key.slice("image:".length, key.lastIndexOf(":"));
}

/** The images the Unfiled view shows: each job's images that are in no album, in the job list's order. */
export function unfiledImages(jobs: Job[]): ImageTarget[] {
  return jobs.flatMap(job => (job.unfiled_indexes ?? []).map(imageIndex => ({ jobId: job.id, imageIndex })));
}

/** The jobs with the filed images taken out of their unfiled images, and jobs with none left dropped. */
export function withoutFiled(jobs: Job[], filed: Set<string>): Job[] {
  return jobs.flatMap(job => {
    const remaining = (job.unfiled_indexes ?? []).filter(imageIndex => !filed.has(imageTargetKey({ jobId: job.id, imageIndex })));
    return remaining.length === 0 ? [] : [{ ...job, unfiled_indexes: remaining }];
  });
}
