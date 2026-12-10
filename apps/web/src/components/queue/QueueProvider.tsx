import { useCallback, useEffect, useMemo, useRef, type ReactNode } from "react";
import type { Job } from "../../api/client";
import type { FiledImage } from "../jobs/FiledImage";
import { useLogReader, type JobLog } from "../jobs/jobLog";
import { QueueCancelDialogs } from "./QueueCancelDialogs";
import { QueueHostContext, QueueReportContext, type QueueHost } from "./QueueContext";
import { useActiveJobs } from "./useActiveJobs";
import { useQueueCancel } from "./useQueueCancel";

type QueueProviderProps = {
  children: ReactNode;
  onJobSettled?: (job: Job) => void;
  onJobDeleted?: (id: string) => void;
  onImageFiled?: (image: FiledImage) => void;
  /** Jobs the gallery has trashed or deleted, as a log so that none reported together is missed. */
  deletedJobIds?: JobLog<string>;
  /** A job created elsewhere, as by the viewer's Detail form, which the queue then follows. */
  receivedJob?: Job | null;
  onReceivedJobConsumed?: (consumed: Job) => void;
};

/**
 * Owns the queue for the page: the active jobs, their polling from the first render, settlement, deletion
 * and the cancel flows with their confirmations. It gives what the queue shows to `QueueReportContext`, and
 * what the Create form asks of it to `QueueHostContext`, whose value never changes.
 */
export function QueueProvider({ children, onJobSettled, onJobDeleted, onImageFiled, deletedJobIds, receivedJob = null, onReceivedJobConsumed }: QueueProviderProps) {
  const mountedRef = useRef(false);
  const { activeJobs, readFailure, setActiveJobs, activeJobsRef, deletedIds, deletedCallback, receiveJob, startPolling } = useActiveJobs({
    mountedRef, onJobSettled, onJobDeleted, onImageFiled,
  });
  const sortedActiveJobs = useMemo(() => [...activeJobs].sort((a, b) => a.created_at.localeCompare(b.created_at)), [activeJobs]);
  const {
    cancelId, setCancelId, cancelling, selectedQueueIds, setSelectedQueueIds, batchCancelIds, batchRunning, batchNotice, cancelFailures,
    setBatchNotice, batchOpenerRef, batchFallbackRef, batchFocusPending, queueHeadingRef, queueReport,
    forgetDeletedJob, cancelGeneration, closeBatchCancel, cancelBatch,
  } = useQueueCancel({
    mountedRef, jobs: sortedActiveJobs, readFailure, setActiveJobs, activeJobsRef, deletedIds, deletedCallback, receiveJob,
  });

  // queueReport is rebuilt every render; its identity changes only with what it holds, so a render that
  // changes nothing renders no reader of it.
  const report = useMemo(() => queueReport, [activeJobs, selectedQueueIds, batchCancelIds, batchRunning, batchNotice, cancelFailures, readFailure]);

  const receiveJobRef = useRef(receiveJob);
  receiveJobRef.current = receiveJob;
  const receiveJobStable = useCallback((job: Job) => receiveJobRef.current(job), []);
  const host = useMemo<QueueHost>(() => ({
    receiveJob: receiveJobStable, activeJobsRef, headingRef: queueHeadingRef,
  }), [receiveJobStable, activeJobsRef, queueHeadingRef]);

  useLogReader(deletedJobIds, (ids) => {
    for (const id of ids) {
      deletedIds.current.add(id);
      activeJobsRef.current.delete(id);
    }
    setActiveJobs([...activeJobsRef.current.values()]);
  });

  // Focus goes back to the control that opened the confirmation, or, once that has left with the
  // jobs it named, to the heading of the queue that opened it: the inline queue's or the popover's.
  useEffect(() => {
    if (batchCancelIds !== null || !batchFocusPending.current) return;
    batchFocusPending.current = false;
    const opener = batchOpenerRef.current;
    batchOpenerRef.current = null;
    const target = [opener, ...batchFallbackRef.current()]
      .find((element) => element?.isConnected && !(element instanceof HTMLButtonElement && element.disabled));
    target?.focus();
  }, [batchCancelIds]);

  // A selection holds only jobs still queued: one that starts running, settles or is deleted leaves it.
  useEffect(() => {
    setSelectedQueueIds((previous) => {
      const next = new Set([...previous].filter((id) => activeJobsRef.current.get(id)?.state === "queued"));
      return next.size === previous.size ? previous : next;
    });
    if (activeJobs.length === 0) setBatchNotice(null);
  }, [activeJobs]);

  useEffect(() => startPolling(forgetDeletedJob), []);

  useEffect(() => {
    if (receivedJob === null) return;
    receiveJob(receivedJob);
    onReceivedJobConsumed?.(receivedJob);
  }, [receivedJob, onReceivedJobConsumed]);

  return (
    <QueueReportContext.Provider value={report}>
      <QueueHostContext.Provider value={host}>
        {children}
        <QueueCancelDialogs
          cancelId={cancelId} setCancelId={setCancelId} cancelling={cancelling} cancelGeneration={cancelGeneration}
          batchCancelIds={batchCancelIds} batchRunning={batchRunning} closeBatchCancel={closeBatchCancel}
          cancelBatch={cancelBatch}
        />
      </QueueHostContext.Provider>
    </QueueReportContext.Provider>
  );
}
