import type { ComponentProps, CSSProperties, KeyboardEvent as ReactKeyboardEvent, ReactNode, Ref } from "react";
import { Alert, Box, Button, Center, CloseButton, Group, Paper, Stack, Text, Title, UnstyledButton } from "@mantine/core";
import { IconHeart } from "@tabler/icons-react";
import { thumbnailUrl, type Job } from "../../api/client";
import { formatNotice, useI18n, type Notice } from "../../i18n/index";
import { ERRORS_SHOWN, FocusReturn } from "./galleryNotices";
import { imageTargetKey, type ImageTarget } from "./galleryKeys";
import ThumbnailImage from "./ThumbnailImage";
import { preloadGalleryImageViewer } from "../lazySurfaces";

/**
 * Errors and what an action left undone, which stay beside each other until dismissed, not replaced by the next
 * action. `previousFocus` keeps the control that held focus before the line's button took it.
 */
export function GalleryErrorList({ errors, skipped, previousFocus, returnFocus, onClear }: {
  errors: { notice: Notice; count: number }[];
  skipped: number;
  previousFocus: { current: HTMLElement | null };
  returnFocus: ComponentProps<typeof FocusReturn>["onRemoved"];
  onClear: () => void;
}) {
  const { t } = useI18n();
  return <Group gap="xs" wrap="nowrap" align="flex-start" className="gallery-errors"
    onFocusCapture={event => {
      // The control that held focus before the line's button took it, for where focus goes when the line goes.
      if (!event.currentTarget.contains(event.relatedTarget as Node | null)) previousFocus.current = event.relatedTarget instanceof HTMLElement ? event.relatedTarget : null;
    }}>
    <Stack gap={0} style={{ flex: 1, minWidth: 0 }}>
      {errors.length > 0 && <Text role="alert" c="red">{[
        ...errors.slice(0, ERRORS_SHOWN).map(({ notice, count }) =>
          formatNotice(t, count > 1 ? { key: "gallery.error.repeated", params: { error: notice, count } } : notice)),
        ...errors.length > ERRORS_SHOWN ? [t("gallery.errors.more", { count: errors.length - ERRORS_SHOWN })] : [],
      ].join(t("gallery.errorSeparator"))}</Text>}
      {skipped > 0 && <Text role="status">{t("gallery.message.skipped", { count: skipped })}</Text>}
    </Stack>
    <CloseButton size="md" aria-label={t("gallery.messages.clear")} onClick={onClear} />
    <FocusReturn previous={previousFocus} onRemoved={returnFocus} />
  </Group>;
}

/** Trash's note and its Empty trash, which empties all of it, so it waits until no search narrows the view. */
export function TrashHeader({ note, filtersActive, emptyDisabled, onEmpty }: {
  note: string | null;
  filtersActive: boolean;
  emptyDisabled: boolean;
  onEmpty: () => void;
}) {
  const { t } = useI18n();
  return <Alert title={t("trash.title")} variant="light">
    {note && <Text>{note}</Text>}
    {/* Empty trash empties all of it, so it waits until no search narrows the view. */}
    {filtersActive && <Text size="sm" mt="sm" id="gallery-empty-trash-hint">{t("trash.emptyFiltered")}</Text>}
    <Button mt="sm" size="sm" color="red" variant="light" disabled={emptyDisabled}
      aria-describedby={filtersActive ? "gallery-empty-trash-hint" : undefined}
      onClick={onEmpty}>{t("trash.empty")}</Button>
  </Alert>;
}

type RecentImage = { job: Job; image: Job["images"][number] };

/** What the empty Favorites shows: its guidance, and the newest images of All jobs, each with a heart. */
export function FavoritesStarter({
  error, loading, visible, moreAvailable, loadingMore, onShowMore,
  gridRef, onGridKeyDown, gridStyle, columns, isPhone, tileWidth, thumbnailSize, onOpen, isPending, onFavorite,
}: {
  error: Notice | null;
  /** The first images are still being read. */
  loading: boolean;
  visible: RecentImage[];
  moreAvailable: boolean;
  loadingMore: boolean;
  onShowMore: () => void;
  gridRef: Ref<HTMLDivElement>;
  onGridKeyDown: (event: ReactKeyboardEvent<HTMLDivElement>) => void;
  gridStyle: CSSProperties;
  columns: number;
  isPhone: boolean;
  tileWidth: string;
  thumbnailSize: Parameters<typeof thumbnailUrl>[1];
  onOpen: (target: ImageTarget) => void;
  isPending: (jobId: string, imageIndex: number) => boolean;
  onFavorite: (target: ImageTarget, key: string, image: Job["images"][number]) => void;
}) {
  const { t } = useI18n();
  return <Stack gap="md" className="gallery-favorites-empty">
    <Stack align="center" gap="xs" p="md">
      <Text fw={600}>{t("gallery.favoritesEmpty")}</Text>
      <Text c="dimmed" size="sm" ta="center">{t("gallery.favoritesEmptyHint")}</Text>
    </Stack>
    {/* The newest images of All jobs, each with a heart: marking one moves it into Favorites at once. */}
    {error !== null && <Text role="alert" c="red">{formatNotice(t, error)}</Text>}
    {loading ? <Center mih={160}><Text role="status" c="dimmed">{t("gallery.loadingJobs")}</Text></Center>
      : visible.length > 0 && <Box component="section" aria-labelledby="gallery-recent-title">
        <Title order={3} id="gallery-recent-title" className="gallery-recent-title">{t("gallery.recent.title")}</Title>
        <Box ref={gridRef} aria-label={t("gallery.recent.grid")} role="region" tabIndex={0} onKeyDown={onGridKeyDown} className="gallery-grid" style={gridStyle} data-columns={isPhone ? columns : undefined}>
          {visible.map(({ job, image }) => {
            const target = { jobId: job.id, imageIndex: image.index };
            const key = imageTargetKey(target);
            const names = { image: image.index + 1, job: job.id };
            return <Box key={key} className="gallery-tile" data-tile-key={key}>
              <UnstyledButton className="gallery-tile-action" aria-label={t("gallery.tile.viewImage", names)} onMouseEnter={preloadGalleryImageViewer} onFocus={preloadGalleryImageViewer} onClick={() => onOpen(target)} style={{ width: tileWidth }}>
                <ThumbnailImage src={thumbnailUrl(image.thumbnail_url, thumbnailSize)} alt={t("gallery.tile.image", names)} fit="cover" className="gallery-tile-image" />
              </UnstyledButton>
              <UnstyledButton className="gallery-tile-heart" aria-label={t("gallery.recent.favorite", names)} disabled={isPending(job.id, image.index)}
                onClick={() => onFavorite(target, key, image)}>
                <IconHeart size={18} aria-hidden="true" />
              </UnstyledButton>
            </Box>;
          })}
        </Box>
      </Box>}
    {moreAvailable && <Button onClick={onShowMore} disabled={loadingMore}>{loadingMore ? t("gallery.loadingMore") : t("gallery.loadMore")}</Button>}
  </Stack>;
}

/**
 * The fixed bar of what can be done with the selection, which depends on the view: Trash restores or deletes,
 * an album, Unfiled and Favorites each take images out or into albums, and All jobs adds images to an album.
 */
export function GallerySelectionBar({
  barRef, count, isTrashView, inAlbum, isUnfiledView, isFavoritesView, busy, albumName,
  selectedJobCount, selectedAlbumItemCount, selectedFavoriteCount, selectedUnfiledCount, unfavoriteDisabled, addAlbumPicker,
  onRestore, onDeletePermanently, onUnfavorite, onRemoveFromAlbum, onMoveToTrash, onClear,
}: {
  barRef: Ref<HTMLDivElement>;
  count: number;
  isTrashView: boolean;
  /** An album is open. */
  inAlbum: boolean;
  isUnfiledView: boolean;
  isFavoritesView: boolean;
  busy: boolean;
  albumName: string;
  selectedJobCount: number;
  selectedAlbumItemCount: number;
  selectedFavoriteCount: number;
  selectedUnfiledCount: number;
  unfavoriteDisabled: boolean;
  /** The Add to album picker for a note, or null where the view offers none. */
  addAlbumPicker: ((note: string) => ReactNode) | null;
  onRestore: () => void;
  onDeletePermanently: () => void;
  onUnfavorite: () => void;
  onRemoveFromAlbum: () => void;
  onMoveToTrash: () => void;
  onClear: () => void;
}) {
  const { t } = useI18n();
  return <Paper ref={barRef} withBorder className="gallery-selection-bar" role="group" aria-label={t("gallery.selection.label")}>
    <Group gap="xs" wrap="wrap">
      <Text fw={600} px="xs">{t("gallery.selection.count", { count })}</Text>
      {isTrashView ? <>
        <Button size="sm" disabled={busy} onClick={onRestore}>{t("gallery.selection.restore")}</Button>
        <Button size="sm" color="red" disabled={busy || selectedJobCount === 0} onClick={onDeletePermanently}>{t("gallery.selection.deletePermanently")}</Button>
      </> : inAlbum || isUnfiledView || isFavoritesView ? <>
        {/* Unavailable while a change of a selected image is under way, as its tile's entry is. */}
        {isFavoritesView && <Button size="sm" disabled={unfavoriteDisabled} onClick={onUnfavorite}>{t("gallery.selection.unfavorite")}</Button>}
        {isFavoritesView && addAlbumPicker !== null && addAlbumPicker(t("gallery.selection.addImages", { count: selectedFavoriteCount }))}
        {isUnfiledView && addAlbumPicker !== null && addAlbumPicker(t("gallery.selection.addImages", { count: selectedUnfiledCount }))}
        {inAlbum && <>
        <Button size="sm" disabled={busy || selectedAlbumItemCount === 0} onClick={onRemoveFromAlbum}>{t("gallery.selection.removeFromAlbum", { album: albumName })}</Button>
        <Text size="xs" c="dimmed">{t("gallery.selection.jobsStay")}</Text>
        </>}
        <Button size="sm" color="red" disabled={busy || selectedJobCount === 0} onClick={onMoveToTrash}>
          {t("gallery.selection.moveJobs", { count: selectedJobCount })}
        </Button>
      </> : <>
        {addAlbumPicker !== null && addAlbumPicker(t("gallery.selection.addAllImages", { count: selectedJobCount }))}
        <Button size="sm" color="red" disabled={busy || selectedJobCount === 0} onClick={onMoveToTrash}>{t("gallery.selection.moveToTrash")}</Button>
      </>}
      <Button size="sm" variant="subtle" disabled={busy} onClick={onClear}>{t("gallery.selection.clear")}</Button>
    </Group>
  </Paper>;
}
