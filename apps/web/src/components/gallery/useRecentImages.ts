import { useEffect, useRef, useState } from "react";
import { listJobs, type Job } from "../../api/client";
import type { Notice } from "../../i18n/index";
import { requestError } from "../requestError";

// The newest jobs the empty Favorites shows images of, 24 a page like the job list.
const PAGE = 24;

/**
 * The newest jobs of the plain job list, for the images an empty Favorites shows below its guidance. It reads
 * nothing until `active`, and then the first page without any search the gallery has applied: the empty
 * Favorites has no search, so the images must not look narrowed by one. Turning it off drops the pages.
 */
export function useRecentImages({ active, reloadToken, deletedIds, trashedIds }: {
  active: boolean;
  reloadToken: number;
  deletedIds: { current: Set<string> };
  trashedIds: { current: Set<string> };
}) {
  const [jobs, setJobs] = useState<Job[]>([]);
  const [loading, setLoading] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [hasMore, setHasMore] = useState(false);
  const [error, setError] = useState<Notice | null>(null);
  // Whether the first page has been read since `active` turned on.
  const [loaded, setLoaded] = useState(false);
  const version = useRef(0);
  const jobsRef = useRef(jobs);
  jobsRef.current = jobs;
  const visible = (job: Job) => !deletedIds.current.has(job.id) && !trashedIds.current.has(job.id);

  useEffect(() => {
    version.current += 1;
    setLoadingMore(false);
    if (!active) {
      setJobs([]);
      setHasMore(false);
      setError(null);
      setLoading(false);
      setLoaded(false);
      return;
    }
    let current = true;
    setLoading(true);
    setError(null);
    void listJobs({ limit: PAGE })
      .then(page => {
        if (!current) return;
        setJobs(page.filter(visible));
        setHasMore(page.length === PAGE);
        setLoaded(true);
      })
      .catch((failure: unknown) => { if (current) setError(requestError(failure, "gallery.loadJobsFailed")); })
      .finally(() => { if (current) setLoading(false); });
    return () => { current = false; };
  }, [active, reloadToken]);

  async function loadMore() {
    // The cursor is the last job still shown: the api answers a cursor it no longer lists, a job moved to the trash,
    // with a 404 that every retry would repeat. With none shown, the first page is read again in their place.
    const before = jobsRef.current.filter(visible).at(-1)?.id;
    if (!active || loading || loadingMore) return;
    const started = version.current;
    setLoadingMore(true);
    setError(null);
    try {
      const page = await listJobs(before === undefined ? { limit: PAGE } : { limit: PAGE, before });
      if (started !== version.current) return;
      setHasMore(page.length === PAGE);
      setJobs(current => {
        const shown = before === undefined ? new Set<string>() : new Set(current.map(job => job.id));
        return [...(before === undefined ? [] : current), ...page.filter(job => visible(job) && !shown.has(job.id))];
      });
    } catch (failure) {
      if (started === version.current) setError(requestError(failure, "gallery.loadJobsFailed"));
    } finally {
      if (started === version.current) setLoadingMore(false);
    }
  }

  /** A job that has just settled, at the head of the images, as the newest. */
  function place(job: Job) {
    if (!active) return;
    setJobs(current => current.some(value => value.id === job.id) ? current : [job, ...current]);
  }

  return { jobs: jobs.filter(visible), loading, loaded, loadingMore, hasMore, error, loadMore, place };
}
