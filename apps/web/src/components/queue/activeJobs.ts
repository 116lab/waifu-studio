import { ApiError, listJobs, type Job } from "../../api/client";

/** The api's largest page, so a full page means more may follow. */
export const ACTIVE_JOBS_PAGE = 100;
/** Fresh starts after a cursor job is deleted mid-read, as a batch cancel does, before giving up. */
const CURSOR_RESTARTS = 2;

/**
 * Every queued or running job, newest first, read page by page from `GET /jobs?active=true`.
 *
 * Each page is refreshed by the api, so a job that settled meanwhile comes back with its final state.
 * A page whose cursor job is gone (404) starts the read again from the first page, and only the fresh
 * read counts, so a job deleted meanwhile is not returned from the pages read before.
 */
export async function listActiveJobs(): Promise<Job[]> {
  for (let restart = 0; ; restart += 1) {
    // A job moved across a page boundary while the pages load comes back twice; one copy is kept.
    const jobs = new Map<string, Job>();
    let before: string | undefined;
    try {
      for (;;) {
        const page = await listJobs({ active: true, limit: ACTIVE_JOBS_PAGE, ...(before === undefined ? {} : { before }) });
        for (const job of page) jobs.set(job.id, job);
        if (page.length < ACTIVE_JOBS_PAGE) return [...jobs.values()];
        before = page[page.length - 1]!.id;
      }
    } catch (error) {
      if (!(before !== undefined && restart < CURSOR_RESTARTS && error instanceof ApiError && error.status === 404)) throw error;
    }
  }
}

/** The job has stopped for good: it is no longer queued or running. */
export function isTerminal(state: Job["state"]): boolean {
  return state === "succeeded" || state === "failed" || state === "lost";
}
