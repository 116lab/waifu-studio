import type { RefObject } from "react";
import type { AlbumItem, FavoriteItem, Job } from "../../api/client";
import type { Translate } from "../../i18n";
import type { GalleryTileAction } from "../GalleryTileMenu";
import type { TileFavoriteRequest } from "../GalleryTileAlbumPicker";
import { albumItemSelectionKey, imageTargetKey, type ImageTarget, type TileFocus } from "../galleryKeys";
import { canRegenerate } from "../jobs/regenerate";
import type { ActionScope, Confirmation } from "../useGalleryTrashActions";

/** A job's images as a tile's picker offers them: Add to album's and Favorites…'s. */
type TileJob = { id: string; images: Pick<Job["images"][number], "index" | "thumbnail_url">[] };

/** What the menus of a view's tiles act on: the gallery's state and its actions, read as of the render that builds them. */
export interface TileActionsContext {
  t: Translate;
  busy: boolean;
  isTrashView: boolean;
  selectedKeys: ReadonlySet<string>;
  /** The keys a range selection runs over, and the tiles in the view's order, which focus goes by after a removal. */
  currentKeys: string[];
  tileOrder: string[];
  jobsById: ReadonlyMap<string, Job>;
  jobImageCounts: ReadonlyMap<string, number>;
  gridElement: RefObject<HTMLDivElement | null>;
  marks: {
    isPending(jobId: string, imageIndex: number): boolean;
    isFavorite(jobId: string, imageIndex: number, listed: boolean | undefined): boolean;
  };
  selectableJob(job: Job): boolean;
  changeSelection(key: string, orderedKeys: string[], event: { shiftKey: boolean }): void;
  runTileAction(fromTile: TileFocus, action: () => Promise<void>): void;
  tileFavorite(target: ImageTarget, next: boolean): Promise<void>;
  openTilePicker(job: TileJob, imageIndexes: number[], fromTile: TileFocus): void;
  openFavoritePicker(request: Omit<TileFavoriteRequest, "id"> & { fromTile: TileFocus }): void;
  restoreJobs(ids: string[], scope: ActionScope): Promise<void>;
  moveJobsToTrash(ids: string[], scope: ActionScope): Promise<void>;
  removeAlbumImages(selected: AlbumItem[], scope: ActionScope): Promise<void>;
  unfavoriteImages(selected: FavoriteItem[], scope: ActionScope): Promise<void>;
  setConfirmation(confirmation: Confirmation): void;
  onRegenerate?: (job: Job) => void;
}

/** Move to trash acts on the whole job, and says so where the job has several images or the tile shows one image. */
export function trashLabel(t: Translate, imageCount: number | undefined, imageTile: boolean): string {
  if (imageCount !== undefined && imageCount > 1) return t("gallery.tile.menu.moveJobImages", { count: imageCount });
  return imageTile ? t("gallery.tile.menu.moveJob") : t("gallery.selection.moveToTrash");
}

/**
 * A tile's More actions: Select or Deselect where the tile can be selected, then Open, then the
 * view's quick actions for this tile alone, which leave out what cannot apply to it.
 */
export function tileMenu(
  { t, busy, selectedKeys, currentKeys, changeSelection }: Pick<TileActionsContext, "t" | "busy" | "selectedKeys" | "currentKeys" | "changeSelection">,
  key: string | null, open: () => void, openDisabled = false, quick: GalleryTileAction[] = [],
): GalleryTileAction[] {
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

/** The quick actions of each kind of tile, as the gallery's context of this render gives them. */
export function createTileActions(context: TileActionsContext) {
  const {
    t, isTrashView, tileOrder, jobsById, jobImageCounts, gridElement, marks, selectableJob, runTileAction, tileFavorite, openTilePicker,
    openFavoritePicker, restoreJobs, moveJobsToTrash, removeAlbumImages, unfavoriteImages, setConfirmation, onRegenerate,
  } = context;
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
    return [{ key: "favorite", label: t("gallery.tile.menu.favorites"), disabled: job.images.some(image => marks.isPending(job.id, image.index)), onClick: () => openFavoritePicker({ jobId: job.id, images: offered, fromTile }) }];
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
    actions.push({ key: "trash", label: trashLabel(t, job.images.length, false), danger: true, onClick: () => runTileAction(fromTile, () => moveJobsToTrash([job.id], keep)) });
    return actions;
  }
  function albumItemQuickActions(item: AlbumItem): GalleryTileAction[] {
    const fromTile = { key: albumItemSelectionKey(item), order: tileOrder };
    const keep = { keepSelection: true };
    const target = { jobId: item.job_id, imageIndex: item.image_index };
    return [
      { key: "remove", label: t("gallery.tile.menu.removeFromAlbum"), onClick: () => runTileAction(fromTile, () => removeAlbumImages([item], keep)) },
      ...favoriteEntry(target, marks.isFavorite(item.job_id, item.image_index, item.favorite), fromTile, false),
      { key: "trash", label: trashLabel(t, jobImageCounts.get(item.job_id), true), danger: true, onClick: () => runTileAction(fromTile, () => moveJobsToTrash([item.job_id], keep)) },
    ];
  }
  function unfiledQuickActions(target: ImageTarget): GalleryTileAction[] {
    const fromTile = { key: imageTargetKey(target), order: tileOrder };
    const job = jobsById.get(target.jobId);
    const image = job?.images.find(value => value.index === target.imageIndex);
    return [
      ...(job ? [{ key: "add", label: t("gallery.tile.menu.addToAlbum"), onClick: () => openTilePicker(job, [target.imageIndex], fromTile) }] : []),
      ...favoriteEntry(target, marks.isFavorite(target.jobId, target.imageIndex, image?.favorite), fromTile, false),
      { key: "trash", label: trashLabel(t, job?.images.length, true), danger: true, onClick: () => runTileAction(fromTile, () => moveJobsToTrash([target.jobId], { keepSelection: true })) },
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
      { key: "trash", label: trashLabel(t, jobImageCounts.get(item.job_id), true), danger: true, onClick: () => runTileAction(fromTile, () => moveJobsToTrash([item.job_id], keep)) },
    ];
  }
  return { jobQuickActions, albumItemQuickActions, unfiledQuickActions, favoriteQuickActions };
}
