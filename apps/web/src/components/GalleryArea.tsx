import { useCallback, useContext, useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode, type Dispatch, type SetStateAction, type MouseEvent as ReactMouseEvent, type KeyboardEvent as ReactKeyboardEvent } from "react";
import {
  Badge, Box, Button, Card, Center, Group, Modal, Paper,
  SegmentedControl, Slider, Stack, Switch, Text, Title, UnstyledButton, VisuallyHidden,
} from "@mantine/core";
import { useMediaQuery, useViewportSize } from "@mantine/hooks";
import { IconArrowLeft, IconCheck, IconHeartFilled, IconLibraryPlus } from "@tabler/icons-react";
import "./gallery-area.css";
import { AlbumCards, AlbumHeader, ViewTabs, useAlbumEditor, viewLabel, type GalleryView } from "./AlbumNavigation";
import { GalleryFilterChips, GalleryFiltersControl, GallerySearchBox } from "./GalleryFilters";
import { useGalleryFilters, type FilterValues } from "./useGalleryFilters";
import { tilePromptLine } from "./jobRecipe";
import { requestError } from "./requestError";
import { addAlbumItem, deleteJob, getJob, getTrashSummary, listAlbums, listAlbumItems, removeAlbumItem, thumbnailUrl, restoreJob, trashJob, type Album, type AlbumItem, type FavoriteItem, type Job, type Preset, type TrashSummary } from "../api/client";
import type { ImageSourceReference } from "./generate/SourceImageField";
import type { GalleryViewerEntry, GalleryViewerSource } from "./GalleryImageViewer";
import { LiveStatus } from "./LiveStatus";
import { LazySurface, OpenAfterMount } from "./LazySurface";
import { LazyGalleryImageViewer, preloadGalleryImageViewer } from "./lazySurfaces";
import {
  GALLERY_COLUMN_CHOICES, GALLERY_COLUMNS_KEY, GALLERY_GRID_GAP, GALLERY_TILE_SIZE_KEY, galleryTileWidth, isGalleryColumns, readGalleryColumns,
  readGalleryTileSize, thumbnailSizeForTile,
} from "./galleryThumbnails";
import GalleryTileMenu, { type GalleryTileAction } from "./GalleryTileMenu";
import { GeneratingTile } from "./GalleryGeneratingTile";
import { canRegenerate } from "./generate/regenerate";
import GalleryTileAlbumPicker, { GalleryTileFavoritePicker, type TileAlbumRequest, type TileFavoriteRequest } from "./GalleryTileAlbumPicker";
import { useFavoriteMarks, useFavoritePages, withFavorite } from "./useGalleryFavorites";
import { useGalleryBatchSelection } from "./useGalleryBatchSelection";
import { useGalleryJobPages } from "./useGalleryJobPages";
import { useRecentImages } from "./useRecentImages";
import GalleryLoadSentinel from "./GalleryLoadSentinel";
import { gallerySectionLabel, gallerySections } from "./gallerySections";
import { formatNotice, NoticeError, useI18n, type Notice } from "../i18n";
import type { FiledImage } from "./GeneratePanel";
import { useLogReader, type JobLog } from "./jobLog";
import { useCoalescedRefresh } from "./useCoalescedRefresh";
import { GenerationQueueJobsContext } from "./GenerationQueueContext";
import {
  NO_FILTERS, PLAIN_LIST, RECENT_PAGE, UNKNOWN_ALBUM_NAME, albumItemSelectionKey,
  deleteRace, generatingOrder, imageTargetKey, isActiveJob, jobSelectionKey, jobStateLabel, remainingDays, tileJobId, unfiledImages,
  withoutFiled, type ImageTarget, type TileFocus,
} from "./galleryKeys";
import { useGalleryMeasurements } from "./useGalleryMeasurements";
import { useUndoToast } from "./useUndoToast";
import { useGalleryTrashActions, type ActionScope } from "./useGalleryTrashActions";
import { FavoritesStarter, GalleryErrorList, GallerySelectionBar, TrashHeader } from "./GalleryViewParts";
import { BriefNotice, LoadMoreButton, undoToastText, type TrashToast } from "./galleryNotices";
import ThumbnailImage from "./ThumbnailImage";

export { BRIEF_NOTICE_MS, ERRORS_SHOWN, UNDO_TOAST_MS } from "./galleryNotices";

interface GalleryAreaProps {
  /** Jobs that settled, which the gallery merges in place rather than reloading its lists. */
  settledJobs?: JobLog<Job>;
  /** Images the generate panel added to albums as their jobs settled. */
  filedImages?: JobLog<FiledImage>;
  /** Jobs the generate panel's queue cancelled and deleted, as a log so that none reported together is missed. */
  queueDeletedJobIds?: JobLog<string>;
  onReuse?: (job: Job) => void;
  /** Regenerate: the job's settings restored with a random seed and submitted, from the viewer or a job tile's menu. */
  onRegenerate?: (job: Job) => void;
  /** Generate variations: the job's settings with its seed fixed and a variation strength, filled into the form and not posted. */
  onGenerateVariations?: (job: Job) => void;
  onUseSource?: (source: ImageSourceReference) => void;
  onRetouch?: (source: ImageSourceReference) => void;
  /** The enabled presets, which the viewer's Detail needs; none until the generate panel has read them. */
  presets?: readonly Preset[] | null;
  /** A detail job the viewer created, for the generate panel's queue to follow. */
  onDetailCreated?: (job: Job) => void;
  /** Jobs the gallery moved to the trash or deleted for good, once for each request of a batch. */
  onJobsDeleted?: (jobIds: string[]) => void;
  /** The view the gallery opens on: Favorites, the home, unless a caller starts it elsewhere. */
  initialView?: "favorites" | "all";
  /** A failed or lost job requested by the top-bar notice for the viewer. */
  failureJobToView?: Job | null;
  onFailureJobViewed?: () => void;
}

/** An open viewer; `opener` is the key of the tile that opened it. */
type ViewerSession = { id: number; entries: GalleryViewerEntry[]; index: number; source: GalleryViewerSource; opener: string };
/** Images waiting for the album the new album dialog creates, and the tile that asked, if one did. */
type PendingAlbumAdd = { targets: ImageTarget[]; fromTile?: TileFocus };
type TilePicker = TileAlbumRequest & { fromTile: TileFocus };
type FavoritePicker = TileFavoriteRequest & { fromTile: TileFocus };
/** A job taken off the job list, with the list it was on, so Undo can put it back on that list only. */
type RemovedJob = { job: Job; list: string };

export default function GalleryArea({ settledJobs, filedImages, queueDeletedJobIds, onReuse, onRegenerate, onGenerateVariations, onUseSource, onRetouch, presets, onDetailCreated, onJobsDeleted, initialView = "favorites", failureJobToView, onFailureJobViewed }: GalleryAreaProps) {
  const { t, locale } = useI18n();
  const deletedIds = useRef(new Set<string>());
  const trashedIds = useRef(new Set<string>());
  const jobsRef = useRef<Job[]>([]);
  const jobsSetterRef = useRef<Dispatch<SetStateAction<Job[]>>>(() => {});
  const favoritesRef = useRef<FavoriteItem[]>([]);
  const favoritesSetterRef = useRef<Dispatch<SetStateAction<FavoriteItem[]>>>(() => {});
  const selectedKeysSetterRef = useRef<Dispatch<SetStateAction<Set<string>>>>(() => {});
  const [reloadToken, setReloadToken] = useState(0);
  const [albums, setAlbums] = useState<Album[]>([]);
  const [albumId, setAlbumId] = useState<string | null>(null);
  const [isTrashView, setIsTrashView] = useState(false);
  const [isUnfiledView, setIsUnfiledView] = useState(false);
  // Favorites lists the marked images, by the time they were marked; it is a view, never an album, and
  // the home: the gallery opens on it on every load, and remembers no other view.
  const [isFavoritesView, setIsFavoritesView] = useState(initialView === "favorites");
  // The Albums page, the cards of the albums; an open album is `albumId`, never this.
  const [isAlbumsView, setIsAlbumsView] = useState(false);
  // The view Trash was opened from, which its way back returns to.
  const [viewBeforeTrash, setViewBeforeTrash] = useState<GalleryView>("favorites");
  // How many of the newest images the empty Favorites shows below its guidance.
  const [recentShown, setRecentShown] = useState(RECENT_PAGE);
  const marks = useFavoriteMarks();
  // Favorites taken out of the Favorites view, by image, so a mark put back, by Undo or a refused
  // unmark, returns the tile to its place; and by job, for a job moved to the trash and restored.
  const unmarkedFavorites = useRef(new Map<string, FavoriteItem>());
  const trashedFavorites = useRef(new Map<string, FavoriteItem[]>());
  // The search applies in whichever view is shown and stays when the view changes, for the session.
  const filters = useGalleryFilters();
  // The queue's active jobs with their current state, oldest first; null without a generate panel.
  const queueJobs = useContext(GenerationQueueJobsContext);
  const queueJobsRef = useRef(queueJobs);
  queueJobsRef.current = queueJobs;
  // The queue's jobs when the job list's first page last started to load: that page says whether a
  // searched list holds them, and a job the queue reports later asks for the first page again.
  const queueAtFirstPage = useRef(new Set<string>());
  const removedJobs = useRef(new Map<string, RemovedJob>());
  // The Unfiled list's job ids when a job left it by filing, so unfiling puts it back in its place.
  const unfiledPlaces = useRef(new Map<string, string[]>());
  const [items, setItems] = useState<AlbumItem[]>([]);
  const [albumToken, setAlbumToken] = useState(0);
  // Reload, without the album's items, the album list; the job list's first page; the album's items.
  const [albumListToken, setAlbumListToken] = useState(0);
  const [listToken, setListToken] = useState(0);
  const [itemsToken, setItemsToken] = useState(0);
  const [summaryToken, setSummaryToken] = useState(0);
  const [summary, setSummary] = useState<TrashSummary | null>(null);
  const [summaryError, setSummaryError] = useState<Notice | null>(null);
  const [albumErrorMessage, setAlbumErrorMessage] = useState<Notice | null>(null);
  const [itemsError, setItemsError] = useState<Notice | null>(null);
  const [albumsRetryToken, setAlbumsRetryToken] = useState(0);
  const [itemsRetryToken, setItemsRetryToken] = useState(0);
  const [itemsLoading, setItemsLoading] = useState(false);
  // The albumToken the shown album items were last loaded, or failed to load, for.
  const [itemsLoadedFor, setItemsLoadedFor] = useState(-1);
  const { toast, brief, dismissBrief, showBrief, showUndoToast, undo, undoToast } = useUndoToast({ undoTrash, undoUnfavorite, returnFocus });
  // The errors of the gallery's actions, each kept with how many times it happened, until they are dismissed.
  const [operationErrors, setOperationErrors] = useState<{ notice: Notice; count: number }[]>([]);
  // The running jobs batches have skipped, which is no error but stays with the errors until they are dismissed.
  const [skippedJobs, setSkippedJobs] = useState(0);
  const [operationMessage, setOperationMessage] = useState<Notice | null>(null);
  const [autoAddAlbum, setAutoAddAlbum] = useState<Album | null>(null);
  const [addAlbumMenuOpen, setAddAlbumMenuOpen] = useState(false);
  const [createAlbumRequest, setCreateAlbumRequest] = useState(0);
  const pendingAlbumAdd = useRef<PendingAlbumAdd | null>(null);
  const albumOptionButtons = useRef(new Map<string, HTMLButtonElement>());
  // The album the New album dialog has just created, which the Albums page brings into view and focuses once the
  // reloaded list holds its card; a failed reload drops it, so a later refresh moves nothing unasked.
  const newAlbumId = useRef<string | null>(null);
  // New album, Rename and Delete album, whichever view shows: an Add to album picker asks for New album anywhere.
  const albumEditor = useAlbumEditor({
    createRequested: createAlbumRequest,
    optionButton: id => albumOptionButtons.current.get(id) ?? null,
    onChanged: refreshAlbums,
    onCreated: album => {
      newAlbumId.current = album.id;
      const pending = pendingAlbumAdd.current;
      pendingAlbumAdd.current = null;
      if (pending === null || pending.targets.length === 0) return;
      const { targets, fromTile } = pending;
      if (fromTile) runTileAction(fromTile, () => addImagesToAlbum(targets, album, { keepSelection: true }));
      else void addImagesToAlbum(targets, album);
    },
    // Deleting the album that is open leaves it for the album cards.
    onDeleted: album => {
      if (viewRef.current.albumId !== album.id) return;
      setAlbumId(null);
      setIsAlbumsView(true);
      setAutoAddAlbum(null);
      clearGallerySelection();
      setSelectMode(false);
    },
    onStartCreate: () => { pendingAlbumAdd.current = null; },
    onCancelCreate: () => {
      const fromTile = pendingAlbumAdd.current?.fromTile;
      pendingAlbumAdd.current = null;
      if (fromTile) setFocusAfter(fromTile);
    },
  });
  const [tilePicker, setTilePicker] = useState<TilePicker | null>(null);
  const tilePickerId = useRef(0);
  const [favoritePicker, setFavoritePicker] = useState<FavoritePicker | null>(null);
  // Where focus goes back to once a tile's menu action has finished; see the effect below.
  const [focusAfter, setFocusAfter] = useState<TileFocus | null>(null);
  // How many images an album tile's job has, learnt when its menu opens: album items do not say.
  const [jobImageCounts, setJobImageCounts] = useState<ReadonlyMap<string, number>>(new Map());
  const imageCountReads = useRef(new Set<string>());
  // The jobs an Undo has just restored, whose first tile in the view takes focus once it is shown.
  // In an album it waits for the items loaded after the restore, from `albumToken` on.
  // In Favorites, where Undo marks images again, it waits for those images' own tiles, by `tiles`.
  const [focusRestored, setFocusRestored] = useState<{ ids: string[]; tiles?: string[]; view: string; albumToken: number } | null>(null);
  const gridElement = useRef<HTMLDivElement | null>(null);
  const mainElement = useRef<HTMLDivElement | null>(null);
  const seenAutoAddJobs = useRef(new Set<string>());
  // Settled jobs waiting for auto-add, and the run taking them one after another, with its counts.
  const autoAddQueue = useRef<{ target: Album; job: Job }[]>([]);
  const autoAddRun = useRef<{ album: string; done: number; taken: number } | null>(null);
  const selectionAnchor = useRef<string | null>(null);
  const viewRef = useRef({ albumId, isTrashView, isUnfiledView, isFavoritesView });
  viewRef.current = { albumId, isTrashView, isUnfiledView, isFavoritesView };
  const autoAddAlbumRef = useRef(autoAddAlbum);
  autoAddAlbumRef.current = autoAddAlbum;
  const albumTokenRef = useRef(albumToken);
  albumTokenRef.current = albumToken;
  const [tileSize, setTileSize] = useState(readGalleryTileSize);
  const [columns, setColumns] = useState(readGalleryColumns);
  // Read on the first render, so a phone never starts with the slider's tiles and their thumbnails.
  const isPhone = useMediaQuery("(max-width: 47.999em)", undefined, { getInitialValueInEffect: false });
  const { width: viewportWidth } = useViewportSize();
  const [viewer, setViewer] = useState<ViewerSession | null>(null);
  const pendingFailureViewer = useRef<{
    sessionId: number;
    jobId: string;
    job: Job;
    previousStamp: string;
  } | null>(null);
  const viewerSessionId = useRef(0);
  const searchInput = useRef<HTMLInputElement | null>(null);
  // Set when a value searched from the viewer closes it: focus then goes to the search box.
  // Set when a value searched from the viewer closes it, to the count of first-page loads then: a
  // load the search started has counted one more by the time the viewer's closing is handled.
  const focusSearchAfterViewer = useRef<number | null>(null);
  const noMatchButton = useRef<HTMLButtonElement | null>(null);
  // With a coarse pointer, the results take focus once the search's load has started and ended.
  const focusResultsAfterLoad = useRef<"start" | "end" | null>(null);

  const {
    selectionBarHeight, bandHeight, bandNarrow, gridWidth, generatingRowWidth,
    observeSelectionBar, observeBand, observeGrid, observeGeneratingRow,
  } = useGalleryMeasurements(gridElement);

  function refreshAlbums() { setAlbumToken(value => value + 1); }
  function refreshTrashSummary() { setSummaryToken(value => value + 1); }
  // A settled job, a filed image or a queue deletion asks for these; a burst of them sends one each.
  const scheduleAlbumRefresh = useCoalescedRefresh(() => { setAlbumListToken(value => value + 1); refreshTrashSummary(); });
  const scheduleListRefresh = useCoalescedRefresh(() => setListToken(value => value + 1));
  const scheduleItemsRefresh = useCoalescedRefresh(() => setItemsToken(value => value + 1));
  /**
   * Adds errors to the line of errors, which keeps them until it is dismissed: actions in quick
   * succession would otherwise each take away the errors of the one before. An error that is the same
   * as one shown is not listed again but counted, "(×2)", so a failure that happens again changes the
   * line, which a screen reader then announces, and the user sees that it is not the old one. The line
   * lists the latest first: an error that happens again, and a new one, go to the front, in the order
   * they came in a batch.
   */
  function reportErrors(notices: Notice[]) {
    if (notices.length === 0) return;
    setOperationErrors(current => {
      const rest = current.map(error => ({ ...error }));
      const front: { notice: Notice; count: number }[] = [];
      const same = (left: Notice, right: Notice) => JSON.stringify(left) === JSON.stringify(right);
      for (const notice of notices) {
        const held = front.find(error => same(error.notice, notice));
        const index = rest.findIndex(error => same(error.notice, notice));
        if (held) held.count += 1;
        else if (index >= 0) front.push({ notice, count: rest.splice(index, 1)[0]!.count + 1 });
        else front.push({ notice, count: 1 });
      }
      return [...front, ...rest];
    });
  }
  function notifyJobsDeleted(jobIds: string[]) {
    if (jobIds.length > 0) onJobsDeleted?.(jobIds);
  }
  /** Gives focus back to the control that had it before a line of the gallery's took it, or to the grid where that has gone. */
  function returnFocus(previous: HTMLElement | null) {
    // Without scrolling: focus going back must not move the page or the column the user has scrolled to.
    (previous?.isConnected ? previous : gridElement.current ?? mainElement.current)?.focus({ preventScroll: true });
  }
  const errorsPreviousFocus = useRef<HTMLElement | null>(null);
  const returnFocusRef = useRef(returnFocus);
  returnFocusRef.current = returnFocus;
  /**
   * Takes jobs off every list, the selection and Favorites with one update each, however many there
   * are, so a request of a batch renders once.
   */
  function removeFromVisibleLists(jobIds: string[]) {
    if (jobIds.length === 0) return;
    const ids = new Set(jobIds);
    for (const job of jobsRef.current) if (ids.has(job.id)) removedJobs.current.set(job.id, { job, list: listRef.current });
    jobsSetterRef.current(current => current.filter(job => !ids.has(job.id)));
    setItems(current => current.filter(item => !ids.has(item.job_id)));
    // A job's favorites leave Favorites with it; a restore while the view is open brings them back.
    for (const jobId of ids) {
      const favorites = favoritesRef.current.filter(item => item.job_id === jobId);
      if (favorites.length > 0) trashedFavorites.current.set(jobId, favorites);
    }
    favoritesSetterRef.current(current => current.filter(item => !ids.has(item.job_id)));
    selectedKeysSetterRef.current(current => new Set([...current].filter(key => !ids.has(tileJobId(key)))));
  }
  /** Jobs moved to the trash; the caller refreshes the albums and the trash summary once it is done. */
  function handleTrashed(jobs: Job[]) {
    for (const job of jobs) trashedIds.current.add(job.id);
    removeFromVisibleLists(jobs.map(job => job.id));
    notifyJobsDeleted(jobs.map(job => job.id));
  }
  /** Jobs restored from the trash; the caller refreshes the albums and the trash summary once it is done. */
  function handleRestored(jobs: Job[]) {
    if (jobs.length === 0) return;
    const ids = new Set(jobs.map(job => job.id));
    for (const id of ids) trashedIds.current.delete(id);
    if (isTrashView) {
      jobsSetterRef.current(current => current.filter(item => !ids.has(item.id)));
      selectedKeysSetterRef.current(current => new Set([...current].filter(key => !ids.has(tileJobId(key)))));
    } else {
      // A filtered or Unfiled list takes the job back only when it was taken off that same list, with
      // its unfiled images; the plain job list takes back any restored job, as before.
      const backs = jobs.flatMap(job => {
        const removed = removedJobs.current.get(job.id);
        return removed?.list === listRef.current ? [{ ...job, unfiled_indexes: removed.job.unfiled_indexes }] : listRef.current === PLAIN_LIST ? [job] : [];
      });
      if (backs.length > 0) {
        jobsSetterRef.current(current => {
          const listed = new Set(current.map(item => item.id));
          const added = backs.filter(job => !listed.has(job.id));
          return added.length === 0 ? current : [...current, ...added].sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at));
        });
      }
    }
    // Favorites shows a restored job's favorites again: at once while the view is open, else on its next load.
    const favorites = jobs.flatMap(job => trashedFavorites.current.get(job.id) ?? []);
    for (const id of ids) {
      removedJobs.current.delete(id);
      trashedFavorites.current.delete(id);
    }
    if (viewRef.current.isFavoritesView && favorites.length > 0) {
      favoritesSetterRef.current(current => favorites.reduce((list, item) => withFavorite(list, item), current));
    }
  }
  /**
   * Jobs gone from the trash: `deleted` for good, `restored` by another tab, which may also have
   * deleted it. The caller refreshes the albums and the trash summary once it is done.
   */
  function handlePermanentlyDeleted(deleted: string[], restored: string[] = []) {
    for (const id of deleted) { deletedIds.current.add(id); trashedIds.current.delete(id); }
    for (const id of restored) trashedIds.current.delete(id);
    removeFromVisibleLists([...deleted, ...restored]);
  }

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

  useEffect(() => {
    let active = true;
    setAlbumErrorMessage(null);
    void listAlbums().then(value => { if (active) setAlbums(value); })
      .catch(error => { if (active) setAlbumErrorMessage(requestError(error, "albums.requestFailed")); });
    return () => { active = false; };
  }, [albumToken, albumListToken, reloadToken, albumsRetryToken]);
  useEffect(() => {
    let active = true;
    setSummaryError(null);
    void getTrashSummary().then(value => {
      if (!active) return;
      setSummary(typeof value.count === "number" && typeof value.retention_days === "number" ? value : null);
    })
      .catch(error => { if (active) setSummaryError(requestError(error)); });
    return () => { active = false; };
  }, [summaryToken]);
  // A reload after an action, where only albumToken changed, keeps the shown items until the new ones
  // arrive, so the grid, and the focus a tile's menu action leaves in it, stays on screen. Opening an
  // album, a search, Refresh and Retry leave albumToken as it was, so they show “Loading album…”.
  // A reload a settled job asks of a searched album, where only itemsToken changed, keeps them too.
  const itemsLoaded = useRef({ view: "", albumToken, itemsToken });
  useEffect(() => {
    let active = true;
    const view = JSON.stringify([albumId, isTrashView, filters.key]);
    const refresh = itemsLoaded.current.view === view &&
      (itemsLoaded.current.albumToken !== albumToken || itemsLoaded.current.itemsToken !== itemsToken);
    itemsLoaded.current = { view, albumToken, itemsToken };
    if (!refresh) { setItems([]); setItemsError(null); }
    if (albumId === null || isTrashView) return;
    if (!refresh) setItemsLoading(true);
    void listAlbumItems(albumId, filters.request).then(value => {
      if (!active) return;
      setItems(value.filter(item => !deletedIds.current.has(item.job_id) && !trashedIds.current.has(item.job_id)));
      setItemsError(null);
    })
      .catch(error => { if (active) setItemsError(requestError(error, "albums.requestFailed")); })
      .finally(() => {
        if (!active) return;
        setItemsLoading(false);
        setItemsLoadedFor(albumToken);
      });
    return () => { active = false; };
  }, [albumId, albumToken, itemsToken, reloadToken, itemsRetryToken, isTrashView, filters.key]);

  // The tiles shown when the running load of a later page, automatic or clicked, started, so that if it
  // takes away a focused Load more, focus goes to the first tile it added; see the effects after tileOrder.
  const loadFrom = useRef<Set<string> | null>(null);
  const tileOrderRef = useRef<string[]>([]);
  const [focusAdded, setFocusAdded] = useState<Set<string> | null>(null);
  // Favorites shows no job list, so the list is not read while it shows, and is not read again for a round trip.
  const paging = useGalleryJobPages({
    listToken, reloadToken, setReloadToken, jobsRef, deletedIds, trashedIds, isTrashView, isUnfiledView,
    filters: filters.request, filterKey: filters.key, setItems, enabled: !isFavoritesView,
    onLoadStart: () => { loadFrom.current = new Set(tileOrderRef.current); },
    onFirstPageStart: () => {
      queueAtFirstPage.current = new Set((queueJobsRef.current ?? []).map(job => job.id));
      // A load of a later page that this one ends takes no focus with it, however the renders fall.
      loadFrom.current = null;
    },
  });
  // Favorites takes no search: the api does not filter it.
  const favorites = useFavoritePages({
    active: isFavoritesView, reloadToken, deletedIds, trashedIds,
    onLoadStart: () => { loadFrom.current = new Set(tileOrderRef.current); },
    onFirstPageStart: () => { loadFrom.current = null; },
  });
  favoritesRef.current = favorites.items;
  favoritesSetterRef.current = favorites.setItems;
  // The job list now loaded: Trash, Unfiled or All jobs, and its filters.
  const listRef = useRef(PLAIN_LIST);
  listRef.current = JSON.stringify([isTrashView, isUnfiledView && !isTrashView, filters.key]);
  const filtersKeyRef = useRef(filters.key);
  filtersKeyRef.current = filters.key;
  // The view shown: the album cards, an album, Favorites, or the job list and its search.
  const currentView = isFavoritesView ? "favorites" : isAlbumsView ? "albums" : JSON.stringify([albumId, listRef.current]);
  // The view and search whose no-match state the gallery's status announces; see noMatchAnnounced below.
  const [noMatchFor, setNoMatchFor] = useState<string | null>(null);
  jobsSetterRef.current = paging.setJobs;
  const batch = useGalleryBatchSelection();
  selectedKeysSetterRef.current = batch.setSelectedKeys;
  const { jobs, loadsEnded } = paging;
  // The paged list shown: Favorites, or the job list of All jobs, Unfiled or Trash.
  const { hasMore, loadingMore, error, loading, loadMore, autoLoadMore, autoLoadPaused } = isFavoritesView ? favorites : paging;
  // Favorites with no favorite yet: the guidance, then the newest images, each with a heart. Those are read
  // only now, by a request of their own that carries no search.
  const favoritesEmpty = isFavoritesView && !loading && favorites.items.length === 0 && error === null && !hasMore;
  const recent = useRecentImages({ active: favoritesEmpty, reloadToken, deletedIds, trashedIds });
  // Until the first read shows whether the gallery holds any image, the opening Favorites waits; with none at
  // all, its guidance would point at recent images that are not there, so the gallery opens on All jobs.
  const [openingUndecided, setOpeningUndecided] = useState(initialView === "favorites");
  const openingWaits = openingUndecided && isFavoritesView;
  useEffect(() => {
    if (!openingUndecided) return;
    if (!isFavoritesView || error !== null || recent.error !== null) { setOpeningUndecided(false); return; }
    if (loading) return;
    if (!favoritesEmpty) { setOpeningUndecided(false); return; }
    if (!recent.loaded) return;
    setOpeningUndecided(false);
    if (!recent.hasMore && recent.jobs.every(job => isActiveJob(job) || job.images.length === 0)) {
      // The view the gallery opens on is not announced.
      announcedView.current = "all";
      showView("all");
    }
  }, [openingUndecided, isFavoritesView, error, loading, favoritesEmpty, recent.error, recent.loaded, recent.hasMore, recent.jobs]);
  function resumeAutoLoad() {
    paging.resumeAutoLoad();
    favorites.resumeAutoLoad();
  }

  // Filing every loaded Unfiled image empties the list while later pages may hold more; the first
  // page then lists the next unfiled images, since the filed ones have left it. A failed load keeps its
  // error on screen and is not tried again by itself; Refresh is the way to try again.
  useEffect(() => {
    if (isUnfiledView && !loading && !loadingMore && error === null && jobs.length === 0 && hasMore) setReloadToken(value => value + 1);
  }, [isUnfiledView, loading, loadingMore, error, jobs.length, hasMore]);
  const { selectMode, setSelectMode, selectedKeys, setSelectedKeys, clearSelection, toggleKey, replaceSelection } = batch;
  const {
    confirmation, setConfirmation, progress, setProgress, batchFailure, runBatch, moveJobsToTrash, moveSelectedToTrash,
    restoreJobs, restoreSelected, deletePermanently, confirmPermanentAction, cancelConfirmation,
  } = useGalleryTrashActions({
    albumId, isTrashView, isUnfiledView, isFavoritesView, summary, jobsRef, viewRef, paging, setOperationMessage, setSkippedJobs, setFocusAfter,
    reportErrors, notifyJobsDeleted, handleTrashed, handleRestored, handlePermanentlyDeleted, showUndoToast,
    refreshAlbums, refreshTrashSummary, clearGallerySelection, selectedJobIds,
  });
  const busy = progress !== null;
  const loadMoreDisabled = loadingMore || loading || busy;
  // Filing every loaded Unfiled image leaves the list empty while more remain, and Unfiled then reloads
  // its first page by itself (above); the end of the grid must not load it a second time.
  const unfiledReloadPending = isUnfiledView && jobs.length === 0 && hasMore;
  // The end of the grid loads the next page by itself only when Load more could and no failed load,
  // whose error the list then shows, waits for the user.
  const autoLoad = albumId === null && hasMore && !loadMoreDisabled && !autoLoadPaused && !unfiledReloadPending;

  /**
   * A settled job joins the job list in place, with no request: All jobs puts it at its place, and
   * Unfiled, where all images of a new job are unfiled, a succeeded job with images. Trash never
   * holds a job that has just settled, and Favorites none that has no mark. Only the api can tell
   * whether a searched list holds the job, so a searched All jobs or Unfiled reloads its first page,
   * once for a burst of settled jobs; a searched All jobs that already lists the job, in its
   * Generating row, puts the settled job in that copy's place at once.
   */
  function placeSettledJob(job: Job) {
    if (deletedIds.current.has(job.id) || trashedIds.current.has(job.id) || job.trashed_at !== null) return;
    // The empty Favorites shows the newest images, which this job now is.
    if (job.state === "succeeded" && job.images.length > 0) recent.place(job);
    const [trash, unfiled] = JSON.parse(listRef.current) as [boolean, boolean, string];
    if (trash) return;
    if (filtersKeyRef.current !== NO_FILTERS) {
      if (!unfiled) jobsSetterRef.current(current => current.some(value => value.id === job.id) ? current.map(value => value.id === job.id ? job : value) : current);
      scheduleListRefresh();
      return;
    }
    if (!unfiled) paging.placeJob(job);
    else if (job.state === "succeeded" && job.images.length > 0) paging.placeJob({ ...job, unfiled_indexes: job.images.map(image => image.index) });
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
  // A searched All jobs cannot tell whether a job the queue reports after its first page started to
  // load matches the search, as with a settled job, so it loads its first page again, once for a burst.
  const isJobsView = albumId === null && !isTrashView && !isUnfiledView && !isFavoritesView && !isAlbumsView;
  useEffect(() => {
    if (!isJobsView || filters.key === NO_FILTERS || queueJobs === null) return;
    const listed = new Set(jobsRef.current.map(job => job.id));
    if (queueJobs.some(job => !queueAtFirstPage.current.has(job.id) && !listed.has(job.id))) scheduleListRefresh();
  }, [queueJobs, isJobsView, filters.key]);
  useLogReader(filedImages, filed => {
    for (const image of filed) showFiled(image.albumId, image.job, [image.index]);
    scheduleAlbumRefresh();
  });

  function clearGallerySelection() {
    selectionAnchor.current = null;
    clearSelection();
  }

  // A new search shows other tiles, so a selection made under the last one would act on hidden ones.
  const searchedKey = useRef(filters.key);
  useEffect(() => {
    if (searchedKey.current === filters.key) return;
    searchedKey.current = filters.key;
    setAddAlbumMenuOpen(false);
    clearGallerySelection();
  }, [filters.key]);

  function selectableJob(job: Job): boolean {
    return !isActiveJob(job);
  }

  function keysForCurrentGrid(): string[] {
    if (isFavoritesView) return favorites.items.map(albumItemSelectionKey);
    if (albumId !== null) return items.map(albumItemSelectionKey);
    if (isUnfiledView) return unfiledImages(jobs).map(imageTargetKey);
    return jobs.filter(selectableJob).map(job => jobSelectionKey(job.id));
  }

  function selectedJobIds(): string[] {
    if (isFavoritesView) return [...new Set(selectedFavoriteItems().map(item => item.job_id))];
    if (albumId !== null) {
      return [...new Set(items.filter(item => selectedKeys.has(albumItemSelectionKey(item))).map(item => item.job_id))];
    }
    if (isUnfiledView) return [...new Set(selectedUnfiledImages().map(target => target.jobId))];
    return jobs.filter(job => selectedKeys.has(jobSelectionKey(job.id))).map(job => job.id);
  }

  function selectedAlbumItems(): AlbumItem[] {
    return items.filter(item => selectedKeys.has(albumItemSelectionKey(item)));
  }

  function selectedFavoriteItems(): FavoriteItem[] {
    return favorites.items.filter(item => selectedKeys.has(albumItemSelectionKey(item)));
  }

  function selectedUnfiledImages(): ImageTarget[] {
    return unfiledImages(jobs).filter(target => selectedKeys.has(imageTargetKey(target)));
  }

  function changeSelection(key: string, orderedKeys: string[], event: Pick<ReactMouseEvent, "shiftKey">) {
    const anchor = selectionAnchor.current;
    const anchorIndex = anchor === null ? -1 : orderedKeys.indexOf(anchor);
    const currentIndex = orderedKeys.indexOf(key);
    if (event.shiftKey && anchorIndex >= 0 && currentIndex >= 0) {
      const [from, to] = anchorIndex <= currentIndex ? [anchorIndex, currentIndex] : [currentIndex, anchorIndex];
      setSelectedKeys(current => {
        const next = new Set(current);
        for (const rangeKey of orderedKeys.slice(from, to + 1)) next.add(rangeKey);
        return next;
      });
      return;
    }
    selectionAnchor.current = key;
    toggleKey(key);
  }

  function selectAllInCurrentGrid() {
    replaceSelection(keysForCurrentGrid());
    selectionAnchor.current = null;
  }

  // React passes key events from a portal, such as a tile's open menu, up to these handlers; only
  // keys pressed in the gallery's own elements are theirs.
  function handleGridKeyDown(event: ReactKeyboardEvent<HTMLDivElement>) {
    if (!event.currentTarget.contains(event.target as Node)) return;
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "a") {
      event.preventDefault();
      selectAllInCurrentGrid();
    }
  }

  function handleGalleryKeyDown(event: ReactKeyboardEvent<HTMLDivElement>) {
    if (!event.currentTarget.contains(event.target as Node)) return;
    if (event.key === "Escape" && selectedKeys.size > 0) {
      event.preventDefault();
      clearGallerySelection();
    }
  }

  function handleTileClick(event: ReactMouseEvent<HTMLButtonElement>, key: string, orderedKeys: string[], open: () => void) {
    if (busy) return;
    if (selectMode || selectedKeys.size > 0 || event.ctrlKey || event.metaKey || event.shiftKey) {
      event.preventDefault();
      changeSelection(key, orderedKeys, event);
      return;
    }
    open();
  }

  function jobEntries(jobList: Job[]): GalleryViewerEntry[] {
    return jobList.flatMap<GalleryViewerEntry>(job => job.images.length > 0
      ? job.images.map(image => ({ jobId: job.id, imageIndex: image.index, job }))
      : [{ jobId: job.id, imageIndex: null, job }]);
  }

  function openJobViewer(selectedJob: Job, sourceOverride?: GalleryViewerSource) {
    pendingFailureViewer.current = null;
    const source: GalleryViewerSource = sourceOverride ?? (isTrashView ? "trash" : "all");
    // In All jobs the viewer goes through the jobs as shown: the Generating row, then the grid.
    const entries = jobEntries(isJobsView ? [...generatingJobs, ...gridJobs] : jobs);
    let index = entries.findIndex(entry => entry.jobId === selectedJob.id);
    if (index < 0) {
      const selectedEntries = jobEntries([selectedJob]);
      entries.push(...selectedEntries);
      index = entries.length - selectedEntries.length;
    }
    setViewer({ id: ++viewerSessionId.current, entries, index, source, opener: jobSelectionKey(selectedJob.id) });
  }

  // The Generating row's tiles keep one callback, so an unchanged tile is not rendered again; it opens the viewer
  // as this render's openJobViewer would, from the state at the time of the press.
  const openJobViewerRef = useRef(openJobViewer);
  openJobViewerRef.current = openJobViewer;
  const openGeneratingJob = useCallback((job: Job) => openJobViewerRef.current(job), []);

  useEffect(() => {
    if (failureJobToView == null) return;
    filters.clearAll();
    showView("all");
    const sessionId = ++viewerSessionId.current;
    setViewer({
      id: sessionId,
      entries: jobEntries([failureJobToView]),
      index: 0,
      source: "all",
      opener: jobSelectionKey(failureJobToView.id),
    });
    pendingFailureViewer.current = {
      sessionId,
      jobId: failureJobToView.id,
      job: failureJobToView,
      previousStamp: paging.requestStamp,
    };
    setListToken(value => value + 1);
    onFailureJobViewed?.();
    // View clears search and filters. The viewer starts with this job alone while the All jobs list refreshes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [failureJobToView]);

  function openUnfiledViewer(selected: ImageTarget) {
    const byId = new Map(jobs.map(job => [job.id, job]));
    const entries: GalleryViewerEntry[] = unfiledImages(jobs).map(target => ({ ...target, job: byId.get(target.jobId) }));
    const index = entries.findIndex(entry => entry.jobId === selected.jobId && entry.imageIndex === selected.imageIndex);
    setViewer({ id: ++viewerSessionId.current, entries, index: Math.max(0, index), source: "unfiled", opener: imageTargetKey(selected) });
  }

  /** Images filed while the Unfiled view shows leave it at once; the viewer keeps its entries. */
  function dropFiled(filed: ImageTarget[]) {
    if (filed.length === 0 || !viewRef.current.isUnfiledView) return;
    const keys = new Set(filed.map(imageTargetKey));
    jobsSetterRef.current(current => {
      const next = withoutFiled(current, keys);
      const ids = current.map(job => job.id);
      for (const id of ids) if (!next.some(job => job.id === id)) unfiledPlaces.current.set(id, ids);
      return next;
    });
    selectedKeysSetterRef.current(current => new Set([...current].filter(key => !keys.has(key))));
  }

  /** An image taken out of its last album from the viewer comes back to the Unfiled grid. */
  function restoreUnfiled(job: Job, imageIndex: number) {
    if (!viewRef.current.isUnfiledView) return;
    jobsSetterRef.current(current => {
      const listed = current.find(value => value.id === job.id);
      if (listed) {
        const indexes = listed.unfiled_indexes ?? [];
        if (indexes.includes(imageIndex)) return current;
        return current.map(value => value === listed ? { ...value, unfiled_indexes: [...indexes, imageIndex].sort((a, b) => a - b) } : value);
      }
      // Back in its place: before the first job that followed it when it left, which keeps the api's
      // order even where creation times tie; a job never seen leaving goes by its creation time.
      const back = { ...job, unfiled_indexes: [imageIndex] };
      const seen = unfiledPlaces.current.get(job.id);
      const followers = new Set(seen ? seen.slice(seen.indexOf(job.id) + 1) : []);
      const at = seen ? current.findIndex(value => followers.has(value.id))
        : current.findIndex(value => Date.parse(value.created_at) < Date.parse(job.created_at));
      return at < 0 ? [...current, back] : [...current.slice(0, at), back, ...current.slice(at)];
    });
  }

  function openAlbumViewer(selectedItem: AlbumItem) {
    const entries: GalleryViewerEntry[] = items.map(item => ({
      jobId: item.job_id, imageIndex: item.image_index, url: item.url,
    }));
    const index = entries.findIndex(entry => entry.jobId === selectedItem.job_id && entry.imageIndex === selectedItem.image_index);
    setViewer({ id: ++viewerSessionId.current, entries, index: Math.max(0, index), source: "album", opener: albumItemSelectionKey(selectedItem) });
  }

  /** The empty Favorites' recent images open the viewer over the images shown, newest first, as All jobs would. */
  function openRecentViewer(selected: ImageTarget) {
    const entries: GalleryViewerEntry[] = recentVisible.map(({ job, image }) => ({ jobId: job.id, imageIndex: image.index, job }));
    const index = entries.findIndex(entry => entry.jobId === selected.jobId && entry.imageIndex === selected.imageIndex);
    setViewer({ id: ++viewerSessionId.current, entries, index: Math.max(0, index), source: "all", opener: imageTargetKey(selected) });
  }

  /** Favorites opens the viewer over its loaded images in its order; the viewer reads each job. */
  function openFavoritesViewer(selected: FavoriteItem) {
    const entries: GalleryViewerEntry[] = favorites.items.map(item => ({ jobId: item.job_id, imageIndex: item.image_index, url: item.url }));
    const index = entries.findIndex(entry => entry.jobId === selected.job_id && entry.imageIndex === selected.image_index);
    setViewer({ id: ++viewerSessionId.current, entries, index: Math.max(0, index), source: "favorites", opener: albumItemSelectionKey(selected) });
  }

  /**
   * Marks or unmarks one image: every view and the viewer show the change at once, and an api that
   * refuses it puts the mark back and throws. In Favorites an unmarked image's tile leaves the grid
   * at once and comes back, in its place, when the mark is put back; the open viewer keeps its entries.
   */
  async function changeFavorite(target: ImageTarget, next: boolean, previous: boolean, image?: Job["images"][number]): Promise<boolean> {
    const key = imageTargetKey(target);
    const same = (item: FavoriteItem) => item.job_id === target.jobId && item.image_index === target.imageIndex;
    if (marks.isPending(target.jobId, target.imageIndex)) return false;
    const listed = favoritesRef.current.find(same);
    if (!next && listed) unmarkedFavorites.current.set(key, listed);
    // An image marked while Favorites is open, which it did not list, as one the viewer's filmstrip
    // shows, is the newest favorite: its tile goes first, placed there rather than by a time, since the
    // PUT answers none and the browser's clock can lag the api's microsecond times. A later page that
    // lists it adds no second tile, and the next load replaces it with the api's own time.
    const fresh = image === undefined ? undefined : {
      job_id: target.jobId, image_index: target.imageIndex, url: image.url, thumbnail_url: image.thumbnail_url,
      width: image.width, height: image.height, favorite: true, favorited_at: new Date().toISOString(),
    };
    const unmarked = unmarkedFavorites.current.get(key);
    const back = next ? unmarked ?? fresh : undefined;
    const take = () => {
      favoritesSetterRef.current(current => current.filter(item => !same(item)));
      selectedKeysSetterRef.current(current => current.has(key) ? new Set([...current].filter(value => value !== key)) : current);
    };
    const put = (item: FavoriteItem | undefined, first = false) => {
      if (item && viewRef.current.isFavoritesView) favoritesSetterRef.current(current => withFavorite(current, item, { first }));
    };
    if (next) put(back, unmarked === undefined); else take();
    try {
      const changed = await marks.change(target.jobId, target.imageIndex, next, previous);
      if (changed && next) unmarkedFavorites.current.delete(key);
      return changed;
    } catch (error) {
      if (next) take(); else put(unmarkedFavorites.current.get(key));
      throw error;
    }
  }

  /** A tile's mark or unmark, outside Favorites; a refusal shows its error as the gallery's actions do. */
  async function tileFavorite(target: ImageTarget, next: boolean, image?: Job["images"][number]) {
    setOperationMessage(null);
    try { await changeFavorite(target, next, !next, image); }
    catch (failure) {
      reportErrors([{ key: "gallery.error.image", params: { job: target.jobId, image: target.imageIndex + 1, error: requestError(failure) } }]);
    }
  }

  /**
   * Unmarks Favorites images, from the selection bar or a tile's menu: each tile leaves the grid as its
   * request starts, a refused one comes back with its error, and the Undo toast offers to mark them again.
   */
  async function unfavoriteImages(selected: FavoriteItem[], { keepSelection = false }: ActionScope = {}) {
    if (busy || selected.length === 0) return;
    const errors: Notice[] = [];
    const removed: FavoriteItem[] = [];
    setOperationMessage(null);
    setProgress({ label: { key: "gallery.progress.unfavoriting" }, done: 0, total: selected.length });
    for (const [index, item] of selected.entries()) {
      try {
        if (await changeFavorite({ jobId: item.job_id, imageIndex: item.image_index }, false, true)) removed.push(item);
      } catch (failure) {
        errors.push({ key: "gallery.error.image", params: { job: item.job_id, image: item.image_index + 1, error: requestError(failure) } });
      }
      setProgress({ label: { key: "gallery.progress.unfavoriting" }, done: index + 1, total: selected.length });
    }
    setProgress(null);
    reportErrors(errors);
    showUndoToast({ unfavorited: removed });
    if (!keepSelection) clearGallerySelection();
  }

  /**
   * Undo of an unmark in Favorites: marks the images again and gives focus to the first one shown. The
   * toast's Undo runs once at a time (see `undo`), so no image is sent twice.
   */
  async function undoUnfavorite(unfavorited: FavoriteItem[]) {
    const failures: Notice[] = [];
    const marked: string[] = [];
    for (const item of unfavorited) {
      const target = { jobId: item.job_id, imageIndex: item.image_index };
      try {
        await changeFavorite(target, true, false);
        marked.push(imageTargetKey(target));
      } catch (failure) {
        failures.push({ key: "gallery.error.image", params: { job: item.job_id, image: item.image_index + 1, error: requestError(failure) } });
      }
    }
    reportErrors(failures);
    // The Undo button goes with its toast, so focus would fall to the page body.
    if (marked.length > 0) setFocusRestored({ ids: [], tiles: marked, view: currentView, albumToken: albumTokenRef.current });
  }

  function removeJobFromViewer(jobId: string) {
    setViewer(current => {
      if (!current) return current;
      const active = current.entries[current.index];
      const entries = current.entries.filter(entry => entry.jobId !== jobId);
      if (entries.length === 0) return null;
      const next = active && active.jobId !== jobId
        ? entries.findIndex(entry => entry.jobId === active.jobId && entry.imageIndex === active.imageIndex)
        : -1;
      return { ...current, entries, index: next >= 0 ? next : Math.min(current.index, entries.length - 1) };
    });
  }

  async function moveViewerJobToTrash(selectedJob: Job) {
    const current = viewer;
    const removedEntries = current?.entries.filter(entry => entry.jobId === selectedJob.id) ?? [];
    const originalIndex = current?.index ?? 0;
    const insertAt = current ? current.entries.findIndex(entry => entry.jobId === selectedJob.id) : 0;
    try {
      await trashJob(selectedJob.id);
      handleTrashed([selectedJob]);
      refreshAlbums(); refreshTrashSummary();
      if (current && removedEntries.length > 0) {
        const remaining = current.entries.filter(entry => entry.jobId !== selectedJob.id);
        if (remaining.length === 0) setViewer(null);
        else {
          const nextEntry = current.entries.find((entry, entryIndex) => entryIndex > originalIndex && entry.jobId !== selectedJob.id);
          const nextIndex = nextEntry
            ? remaining.findIndex(entry => entry.jobId === nextEntry.jobId && entry.imageIndex === nextEntry.imageIndex)
            : remaining.length - 1;
          setViewer({ ...current, entries: remaining, index: Math.max(0, nextIndex) });
        }
        showUndoToast({ ids: [selectedJob.id], viewerRestore: { sessionId: current.id, at: Math.max(0, insertAt), entries: removedEntries } });
      } else showUndoToast({ ids: [selectedJob.id] });
    } catch (error) {
      throw new NoticeError(requestError(error));
    }
  }

  async function restoreViewerJob(selectedJob: Job) {
    const restored = await restoreJob(selectedJob.id);
    handleRestored([restored]);
    refreshAlbums(); refreshTrashSummary();
    removeJobFromViewer(selectedJob.id);
  }

  async function deleteViewerJob(selectedJob: Job) {
    try {
      await deleteJob(selectedJob.id, { onlyIfTrashed: true });
      handlePermanentlyDeleted([selectedJob.id]);
      notifyJobsDeleted([selectedJob.id]);
    } catch (error) {
      const race = deleteRace(error);
      if (race) {
        if (race === "deleted") handlePermanentlyDeleted([selectedJob.id]);
        else handlePermanentlyDeleted([], [selectedJob.id]);
        setOperationMessage({ key: "gallery.message.alreadyGone" });
        notifyJobsDeleted([selectedJob.id]);
        refreshAlbums(); refreshTrashSummary();
        removeJobFromViewer(selectedJob.id);
        return;
      }
      throw new NoticeError(requestError(error));
    }
    refreshAlbums(); refreshTrashSummary();
    removeJobFromViewer(selectedJob.id);
  }

  async function undoTrash(currentToast: TrashToast) {
    const restored: Job[] = [];
    const failures = await runBatch("restore", currentToast.ids, null, results => {
      const jobs = results.flatMap(result => result.status === "ok" && result.job ? [result.job] : []);
      restored.push(...jobs);
      handleRestored(jobs);
      return results.filter(result => result.status !== "ok").map(batchFailure);
    });
    if (restored.length > 0) { refreshAlbums(); refreshTrashSummary(); }
    if (currentToast.viewerRestores.length > 0 && restored.length > 0) {
      const restoredById = new Map(restored.map(job => [job.id, job]));
      setViewer(current => {
        if (!current) return current;
        const selected = current.entries[current.index];
        let entries = current.entries;
        // Each move recorded its place in the entries left by the moves before it, so putting them back
        // latest first gives every job its own place again.
        for (const restore of [...currentToast.viewerRestores].reverse()) {
          if (restore.sessionId !== current.id) continue;
          const additions = restore.entries.filter(entry => restoredById.has(entry.jobId))
            .map(entry => ({ ...entry, job: restoredById.get(entry.jobId) }));
          if (additions.length === 0) continue;
          entries = entries.filter(entry => !additions.some(addition => addition.jobId === entry.jobId));
          entries.splice(Math.min(restore.at, entries.length), 0, ...additions);
        }
        if (entries === current.entries) return current;
        const selectedIndex = selected ? entries.findIndex(entry => entry.jobId === selected.jobId && entry.imageIndex === selected.imageIndex) : -1;
        return { ...current, entries, index: selectedIndex >= 0 ? selectedIndex : current.index };
      });
    }
    reportErrors(failures);
    if (restored.length) {
      setOperationMessage({ key: "gallery.message.restored", params: { count: restored.length } });
      // The Undo button goes with its toast, so focus would fall to the page body.
      // The restore asks for the album's items again, so an album shows the tile from the load after the
      // albumToken now rendered, read from the ref: a reload that landed while the restores ran, such as
      // a search's, came before them and does not count.
      setFocusRestored({ ids: restored.map(job => job.id), view: currentView, albumToken: albumTokenRef.current + 1 });
    }
  }

  /** In Unfiled and Favorites the selected images; in All jobs every image of each selected job. */
  function selectedAddTargets(): ImageTarget[] {
    if (isFavoritesView) return selectedFavoriteItems().map(item => ({ jobId: item.job_id, imageIndex: item.image_index }));
    if (isUnfiledView) return selectedUnfiledImages();
    const ids = selectedJobIds();
    return jobs.filter(job => ids.includes(job.id)).flatMap(job => job.images.map(image => ({ jobId: job.id, imageIndex: image.index })));
  }

  async function addImagesToAlbum(targets: ImageTarget[], album: Pick<Album, "id" | "name">, { keepSelection = false }: ActionScope = {}) {
    if (busy) return;
    const filed: ImageTarget[] = [];
    const errors: Notice[] = [];
    setOperationMessage(null);
    setProgress({ label: { key: "gallery.progress.adding", params: { album: album.name } }, done: 0, total: targets.length });
    let added = 0;
    for (const [index, target] of targets.entries()) {
      try {
        await addAlbumItem(album.id, target.jobId, target.imageIndex);
        added += 1;
        filed.push(target);
      } catch (failure) {
        errors.push({ key: "gallery.error.image", params: { job: target.jobId, image: target.imageIndex + 1, error: requestError(failure, "albums.requestFailed") } });
      }
      setProgress({ label: { key: "gallery.progress.adding", params: { album: album.name } }, done: index + 1, total: targets.length });
    }
    setProgress(null);
    reportErrors(errors);
    setOperationMessage({ key: "gallery.message.added", params: { count: added, album: album.name } });
    // The selection bar, the picker of a tile's menu (the tile's Add to album) and a new album all end here, so they all
    // give the cue; an add that does not pass through here calls showBrief itself.
    if (added > 0) showBrief({ key: "gallery.message.added", params: { count: added, album: album.name } });
    dropFiled(filed);
    refreshAlbums();
    if (!keepSelection) clearGallerySelection();
  }

  async function removeAlbumImages(selected: AlbumItem[], { keepSelection = false }: ActionScope = {}) {
    if (albumId === null || busy || selected.length === 0) return;
    const album = albums.find(value => value.id === albumId);
    const name = album?.name ?? UNKNOWN_ALBUM_NAME;
    const errors: Notice[] = [];
    setOperationMessage(null);
    setProgress({ label: { key: "gallery.progress.removing", params: { album: name } }, done: 0, total: selected.length });
    const removed = new Set<string>();
    for (const [index, item] of selected.entries()) {
      try {
        await removeAlbumItem(albumId, item.job_id, item.image_index);
        removed.add(albumItemSelectionKey(item));
      } catch (failure) {
        errors.push({ key: "gallery.error.image", params: { job: item.job_id, image: item.image_index + 1, error: requestError(failure, "albums.requestFailed") } });
      }
      setProgress({ label: { key: "gallery.progress.removing", params: { album: name } }, done: index + 1, total: selected.length });
    }
    setProgress(null);
    reportErrors(errors);
    setOperationMessage({ key: "gallery.message.removed", params: { count: removed.size, album: name } });
    // Sighted users need the reassurance that the jobs stay too, so it shows as a brief line, as an add does.
    if (removed.size > 0) showBrief({ key: "gallery.message.removed", params: { count: removed.size, album: name } });
    // The removed images leave the grid at once; the album's items then load again behind them.
    setItems(current => current.filter(item => !removed.has(albumItemSelectionKey(item))));
    selectedKeysSetterRef.current(current => new Set([...current].filter(key => !removed.has(key))));
    refreshAlbums();
    if (!keepSelection) clearGallerySelection();
  }

  function removeSelectedAlbumImages() {
    return removeAlbumImages(selectedAlbumItems());
  }

  /** Runs a tile's menu action on that tile alone, then puts focus back by the tile. */
  function runTileAction(fromTile: TileFocus, action: () => Promise<void>) {
    void action().finally(() => setFocusAfter(fromTile));
  }

  function openTilePicker(job: { id: string; images: Pick<Job["images"][number], "index" | "thumbnail_url">[] }, imageIndexes: number[], fromTile: TileFocus) {
    const images = imageIndexes.flatMap(index => {
      const image = job.images.find(value => value.index === index);
      return image ? [{ index, thumbnailUrl: image.thumbnail_url }] : [];
    });
    setTilePicker({ id: ++tilePickerId.current, jobId: job.id, images, fromTile });
  }

  function pickerTargets(picker: TilePicker, imageIndexes: number[]): ImageTarget[] {
    return imageIndexes.map(imageIndex => ({ jobId: picker.jobId, imageIndex }));
  }

  /**
   * Learns how many images an album tile's job has, for its Move job to trash label. A read under way
   * is not started again; one that failed is tried again on a later open.
   */
  function learnImageCount(jobId: string) {
    if (jobImageCounts.has(jobId) || imageCountReads.current.has(jobId)) return;
    imageCountReads.current.add(jobId);
    void getJob(jobId).then(job => setJobImageCounts(current => new Map(current).set(jobId, job.images.length)))
      .catch(() => { /* the label then names the job without its image count */ })
      .finally(() => imageCountReads.current.delete(jobId));
  }

  // Once a tile's menu action has finished and the view has settled, focus that a removed tile
  // took with it goes to the tile, if it is still shown, else the next tile's open button, else the
  // one before, else the grid. Focus the user has put somewhere else stays where it is.
  useEffect(() => {
    if (focusAfter === null || busy || itemsLoading || loading) return;
    setFocusAfter(null);
    const active = document.activeElement;
    if (active instanceof HTMLElement && active !== document.body && active.isConnected) return;
    const grid = gridElement.current?.isConnected ? gridElement.current : null;
    const shown = new Map(Array.from(grid?.querySelectorAll<HTMLElement>("[data-tile-key]") ?? []).map(tile => [tile.dataset.tileKey!, tile]));
    const own = shown.get(focusAfter.key);
    if (own) {
      (own.querySelector<HTMLElement>(focusAfter.control ?? ".gallery-tile-menu") ?? own.querySelector<HTMLElement>(".gallery-tile-menu"))?.focus();
      return;
    }
    const at = focusAfter.order.indexOf(focusAfter.key);
    const neighbours = at < 0 ? focusAfter.order : [...focusAfter.order.slice(at + 1), ...focusAfter.order.slice(0, at).reverse()];
    const next = neighbours.map(key => shown.get(key)).find(tile => tile !== undefined);
    const target = next?.querySelector<HTMLElement>(".gallery-tile-action") ?? grid ?? mainElement.current;
    target?.focus();
  }, [focusAfter, busy, itemsLoading, loading]);

  // When the viewer closes, by any way, its focused control goes with it and focus would fall to the
  // page body. It goes back to the open button of the tile that opened the viewer while that tile is
  // shown, in the grid or the Generating row, else to the grid, else to the gallery; focus already
  // elsewhere, as in a drawer that Reuse settings opened, stays where it is.
  const viewerOpener = useRef<string | null>(null);
  useEffect(() => {
    if (viewer !== null) {
      viewerOpener.current = viewer.opener;
      return;
    }
    const opener = viewerOpener.current;
    if (opener === null) return;
    viewerOpener.current = null;
    const loadsBefore = focusSearchAfterViewer.current;
    if (loadsBefore !== null) {
      // With a fine pointer focus goes to the search box, where the search can be changed. A touch
      // screen would raise its keyboard there, over the results, so focus goes to the results instead.
      // The grid is replaced by the loading text while the search loads, so focus waits in the gallery
      // until the results are shown. A search that started no load, as one equal to the one applied,
      // also from an album whose search All jobs already holds, leaves the results shown, which take it
      // at once.
      focusSearchAfterViewer.current = null;
      if (window.matchMedia?.("(pointer: coarse)").matches === true) {
        focusResultsAfterLoad.current = null;
        if (paging.firstPageLoads() === loadsBefore) resultsTarget()?.focus();
        else {
          mainElement.current?.focus();
          // A load already under way when this one started does not change `loading` again.
          focusResultsAfterLoad.current = loading ? "end" : "start";
        }
      } else {
        searchInput.current?.focus();
      }
      return;
    }
    const active = document.activeElement;
    if (active instanceof HTMLElement && active !== document.body && active.isConnected) return;
    const grid = gridElement.current?.isConnected ? gridElement.current : null;
    const tile = Array.from(mainElement.current?.querySelectorAll<HTMLElement>("[data-tile-key]") ?? []).find(element => element.dataset.tileKey === opener);
    (tile?.querySelector<HTMLElement>(".gallery-tile-action") ?? grid ?? mainElement.current)?.focus();
  }, [viewer]);

  useEffect(() => {
    const phase = focusResultsAfterLoad.current;
    if (phase === null) return;
    if (loading) {
      focusResultsAfterLoad.current = "end";
      return;
    }
    if (phase !== "end") return;
    focusResultsAfterLoad.current = null;
    // Focus the user has moved meanwhile stays where they put it.
    if (document.activeElement === mainElement.current) resultsTarget()?.focus();
  }, [loading]);

  /** Where the results of a search are: the grid, else the no-match state's Clear filters, else the gallery. */
  function resultsTarget(): HTMLElement | null {
    if (gridElement.current?.isConnected) return gridElement.current;
    if (noMatchButton.current?.isConnected) return noMatchButton.current;
    return mainElement.current;
  }

  const trashNote = summary === null ? null : summary.retention_days === 0
    ? t("trash.noteKept")
    : t("trash.note", { count: summary.retention_days });
  // On a phone a tile is a column's share of the gallery, which is at most the viewport's width.
  // Elsewhere the slider's size is a tile's minimum width and the columns stretch to share the row,
  // so a tile is as wide as the measured grid gives it, or the slider's size until it is measured.
  const cssTileSize = isPhone ? Math.ceil((viewportWidth || window.innerWidth) / columns)
    : gridWidth > 0 ? galleryTileWidth(gridWidth, tileSize) : tileSize;
  const thumbnailSize = thumbnailSizeForTile(cssTileSize, window.devicePixelRatio || 1);
  const gridStyle: CSSProperties = isPhone
    ? { display: "grid", gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))`, gap: 8 }
    : { display: "grid", gridTemplateColumns: `repeat(auto-fill, minmax(min(100%, ${tileSize}px), 1fr))`, gap: GALLERY_GRID_GAP };
  // A tile fills its column; the stylesheet sizes its image from the tile's width.
  const tileWidth = "100%";
  // The sections' headings are worked out at each render, so a page left open past midnight
  // relabels its days on the next one.
  const now = new Date();
  /**
   * A view's tiles in its own order, in runs of one local day of the view's time field, each under
   * its day's heading. A section spans the grid and takes its columns, so tiles line up across
   * sections; selection, focus and paging still go by the view's whole order.
   */
  function sectioned<T>(list: readonly T[], time: (item: T) => string | null | undefined, tile: (item: T) => ReactNode) {
    return gallerySections(list, time).map(section => <div key={section.key} className="gallery-section">
      {section.day !== null && <Title order={3} className="gallery-section-title">{gallerySectionLabel(section.day, now, locale, t)}</Title>}
      {section.items.map(tile)}
    </div>);
  }

  // An album the list does not hold, while it loads or after it failed, has no name to show, never its id.
  const openAlbumName = albums.find(album => album.id === albumId)?.name;
  const albumName = openAlbumName ?? UNKNOWN_ALBUM_NAME;
  // A change of view is announced, once, by a status that stays mounted; the view the gallery opens on is not.
  // The view is told apart by what it is, not by the words that name it, so renaming the open album or
  // switching the language, which change the words and not the view, announce nothing.
  const viewKey = isTrashView ? "trash" : albumId !== null ? `album:${albumId}` : isFavoritesView ? "favorites" : isUnfiledView ? "unfiled" : isAlbumsView ? "albums" : "all";
  const viewName = isTrashView ? t("trash.title") : albumId !== null ? `${t("albums.label")} ${t("albums.breadcrumb.separator")} ${albumName}`
    : viewLabel(isFavoritesView ? "favorites" : isUnfiledView ? "unfiled" : isAlbumsView ? "albums" : "all", t);
  const [viewAnnouncement, setViewAnnouncement] = useState("");
  const announcedView = useRef(viewKey);
  useEffect(() => {
    if (announcedView.current === viewKey) return;
    announcedView.current = viewKey;
    setViewAnnouncement(t("gallery.view.shown", { view: viewName }));
  }, [viewKey]);

  // Where focus goes once a press has changed the view, which took away the control that was pressed: the
  // album's name after opening it, the card of the album the user came from after the way back to the cards
  // (scrolled into view, clear of the views band), and the tab that becomes current after Trash's way back.
  const pendingFocus = useRef<{ kind: "name" } | { kind: "card"; albumId: string } | { kind: "tab"; view: GalleryView } | null>(null);
  useEffect(() => {
    const created = newAlbumId.current;
    if (created === null) return;
    if (albumErrorMessage !== null) { newAlbumId.current = null; return; }
    if (!albums.some(album => album.id === created)) return;
    newAlbumId.current = null;
    if (!isAlbumsView) return;
    const card = mainElement.current?.querySelector<HTMLElement>(`[data-album-id="${CSS.escape(created)}"] .gallery-album-card__open`);
    // Focus scrolls the card into view, clear of the band above it (see its scroll margin).
    card?.focus();
    card?.scrollIntoView({ block: "nearest" });
  }, [albums, albumErrorMessage, isAlbumsView]);
  useEffect(() => {
    const target = pendingFocus.current;
    if (target === null) return;
    pendingFocus.current = null;
    const area = mainElement.current?.closest(".gallery-area");
    if (!area) return;
    const found = target.kind === "name" ? area.querySelector<HTMLElement>(".gallery-breadcrumb__name")
      : target.kind === "card" ? area.querySelector<HTMLElement>(`[data-album-id="${CSS.escape(target.albumId)}"] .gallery-album-card__open`) ?? area.querySelector<HTMLElement>("[data-album-new]")
      : area.querySelector<HTMLElement>(`.gallery-view-tab--${target.view}`);
    found?.focus();
  }, [albumId, isAlbumsView, isTrashView, isFavoritesView, isUnfiledView, albums]);
  const selectedIds = selectedJobIds();
  const selectedItems = selectedAlbumItems();
  const jobKeys = jobs.filter(selectableJob).map(job => jobSelectionKey(job.id));
  const itemKeys = items.map(albumItemSelectionKey);
  const unfiled = isUnfiledView ? unfiledImages(jobs) : [];
  const unfiledKeys = unfiled.map(imageTargetKey);
  const favoriteKeys = favorites.items.map(albumItemSelectionKey);
  const currentKeys = isFavoritesView ? favoriteKeys : albumId !== null ? itemKeys : isUnfiledView ? unfiledKeys : jobKeys;
  const recentImages = favoritesEmpty ? recent.jobs.filter(job => !isActiveJob(job)).flatMap(job => job.images.map(image => ({ job, image }))) : [];
  const recentVisible = recentImages.slice(0, recentShown);
  const isAllJobsView = albumId === null && !isTrashView;
  const addAlbumMenu = isAllJobsView && selectedKeys.size > 0;
  const jobsById = new Map(jobs.map(job => [job.id, job]));
  // In All jobs the queued and running jobs show in the Generating row above the grid, not in it. The
  // loaded list keeps them in the api's order, so the cursor, paging and sections are as before. A
  // listed job takes the queue's current state; the queue's other jobs join it without a search, where
  // All jobs lists every job, while a searched list shows only those its pages list (see above).
  // A job the gallery has found deleted, as a Load more cursor the api no longer has, stays out while
  // the queue still reports it, until the queue's next poll finds it gone too.
  const queueById = new Map((queueJobs ?? []).map(job => [job.id, job]));
  const generatingJobs = !isJobsView ? [] : [
    ...jobs.filter(isActiveJob).map(job => queueById.get(job.id) ?? job),
    ...(filters.key !== NO_FILTERS ? [] : (queueJobs ?? []).filter(job => !jobsById.has(job.id) && !deletedIds.current.has(job.id))),
  ].sort(generatingOrder);
  const gridJobs = isJobsView ? jobs.filter(job => !isActiveJob(job)) : jobs;
  useEffect(() => {
    const pending = pendingFailureViewer.current;
    if (pending === null || !isJobsView || paging.requestStamp === pending.previousStamp) return;
    if (paging.loadedStamp !== paging.requestStamp) {
      if (error !== null && !loading) pendingFailureViewer.current = null;
      return;
    }
    const entries = jobEntries([...generatingJobs, ...gridJobs]);
    let index = entries.findIndex(entry => entry.jobId === pending.jobId);
    if (index < 0) {
      entries.push(...jobEntries([pending.job]));
      index = entries.length - jobEntries([pending.job]).length;
    }
    if (viewer?.id === pending.sessionId) setViewer({ ...viewer, entries, index, source: "all" });
    pendingFailureViewer.current = null;
  }, [isJobsView, paging.requestStamp, paging.loadedStamp, error, loading, jobs, queueJobs, viewer]);
  // Every tile of the view in order, also those that cannot be selected, for focus after a removal.
  const tileOrder = isFavoritesView ? favoriteKeys : albumId !== null ? itemKeys : isUnfiledView ? unfiledKeys : jobs.map(job => jobSelectionKey(job.id));

  // A tile's Add to album or Favorites… picker closes once its tile has left the view, by a Refresh
  // that no longer lists the job, a deletion elsewhere or any other way, since the api would refuse
  // the add. Only job tiles, Unfiled and Favorites tiles open them; it waits while their list loads.
  useEffect(() => {
    if (loading) return;
    for (const [picker, close] of [[tilePicker, () => setTilePicker(null)], [favoritePicker, () => setFavoritePicker(null)]] as const) {
      if (picker === null) continue;
      const { jobId, fromTile } = picker;
      // Trash lists the trashed jobs its Favorites… picker is opened for.
      if (tileOrder.includes(fromTile.key) && !deletedIds.current.has(jobId) && (isTrashView || !trashedIds.current.has(jobId))) continue;
      close();
      setFocusAfter(fromTile);
    }
  });

  tileOrderRef.current = tileOrder;
  // A load records the tiles shown as it starts (onLoadStart above), and the record goes once it has
  // ended: settled, or ended by a refresh or another list, whose start discards its page. The page a
  // load brings arrives in the render that ends it, and this runs after that render's commit, so a Load
  // more the page takes away still finds the record as it unmounts.
  useEffect(() => {
    loadFrom.current = null;
  }, [loadsEnded, favorites.loadsEnded]);
  // A load that took away a focused Load more gives focus to the open button of the first tile it
  // added, else the grid. Load more says so only if it held focus as it went, so focus anywhere else
  // stays where it is; this runs in the same commit, before the browser takes any input, so nothing
  // can have moved focus from the page body in between.
  useLayoutEffect(() => {
    if (focusAdded === null) return;
    setFocusAdded(null);
    const grid = gridElement.current?.isConnected ? gridElement.current : null;
    const added = Array.from(grid?.querySelectorAll<HTMLElement>("[data-tile-key]") ?? []).find(tile => !focusAdded.has(tile.dataset.tileKey!));
    (added?.querySelector<HTMLElement>(".gallery-tile-action") ?? grid)?.focus();
  }, [focusAdded]);

  // After an Undo, the first restored tile in the view's order takes focus once it is shown, unless
  // focus has gone somewhere else meanwhile or the view has changed. A view that has settled without
  // the tile, such as a search that does not list it, drops the request, so a later load that brings
  // the tile does not take focus from wherever it is by then.
  useEffect(() => {
    if (focusRestored === null) return;
    const active = document.activeElement;
    if (focusRestored.view !== currentView || (active instanceof HTMLElement && active !== document.body && active.isConnected)) {
      setFocusRestored(null);
      return;
    }
    const ids = new Set(focusRestored.ids);
    const tiles = focusRestored.tiles ? new Set(focusRestored.tiles) : null;
    const grid = gridElement.current?.isConnected ? gridElement.current : null;
    const tile = Array.from(grid?.querySelectorAll<HTMLElement>("[data-tile-key]") ?? []).find(element => tiles ? tiles.has(element.dataset.tileKey!) : ids.has(tileJobId(element.dataset.tileKey!)));
    if (tile === undefined) {
      // An album's reload after the restore may fail; its error then stands in for the tile.
      const restoreLoaded = albumId === null || (!itemsLoading && itemsLoadedFor >= focusRestored.albumToken);
      if (!loading && restoreLoaded) setFocusRestored(null);
      return;
    }
    setFocusRestored(null);
    tile.querySelector<HTMLElement>(".gallery-tile-action")?.focus();
  });
  /**
   * A tile's More actions: Select or Deselect where the tile can be selected, then Open, then the
   * view's quick actions for this tile alone, which leave out what cannot apply to it.
   */
  function tileActions(key: string | null, open: () => void, openDisabled = false, quick: GalleryTileAction[] = []): GalleryTileAction[] {
    const actions: GalleryTileAction[] = [];
    if (key !== null) {
      actions.push({
        key: "select", label: selectedKeys.has(key) ? t("gallery.tile.menu.deselect") : t("gallery.tile.menu.select"),
        disabled: busy, onClick: () => changeSelection(key, currentKeys, { shiftKey: false }),
      });
    }
    actions.push({ key: "open", label: t("gallery.tile.menu.open"), disabled: openDisabled, onClick: open });
    return [...actions, ...quick.map((action, index) => ({ ...action, disabled: busy || action.disabled === true, divider: index === 0 }))];
  }
  /** Move to trash acts on the whole job, and says so where the job has several images or the tile shows one image. */
  function trashLabel(imageCount: number | undefined, imageTile: boolean): string {
    if (imageCount !== undefined && imageCount > 1) return t("gallery.tile.menu.moveJobImages", { count: imageCount });
    return imageTile ? t("gallery.tile.menu.moveJob") : t("gallery.selection.moveToTrash");
  }
  /**
   * An image tile's Add to favorites or Remove from favorites, by its mark. A trashed job's image can
   * be unmarked but not marked, as the api allows, so there an unmarked image has no entry.
   */
  function favoriteEntry(target: ImageTarget, favorite: boolean, fromTile: TileFocus, trashed: boolean): GalleryTileAction[] {
    if (trashed && !favorite) return [];
    return [{
      key: "favorite", label: favorite ? t("gallery.tile.menu.unfavorite") : t("gallery.tile.menu.favorite"),
      // Unavailable while a change of this image is under way, as the viewer's heart is.
      disabled: marks.isPending(target.jobId, target.imageIndex),
      onClick: () => runTileAction(fromTile, () => tileFavorite(target, !favorite)),
    }];
  }
  /** A job tile's entry: on a job of one image it acts on that image, on several it asks which. */
  function jobFavoriteEntry(job: Job, fromTile: TileFocus): GalleryTileAction[] {
    const trashed = job.trashed_at !== null;
    const images = job.images.map(image => ({ index: image.index, thumbnailUrl: image.thumbnail_url, favorite: marks.isFavorite(job.id, image.index, image.favorite) }));
    if (images.length === 1) return favoriteEntry({ jobId: job.id, imageIndex: images[0]!.index }, images[0]!.favorite, fromTile, trashed);
    const offered = trashed ? images.filter(image => image.favorite) : images;
    if (offered.length === 0) return [];
    return [{ key: "favorite", label: t("gallery.tile.menu.favorites"), disabled: job.images.some(image => marks.isPending(job.id, image.index)), onClick: () => setFavoritePicker({ id: ++tilePickerId.current, jobId: job.id, images: offered, fromTile }) }];
  }
  function jobQuickActions(job: Job, key: string): GalleryTileAction[] {
    const fromTile = { key, order: tileOrder };
    const keep = { keepSelection: true };
    if (isTrashView) {
      return [
        { key: "restore", label: t("gallery.selection.restore"), onClick: () => runTileAction(fromTile, () => restoreJobs([job.id], keep)) },
        ...jobFavoriteEntry(job, fromTile),
        { key: "delete", label: t("gallery.selection.deletePermanently"), danger: true, onClick: () => setConfirmation({ kind: "permanent", ids: [job.id], count: 1, fromTile }) },
      ];
    }
    // A queued or running job has nothing to add and cannot go to the trash (the api answers job_active).
    if (!selectableJob(job)) return [];
    const actions: GalleryTileAction[] = [];
    if (job.images.length > 0) {
      actions.push({ key: "add", label: t("gallery.tile.menu.addToAlbum"), onClick: () => openTilePicker(job, job.images.map(image => image.index), fromTile) });
    }
    actions.push(...jobFavoriteEntry(job, fromTile));
    if (onRegenerate !== undefined && canRegenerate(job)) {
      actions.push({
        key: "regenerate", label: t("gallery.tile.menu.regenerate"), onClick: () => {
          // Focus goes back to the tile's More actions, and on a phone the create drawer Regenerate opens
          // hands it back there when it closes after the post.
          Array.from(gridElement.current?.querySelectorAll<HTMLElement>("[data-tile-key]") ?? [])
            .find(element => element.dataset.tileKey === key)?.querySelector<HTMLElement>(".gallery-tile-menu")?.focus();
          onRegenerate(job);
        },
      });
    }
    actions.push({ key: "trash", label: trashLabel(job.images.length, false), danger: true, onClick: () => runTileAction(fromTile, () => moveJobsToTrash([job.id], keep)) });
    return actions;
  }
  function albumItemQuickActions(item: AlbumItem): GalleryTileAction[] {
    const fromTile = { key: albumItemSelectionKey(item), order: tileOrder };
    const keep = { keepSelection: true };
    const target = { jobId: item.job_id, imageIndex: item.image_index };
    return [
      { key: "remove", label: t("gallery.tile.menu.removeFromAlbum"), onClick: () => runTileAction(fromTile, () => removeAlbumImages([item], keep)) },
      ...favoriteEntry(target, marks.isFavorite(item.job_id, item.image_index, item.favorite), fromTile, false),
      { key: "trash", label: trashLabel(jobImageCounts.get(item.job_id), true), danger: true, onClick: () => runTileAction(fromTile, () => moveJobsToTrash([item.job_id], keep)) },
    ];
  }
  function unfiledQuickActions(target: ImageTarget): GalleryTileAction[] {
    const fromTile = { key: imageTargetKey(target), order: tileOrder };
    const job = jobsById.get(target.jobId);
    const image = job?.images.find(value => value.index === target.imageIndex);
    return [
      ...(job ? [{ key: "add", label: t("gallery.tile.menu.addToAlbum"), onClick: () => openTilePicker(job, [target.imageIndex], fromTile) }] : []),
      ...favoriteEntry(target, marks.isFavorite(target.jobId, target.imageIndex, image?.favorite), fromTile, false),
      { key: "trash", label: trashLabel(job?.images.length, true), danger: true, onClick: () => runTileAction(fromTile, () => moveJobsToTrash([target.jobId], { keepSelection: true })) },
    ];
  }
  /** In Favorites: Remove from favorites, as the selection bar does it, then Add to album… and Move job to trash. */
  function favoriteQuickActions(item: FavoriteItem): GalleryTileAction[] {
    const fromTile = { key: albumItemSelectionKey(item), order: tileOrder };
    const keep = { keepSelection: true };
    const job = { id: item.job_id, images: [{ index: item.image_index, thumbnail_url: item.thumbnail_url }] };
    return [
      { key: "favorite", label: t("gallery.tile.menu.unfavorite"), disabled: marks.isPending(item.job_id, item.image_index), onClick: () => runTileAction(fromTile, () => unfavoriteImages([item], keep)) },
      { key: "add", label: t("gallery.tile.menu.addToAlbum"), onClick: () => openTilePicker(job, [item.image_index], fromTile) },
      { key: "trash", label: trashLabel(jobImageCounts.get(item.job_id), true), danger: true, onClick: () => runTileAction(fromTile, () => moveJobsToTrash([item.job_id], keep)) },
    ];
  }
  /** An image tile's open button names the image, then, for a favorite, that it is one: the heart is only drawn. */
  function imageTileName(name: string, favorite: boolean): string {
    return favorite ? t("gallery.tile.favoriteName", { name }) : name;
  }
  function favoriteMark(favorite: boolean) {
    return favorite ? <IconHeartFilled size={16} aria-hidden="true" className="gallery-favorite-mark gallery-tile-favorite" /> : null;
  }
  function selectCheckbox(key: string, label: string) {
    const selected = selectedKeys.has(key);
    return <UnstyledButton role="checkbox" aria-checked={selected} aria-label={label}
      className="gallery-tile-checkbox" disabled={busy} onClick={event => {
        event.stopPropagation();
        changeSelection(key, currentKeys, event);
      }}>{selected ? <IconCheck size={16} aria-hidden="true" /> : null}</UnstyledButton>;
  }
  /**
   * A tile's Add to album button, beside its More actions: it opens the picker More actions' Add to
   * album… opens, for the same images. It is left out while Select mode is on or a selection exists,
   * where the selection bar's Add to album files the selection and a tap belongs to the checkbox.
   */
  function albumButton(label: string, job: { id: string; images: Pick<Job["images"][number], "index" | "thumbnail_url">[] }, imageIndexes: number[], key: string) {
    if (selectMode || selectedKeys.size > 0) return null;
    return <UnstyledButton className="gallery-tile-album" aria-label={label} title={t("gallery.selection.addToAlbumMenu")} disabled={busy}
      onClick={() => openTilePicker(job, imageIndexes, { key, order: tileOrder, control: ".gallery-tile-album" })}>
      <IconLibraryPlus size={18} aria-hidden="true" />
    </UnstyledButton>;
  }
  /** A job's tile, in the grid of All jobs or Trash and in the Generating row. */
  function jobTile(job: Job): ReactNode {
    const key = jobSelectionKey(job.id);
    const selectable = selectableJob(job);
    const selected = selectedKeys.has(key);
    const state = jobStateLabel(job.state, t);
    const deleted = isTrashView && job.purge_at ? t("gallery.tile.deletedIn", { count: remainingDays(job.purge_at) }) : null;
    const noImage = job.state === "succeeded" && job.images[0] === undefined;
    // The name starts with what the tile shows: the job id and its state, then that it has no image
    // and, in Trash, when it is deleted.
    // The preset and the typed prompt, the line under the caption, cut to its first characters so
    // the name, which gives it as shown, stays short; the title keeps the whole.
    const { line: promptLine, whole: promptWhole } = tilePromptLine(job, t("gallery.tile.promptSeparator"));
    const details = [noImage ? t("gallery.tile.noImageInName") : null, promptLine || null, deleted].filter(value => value !== null);
    const name = details.length === 0 ? t("gallery.tile.viewJob", { job: job.id, state })
      : t("gallery.tile.viewJobWith", { job: job.id, state, details: details.join(t("gallery.tile.detailSeparator")) });
    return <Box key={job.id} className="gallery-tile" data-selected={selected} data-tile-key={key}>
      {selectable && selectCheckbox(key, t("gallery.tile.selectJob", { job: job.id }))}
      <UnstyledButton disabled={busy} className="gallery-tile-action" aria-label={name}
        onMouseEnter={preloadGalleryImageViewer} onFocus={preloadGalleryImageViewer}
        onClick={event => {
          if (!selectable) {
            if (!selectMode && selectedKeys.size === 0 && !event.ctrlKey && !event.metaKey && !event.shiftKey) openJobViewer(job);
            return;
          }
          handleTileClick(event, key, currentKeys, () => openJobViewer(job));
        }} style={{ width: tileWidth }}>
        <Card withBorder radius="md" padding="sm" h="100%" style={selected ? { borderColor: "var(--mantine-color-violet-5)", background: "var(--mantine-color-violet-light)" } : undefined}>
          {/* The placeholders draw their label from data-label, so the button's text is the caption
              its name starts with; the caption repeats the state. A running job's placeholder moves. */}
          {job.state === "succeeded" && job.images[0] !== undefined ? <ThumbnailImage src={thumbnailUrl(job.images[0].thumbnail_url, thumbnailSize)} alt={t("gallery.tile.firstImage", { job: job.id })} fit="cover" radius="sm" className="gallery-tile-image" />
            : job.state !== "succeeded" ? <Center className="gallery-tile-image" data-state={job.state} style={{ borderRadius: "var(--mantine-radius-sm)", background: "var(--mantine-color-dark-6)" }}><Badge color={job.state === "failed" || job.state === "lost" ? "red" : "blue"} variant="light" size="sm"><span className="gallery-tile-drawn" data-label={state} /></Badge></Center>
              : <Center className="gallery-tile-image" style={{ borderRadius: "var(--mantine-radius-sm)", background: "var(--mantine-color-dark-6)" }}><Text c="dimmed" size="sm" className="gallery-tile-drawn" data-label={t("gallery.tile.noImage")} /></Center>}
          <Group justify="space-between" mt="sm" wrap="nowrap" className="gallery-tile-caption"><Text fw={600} truncate>{job.id}</Text><Text c="dimmed" size="xs">{state}</Text></Group>
          {promptLine !== "" && <Text c="dimmed" size="xs" truncate="end" title={promptWhole} className="gallery-tile-prompt">{promptLine}</Text>}
          {deleted !== null && <Text c="dimmed" size="xs">{deleted}</Text>}
        </Card>
      </UnstyledButton>
      {!isTrashView && selectable && job.images.length > 0
        && albumButton(t("gallery.tile.addJobToAlbum", { job: job.id }), job, job.images.map(image => image.index), key)}
      <GalleryTileMenu label={t("gallery.tile.moreJob", { job: job.id })} actions={tileActions(selectable ? key : null, () => openJobViewer(job), busy, jobQuickActions(job, key))} />
    </Box>;
  }
  // The Generating row: one line of tiles as wide as the grid's, scrolling sideways when it overflows.
  // It is not part of the grid, so selection, Ctrl/⌘+A and Shift ranges never reach its tiles.
  const generatingTileWidth = isPhone ? (generatingRowWidth > 0 ? (generatingRowWidth - 8 * (columns - 1)) / columns : cssTileSize)
    : generatingRowWidth > 0 ? galleryTileWidth(generatingRowWidth, tileSize) : tileSize;
  const generatingRow = generatingJobs.length > 0
    ? <Box component="section" className="gallery-generating" aria-labelledby="gallery-generating-title">
      <Title order={3} id="gallery-generating-title" className="gallery-generating-title">{t("gallery.generating.title", { count: generatingJobs.length })}</Title>
      <Box ref={observeGeneratingRow} className="gallery-generating-row" data-columns={isPhone ? columns : undefined}
        style={{ "--gallery-generating-tile": `${generatingTileWidth}px`, "--gallery-generating-gap": `${isPhone ? 8 : GALLERY_GRID_GAP}px` } as CSSProperties}>
        {generatingJobs.map(job => isActiveJob(job)
          ? <GeneratingTile key={job.id} job={job} busy={busy} selecting={selectMode || selectedKeys.size > 0} onOpen={openGeneratingJob} />
          : jobTile(job))}
      </Box>
    </Box>
    : null;
  // With a search applied, an empty view says that nothing matches and offers to clear the search.
  const noMatch = filters.any
    ? <Center mih={160} p="md"><Stack align="center" gap="xs">
      <Text fw={600}>{t("gallery.filters.noMatch")}</Text>
      <Button ref={noMatchButton} size="sm" variant="light" onClick={filters.clearAll}>{t("gallery.filters.clearFilters")}</Button>
    </Stack></Center>
    : null;
  // A search that finds nothing is announced by a status that stays mounted while a search applies, whose text is set once
  // when the no-match state first shows for a view and search and kept through reloads of the same
  // search, which show the loading text in its place meanwhile; so each search is announced once. It
  // is cleared when results show or the view or search changes.
  const noMatchShown = filters.any && !isFavoritesView && !isAlbumsView && (albumId !== null
    ? itemsError === null && !itemsLoading && items.length === 0
    : !(loading && jobs.length === 0) && jobs.length === 0 && error === null);
  const resultsShown = isFavoritesView || isAlbumsView || (albumId !== null ? items.length > 0 : jobs.length > 0);
  useEffect(() => {
    if (noMatchShown) setNoMatchFor(currentView);
    else if (resultsShown) setNoMatchFor(null);
  }, [noMatchShown, resultsShown, currentView]);
  const noMatchAnnounced = noMatchFor !== null && noMatchFor === currentView;
  function addAlbumPicker(note: string) {
    return <Box>
      <Button size="sm" disabled={busy} aria-haspopup="menu" aria-expanded={addAlbumMenuOpen}
        onClick={() => setAddAlbumMenuOpen(value => !value)}>{t("gallery.selection.addToAlbum")}</Button>
      {addAlbumMenuOpen && <Paper role="menu" aria-label={t("gallery.selection.addToAlbumMenu")} className="gallery-picker-menu" shadow="md" withBorder>
        <Text size="xs" c="dimmed" px="xs" pb="xs">{note}</Text>
        {albums.map(album => <Button role="menuitem" variant="subtle" fullWidth justify="flex-start" key={album.id} title={album.name}
          onClick={() => { setAddAlbumMenuOpen(false); void addImagesToAlbum(selectedAddTargets(), album); }}>
          <span className="gallery-picker-name">{album.name}</span>
        </Button>)}
        <Box className="gallery-menu-divider" />
        <Button role="menuitem" variant="subtle" fullWidth onClick={() => {
          setAddAlbumMenuOpen(false);
          pendingAlbumAdd.current = { targets: selectedAddTargets() };
          setCreateAlbumRequest(value => value + 1);
        }}>{t("gallery.selection.newAlbum")}</Button>
      </Paper>}
    </Box>;
  }

  const selectionBar = selectedKeys.size > 0
    ? <GallerySelectionBar barRef={observeSelectionBar} count={selectedKeys.size} isTrashView={isTrashView} inAlbum={albumId !== null}
      isUnfiledView={isUnfiledView} isFavoritesView={isFavoritesView} busy={busy} albumName={albumName}
      selectedJobCount={selectedIds.length} selectedAlbumItemCount={selectedItems.length}
      selectedFavoriteCount={selectedFavoriteItems().length} selectedUnfiledCount={selectedUnfiledImages().length}
      unfavoriteDisabled={busy || selectedFavoriteItems().some(item => marks.isPending(item.job_id, item.image_index))}
      addAlbumPicker={addAlbumMenu ? addAlbumPicker : null}
      onRestore={() => void restoreSelected()}
      onDeletePermanently={() => setConfirmation({ kind: "permanent", ids: selectedIds, count: selectedIds.length })}
      onUnfavorite={() => void unfavoriteImages(selectedFavoriteItems())}
      onRemoveFromAlbum={() => void removeSelectedAlbumImages()}
      onMoveToTrash={() => void moveSelectedToTrash()}
      onClear={clearGallerySelection} />
    : null;

  // What the statuses say: the toast's words and the last result, in the language current now.
  const toastText = toast === null ? "" : undoToastText(t, toast);
  const resultText = operationMessage === null ? "" : formatNotice(t, operationMessage);
  // Where each text is announced is settled the first time it is seen: by the viewer's status if the viewer
  // is open then, else by the gallery's. A text keeps its place, so closing the viewer does not give the
  // gallery's status a text the viewer has already announced, and a text announced in the gallery stays in
  // it, unchanged, behind the viewer, which says nothing again. A result is a new one each time it is set.
  // A text of the viewer belongs to that viewer: one opened later does not mount with it already in its status.
  const announcedAt = useRef<{ toast: { key: string; place: "gallery" | "viewer"; session: number | null } | null; result: { key: string; place: "gallery" | "viewer"; session: number | null } | null; resultId: { notice: Notice | null; id: number } }>(
    { toast: null, result: null, resultId: { notice: null, id: 0 } });
  if (operationMessage !== announcedAt.current.resultId.notice) announcedAt.current.resultId = { notice: operationMessage, id: announcedAt.current.resultId.id + 1 };
  const placeOf = (kind: "toast" | "result", key: string | null): "gallery" | "viewer" | null => {
    if (key === null) { announcedAt.current[kind] = null; return null; }
    const held = announcedAt.current[kind];
    if (held !== null && held.key === key) return held.place;
    const place = viewer === null ? "gallery" : "viewer";
    announcedAt.current[kind] = { key, place, session: viewer?.id ?? null };
    return place;
  };
  const viewerSays = (kind: "toast" | "result") => announcedAt.current[kind]?.place === "viewer" && announcedAt.current[kind]?.session === (viewer?.id ?? null);
  const toastPlace = placeOf("toast", toast === null ? null : `${toast.id}.${toast.version}`);
  const resultPlace = placeOf("result", operationMessage === null ? null : String(announcedAt.current.resultId.id));
  const briefNotice = <BriefNotice notice={brief === null ? null : { id: brief.id, text: formatNotice(t, brief.text), expiresAt: brief.expiresAt }} onDone={dismissBrief} />;
  // Bar height, the bar's offset from the viewport's bottom and a 16 px gap above it.
  const barReserved = selectionBar !== null && selectionBarHeight !== null;
  const reserveStyle = {
    ...barReserved ? { "--gallery-selection-bar-space": `calc(${selectionBarHeight}px + var(--gallery-selection-bar-bottom) + var(--mantine-spacing-md))` } : {},
    ...bandHeight > 0 ? { "--gallery-band-height": `${bandHeight}px` } : {},
  } as CSSProperties;

  /** Shows an album, or All jobs for null; a change of view turns auto-add, Select mode and the selection off. */
  function selectAlbum(id: string | null) {
    const changedView = id !== albumId || isTrashView || isUnfiledView || isFavoritesView || isAlbumsView;
    setIsTrashView(false);
    setIsUnfiledView(false);
    setIsFavoritesView(false);
    setIsAlbumsView(false);
    setAlbumId(id);
    if (changedView) {
      setAutoAddAlbum(null);
      setSelectMode(false);
      clearGallerySelection();
    }
  }

  /** Opens one of the four tabs; a change of view turns auto-add, Select mode and the selection off. */
  function showView(view: GalleryView) {
    const alreadyThere = view === "favorites" ? isFavoritesView : view === "unfiled" ? isUnfiledView : view === "albums" ? isAlbumsView : isJobsView;
    if (alreadyThere) return;
    setIsTrashView(false);
    setIsUnfiledView(view === "unfiled");
    setIsFavoritesView(view === "favorites");
    setIsAlbumsView(view === "albums");
    setAlbumId(null);
    setAutoAddAlbum(null);
    setAddAlbumMenuOpen(false);
    clearGallerySelection();
    setSelectMode(false);
    // The recent images start from their first 24 again each time Favorites opens.
    if (view === "favorites") setRecentShown(RECENT_PAGE);
  }

  /** Opens Trash from the menu, remembering the tab it came from for the way back. */
  function showTrash() {
    if (!isTrashView) setViewBeforeTrash(albumId !== null || isAlbumsView ? "albums" : isFavoritesView ? "favorites" : isUnfiledView ? "unfiled" : "all");
    setIsTrashView(true);
    setIsUnfiledView(false);
    setIsFavoritesView(false);
    setIsAlbumsView(false);
    setAlbumId(null);
    setAutoAddAlbum(null);
    setAddAlbumMenuOpen(false);
    clearGallerySelection();
    setSelectMode(false);
  }

  /**
   * Searches for a value recorded on the job shown in the viewer, in place of the search applied. All
   * jobs, Unfiled and Trash keep their view; an album, whose search covers only its images, and
   * Favorites, which has no search, switch to All jobs.
   */
  function searchFromViewer(search: Partial<FilterValues>) {
    if (albumId !== null || isFavoritesView) selectAlbum(null);
    filters.replace(search);
    focusSearchAfterViewer.current = paging.firstPageLoads();
  }

  // The progress of an action and the Undo toast, always in the band, as one element that is never remounted. Beside
  // the tabs where the band is wide enough; in a row of their own under the tabs, kept for them so that the grid does
  // not move as they come and go, where it is not and the screen is 48em or wider; fixed at the foot of a phone's
  // screen, above the Create button and the selection bar, as they stood before the tabs. Nothing is ever drawn over
  // the tabs or their menu, which stay in reach while a notice shows. The place is a data attribute for the stylesheet.
  const noticesPlace = !bandNarrow ? "band" : isPhone ? "foot" : "row";
  const notices = <div className="gallery-notices" data-place={noticesPlace}>
    {progress && <Text role="status" size="sm" className="gallery-notice">{formatNotice(t, { key: "gallery.progress", params: { label: progress.label, done: progress.done, total: progress.total } })}</Text>}
    {/* While the viewer is open the toast lies under it, so it shows inside the viewer instead. */}
    {viewer === null && undoToast()}
    {viewer === null && toast === null && briefNotice}
  </div>;
  const searchControls = <>
    <GallerySearchBox filters={filters} inputRef={searchInput} />
    <GalleryFiltersControl filters={filters} isPhone={isPhone} />
  </>;
  // The search covers the views that list jobs or an album's images, not Favorites, which the api does not filter, nor the album cards.
  const showsSearch = !isFavoritesView && !isAlbumsView;
  // Select mode needs tiles to select: neither the album cards nor the empty Favorites has any.
  const hasTiles = !isAlbumsView && !favoritesEmpty;
  const selectButton = <Button className="gallery-toolbar-select" aria-pressed={selectMode} disabled={busy} size="sm" onClick={() => {
    setSelectMode(!selectMode);
    if (selectMode) clearGallerySelection();
  }}>{selectMode ? t("gallery.leaveSelect") : t("gallery.select")}</Button>;

  return <Box className="gallery-area" data-selection-bar={selectionBar !== null} style={reserveStyle}>
    <Stack gap="md" onKeyDown={handleGalleryKeyDown}>
      <Group className="gallery-toolbar" justify="space-between" gap="md">
        <Title order={2} className="gallery-toolbar-title">{t("gallery.title")}</Title>
        <Group className="gallery-toolbar-controls" gap="md" justify="flex-end">
          {/* The api does not filter Favorites, so the search and Filters leave the toolbar there. */}
          {!isPhone && showsSearch && searchControls}
          {isPhone ? <SegmentedControl className="gallery-toolbar-columns" aria-label={t("gallery.columns")} size="sm" value={String(columns)}
            data={GALLERY_COLUMN_CHOICES.map(choice => ({ value: String(choice), label: String(choice) }))} onChange={value => {
              const next = Number(value);
              if (!isGalleryColumns(next)) return;
              setColumns(next);
              try { window.localStorage.setItem(GALLERY_COLUMNS_KEY, String(next)); } catch { /* storage may be blocked */ }
            }} />
            : <Group className="gallery-toolbar-size" gap="sm" wrap="nowrap">
              <Text size="sm" className="gallery-toolbar-size__label">{t("gallery.thumbnailSize")}</Text>
              <Slider thumbLabel={t("gallery.thumbnailSize")} min={120} max={320} value={tileSize} onChange={value => {
                setTileSize(value);
                try { window.localStorage.setItem(GALLERY_TILE_SIZE_KEY, String(value)); } catch { /* storage may be blocked */ }
              }} style={{ flex: 1 }} />
              <Text size="sm" w={42} ta="right">{t("gallery.thumbnailSizeValue", { size: String(tileSize) })}</Text>
            </Group>}
          <Button className="gallery-toolbar-refresh" disabled={busy} variant="light" size="sm" onClick={() => { resumeAutoLoad(); setReloadToken(value => value + 1); }}>{t("gallery.refresh")}</Button>
          {/* On a phone the search box, Filters and Select are the second row, where the search box
              shrinks to leave the other two their room. */}
          {isPhone ? <Group className="gallery-toolbar-row" gap="xs" wrap="nowrap">{showsSearch && searchControls}{hasTiles && selectButton}</Group> : hasTiles && selectButton}
        </Group>
      </Group>
      {/* A search applied elsewhere stays for the other views; Favorites and the album cards say what they list. */}
      {isFavoritesView ? filters.any && <Text size="sm" c="dimmed">{t("gallery.favorites.searchNote")}</Text>
        : isAlbumsView ? filters.any && <Text size="sm" c="dimmed">{t("gallery.albums.searchNote")}</Text>
        : <GalleryFilterChips filters={filters} />}
      {/* The views, and the notices beside them: both stay at the top of whatever scrolls the gallery, in a band
          of their own that tiles scroll under and never lie over. */}
      <div ref={observeBand} className="gallery-views" >
        <ViewTabs view={isTrashView ? null : isFavoritesView ? "favorites" : isUnfiledView ? "unfiled" : isAlbumsView || albumId !== null ? "albums" : "all"}
          trashSelected={isTrashView} trashCount={summary?.count ?? 0} onSelect={showView} onSelectTrash={showTrash} />
        {/* The progress of an action and the Undo toast: beside the tabs where the band is wide enough for both,
            so they cover no tile and no album card and move nothing; never over the tabs or the menu. */}
        {notices}
      </div>
      <Box className="gallery-workspace" data-select-mode={selectMode || selectedKeys.size > 0}>
        <Box className="gallery-main" ref={mainElement} tabIndex={-1}>
          {isFavoritesView ? loading && favorites.items.length > 0 && <Text role="status" size="sm">{t("gallery.refreshingFavorites")}</Text>
            : !isAlbumsView && loading && jobs.length > 0 && <Text role="status" size="sm">{t("gallery.refreshing")}</Text>}
          {albumId !== null && <AlbumHeader album={albums.find(album => album.id === albumId)} name={albumName} editor={albumEditor} buttons={albumOptionButtons.current}
            loadError={albumErrorMessage} onRetry={() => setAlbumsRetryToken(value => value + 1)}
            onBack={() => { pendingFocus.current = { kind: "card", albumId }; showView("albums"); }} />}
          {albumId !== null && <Switch
            label={t("gallery.autoAdd")}
            aria-label={t("gallery.autoAdd")}
            checked={autoAddAlbum?.id === albumId}
            disabled={busy}
            onChange={event => setAutoAddAlbum(event.currentTarget.checked ? albums.find(album => album.id === albumId) ?? null : null)}
          />}
          {summaryError && <Text role="alert" c="red">{formatNotice(t, { key: "gallery.trashCountUnavailable", params: { error: summaryError } })}</Text>}
          {isTrashView && <Button variant="subtle" size="compact-md" className="gallery-trash-back" leftSection={<IconArrowLeft size={16} aria-hidden="true" />}
            onClick={() => { pendingFocus.current = { kind: "tab", view: viewBeforeTrash }; showView(viewBeforeTrash); }}>{t("gallery.trash.back", { view: viewLabel(viewBeforeTrash, t) })}</Button>}
          {isTrashView && <TrashHeader note={trashNote} filtersActive={filters.any}
            emptyDisabled={summary === null || summary.count === 0 || busy || filters.any}
            onEmpty={() => setConfirmation({ kind: "empty", ids: [], count: summary?.count ?? 0 })} />}
          {/* A result that needs nothing more is said to a screen reader only: what it reports shows in the
              grid and the album list, and a line above the grid would move the tiles as it came and went. */}
          {/* Both statuses stay mounted, empty until they have something to say, so text put into them is announced.
              While the viewer is open its own statuses say it, for this one lies behind the viewer, outside its modal. */}
          <LiveStatus className="gallery-result-status" text={resultPlace === "gallery" ? resultText : ""} />
          <LiveStatus className="gallery-toast-status" text={toastPlace === "gallery" ? toastText : ""} />
          <LiveStatus className="gallery-view-status" text={viewAnnouncement} />
          {/* Errors and what an action left undone stay beside each other until dismissed, not replaced by the next action. */}
          {(operationErrors.length > 0 || skippedJobs > 0) && <GalleryErrorList errors={operationErrors} skipped={skippedJobs}
            previousFocus={errorsPreviousFocus} returnFocus={returnFocusRef} onClear={() => { setOperationErrors([]); setSkippedJobs(0); }} />}
          {error !== null && !isAlbumsView && <Text role="alert" c="red">{formatNotice(t, error)}</Text>}
          {generatingRow}
          {isAlbumsView ? <AlbumCards albums={albums} editor={albumEditor} buttons={albumOptionButtons.current} onOpen={album => { pendingFocus.current = { kind: "name" }; selectAlbum(album.id); }}
            loadError={albumErrorMessage} onRetry={() => setAlbumsRetryToken(value => value + 1)} />
          : isFavoritesView ? (
            (loading && favorites.items.length === 0) || (openingWaits && favoritesEmpty) ? <Center mih={240}><Text role="status" c="dimmed">{t("gallery.loadingFavorites")}</Text></Center>
              : favoritesEmpty ? <FavoritesStarter error={recent.error} loading={recent.loading && recentImages.length === 0} visible={recentVisible}
                moreAvailable={recentImages.length > recentShown || recent.hasMore} loadingMore={recent.loadingMore}
                onShowMore={() => {
                  // Shows the next images, and asks for the next jobs when the loaded ones do not hold that many.
                  setRecentShown(value => value + RECENT_PAGE);
                  if (recentImages.length < recentShown + RECENT_PAGE && recent.hasMore) void recent.loadMore();
                }}
                gridRef={observeGrid} onGridKeyDown={handleGridKeyDown} gridStyle={gridStyle} columns={columns} isPhone={isPhone}
                tileWidth={tileWidth} thumbnailSize={thumbnailSize} onOpen={openRecentViewer} isPending={(jobId, imageIndex) => marks.isPending(jobId, imageIndex)}
                onFavorite={(target, key, image) => runTileAction({ key, order: [key] }, () => tileFavorite(target, true, image))} />
              : <Box ref={observeGrid} aria-label={t("gallery.favoritesImages")} role="region" tabIndex={0} onKeyDown={handleGridKeyDown} className="gallery-grid"
                style={gridStyle} data-columns={isPhone ? columns : undefined}>
                {/* Favorites groups by the day each image was marked, the time it is listed by. */}
                {sectioned(favorites.items, item => item.favorited_at, item => {
                  const key = albumItemSelectionKey(item);
                  const names = { image: item.image_index + 1, job: item.job_id };
                  return <Box key={key} className="gallery-tile" data-selected={selectedKeys.has(key)} data-tile-key={key}>
                    {selectCheckbox(key, t("gallery.tile.selectImage", names))}
                    <UnstyledButton className="gallery-tile-action" aria-label={imageTileName(t("gallery.tile.viewImage", names), true)} onMouseEnter={preloadGalleryImageViewer} onFocus={preloadGalleryImageViewer}
                      onClick={event => handleTileClick(event, key, currentKeys, () => openFavoritesViewer(item))}
                      style={{ width: tileWidth }}>
                      <ThumbnailImage src={thumbnailUrl(item.thumbnail_url ?? item.url, thumbnailSize)} alt={t("gallery.tile.image", names)} fit="cover" className="gallery-tile-image" />
                      {favoriteMark(true)}
                    </UnstyledButton>
                    {albumButton(t("gallery.tile.addImageToAlbum", names), { id: item.job_id, images: [{ index: item.image_index, thumbnail_url: item.thumbnail_url }] }, [item.image_index], key)}
                    <GalleryTileMenu label={t("gallery.tile.moreImage", names)} actions={tileActions(key, () => openFavoritesViewer(item), false, favoriteQuickActions(item))}
                      onOpen={() => learnImageCount(item.job_id)} />
                  </Box>;
                })}
              </Box>
          ) : albumId !== null ? (
            itemsError ? <Stack aria-label={t("gallery.albumLoadError")} gap="xs"><Text role="alert" c="red">{formatNotice(t, itemsError)}</Text><Button onClick={() => setItemsRetryToken(value => value + 1)}>{t("common.retry")}</Button></Stack>
              : itemsLoading ? <Text role="status">{t("gallery.loadingAlbum")}</Text>
                : <Box ref={observeGrid} aria-label={t("gallery.albumImages")} role="region" tabIndex={0} onKeyDown={handleGridKeyDown} className="gallery-grid"
                  style={gridStyle} data-columns={isPhone ? columns : undefined}>
                  {sectioned(items, item => item.added_at, item => {
                    const key = albumItemSelectionKey(item);
                    const names = { image: item.image_index + 1, job: item.job_id };
                    const favorite = marks.isFavorite(item.job_id, item.image_index, item.favorite);
                    return <Box key={key} className="gallery-tile" data-selected={selectedKeys.has(key)} data-tile-key={key}>
                      {selectCheckbox(key, t("gallery.tile.selectImage", names))}
                      <UnstyledButton className="gallery-tile-action" aria-label={imageTileName(t("gallery.tile.viewImage", names), favorite)} onMouseEnter={preloadGalleryImageViewer} onFocus={preloadGalleryImageViewer}
                        onClick={event => handleTileClick(event, key, currentKeys, () => openAlbumViewer(item))}
                        style={{ width: tileWidth }}>
                        <ThumbnailImage src={thumbnailUrl(item.thumbnail_url ?? item.url, thumbnailSize)} alt={t("gallery.tile.albumImage", { image: item.image_index + 1 })} fit="cover" className="gallery-tile-image" />
                        {favoriteMark(favorite)}
                      </UnstyledButton>
                      <GalleryTileMenu label={t("gallery.tile.moreImage", names)} actions={tileActions(key, () => openAlbumViewer(item), false, albumItemQuickActions(item))}
                        onOpen={() => learnImageCount(item.job_id)} />
                    </Box>;
                  })}
                  {items.length === 0 && (noMatch ?? <Text>{t("gallery.albumEmpty")}</Text>)}
                </Box>
          ) : loading && jobs.length === 0 ? <Center mih={240}><Text role="status" c="dimmed">{t("gallery.loadingJobs")}</Text></Center>
            : jobs.length === 0 && error === null && noMatch ? noMatch
            : jobs.length === 0 && error === null && isUnfiledView ? <Center mih={240}>{hasMore
              ? <Text role="status" c="dimmed">{t("gallery.loadingJobs")}</Text>
              : <Text fw={600}>{t("gallery.unfiledEmpty")}</Text>}</Center>
            : jobs.length === 0 && error === null && generatingJobs.length === 0 ? <Center mih={240} p="xl" style={{ border: "1px dashed var(--mantine-color-dark-4)", borderRadius: "var(--mantine-radius-md)" }}>
              <Stack align="center" gap="xs"><Box aria-hidden="true" w={48} h={48} style={{ borderRadius: "var(--mantine-radius-xl)", background: "var(--mantine-color-violet-light)" }} />
                <Text fw={600}>{isTrashView ? t("gallery.trashEmpty") : t("gallery.empty")}</Text>
                {!isTrashView && <Text c="dimmed" size="sm" ta="center">{t("gallery.emptyHint")}</Text>}
              </Stack>
            </Center> : isUnfiledView ? <Box ref={observeGrid} aria-label={t("gallery.unfiledImages")} role="region" tabIndex={0} onKeyDown={handleGridKeyDown} className="gallery-grid"
              style={gridStyle} data-columns={isPhone ? columns : undefined}>
              {sectioned(unfiled, target => jobsById.get(target.jobId)?.created_at, target => {
                const key = imageTargetKey(target);
                const image = jobsById.get(target.jobId)?.images.find(value => value.index === target.imageIndex);
                const names = { image: target.imageIndex + 1, job: target.jobId };
                const favorite = marks.isFavorite(target.jobId, target.imageIndex, image?.favorite);
                return <Box key={key} className="gallery-tile" data-selected={selectedKeys.has(key)} data-tile-key={key}>
                  {selectCheckbox(key, t("gallery.tile.selectImage", names))}
                  <UnstyledButton className="gallery-tile-action" aria-label={imageTileName(t("gallery.tile.viewImage", names), favorite)} onMouseEnter={preloadGalleryImageViewer} onFocus={preloadGalleryImageViewer}
                    onClick={event => handleTileClick(event, key, currentKeys, () => openUnfiledViewer(target))}
                    style={{ width: tileWidth }}>
                    {image ? <ThumbnailImage src={thumbnailUrl(image.thumbnail_url, thumbnailSize)} alt={t("gallery.tile.image", names)} fit="cover" className="gallery-tile-image" />
                      : <Center className="gallery-tile-image"><Text c="dimmed" size="sm" className="gallery-tile-drawn" data-label={t("gallery.tile.noImage")} /></Center>}
                    {favoriteMark(favorite)}
                  </UnstyledButton>
                  {jobsById.has(target.jobId) && albumButton(t("gallery.tile.addImageToAlbum", names), jobsById.get(target.jobId)!, [target.imageIndex], key)}
                  <GalleryTileMenu label={t("gallery.tile.moreImage", names)} actions={tileActions(key, () => openUnfiledViewer(target), false, unfiledQuickActions(target))} />
                </Box>;
              })}
            </Box> : <Box ref={observeGrid} aria-label={isTrashView ? t("gallery.trashGrid") : t("gallery.allJobsGrid")} role="region" tabIndex={0} onKeyDown={handleGridKeyDown} className="gallery-grid"
              style={gridStyle} data-columns={isPhone ? columns : undefined}>
              {/* Trash groups by the time its list is sorted by, which falls back to creation for a job
                  without a trashed time (see useGalleryJobPages). */}
              {sectioned(gridJobs, job => isTrashView ? job.trashed_at ?? job.created_at : job.created_at, jobTile)}
            </Box>}
          {albumId === null && !isAlbumsView && hasMore && <>
            <GalleryLoadSentinel active={autoLoad} onLoad={() => void autoLoadMore()} />
            <LoadMoreButton disabled={loadMoreDisabled} onClick={() => void loadMore()}
              onRemovedWithFocus={() => { if (loadFrom.current !== null) setFocusAdded(loadFrom.current); }}>
              {loadingMore ? t("gallery.loadingMore") : t("gallery.loadMore")}
            </LoadMoreButton>
          </>}
          {/* Mounted as soon as a search applies, before its results arrive, so the text it is then given is announced. */}
          {filters.any && showsSearch && <VisuallyHidden role="status" className="gallery-no-match-status">{noMatchAnnounced ? t("gallery.filters.noMatch") : ""}</VisuallyHidden>}
        </Box>
      </Box>
      {selectionBar}
    </Stack>
    {viewer && <LazySurface onFailure={() => setViewer(null)}><OpenAfterMount opened>{opened => (
      <LazyGalleryImageViewer opened={opened} sessionId={viewer.id} entries={viewer.entries} index={viewer.index} sourceView={viewer.source} albums={albums}
      onIndexChange={index => setViewer(current => current ? { ...current, index } : current)} onClose={() => setViewer(null)} onChanged={refreshAlbums}
      onImageFiled={(target, albumId) => {
        dropFiled([target]);
        // A chip adds the image at once, so the viewer says so where the toast would be, and its status says it too.
        const album = albums.find(candidate => candidate.id === albumId);
        if (album) {
          setOperationMessage({ key: "gallery.message.addedTo", params: { album: album.name } });
          showBrief({ key: "gallery.message.addedTo", params: { album: album.name } });
        }
      }}
      onImageUnfiled={restoreUnfiled}
      onSearch={searchFromViewer}
      onReuse={onReuse} onRegenerate={onRegenerate} onGenerateVariations={onGenerateVariations} onUseSource={onUseSource} onRetouch={(source) => onRetouch?.(source)} onTrash={moveViewerJobToTrash} onRestore={restoreViewerJob} onDelete={deleteViewerJob}
      presets={presets} onDetailCreated={onDetailCreated}
      undo={toast === null ? undefined : undoToast} onUndo={() => { if (toast) void undo(toast); }}
      notice={toast === null ? briefNotice : undefined} announce={{ toast: viewerSays("toast") ? toastText : "", result: viewerSays("result") ? resultText : "" }}
      isFavorite={(job, imageIndex) => marks.isFavorite(job.id, imageIndex, job.images.find(image => image.index === imageIndex)?.favorite)}
      isFavoritePending={(job, imageIndex) => marks.isPending(job.id, imageIndex)}
      onFavorite={async (job, imageIndex, favorite) => {
        await changeFavorite({ jobId: job.id, imageIndex }, favorite, !favorite, job.images.find(image => image.index === imageIndex));
      }} />
    )}</OpenAfterMount></LazySurface>}
    {albumEditor.dialog}
    <GalleryTileFavoritePicker request={favoritePicker}
      onChoose={(imageIndex, favorite) => {
        if (!favoritePicker) return;
        setFavoritePicker(null);
        runTileAction(favoritePicker.fromTile, () => tileFavorite({ jobId: favoritePicker.jobId, imageIndex }, favorite));
      }}
      onClose={() => {
        if (favoritePicker) setFocusAfter(favoritePicker.fromTile);
        setFavoritePicker(null);
      }} />
    <GalleryTileAlbumPicker request={tilePicker} albums={albums} busy={busy}
      onAdd={(imageIndexes, album) => {
        if (!tilePicker) return;
        setTilePicker(null);
        runTileAction(tilePicker.fromTile, () => addImagesToAlbum(pickerTargets(tilePicker, imageIndexes), album, { keepSelection: true }));
      }}
      onNewAlbum={imageIndexes => {
        if (!tilePicker) return;
        setTilePicker(null);
        pendingAlbumAdd.current = { targets: pickerTargets(tilePicker, imageIndexes), fromTile: tilePicker.fromTile };
        setCreateAlbumRequest(value => value + 1);
      }}
      onClose={() => {
        if (tilePicker) setFocusAfter(tilePicker.fromTile);
        setTilePicker(null);
      }} />
    <Modal opened={confirmation !== null} onClose={cancelConfirmation} closeButtonProps={{ "aria-label": t("common.close") }}
      title={confirmation?.kind === "empty" ? t("trash.confirm.emptyTitle") : t("trash.confirm.deleteTitle", { count: confirmation?.count ?? 0 })} centered transitionProps={{ duration: 0 }}>
      <Stack><Text>{t("trash.confirm.body", { count: confirmation?.count ?? 0 })}</Text>
        <Group justify="flex-end"><Button variant="default" disabled={busy} onClick={cancelConfirmation}>{t("common.cancel")}</Button>
          <Button color="red" disabled={busy || confirmation === null || confirmation.count === 0} onClick={() => void confirmPermanentAction()}>
            {t("trash.confirm.delete", { count: confirmation?.count ?? 0 })}
          </Button></Group>
      </Stack>
    </Modal>
  </Box>;
}
