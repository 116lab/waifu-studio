import { useEffect, useRef, useState } from "react";
import { Box, Button, Image, Modal, Stack, Text } from "@mantine/core";
import { IconHeartFilled } from "@tabler/icons-react";
import { thumbnailUrl, type Album } from "../../api/client";
import { useI18n } from "../../i18n/index";

/**
 * A tile's Add to album: the job and the images the tile can add, in order. The selection bar's Add to
 * album gives a `note` saying what it adds and its images by position: it asks only for the album.
 */
export interface TileAlbumRequest {
  id: number;
  jobId: string;
  images: { index: number; thumbnailUrl: string }[];
  note?: string;
}

interface PickerProps {
  request: TileAlbumRequest | null;
  albums: Album[];
  busy: boolean;
  onAdd: (imageIndexes: number[], album: Album) => void;
  onNewAlbum: (imageIndexes: number[]) => void;
  onClose: () => void;
}

/**
 * The album picker a tile's More actions opens. A tile with several images first asks which of
 * them, All images or one by its number, and then for the album; a tile with one image asks only
 * for the album. It is a small dialog, so it works by mouse, touch and keyboard alike, keeps focus
 * inside while it is open and fits a phone's viewport, scrolling inside when the albums do not fit.
 */
export default function GalleryTileAlbumPicker({ request, ...props }: PickerProps) {
  const { t } = useI18n();
  return <Modal opened={request !== null} onClose={props.onClose} title={t("gallery.selection.addToAlbumMenu")} size="sm" centered
    className="gallery-tile-picker" closeButtonProps={{ "aria-label": t("common.close") }} transitionProps={{ duration: 0 }}>
    {request && <PickerSteps key={request.id} request={request} {...props} />}
  </Modal>;
}

/** A job tile's Favorites…: the job and the images it offers, each with its mark. */
export interface TileFavoriteRequest {
  id: number;
  jobId: string;
  images: { index: number; thumbnailUrl: string; favorite: boolean }[];
}

/**
 * The picker a job tile of several images opens for Favorites…: it asks which image, as Add to
 * album's picker first asks which images, and the chosen image is marked or unmarked at once. Each
 * image is named by its number and what choosing it does. The same small dialog works by mouse,
 * touch and keyboard and keeps focus inside while it is open.
 */
export function GalleryTileFavoritePicker({ request, onChoose, onClose }: {
  request: TileFavoriteRequest | null;
  onChoose: (imageIndex: number, favorite: boolean) => void;
  onClose: () => void;
}) {
  const { t } = useI18n();
  return <Modal opened={request !== null} onClose={onClose} title={t("gallery.tile.favoritePicker.title")} size="sm" centered
    className="gallery-tile-picker" closeButtonProps={{ "aria-label": t("common.close") }} transitionProps={{ duration: 0 }}>
    {request && <Stack gap="xs">
      <Text size="sm">{t("gallery.tile.favoritePicker.which", { job: request.jobId })}</Text>
      {request.images.map((image, position) => <Button key={image.index} variant="subtle" fullWidth justify="flex-start" data-autofocus={position === 0 ? true : undefined}
        aria-label={t(image.favorite ? "gallery.tile.favoritePicker.remove" : "gallery.tile.favoritePicker.add", { image: image.index + 1 })}
        leftSection={<Image src={thumbnailUrl(image.thumbnailUrl, 256)} alt="" w={32} h={32} radius="sm" fit="cover" />}
        rightSection={image.favorite ? <IconHeartFilled size={16} aria-hidden="true" className="gallery-favorite-mark" /> : null}
        onClick={() => onChoose(image.index, !image.favorite)}>
        {t("gallery.tile.picker.image", { image: image.index + 1 })}
      </Button>)}
    </Stack>}
  </Modal>;
}

function PickerSteps({ request, albums, busy, onAdd, onNewAlbum }: Omit<PickerProps, "request" | "onClose"> & { request: TileAlbumRequest }) {
  const { t } = useI18n();
  const all = request.images.map(image => image.index);
  const asks = all.length > 1 && request.note === undefined;
  const [chosen, setChosen] = useState<number[] | null>(asks ? null : all);
  const steps = useRef<HTMLDivElement>(null);
  // A new step replaces the button that led to it, so focus goes to the new step's first choice.
  const step = chosen === null ? "images" : "albums";
  const shownStep = useRef(step);
  useEffect(() => {
    if (shownStep.current === step) return;
    shownStep.current = step;
    steps.current?.querySelector<HTMLElement>("[data-autofocus]")?.focus();
  }, [step]);

  if (chosen === null) {
    return <Stack ref={steps} gap="xs">
      <Text size="sm">{t("gallery.tile.picker.whichImages", { job: request.jobId })}</Text>
      <Button variant="light" fullWidth justify="flex-start" data-autofocus onClick={() => setChosen(all)}>
        {t("gallery.tile.picker.allImages", { count: all.length })}
      </Button>
      {request.images.map(image => <Button key={image.index} variant="subtle" fullWidth justify="flex-start"
        leftSection={<Image src={thumbnailUrl(image.thumbnailUrl, 256)} alt="" w={32} h={32} radius="sm" fit="cover" />}
        onClick={() => setChosen([image.index])}>
        {t("gallery.tile.picker.image", { image: image.index + 1 })}
      </Button>)}
    </Stack>;
  }
  const note = request.note ?? (chosen.length === 1
    ? t("gallery.tile.picker.addsImage", { image: chosen[0]! + 1, job: request.jobId })
    : t("gallery.tile.picker.addsAll", { count: chosen.length, job: request.jobId }));
  return <Stack ref={steps} gap="xs">
    <Text size="sm" c="dimmed">{note}</Text>
    {albums.map((album, index) => <Button key={album.id} variant="subtle" fullWidth justify="flex-start" title={album.name} disabled={busy}
      data-autofocus={index === 0 ? true : undefined} onClick={() => onAdd(chosen, album)}>
      <span className="gallery-picker-name">{album.name}</span>
    </Button>)}
    <Box className="gallery-menu-divider" />
    <Button variant="subtle" fullWidth disabled={busy} data-autofocus={albums.length === 0 ? true : undefined} onClick={() => onNewAlbum(chosen)}>
      {t("gallery.selection.newAlbum")}
    </Button>
    {asks && <Button variant="default" onClick={() => setChosen(null)}>{t("gallery.tile.picker.back")}</Button>}
  </Stack>;
}
