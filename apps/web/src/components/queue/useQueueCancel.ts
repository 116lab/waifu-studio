import { useCallback, useEffect, useMemo, useRef, useState, type RefObject } from "react";
import { ApiError, deleteJob, getJob, type Job } from "../../api/client";
import type { Notice } from "../../i18n";
import type { CancelFailure, GenerationQueueReport } from "./GenerationQueueContext";
import type { useActiveJobs } from "./useActiveJobs";
import { errorMessages } from "../requestError";
import { rowExcerpt } from "./rowExcerpt";

type QueueCancelOptions = Pick<
  ReturnType<typeof useActiveJobs>,
  "setActiveJobs" | "activeJobsRef" | "deletedIds" | "deletedCallback" | "receiveJob"
> & {
  /** Whether the panel is mounted; the panel owns it, since its submit and restore read it too. */
  mountedRef: RefObject<boolean>;
  /** The jobs the queue lists, oldest first. */
  jobs: Job[];
  /** Why the last read of the queue failed, until a read succeeds. */
  readFailure: Notice | null;
};

/**
 * What the top bar's popover, or the standalone panel's inline queue, shows of the queue and does with
 * it: the ticked jobs, the cancel of one job, the batch cancel and its confirmation and result.
 */
export function useQueueCancel({
  mountedRef, jobs, readFailure, setActiveJobs, activeJobsRef, deletedIds, deletedCallback, receiveJob,
}: QueueCancelOptions) {
  const [cancelId, setCancelId] = useState<string | null>(null);
  const [cancelling, setCancelling] = useState(false);
  const cancellingRef = useRef(false);
  // Queued jobs ticked in the queue, and the jobs a batch cancel asks about, fixed when it opens.
  const [selectedQueueIds, setSelectedQueueIds] = useState<ReadonlySet<string>>(() => new Set());
  const [batchCancelIds, setBatchCancelIds] = useState<readonly string[] | null>(null);
  const [batchRunning, setBatchRunning] = useState(false);
  const [batchNotice, setBatchNotice] = useState<Notice | null>(null);
  // Why cancels failed, one line per job, until the next cancel or batch; a line goes once its job has left the queue.
  const [cancelFailures, setCancelFailures] = useState<readonly CancelFailure[]>([]);
  const batchOpenerRef = useRef<HTMLElement | null>(null);
  const batchFallbackRef = useRef<() => readonly (HTMLElement | null)[]>(() => []);
  const batchFocusPending = useRef(false);
  // A line about a job that has finished or been deleted has nothing left to explain: the job is not in the list.
  useEffect(() => {
    setCancelFailures((previous) => {
      const kept = previous.filter((failure) => jobs.some((job) => job.id === failure.jobId));
      return kept.length === previous.length ? previous : kept;
    });
  }, [jobs, cancelFailures]);
  const queueHeadingRef = useRef<HTMLHeadingElement>(null);
  const setQueueSelected = useCallback((id: string, selected: boolean) => setSelectedQueueIds((previous) => {
    const next = new Set(previous);
    if (selected) next.add(id); else next.delete(id);
    return next;
  }), []);
  const clearQueueSelection = useCallback(() => setSelectedQueueIds(new Set()), []);
  const openBatchCancel = useCallback((ids: readonly string[], opener: HTMLElement, fallback: () => readonly (HTMLElement | null)[]) => {
    if (ids.length === 0 || cancellingRef.current) return;
    batchOpenerRef.current = opener;
    batchFallbackRef.current = fallback;
    setBatchCancelIds(ids);
  }, []);
  // What the top bar's popover, or the inline queue, shows of the queue, with the same controls. Its identity changes
  // only with what it holds, so a render that changes nothing renders no reader of it: every value it reads from this
  // hook's state or from its inputs is in the list, and the callbacks are stable.
  const queueReport = useMemo<GenerationQueueReport>(() => ({
    jobs,
    requestCancel: setCancelId,
    selectedIds: selectedQueueIds,
    setSelected: setQueueSelected,
    clearSelection: clearQueueSelection,
    requestBatchCancel: openBatchCancel,
    batchConfirming: batchCancelIds !== null,
    batchRunning,
    batchNotice,
    readFailure,
    // Read against the jobs now, so a line about a job that left while its request ran never shows.
    cancelFailures: cancelFailures.filter((failure) => jobs.some((job) => job.id === failure.jobId)).map((failure) => failure.notice),
  }), [jobs, selectedQueueIds, batchCancelIds, batchRunning, batchNotice, readFailure, cancelFailures]);

  /** Cancels and deletes an active job; a 404 means it is already gone. Only a queued job when asked. */
  async function deleteActiveJob(id: string, onlyIfQueued = false) {
    try {
      await (onlyIfQueued ? deleteJob(id, { onlyIfQueued: true }) : deleteJob(id));
    } catch (error) {
      if (!(error instanceof ApiError && error.status === 404)) throw error;
    }
  }

  /** Drops a deleted job from the queue for good, so no poll or restore brings it back. */
  function forgetDeletedJob(id: string) {
    deletedIds.current.add(id);
    activeJobsRef.current.delete(id);
    setActiveJobs([...activeJobsRef.current.values()]);
    deletedCallback.current?.(id);
  }

  /**
   * The job a failed cancel names, as its popover row shows it: the prompt, or the job's id when it has none, and
   * the preset. The job is read before the request, since a poll may drop it from the queue while that runs.
   */
  function cancelFailureOf(job: Job | undefined, id: string, error: unknown): CancelFailure {
    const reasons = errorMessages(error);
    const reason = reasons.reduce((first, second) => ({ key: "apiError.joined", params: { first, second } }));
    const excerpt = job === undefined ? "" : rowExcerpt(job);
    return {
      jobId: id,
      notice: {
        key: "queue.cancel.failed",
        params: { prompt: excerpt === "" ? id : excerpt, preset: job?.preset ?? { key: "queue.preset.none" }, error: reason },
      },
    };
  }

  async function cancelGeneration() {
    if (cancelId === null || cancellingRef.current) return;
    const id = cancelId;
    const named = activeJobsRef.current.get(id);
    cancellingRef.current = true;
    setCancelling(true);
    // An older batch's result is not shown again beside this cancel's outcome.
    setBatchNotice(null);
    setCancelFailures([]);
    try {
      await deleteActiveJob(id);
      if (!mountedRef.current) return;
      forgetDeletedJob(id);
    } catch (error) {
      // Shown with the queue, not in the Create form, which only submits and may be shut.
      if (mountedRef.current) setCancelFailures([cancelFailureOf(named, id, error)]);
    } finally {
      cancellingRef.current = false;
      if (mountedRef.current) { setCancelling(false); setCancelId(null); }
    }
  }

  function closeBatchCancel() {
    if (cancellingRef.current) return;
    batchFocusPending.current = true;
    setBatchCancelIds(null);
  }

  /**
   * A job the api kept because it is no longer queued leaves the selection at once, and is read
   * again so its row shows its state now instead of waiting for the next poll.
   */
  async function refreshKeptJob(id: string) {
    setSelectedQueueIds((previous) => {
      if (!previous.has(id)) return previous;
      const next = new Set(previous);
      next.delete(id);
      return next;
    });
    try {
      const current = await getJob(id);
      if (mountedRef.current) receiveJob(current);
    } catch {
      // The next poll reads it again and reports what it finds.
    }
  }

  /**
   * Cancels the confirmed jobs one after another, each only while it is still queued. A job that
   * is no longer queued is kept and counted; any other failure is shown and the rest still run.
   */
  async function cancelBatch() {
    if (batchCancelIds === null || cancellingRef.current) return;
    const ids = batchCancelIds;
    cancellingRef.current = true;
    setCancelling(true);
    setBatchRunning(true);
    setBatchNotice(null);
    setCancelFailures([]);
    let cancelled = 0;
    let kept = 0;
    let failed = 0;
    try {
      for (const id of ids) {
        if (deletedIds.current.has(id)) continue;
        // Read before the request, since a poll may drop the job from the queue while it runs.
        const named = activeJobsRef.current.get(id);
        try {
          await deleteActiveJob(id, true);
          if (!mountedRef.current) return;
          forgetDeletedJob(id);
          cancelled += 1;
        } catch (error) {
          if (!mountedRef.current) return;
          if (error instanceof ApiError && error.code === "job_not_queued") {
            kept += 1;
            await refreshKeptJob(id);
            if (!mountedRef.current) return;
          } else {
            failed += 1;
            const failure = cancelFailureOf(named, id, error);
            setCancelFailures((previous) => [...previous, failure]);
          }
        }
      }
    } finally {
      cancellingRef.current = false;
      if (mountedRef.current) {
        const parts: Notice[] = [{ key: "queue.batch.cancelled", params: { count: cancelled } }];
        if (kept > 0) parts.push({ key: "queue.batch.kept", params: { count: kept } });
        if (failed > 0) parts.push({ key: "queue.batch.failed", params: { count: failed } });
        // A queue that has emptied meanwhile has no row left to explain, and its line was cleared. A batch
        // that cancelled jobs and nothing else still says how many, since the rows that leave are not counted.
        setBatchNotice(activeJobsRef.current.size === 0 || (parts.length === 1 && cancelled === 0) ? null
          : parts.length === 1 ? parts[0]! : parts.length === 2
          ? { key: "queue.batch.result2", params: { first: parts[0]!, second: parts[1]! } }
          : { key: "queue.batch.result3", params: { first: parts[0]!, second: parts[1]!, third: parts[2]! } });
        setCancelling(false);
        setBatchRunning(false);
        batchFocusPending.current = true;
        setBatchCancelIds(null);
      }
    }
  }

  return {
    cancelId,
    setCancelId,
    cancelling,
    selectedQueueIds,
    setSelectedQueueIds,
    batchCancelIds,
    batchRunning,
    batchNotice,
    cancelFailures,
    setBatchNotice,
    batchOpenerRef,
    batchFallbackRef,
    batchFocusPending,
    queueHeadingRef,
    queueReport,
    forgetDeletedJob,
    cancelGeneration,
    closeBatchCancel,
    cancelBatch,
  };
}
