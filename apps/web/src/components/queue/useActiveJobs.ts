import { useRef, useState, type RefObject } from "react";
import { ApiError, getJob, type Job } from "../../api/client";
import type { Notice } from "../../i18n";
import { isTerminal, listActiveJobs } from "./activeJobs";
import type { FiledImage } from "../jobs/FiledImage";
import { errorMessages } from "../requestError";

type ActiveJobsOptions = {
  /** Whether the panel is mounted; the panel owns it, since its submit and restore read it too. */
  mountedRef: RefObject<boolean>;
  onJobSettled?: (job: Job) => void;
  onJobDeleted?: (id: string) => void;
  onImageFiled?: (image: FiledImage) => void;
};

/** Whether a read of a queued or running job shows what the queue's rows and tiles show of it, and nothing newer. */
function sameQueuedJob(held: Job, read: Job): boolean {
  return held.state === read.state && held.updated_at === read.updated_at && held.preset === read.preset;
}

/** One line for a failed read, with the api's reasons joined as a cancel's are. */
function readFailureNotice(error: unknown): Notice {
  const reasons = errorMessages(error);
  return { key: "queue.readFailed", params: { error: reasons.reduce((first, second) => ({ key: "apiError.joined", params: { first, second } })) } };
}

/**
 * The jobs the panel follows until they settle, which feed the top bar's queue popover, with the ids it
 * has been told are deleted. The api files a succeeded job's images to its albums; the panel only reports
 * each filed image, from the albums the job names. A failed read of the queue is reported as `readFailure`, never
 * to the Create form, which only submits; a job the api no longer has is dropped without a message.
 */
export function useActiveJobs({ mountedRef, onJobSettled, onJobDeleted, onImageFiled }: ActiveJobsOptions) {
  const [activeJobs, setActiveJobs] = useState<Job[]>([]);
  // Why a read of the queue failed, one line for the queue's popover. Each source keeps its own failure, so
  // a read of the active list that works does not clear what a job's own read said, and the line stays as it is
  // while the same failure goes on: the active list's (the restore and each tick's read), and each job's poll.
  const [readFailure, setReadFailureState] = useState<Notice | null>(null);
  const listFailure = useRef<Notice | null>(null);
  const pollFailures = useRef(new Map<string, Notice>());
  const shownFailure = useRef<Notice | null>(null);
  /** Shows the list's failure, else the newest job's still held, and does nothing while that is what is shown. */
  function publishFailure() {
    for (const id of pollFailures.current.keys()) if (!activeJobsRef.current.has(id)) pollFailures.current.delete(id);
    const newest = [...pollFailures.current.values()].pop() ?? null;
    const next = listFailure.current ?? newest;
    if (JSON.stringify(next) === JSON.stringify(shownFailure.current)) return;
    shownFailure.current = next;
    setReadFailureState(next);
  }
  const activeJobsRef = useRef(new Map<string, Job>());
  const deletedIds = useRef(new Set<string>());
  const settledCallback = useRef(onJobSettled);
  settledCallback.current = onJobSettled;
  const deletedCallback = useRef(onJobDeleted);
  deletedCallback.current = onJobDeleted;
  const filedCallback = useRef(onImageFiled);
  filedCallback.current = onImageFiled;
  const settledJobIds = useRef(new Set<string>());

  /** Takes in one read of each job and publishes the list once, and only if a read changed it. */
  function receiveJobs(updates: readonly Job[]) {
    let changed = false;
    for (const updated of updates) if (takeJob(updated)) changed = true;
    if (changed) setActiveJobs([...activeJobsRef.current.values()]);
    publishFailure();
  }

  /** A read of one job that worked: whatever its own poll failed with is over. */
  function receiveJob(updated: Job) {
    pollFailures.current.delete(updated.id);
    receiveJobs([updated]);
  }

  /** Whether the read changed the list of active jobs. */
  function takeJob(updated: Job): boolean {
    if (deletedIds.current.has(updated.id)) return false;
    if (isTerminal(updated.state)) {
      const wasHeld = activeJobsRef.current.delete(updated.id);
      if (!settledJobIds.current.has(updated.id)) {
        settledJobIds.current.add(updated.id);
        settledCallback.current?.(updated);
        if (updated.state === "succeeded") {
          for (const albumId of updated.album_ids ?? []) {
            for (const image of updated.images) filedCallback.current?.({ albumId, job: updated, index: image.index });
          }
        }
      }
      return wasHeld;
    }
    const held = activeJobsRef.current.get(updated.id);
    // A read that shows nothing new keeps the job held, so the queue's rows are not rendered again for it.
    if (held !== undefined && sameQueuedJob(held, updated)) return false;
    activeJobsRef.current.set(updated.id, updated);
    return true;
  }

  /**
   * Restores the active jobs and then reads them every 2 s until the panel unmounts. The panel runs it
   * from an effect and returns what it returns, so the effect keeps its place among the panel's own.
   */
  function startPolling(forgetDeletedJob: (id: string) => void): () => void {
    let mounted = true;
    mountedRef.current = true;
    const inFlight = new Set<string>();
    // The restore is a read of the active list too, so no tick starts another while it runs; a job
    // submitted meanwhile is read on its own until then. One that failed is tried again on each tick, until it works.
    let restoring = false;
    let restored = false;
    let listing = false;
    function restore() {
      restoring = true;
      void listActiveJobs().then((jobs) => {
        if (!mounted) return;
        restored = true;
        listFailure.current = null;
        receiveJobs(jobs.filter((job) => !isTerminal(job.state) && !activeJobsRef.current.has(job.id)
          && !settledJobIds.current.has(job.id)));
      }).catch((error: unknown) => {
        if (!mounted) return;
        listFailure.current = readFailureNotice(error);
        publishFailure();
      }).finally(() => { restoring = false; });
    }
    restore();
    function poll(id: string) {
      if (inFlight.has(id)) return;
      inFlight.add(id);
      void getJob(id).then((updated) => {
        if (mounted) receiveJob(updated);
      }).catch((error: unknown) => {
        if (!mounted || deletedIds.current.has(id)) return;
        // A job gone from the api is reported as deleted, as a cancelled one is, so the gallery drops it too.
        if (error instanceof ApiError && error.status === 404) {
          pollFailures.current.delete(id);
          forgetDeletedJob(id);
        } else {
          pollFailures.current.set(id, readFailureNotice(error));
        }
        publishFailure();
      }).finally(() => inFlight.delete(id));
    }
    // One read of the active list per tick updates every job it lists, so ComfyUI's queue is read once per
    // page instead of once per job. A job the list leaves out has settled or is gone, and only its own
    // read tells which. Jobs the panel does not hold are left to the restore, as before.
    const timer = window.setInterval(() => {
      if (restoring || !restored) {
        for (const id of activeJobsRef.current.keys()) poll(id);
        if (!restoring) restore();
        return;
      }
      if (activeJobsRef.current.size === 0) {
        // With no job held there is nothing a failed read could have left out, so its line is over.
        listFailure.current = null;
        publishFailure();
        return;
      }
      if (listing) return;
      listing = true;
      const heldIds = [...activeJobsRef.current.keys()];
      void listActiveJobs().then((jobs) => {
        if (!mounted) return;
        listFailure.current = null;
        const listed = new Set<string>();
        const reads: Job[] = [];
        for (const updated of jobs) {
          const held = activeJobsRef.current.get(updated.id);
          if (held === undefined) continue;
          listed.add(updated.id);
          pollFailures.current.delete(updated.id);
          // ComfyUI never puts a started prompt back in its queue, so a list read before another
          // read saw the job start does not move it back to queued.
          if (!(held.state === "running" && updated.state === "queued")) reads.push(updated);
        }
        receiveJobs(reads);
        for (const id of heldIds) if (!listed.has(id) && activeJobsRef.current.has(id)) poll(id);
      }, (error: unknown) => {
        if (!mounted) return;
        listFailure.current = readFailureNotice(error);
        publishFailure();
      }).finally(() => { listing = false; });
    }, 2000);
    return () => {
      mounted = false;
      mountedRef.current = false;
      window.clearInterval(timer);
    };
  }

  return { activeJobs, readFailure, setActiveJobs, activeJobsRef, deletedIds, deletedCallback, receiveJob, startPolling };
}
