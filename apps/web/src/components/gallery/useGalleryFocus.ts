import { useEffect, useLayoutEffect, useRef, type Dispatch, type MutableRefObject, type SetStateAction } from "react";
import type { Album } from "../../api/client";
import type { GalleryView } from "../AlbumNavigation";
import { tileJobId, type TileFocus } from "../galleryKeys";
import type { FavoritePicker, TilePicker } from "./GalleryDialogs";

/** The gallery's own state the effects that give focus back read, and the setters they use. */
export interface GalleryFocus {
  busy: boolean;
  loading: boolean;
  itemsLoading: boolean;
  /** Where focus goes back to once a tile's menu action has finished. */
  focusAfter: TileFocus | null;
  setFocusAfter: Dispatch<SetStateAction<TileFocus | null>>;
  /** Counts up when the selection bar's picker is closed without adding, so focus goes back to the button that opened it. */
  triggerFocusRequest: number;
  addAlbumTrigger: MutableRefObject<HTMLButtonElement | null>;
  gridElement: MutableRefObject<HTMLDivElement | null>;
  mainElement: MutableRefObject<HTMLDivElement | null>;
  searchInput: MutableRefObject<HTMLInputElement | null>;
  noMatchButton: MutableRefObject<HTMLButtonElement | null>;
  /** The open viewer, whose opening tile takes focus when it closes. */
  viewer: { opener: string } | null;
  focusSearchAfterViewer: MutableRefObject<number | null>;
  firstPageLoads: () => number;
  albums: Album[];
  albumErrorMessage: unknown;
  newAlbumId: MutableRefObject<string | null>;
  pendingFocus: MutableRefObject<{ kind: "name" } | { kind: "card"; albumId: string } | { kind: "tab"; view: GalleryView } | null>;
  albumId: string | null;
  isAlbumsView: boolean;
  isTrashView: boolean;
  isFavoritesView: boolean;
  isUnfiledView: boolean;
  tilePicker: TilePicker | null;
  setTilePicker: Dispatch<SetStateAction<TilePicker | null>>;
  favoritePicker: FavoritePicker | null;
  setFavoritePicker: Dispatch<SetStateAction<FavoritePicker | null>>;
  deletedIds: MutableRefObject<Set<string>>;
  trashedIds: MutableRefObject<Set<string>>;
  tileOrder: string[];
  /** The tiles shown when the running load of a later page started, and the tiles a load that took away Load more's focus added. */
  loadFrom: MutableRefObject<Set<string> | null>;
  loadsEnded: number;
  favoritesLoadsEnded: number;
  focusAdded: Set<string> | null;
  setFocusAdded: Dispatch<SetStateAction<Set<string> | null>>;
  focusRestored: { ids: string[]; tiles?: string[]; view: string; albumToken: number } | null;
  setFocusRestored: Dispatch<SetStateAction<{ ids: string[]; tiles?: string[]; view: string; albumToken: number } | null>>;
  currentView: string;
  itemsLoadedFor: number;
}

/**
 * The effects that give focus back after something took it away: a tile's menu action, the viewer closing, a
 * search, a new album, a change of view, a load of a later page, an Undo. They run in this order, which they depend
 * on, as one group.
 */
export function useGalleryFocus({
  busy, loading, itemsLoading, focusAfter, setFocusAfter, triggerFocusRequest, addAlbumTrigger, gridElement, mainElement, searchInput, noMatchButton,
  viewer, focusSearchAfterViewer, firstPageLoads, albums, albumErrorMessage, newAlbumId, pendingFocus, albumId, isAlbumsView, isTrashView,
  isFavoritesView, isUnfiledView, tilePicker, setTilePicker, favoritePicker, setFavoritePicker, deletedIds, trashedIds, tileOrder, loadFrom,
  loadsEnded, favoritesLoadsEnded, focusAdded, setFocusAdded, focusRestored, setFocusRestored, currentView, itemsLoadedFor,
}: GalleryFocus) {
  // With a coarse pointer, the results take focus once the search's load has started and ended.
  const focusResultsAfterLoad = useRef<"start" | "end" | null>(null);

  useEffect(() => {
    if (triggerFocusRequest > 0) addAlbumTrigger.current?.focus();
  }, [triggerFocusRequest]);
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
  // shown, else to the grid, else to the gallery; focus already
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
        if (firstPageLoads() === loadsBefore) resultsTarget()?.focus();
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

  // A load records the tiles shown as it starts (onLoadStart above), and the record goes once it has
  // ended: settled, or ended by a refresh or another list, whose start discards its page. The page a
  // load brings arrives in the render that ends it, and this runs after that render's commit, so a Load
  // more the page takes away still finds the record as it unmounts.
  useEffect(() => {
    loadFrom.current = null;
  }, [loadsEnded, favoritesLoadsEnded]);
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
}
