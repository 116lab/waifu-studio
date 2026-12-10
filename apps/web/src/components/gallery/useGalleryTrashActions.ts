import { useState, type Dispatch, type SetStateAction } from "react";
import { ApiError, batchJobs, emptyTrash as emptyTrashChunk, JOB_BATCH_SIZE, type Job, type JobBatchAction, type JobBatchItem, type TrashSummary } from "../../api/client";
import type { Notice } from "../../i18n/index";
import { EMPTY_TRASH_IDLE_LIMIT, type TileFocus } from "./galleryKeys";
import { requestError } from "../requestError";

/** An action from a tile's menu leaves the selection as it is; the selection bar's clears it. */
export type ActionScope = { keepSelection?: boolean };
export type Confirmation = { kind: "permanent" | "empty"; ids: string[]; count: number; fromTile?: TileFocus };
export type Progress = { label: Notice; done: number; total: number };

/**
 * The gallery's trash actions: moving jobs to the trash, restoring, deleting for good and emptying it, each
 * sent as batches under one progress line, and the confirmation that guards a permanent delete. They report
 * through the gallery's own handlers, which the gallery passes in, since what a move or a delete takes off
 * the lists, the selection and the toast is the gallery's.
 */
export function useGalleryTrashActions({
  albumId, isTrashView, isUnfiledView, isFavoritesView, summary, jobsRef, viewRef, paging, setOperationMessage, setSkippedJobs, setFocusAfter,
  reportErrors, notifyJobsDeleted, handleTrashed, handleRestored, handlePermanentlyDeleted, showUndoToast,
  refreshAlbums, refreshTrashSummary, clearGallerySelection, selectedJobIds,
}: {
  albumId: string | null;
  isTrashView: boolean;
  isUnfiledView: boolean;
  isFavoritesView: boolean;
  summary: TrashSummary | null;
  jobsRef: { current: Job[] };
  viewRef: { current: { isTrashView: boolean } };
  paging: { markEmpty: () => void };
  setOperationMessage: Dispatch<SetStateAction<Notice | null>>;
  setSkippedJobs: Dispatch<SetStateAction<number>>;
  setFocusAfter: Dispatch<SetStateAction<TileFocus | null>>;
  reportErrors: (notices: Notice[]) => void;
  notifyJobsDeleted: (jobIds: string[]) => void;
  handleTrashed: (jobs: Job[]) => void;
  handleRestored: (jobs: Job[]) => void;
  handlePermanentlyDeleted: (deleted: string[], restored?: string[]) => void;
  showUndoToast: (shown: { ids?: string[]; wholeJobs?: boolean }) => void;
  refreshAlbums: () => void;
  refreshTrashSummary: () => void;
  clearGallerySelection: () => void;
  selectedJobIds: () => string[];
}) {
  const [confirmation, setConfirmation] = useState<Confirmation | null>(null);
  const [progress, setProgress] = useState<Progress | null>(null);
  const busy = progress !== null;

  /** A job a batch answered with an error code, reported as its single route's error was. */
  function batchFailure(result: Pick<JobBatchItem, "id" | "status">): Notice {
    const status = result.status === "job_not_found" ? 404 : result.status === "internal_error" ? 500 : 409;
    return { key: "gallery.error.job", params: { job: result.id, error: requestError(new ApiError(status, [], result.status)) } };
  }

  /**
   * Sends a batch action for `ids`, JOB_BATCH_SIZE of them a request, so the gallery updates once a
   * request: `onChunk` takes a request's results and answers the failures among them. A request that
   * fails reports each of its jobs with its error, as a failed request for one job did, and the next
   * request still goes. With a `label` the progress counts each request's jobs and the failures show
   * as they come; every failure is also answered.
   */
  async function runBatch(action: JobBatchAction, ids: string[], label: Notice | null, onChunk: (results: JobBatchItem[]) => Notice[]): Promise<Notice[]> {
    const failures: Notice[] = [];
    if (label) setProgress({ label, done: 0, total: ids.length });
    for (let start = 0; start < ids.length; start += JOB_BATCH_SIZE) {
      const chunk = ids.slice(start, start + JOB_BATCH_SIZE);
      let chunkFailures: Notice[];
      try { chunkFailures = onChunk(await batchJobs(action, chunk)); }
      catch (error) {
        const notice = requestError(error);
        chunkFailures = chunk.map(id => ({ key: "gallery.error.job", params: { job: id, error: notice } }));
      }
      failures.push(...chunkFailures);
      if (label) {
        if (chunkFailures.length > 0) reportErrors(chunkFailures);
        setProgress({ label, done: Math.min(ids.length, start + chunk.length), total: ids.length });
      }
    }
    return failures;
  }

  async function moveJobsToTrash(ids: string[], { keepSelection = false }: ActionScope = {}) {
    if (busy || ids.length === 0) return;
    const fromAlbum = albumId !== null || isUnfiledView || isFavoritesView;
    setOperationMessage(null);
    const moved: string[] = []; let skipped = 0;
    await runBatch("trash", ids, { key: "gallery.progress.trashing" }, results => {
      const trashed: Job[] = [];
      const failures: Notice[] = [];
      for (const result of results) {
        if (result.status === "ok" && result.job) { trashed.push(result.job); moved.push(result.id); }
        else if (result.status === "job_active") skipped++;
        else failures.push(batchFailure(result));
      }
      handleTrashed(trashed);
      return failures;
    });
    setProgress(null);
    if (moved.length > 0) { refreshAlbums(); refreshTrashSummary(); }
    // Jobs left where they were stay told until dismissed, as errors do. What went is said by the toast, which
    // says so where a job went whole although the user chose an image of it.
    if (skipped) setSkippedJobs(current => current + skipped);
    showUndoToast({ ids: moved, wholeJobs: fromAlbum });
    if (!keepSelection) clearGallerySelection();
  }

  function moveSelectedToTrash() {
    return moveJobsToTrash(selectedJobIds());
  }

  async function restoreJobs(ids: string[], { keepSelection = false }: ActionScope = {}) {
    if (busy || ids.length === 0) return;
    setOperationMessage(null);
    let restored = 0;
    await runBatch("restore", ids, { key: "gallery.progress.restoring" }, results => {
      const jobs = results.flatMap(result => result.status === "ok" && result.job ? [result.job] : []);
      restored += jobs.length;
      handleRestored(jobs);
      return results.filter(result => result.status !== "ok").map(batchFailure);
    });
    setProgress(null);
    if (restored > 0) { refreshAlbums(); refreshTrashSummary(); }
    if (!keepSelection) clearGallerySelection();
  }

  function restoreSelected() {
    return restoreJobs(selectedJobIds());
  }

  /**
   * Every delete is guarded as only_if_trashed is: a job deleted elsewhere (`job_not_found`) or
   * restored elsewhere (`job_not_trashed`) leaves Trash and is said to be already gone.
   */
  async function deletePermanently(ids: string[]) {
    setOperationMessage(null);
    let raced = false;
    await runBatch("delete", ids, { key: "gallery.progress.deleting" }, results => {
      const deleted = results.filter(result => result.status === "ok").map(result => result.id);
      const gone = results.filter(result => result.status === "job_not_found").map(result => result.id);
      const restored = results.filter(result => result.status === "job_not_trashed").map(result => result.id);
      handlePermanentlyDeleted([...deleted, ...gone], restored);
      notifyJobsDeleted(deleted);
      if (gone.length + restored.length > 0) raced = true;
      return results.filter(result => result.status === "job_active" || result.status === "internal_error").map(batchFailure);
    });
    if (raced) setOperationMessage({ key: "gallery.message.alreadyGone" });
    setProgress(null); refreshAlbums(); refreshTrashSummary();
  }

  /**
   * Empties the trash JOB_BATCH_SIZE jobs a request, the most recently trashed first, so the progress
   * and the Trash list follow each request, and goes on while the trash holds jobs. A job the api
   * could not delete is reported once and stays. Requests that delete nothing EMPTY_TRASH_IDLE_LIMIT
   * times in a row, as when the jobs left cannot be deleted, stop it and say how many are left. Once
   * the trash is empty, a job the list still shows was deleted or restored elsewhere, and is said to
   * be already gone. A failed request stops it.
   */
  async function emptyTrash() {
    setOperationMessage(null);
    const total = summary?.count ?? 0;
    const shown = isTrashView ? jobsRef.current.map(job => job.id) : [];
    const deleted = new Set<string>();
    const reported = new Set<string>();
    let done = 0; let emptied = false; let idle = 0;
    setProgress({ label: { key: "gallery.progress.emptying" }, done, total });
    for (;;) {
      let result;
      try { result = await emptyTrashChunk(JOB_BATCH_SIZE); }
      catch (error) { reportErrors([{ key: "gallery.error.emptyTrash", params: { error: requestError(error) } }]); break; }
      handlePermanentlyDeleted(result.ids);
      notifyJobsDeleted(result.ids);
      for (const id of result.ids) deleted.add(id);
      const failures = result.failed.filter(id => !reported.has(id));
      for (const id of failures) reported.add(id);
      if (failures.length > 0) reportErrors(failures.map(id => batchFailure({ id, status: "internal_error" })));
      done += result.deleted;
      setProgress({ label: { key: "gallery.progress.emptying" }, done, total: Math.max(total, done + result.remaining) });
      emptied = result.remaining === 0;
      if (emptied) break;
      idle = result.deleted === 0 ? idle + 1 : 0;
      if (idle === EMPTY_TRASH_IDLE_LIMIT) {
        const left = result.remaining;
        reportErrors([{ key: "gallery.error.emptyTrashStalled", params: { count: left } }]);
        break;
      }
    }
    const raced = emptied ? shown.filter(id => !deleted.has(id)) : [];
    if (raced.length > 0) {
      handlePermanentlyDeleted([], raced);
      setOperationMessage({ key: "gallery.message.alreadyGone" });
    }
    if (emptied && viewRef.current.isTrashView) paging.markEmpty();
    setProgress(null); refreshAlbums(); refreshTrashSummary();
  }

  async function confirmPermanentAction() {
    const current = confirmation; setConfirmation(null);
    if (!current) return;
    if (current.kind === "empty") await emptyTrash();
    else await deletePermanently(current.ids);
    if (current.fromTile) setFocusAfter(current.fromTile);
    else clearGallerySelection();
  }

  function cancelConfirmation() {
    if (busy) return;
    if (confirmation?.fromTile) setFocusAfter(confirmation.fromTile);
    setConfirmation(null);
  }

  return {
    confirmation, setConfirmation, progress, setProgress, batchFailure, runBatch, moveJobsToTrash, moveSelectedToTrash,
    restoreJobs, restoreSelected, deletePermanently, confirmPermanentAction, cancelConfirmation,
  };
}
