import { useEffect, useRef, useState } from "react";
import { listFavorites, setFavorite, type FavoriteItem } from "../../api/client";
import type { Notice } from "../../i18n/index";
import { requestError } from "../requestError";

// Favorites pages as the job list does: 24 a page, and a full page means more may follow.
const FAVORITES_PAGE = 24;

function favoriteKey(jobId: string, imageIndex: number): string {
  return `${jobId}:${imageIndex}`;
}

/**
 * A time as the whole milliseconds `Date.parse` reads, without its fraction of a second, and that
 * fraction as nine digits. The api's times carry microseconds, which `Date.parse` drops, so two marks
 * within one millisecond would otherwise tie and be ordered by job id.
 */
function instant(time: string): [number, string] {
  const fraction = /[.,](\d+)/.exec(time);
  const whole = Date.parse(fraction === null ? time : time.replace(fraction[0], ""));
  return [whole, (fraction?.[1] ?? "").padEnd(9, "0").slice(0, 9)];
}

/** The api's order: newest favorited first, ties by job id and then image index, both descending. */
export function favoriteOrder(left: FavoriteItem, right: FavoriteItem): number {
  const [leftWhole, leftFraction] = instant(left.favorited_at);
  const [rightWhole, rightFraction] = instant(right.favorited_at);
  if (leftWhole !== rightWhole) return rightWhole - leftWhole;
  if (leftFraction !== rightFraction) return leftFraction < rightFraction ? 1 : -1;
  if (left.job_id !== right.job_id) return left.job_id < right.job_id ? 1 : -1;
  return right.image_index - left.image_index;
}

/**
 * The list with `item` in its place in the api's order, unless it is listed already, leaving the
 * other items where they are; with `first`, at the top whatever its time says.
 */
export function withFavorite(items: FavoriteItem[], item: FavoriteItem, { first = false }: { first?: boolean } = {}): FavoriteItem[] {
  if (items.some(value => value.job_id === item.job_id && value.image_index === item.image_index)) return items;
  const at = first ? 0 : items.findIndex(value => favoriteOrder(item, value) < 0);
  return at < 0 ? [...items, item] : [...items.slice(0, at), item, ...items.slice(at)];
}

/**
 * The marks the user has set in this session, by image, over what the api last said. Every view and
 * the viewer read an image's mark through it, so a change shows wherever that image is shown without
 * a reload. A change shows at once; one the api refuses goes back to what it was, and throws.
 */
export function useFavoriteMarks() {
  const [marks, setMarks] = useState<ReadonlyMap<string, boolean>>(new Map());
  // An image whose change is under way takes no second one until the api has answered: its controls
  // show as unavailable from `pendingKeys`, and the ref turns away a second change in the same render.
  const pending = useRef(new Set<string>());
  const [pendingKeys, setPendingKeys] = useState<ReadonlySet<string>>(new Set());

  function isFavorite(jobId: string, imageIndex: number, listed: boolean | undefined): boolean {
    return marks.get(favoriteKey(jobId, imageIndex)) ?? listed ?? false;
  }

  /** Whether a change of this image is under way, so its controls are unavailable and another would be ignored. */
  function isPending(jobId: string, imageIndex: number): boolean {
    const key = favoriteKey(jobId, imageIndex);
    return pending.current.has(key) || pendingKeys.has(key);
  }

  function settle(key: string, busy: boolean) {
    if (busy) pending.current.add(key); else pending.current.delete(key);
    setPendingKeys(current => {
      const next = new Set(current);
      if (busy) next.add(key); else next.delete(key);
      return next;
    });
  }

  async function change(jobId: string, imageIndex: number, next: boolean, previous: boolean): Promise<boolean> {
    const key = favoriteKey(jobId, imageIndex);
    if (pending.current.has(key)) return false;
    settle(key, true);
    setMarks(current => new Map(current).set(key, next));
    try {
      await setFavorite(jobId, imageIndex, next);
      return true;
    } catch (error) {
      setMarks(current => new Map(current).set(key, previous));
      throw error;
    } finally {
      settle(key, false);
    }
  }

  return { isFavorite, isPending, change };
}

type FavoritePagesOptions = {
  active: boolean;
  reloadToken: number;
  deletedIds: { current: Set<string> };
  trashedIds: { current: Set<string> };
  // Called as a load of a later page, automatic or clicked, starts, before any of its state changes.
  onLoadStart?: () => void;
  // Called as a load of the first page starts, by opening the view or by a refresh.
  onFirstPageStart?: () => void;
};

/**
 * The Favorites view's pages. It loads its first page when the view opens and on Refresh, which
 * replaces the pages loaded, and pages by the position of the last item the api listed, which stays
 * a valid cursor after that item is unmarked. A settled generation does not reload it: a new job has
 * no favorites, and a reload would drop the pages the user has loaded.
 */
export function useFavoritePages({ active, reloadToken, deletedIds, trashedIds, onLoadStart, onFirstPageStart }: FavoritePagesOptions) {
  const [items, setItems] = useState<FavoriteItem[]>([]);
  const [hasMore, setHasMore] = useState(false);
  // True until the open view's first page has settled, so it never shows as empty before it loads.
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<Notice | null>(null);
  // Set when a load fails, so the end of the grid does not load again by itself; Load more or Refresh clears it.
  const [autoLoadPaused, setAutoLoadPaused] = useState(false);
  const [loadsEnded, setLoadsEnded] = useState(0);
  // The last item the api listed: the next page's position, whether or not it is still shown.
  const cursor = useRef<FavoriteItem | null>(null);
  const version = useRef(0);
  const wasActive = useRef(false);
  const visible = (item: FavoriteItem) => !deletedIds.current.has(item.job_id) && !trashedIds.current.has(item.job_id);

  useEffect(() => {
    version.current += 1;
    setLoadingMore(false);
    setLoadsEnded(value => value + 1);
    if (!active) {
      wasActive.current = false;
      cursor.current = null;
      setItems([]);
      setHasMore(false);
      setLoading(true);
      setError(null);
      setAutoLoadPaused(false);
      return;
    }
    // Opening the view starts from nothing; a Refresh keeps the shown items until the new page arrives.
    if (!wasActive.current) {
      wasActive.current = true;
      setItems([]);
    }
    let current = true;
    setLoading(true);
    setError(null);
    onFirstPageStart?.();
    void listFavorites({ limit: FAVORITES_PAGE })
      .then(page => {
        if (!current) return;
        cursor.current = page.at(-1) ?? null;
        setItems(page.filter(visible));
        setHasMore(page.length === FAVORITES_PAGE);
      })
      .catch((failure: unknown) => {
        if (!current) return;
        setError(requestError(failure, "gallery.favorites.loadFailed"));
        setAutoLoadPaused(true);
      })
      .finally(() => { if (current) setLoading(false); });
    return () => { current = false; };
  }, [active, reloadToken]);

  async function loadNextPage(automatic: boolean) {
    const before = cursor.current;
    if (!active || loading || loadingMore || before === null) return;
    const started = version.current;
    onLoadStart?.();
    if (!automatic) setAutoLoadPaused(false);
    setLoadingMore(true);
    setError(null);
    try {
      const page = await listFavorites({ limit: FAVORITES_PAGE, before });
      if (started !== version.current) return;
      if (page.length > 0) cursor.current = page.at(-1)!;
      setHasMore(page.length === FAVORITES_PAGE);
      setItems(current => {
        const shown = new Set(current.map(item => favoriteKey(item.job_id, item.image_index)));
        return [...current, ...page.filter(item => visible(item) && !shown.has(favoriteKey(item.job_id, item.image_index)))];
      });
    } catch (failure) {
      if (started !== version.current) return;
      setError(requestError(failure, "gallery.favorites.loadFailed"));
      setAutoLoadPaused(true);
    } finally {
      if (started === version.current) {
        setLoadingMore(false);
        setLoadsEnded(value => value + 1);
      }
    }
  }

  return {
    items, setItems, hasMore, loading, loadingMore, error, autoLoadPaused, loadsEnded,
    loadMore: () => loadNextPage(false),
    autoLoadMore: () => loadNextPage(true),
    resumeAutoLoad: () => setAutoLoadPaused(false),
  };
}
