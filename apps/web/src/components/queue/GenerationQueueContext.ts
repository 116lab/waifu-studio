import { createContext } from "react";
import type { Job } from "../../api/client";
import type { Notice } from "../../i18n";

/** A cancel the api refused, kept with the job so its line can go when the job leaves the queue. */
export type CancelFailure = { jobId: string; notice: Notice };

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
  /**
   * Why cancels failed, one line for each job, naming it as its row shows it: a single cancel's, or the jobs of the
   * last batch that the api refused. They stay until the next cancel or batch, and a job's line goes once the job
   * has left the queue. A new one opens the top bar's popover, so it is seen with the form shut.
   */
  cancelFailures: readonly Notice[];
  /** Why the last read of the queue (the restore, the list or a job's poll) failed, until a read succeeds; never shown in the Create form. */
  readFailure: Notice | null;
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
