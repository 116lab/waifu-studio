import { useCallback, useEffect, useRef, useState, type Dispatch, type SetStateAction } from "react";
import { ApiError, getJob, listJobs, type AlbumItem, type GalleryFilters, type Job } from "../../api/client";
import type { Notice } from "../../i18n/index";
import { requestError } from "../requestError";

// The API pages All jobs by created_at and Trash by trashed_at, both newest first, so the loaded list
// must keep the same order or the last loaded job is not a valid cursor.
function position(job: Job, isTrashView: boolean): number {
  return Date.parse(isTrashView ? job.trashed_at ?? job.created_at : job.created_at);
}

function newestFirst(jobs: Job[], isTrashView: boolean): Job[] {
  return [...jobs].sort((left, right) => position(right, isTrashView) - position(left, isTrashView));
}

// The error's own text, or “Unable to load jobs.” when it has none, as requestError decides.
function loadErrorMessage(error: unknown): Notice {
  return requestError(error, "gallery.loadJobsFailed");
}

type GalleryJobPagesOptions = {
  // Reloads the first page alone, as a settled job asks of a list it cannot place the job in itself.
  listToken?: number;
  reloadToken: number;
  setReloadToken: Dispatch<SetStateAction<number>>;
  jobsRef: { current: Job[] };
  deletedIds: { current: Set<string> };
  trashedIds: { current: Set<string> };
  isTrashView: boolean;
  // Unfiled lists the live jobs that have an image in no album; never with Trash, which the api refuses.
  isUnfiledView: boolean;
  filters: GalleryFilters;
  // Changes exactly when `filters` does, so the list reloads from its first page.
  filterKey: string;
  setItems: Dispatch<SetStateAction<AlbumItem[]>>;
  // Called as a load of a later page, automatic or clicked, starts, before any of its state changes.
  onLoadStart?: () => void;
  // Called as a load of the first page starts, by a change of list or search, a refresh or a reload.
  onFirstPageStart?: () => void;
  // Whether the list is wanted: a view that shows none, as Favorites, asks for nothing, and turning All's list on
  // again with nothing changed since keeps the pages loaded, so a round trip reloads nothing; Unfiled and Trash
  // are read again, as what is done in other views changes them.
  enabled?: boolean;
};

export function useGalleryJobPages({
  listToken,
  reloadToken,
  setReloadToken,
  jobsRef,
  deletedIds,
  trashedIds,
  isTrashView,
  isUnfiledView,
  filters,
  filterKey,
  setItems,
  onLoadStart,
  onFirstPageStart,
  enabled = true,
}: GalleryJobPagesOptions) {
  const [hasMore, setHasMore] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [jobs, setJobs] = useState<Job[]>([]);
  const [error, setError] = useState<Notice | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadedStamp, setLoadedStamp] = useState<string | null>(null);
  // Set when a load fails, so the end of the grid does not load again by itself against a failing
  // api; Load more, Refresh or another list clears it.
  const [autoLoadPaused, setAutoLoadPaused] = useState(false);
  // Counts the loads of later pages that have ended: settled, or ended by a refresh or another list.
  const [loadsEnded, setLoadsEnded] = useState(0);
  const pageVersion = useRef(0);
  // Which list is loaded: Trash, Unfiled or All jobs, and the filters it was loaded with.
  const listKey = JSON.stringify([isTrashView, isUnfiledView && !isTrashView, filterKey]);
  const requestStamp = JSON.stringify([listToken, reloadToken, listKey]);
  const previousList = useRef(listKey);
  const query = { ...filters, ...(isTrashView ? { trashed: true } : isUnfiledView ? { unfiled: true } : {}) };

  jobsRef.current = jobs;
  // What the pages shown were read for, so a list turned on again unchanged is not read again.
  const readFor = useRef<string | null>(null);

  useEffect(() => {
    if (!enabled) return;
    const stamp = requestStamp;
    // Only All's list can be kept for a round trip: Unfiled and Trash are changed by what is done in other views,
    // as an image filed or a job moved to the trash from Favorites, which are applied to the list only while it shows.
    if (readFor.current === stamp && !isTrashView && !isUnfiledView) return;
    readFor.current = stamp;
    let active = true;
    let settled = false;
    pageVersion.current += 1;
    // Another list starts from its first page; a refresh of the same list keeps the pages loaded.
    if (previousList.current !== listKey) {
      previousList.current = listKey;
      jobsRef.current = [];
      setJobs([]);
      setHasMore(false);
      setAutoLoadPaused(false);
    }
    setLoadingMore(false);
    setLoadsEnded(value => value + 1);
    setLoading(true);
    setError(null);
    onFirstPageStart?.();

    void listJobs({ limit: 24, ...query })
      .then((loadedJobs) => {
        if (active) {
          setLoadedStamp(stamp);
          const current = jobsRef.current;
          const visible = (job: Job) => !deletedIds.current.has(job.id) &&
            (isTrashView || !trashedIds.current.has(job.id));
          const head = loadedJobs.filter(visible);
          const oldest = loadedJobs.at(-1);
          const boundary = current.findIndex(job => job.id === oldest?.id);
          const headIds = new Set(loadedJobs.map(job => job.id));
          const tail = loadedJobs.length === 24 && oldest
            ? current.filter((job, index) => !headIds.has(job.id) && visible(job) &&
              (boundary >= 0 ? index > boundary : position(job, isTrashView) < position(oldest, isTrashView)))
            : [];
          if (tail.length === 0) setHasMore(loadedJobs.length === 24);
          setJobs(newestFirst([...head, ...tail], isTrashView));
        }
      })
      .catch((requestError: unknown) => {
        if (active) {
          setError(loadErrorMessage(requestError));
          setAutoLoadPaused(true);
        }
      })
      .finally(() => {
        if (active) {
          settled = true;
          setLoading(false);
        }
      });

    return () => {
      active = false;
      // A read that did not finish leaves nothing to keep.
      if (!settled) readFor.current = null;
    };
  }, [listToken, reloadToken, listKey, enabled]);

  const hasMoreRef = useRef(hasMore);
  hasMoreRef.current = hasMore;
  /**
   * Puts a job in the loaded list at its place in the api's order, in place of its earlier copy if
   * the list holds one. A job older than the last one loaded, while more remain, belongs to a later
   * page, which brings it.
   */
  const placeJob = useCallback((job: Job) => {
    setJobs(current => {
      const at = current.findIndex(value => value.id === job.id);
      if (at >= 0) return current.map((value, index) => index === at ? job : value);
      const oldest = current.at(-1);
      if (hasMoreRef.current && oldest && position(job, isTrashView) < position(oldest, isTrashView)) return current;
      return newestFirst([job, ...current], isTrashView);
    });
  }, [isTrashView]);

  // The list is known to hold nothing more, as Trash once emptied: no later page is asked for.
  const markEmpty = useCallback(() => {
    setJobs([]);
    setHasMore(false);
  }, []);

  // Load more and the automatic load at the end of the grid share this one load and its guard; only
  // the user's Load more lifts a pause left by a failed load.
  async function loadNextPage(automatic: boolean) {
    if (loadingMore || loading) return;
    const version = pageVersion.current;
    onLoadStart?.();
    if (!automatic) setAutoLoadPaused(false);
    setLoadingMore(true);
    setError(null);
    const fail = (failure: unknown) => {
      setError(loadErrorMessage(failure));
      setAutoLoadPaused(true);
    };
    const attempts = jobsRef.current.length;
    try {
      for (let attempt = 0; attempt < attempts; attempt++) {
        const before = jobsRef.current.at(-1)?.id;
        if (before === undefined) break;
        try {
          const page = await listJobs({ limit: 24, before, ...query });
          if (version !== pageVersion.current) return;
          setHasMore(page.length === 24);
          setJobs(current => {
            const ids = new Set(current.map(job => job.id));
            return newestFirst([...current, ...page.filter(job => !ids.has(job.id) && !deletedIds.current.has(job.id) &&
              (isTrashView || !trashedIds.current.has(job.id)))], isTrashView);
          });
          return;
        } catch (requestError) {
          if (version !== pageVersion.current) return;
          if (!(requestError instanceof ApiError && requestError.status === 404)) {
            fail(requestError);
            return;
          }
          try {
            const missingCursor = await getJob(before);
            if (missingCursor.trashed_at !== null) trashedIds.current.add(before);
            else trashedIds.current.delete(before);
          } catch (lookupError) {
            if (lookupError instanceof ApiError && lookupError.status === 404) deletedIds.current.add(before);
            else {
              fail(lookupError);
              return;
            }
          }
          if (version !== pageVersion.current) return;
          jobsRef.current = jobsRef.current.filter(job => job.id !== before);
          setJobs(current => current.filter(job => job.id !== before));
          setItems(current => current.filter(item => item.job_id !== before));
        }
      }
      if (jobsRef.current.length === 0) setReloadToken(value => value + 1);
    } finally {
      if (version === pageVersion.current) {
        setLoadingMore(false);
        setLoadsEnded(value => value + 1);
      }
    }
  }

  const loadMore = () => loadNextPage(false);
  const autoLoadMore = () => loadNextPage(true);
  const resumeAutoLoad = () => setAutoLoadPaused(false);

  // How many first-page loads have started, so a caller can tell whether a change of list or search
  // started one: a list the hook already holds is not loaded again.
  const firstPageLoads = useCallback(() => pageVersion.current, []);
  return { hasMore, loadingMore, jobs, setJobs, placeJob, markEmpty, error, setError, loading, loadMore, autoLoadMore, autoLoadPaused, resumeAutoLoad, loadsEnded, firstPageLoads, loadedStamp, requestStamp };
}
