import { createContext } from "react";
import type { Job } from "../api/client";
import type { Notice } from "../i18n";

/**
 * The active jobs, oldest first, and the panel's own cancellation flows for them: one job's Cancel
 * generation, and the batch cancel of queued jobs with its selection, busy state and result line.
 */
export interface GenerationQueueReport {
  jobs: Job[];
  requestCancel: (jobId: string) => void;
  /** Queued jobs ticked for a batch cancel; it holds only jobs that are still queued. */
  selectedIds: ReadonlySet<string>;
  setSelected: (jobId: string, selected: boolean) => void;
  clearSelection: () => void;
  /**
   * Opens the batch confirmation for these jobs. When it closes, focus goes back to `opener`, or,
   * once that has gone with the jobs it named, to the first of `fallback()` still on the page.
   */
  requestBatchCancel: (jobIds: readonly string[], opener: HTMLElement, fallback: () => readonly (HTMLElement | null)[]) => void;
  /** The batch confirmation is open, including while its batch runs. */
  batchConfirming: boolean;
  batchRunning: boolean;
  /** The last batch's result when a job was kept or failed, until the next batch or an empty queue. */
  batchNotice: Notice | null;
}

/** The jobs still queued, oldest first, and those of them ticked: what the batch counts and sends. */
export function queuedSelection(report: Pick<GenerationQueueReport, "jobs" | "selectedIds">): { queued: Job[]; selected: Job[] } {
  const queued = report.jobs.filter((job) => job.state === "queued");
  // Counted from the jobs still queued, so a selection never names a job that has left the queue.
  return { queued, selected: queued.filter((job) => report.selectedIds.has(job.id)) };
}

/** GeneratePanel reports its queue here so the top bar can show it without polling again. */
export const GenerationQueueReportContext = createContext<
  ((report: GenerationQueueReport | null) => void) | null
>(null);

/**
 * The queue's active jobs, oldest first, as the panel last reported them, so the gallery can show
 * them in its Generating row with their current state; null while no panel reports.
 */
export const GenerationQueueJobsContext = createContext<Job[] | null>(null);

/**
 * The queue's jobs to hand on: `previous` itself while `next` holds the same jobs in the same order
 * with the same states, so a poll that changed nothing re-renders nothing that reads them; `next`
 * otherwise. A job's other fields do not change while it waits or runs.
 */
export function steadyQueueJobs(previous: Job[] | null, next: Job[] | null): Job[] | null {
  if (previous === null || next === null || previous.length !== next.length) return next;
  return next.every((job, index) => job.id === previous[index]!.id && job.state === previous[index]!.state) ? previous : next;
}
