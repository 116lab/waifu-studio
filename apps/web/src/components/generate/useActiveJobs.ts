import { useRef, useState, type Dispatch, type RefObject, type SetStateAction } from "react";
import { ApiError, addAlbumItem, getJob, type Job } from "../../api/client";
import type { Notice } from "../../i18n";
import { listActiveJobs } from "../activeJobs";
import type { FiledImage } from "../GeneratePanel";
import { errorMessages, isTerminal } from "./submitHelpers";

type ActiveJobsOptions = {
  /** Whether the panel is mounted; the panel owns it, since its submit and restore read it too. */
  mountedRef: RefObject<boolean>;
  setErrors: Dispatch<SetStateAction<Notice[]>>;
  onJobSettled?: (job: Job) => void;
  onJobDeleted?: (id: string) => void;
  onImageFiled?: (image: FiledImage) => void;
};

/** Whether a read of a queued or running job shows what the queue's rows and tiles show of it, and nothing newer. */
function sameQueuedJob(held: Job, read: Job): boolean {
  return held.state === read.state && held.updated_at === read.updated_at && held.preset === read.preset;
}

/**
 * The jobs the panel follows until they settle, which feed the top bar's queue popover, with the ids it
 * has been told are deleted and the albums each job's images go to when it succeeds.
 */
export function useActiveJobs({ mountedRef, setErrors, onJobSettled, onJobDeleted, onImageFiled }: ActiveJobsOptions) {
  const [activeJobs, setActiveJobs] = useState<Job[]>([]);
  const activeJobsRef = useRef(new Map<string, Job>());
  const deletedIds = useRef(new Set<string>());
  const settledCallback = useRef(onJobSettled);
  settledCallback.current = onJobSettled;
  const deletedCallback = useRef(onJobDeleted);
  deletedCallback.current = onJobDeleted;
  const filedCallback = useRef(onImageFiled);
  filedCallback.current = onImageFiled;
  const settledJobIds = useRef(new Set<string>());
  const jobTargetAlbumsRef = useRef<Map<string, string[]>>(new Map());

  /** Takes in one read of each job and publishes the list once, and only if a read changed it. */
  function receiveJobs(updates: readonly Job[]) {
    let changed = false;
    for (const updated of updates) if (takeJob(updated)) changed = true;
    if (changed) setActiveJobs([...activeJobsRef.current.values()]);
  }

  function receiveJob(updated: Job) {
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
        const targetAlbumIds = jobTargetAlbumsRef.current.get(updated.id);
        jobTargetAlbumsRef.current.delete(updated.id);
        if (updated.state === "succeeded" && targetAlbumIds) {
          for (const albumId of targetAlbumIds) {
            for (const image of updated.images) {
              void addAlbumItem(albumId, updated.id, image.index).then(() => {
                if (mountedRef.current) filedCallback.current?.({ albumId, job: updated, index: image.index });
              }, (err: unknown) => {
                if (mountedRef.current) setErrors((prev) => [...prev, ...errorMessages(err)]);
              });
            }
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
    // submitted meanwhile is read on its own until then.
    let restoring = true;
    let listing = false;
    void listActiveJobs().then((jobs) => {
      if (!mounted) return;
      receiveJobs(jobs.filter((restored) => !isTerminal(restored.state) && !activeJobsRef.current.has(restored.id)
        && !settledJobIds.current.has(restored.id)));
    }).catch((error: unknown) => {
      if (mounted) setErrors(errorMessages(error));
    }).finally(() => { restoring = false; });
    function poll(id: string) {
      if (inFlight.has(id)) return;
      inFlight.add(id);
      void getJob(id).then((updated) => {
        if (mounted) receiveJob(updated);
      }).catch((error: unknown) => {
        if (!mounted || deletedIds.current.has(id)) return;
        // A job gone from the api is reported as deleted, as a cancelled one is, so the gallery drops it too.
        if (error instanceof ApiError && error.status === 404) forgetDeletedJob(id);
        setErrors(errorMessages(error));
      }).finally(() => inFlight.delete(id));
    }
    // One read of the active list per tick updates every job it lists, so ComfyUI's queue is read once per
    // page instead of once per job. A job the list leaves out has settled or is gone, and only its own
    // read tells which. Jobs the panel does not hold are left to the restore, as before.
    const timer = window.setInterval(() => {
      if (restoring) {
        for (const id of activeJobsRef.current.keys()) poll(id);
        return;
      }
      if (listing || activeJobsRef.current.size === 0) return;
      listing = true;
      const heldIds = [...activeJobsRef.current.keys()];
      void listActiveJobs().then((jobs) => {
        if (!mounted) return;
        const listed = new Set<string>();
        const reads: Job[] = [];
        for (const updated of jobs) {
          const held = activeJobsRef.current.get(updated.id);
          if (held === undefined) continue;
          listed.add(updated.id);
          // ComfyUI never puts a started prompt back in its queue, so a list read before another
          // read saw the job start does not move it back to queued.
          if (!(held.state === "running" && updated.state === "queued")) reads.push(updated);
        }
        receiveJobs(reads);
        for (const id of heldIds) if (!listed.has(id) && activeJobsRef.current.has(id)) poll(id);
      }, (error: unknown) => {
        if (mounted) setErrors(errorMessages(error));
      }).finally(() => { listing = false; });
    }, 2000);
    return () => {
      mounted = false;
      mountedRef.current = false;
      window.clearInterval(timer);
    };
  }

  return { activeJobs, setActiveJobs, activeJobsRef, deletedIds, deletedCallback, jobTargetAlbumsRef, receiveJob, startPolling };
}
