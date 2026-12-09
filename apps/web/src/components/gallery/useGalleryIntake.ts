import { useRef, type Dispatch, type MutableRefObject, type SetStateAction } from "react";
import { addAlbumItem, type Album, type AlbumItem, type FavoriteItem, type Job } from "../../api/client";
import type { Notice } from "../../i18n";
import { NO_FILTERS, tileJobId, type ImageTarget } from "../galleryKeys";
import { useLogReader, type JobLog } from "../jobs/jobLog";
import type { FiledImage } from "../jobs/FiledImage";
import { requestError } from "../requestError";

/** What the gallery's own state gives its intake of what the rest of the app reports: refs and setters, read as they stand when a report arrives. */
export interface GalleryIntake {
  deletedIds: MutableRefObject<Set<string>>;
  trashedIds: MutableRefObject<Set<string>>;
  jobsSetterRef: MutableRefObject<Dispatch<SetStateAction<Job[]>>>;
  favoritesSetterRef: MutableRefObject<Dispatch<SetStateAction<FavoriteItem[]>>>;
  selectedKeysSetterRef: MutableRefObject<Dispatch<SetStateAction<Set<string>>>>;
  setItems: Dispatch<SetStateAction<AlbumItem[]>>;
  scheduleAlbumRefresh: () => void;
}

/** Jobs the generate panel's queue cancelled and deleted leave every list, the selection, Favorites and the viewer. */
export function useQueueDeletedIntake(
  queueDeletedJobIds: JobLog<string> | undefined,
  { deletedIds, jobsSetterRef, favoritesSetterRef, selectedKeysSetterRef, setItems, scheduleAlbumRefresh, removeJobFromViewer }:
    Omit<GalleryIntake, "trashedIds"> & { removeJobFromViewer: (jobId: string) => void },
) {
  useLogReader(queueDeletedJobIds, jobIds => {
    const ids = new Set(jobIds);
    for (const id of ids) deletedIds.current.add(id);
    jobsSetterRef.current(current => current.filter(job => !ids.has(job.id)));
    setItems(current => current.filter(item => !ids.has(item.job_id)));
    favoritesSetterRef.current(current => current.filter(item => !ids.has(item.job_id)));
    selectedKeysSetterRef.current(current => new Set([...current].filter(key => !ids.has(tileJobId(key)))));
    for (const id of ids) removeJobFromViewer(id);
    scheduleAlbumRefresh();
  });

}

interface SettledIntake extends GalleryIntake {
  settledJobs: JobLog<Job> | undefined;
  filedImages: JobLog<FiledImage> | undefined;
  viewRef: MutableRefObject<{ albumId: string | null; isTrashView: boolean; isUnfiledView: boolean; isFavoritesView: boolean }>;
  /** The job list now loaded: Trash, Unfiled or All jobs, and its filters, as JSON. */
  listRef: MutableRefObject<string>;
  filtersKeyRef: MutableRefObject<string>;
  autoAddAlbumRef: MutableRefObject<Album | null>;
  /** The empty Favorites shows the newest images; a settled job with images is one. */
  placeRecent: (job: Job) => void;
  placeJob: (job: Job) => void;
  scheduleListRefresh: () => void;
  scheduleItemsRefresh: () => void;
  setProgress: (progress: { label: Notice; done: number; total: number } | null) => void;
  setOperationMessage: Dispatch<SetStateAction<Notice | null>>;
  reportErrors: (notices: Notice[]) => void;
  dropFiled: (filed: ImageTarget[]) => void;
}

/**
 * What the generate panel reports as it settles jobs and files their images: a settled job joins the lists in
 * place and, with auto-add on, is filed into the album shown; a filed image shows in the album that holds it.
 */
export function useGalleryIntake({
  settledJobs, filedImages, deletedIds, trashedIds, viewRef, listRef, filtersKeyRef, autoAddAlbumRef, jobsSetterRef, setItems, placeRecent, placeJob,
  scheduleAlbumRefresh, scheduleListRefresh, scheduleItemsRefresh, setProgress, setOperationMessage, reportErrors, dropFiled,
}: SettledIntake) {
  const seenAutoAddJobs = useRef(new Set<string>());
  // Settled jobs waiting for auto-add, and the run taking them one after another, with its counts.
  const autoAddQueue = useRef<{ target: Album; job: Job }[]>([]);
  const autoAddRun = useRef<{ album: string; done: number; taken: number } | null>(null);

  /**
   * A settled job joins the job list in place, with no request: All jobs puts it at its place, and
   * Unfiled, where all images of a new job are unfiled, a succeeded job with images. Trash never
   * holds a job that has just settled, and Favorites none that has no mark. Only the api can tell
   * whether a searched list holds the job, so a searched All jobs or Unfiled reloads its first page,
   * once for a burst of settled jobs; a searched All jobs that already lists the job, as the queued
   * or running copy it holds, puts the settled job in that copy's place at once.
   */
  function placeSettledJob(job: Job) {
    if (deletedIds.current.has(job.id) || trashedIds.current.has(job.id) || job.trashed_at !== null) return;
    // The empty Favorites shows the newest images, which this job now is.
    if (job.state === "succeeded" && job.images.length > 0) placeRecent(job);
    const [trash, unfiled] = JSON.parse(listRef.current) as [boolean, boolean, string];
    if (trash) return;
    if (filtersKeyRef.current !== NO_FILTERS) {
      if (!unfiled) jobsSetterRef.current(current => current.some(value => value.id === job.id) ? current.map(value => value.id === job.id ? job : value) : current);
      scheduleListRefresh();
      return;
    }
    if (!unfiled) placeJob(job);
    else if (job.state === "succeeded" && job.images.length > 0) placeJob({ ...job, unfiled_indexes: job.images.map(image => image.index) });
  }

  /**
   * Images just added to an album: the album, while it is shown without a search, lists them first at
   * once, as the api lists the newest first; a searched album reloads its items, once for a burst, as
   * only the api can tell whether they match; Unfiled lets them go. The album list is refreshed later.
   */
  function showFiled(albumId: string, job: Job, indexes: number[]) {
    if (indexes.length === 0 || deletedIds.current.has(job.id) || trashedIds.current.has(job.id)) return;
    dropFiled(indexes.map(imageIndex => ({ jobId: job.id, imageIndex })));
    const view = viewRef.current;
    if (view.albumId !== albumId || view.isTrashView) return;
    if (filtersKeyRef.current !== NO_FILTERS) {
      scheduleItemsRefresh();
      return;
    }
    const addedAt = new Date().toISOString();
    setItems(current => {
      const fresh = job.images.filter(image => indexes.includes(image.index) && !current.some(item => item.job_id === job.id && item.image_index === image.index))
        .map(image => ({
          job_id: job.id, image_index: image.index, url: image.url, thumbnail_url: image.thumbnail_url,
          width: image.width, height: image.height, favorite: image.favorite, added_at: addedAt,
        }));
      // Added one after another, so the last added comes first.
      return fresh.length === 0 ? current : [...fresh.reverse(), ...current];
    });
  }

  /**
   * Auto-add files a settled job's images into the album shown, one request per image, as the api has
   * no batch add. Jobs that settle together wait their turn in one queue, so a burst sends its images
   * one after another under one progress line, which counts every image waiting, and keeps every
   * failure of the burst on screen.
   */
  function autoAdd(settledJob: Job) {
    if (settledJob.state !== "succeeded" || seenAutoAddJobs.current.has(settledJob.id)) return;
    seenAutoAddJobs.current.add(settledJob.id);
    const target = autoAddAlbumRef.current;
    const view = viewRef.current;
    if (!target || view.albumId !== target.id || view.isTrashView || view.isUnfiledView) return;
    autoAddQueue.current.push({ target, job: settledJob });
    if (autoAddRun.current) showAutoAddProgress();
    else void runAutoAdds();
  }

  /** The burst's one progress line: the images sent so far of every image the queue has taken or waits to send. */
  function showAutoAddProgress() {
    const run = autoAddRun.current;
    if (!run) return;
    const waiting = autoAddQueue.current.reduce((count, entry) => count + entry.job.images.length, 0);
    setProgress({ label: { key: "gallery.progress.adding", params: { album: run.album } }, done: run.done, total: run.taken + waiting });
  }

  async function runAutoAdds() {
    const errors: Notice[] = [];
    const run = { album: "", done: 0, taken: 0 };
    autoAddRun.current = run;
    setOperationMessage(null);
    try {
      for (let next = autoAddQueue.current.shift(); next !== undefined; next = autoAddQueue.current.shift()) {
        const { target, job } = next;
        run.album = target.name;
        run.taken += job.images.length;
        showAutoAddProgress();
        const added: number[] = [];
        for (const image of job.images) {
          try {
            await addAlbumItem(target.id, job.id, image.index);
            added.push(image.index);
          } catch (failure) {
            errors.push({ key: "gallery.error.image", params: { job: job.id, image: image.index + 1, error: requestError(failure, "albums.requestFailed") } });
            reportErrors([errors[errors.length - 1]!]);
          }
          run.done += 1;
          showAutoAddProgress();
        }
        setOperationMessage({ key: "gallery.message.addedTo", params: { album: target.name } });
        showFiled(target.id, job, added);
      }
    } finally {
      autoAddRun.current = null;
      setProgress(null);
      // One album list read for the whole burst, however long its requests take.
      scheduleAlbumRefresh();
    }
  }

  useLogReader(settledJobs, settled => {
    for (const job of settled) placeSettledJob(job);
    for (const job of settled) autoAdd(job);
    // An auto-add burst under way reads the album list when it drains, for these jobs too.
    if (!autoAddRun.current) scheduleAlbumRefresh();
  });
  useLogReader(filedImages, filed => {
    for (const image of filed) showFiled(image.albumId, image.job, [image.index]);
    scheduleAlbumRefresh();
  });
}
