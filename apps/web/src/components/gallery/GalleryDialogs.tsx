import type { Dispatch, MutableRefObject, ReactNode, SetStateAction } from "react";
import type { Album } from "../../api/client";
import { useI18n } from "../../i18n";
import GalleryTileAlbumPicker, { GalleryTileFavoritePicker, type TileAlbumRequest, type TileFavoriteRequest } from "../GalleryTileAlbumPicker";
import type { ImageTarget, TileFocus } from "../galleryKeys";
import { ConfirmDialog } from "../ui/ConfirmDialog";
import type { ActionScope, Confirmation } from "../useGalleryTrashActions";

/** Images waiting for the album the new album dialog creates, and the tile that asked, if one did. */
export type PendingAlbumAdd = { targets: ImageTarget[]; fromTile?: TileFocus };
export type TilePicker = TileAlbumRequest & { fromTile: TileFocus };
export type FavoritePicker = TileFavoriteRequest & { fromTile: TileFocus };
/** The selection bar's Add to album picker, over the images selected when it was opened. */
export type SelectionPicker = { id: number; targets: ImageTarget[]; keys: string[]; note: string };

export function pickerTargets(picker: TilePicker, imageIndexes: number[]): ImageTarget[] {
  return imageIndexes.map(imageIndex => ({ jobId: picker.jobId, imageIndex }));
}

interface GalleryDialogsProps {
  albums: Album[];
  busy: boolean;
  /** The dialog of New album, Rename and Delete album, which the album editor owns. */
  albumEditorDialog: ReactNode;
  favoritePicker: FavoritePicker | null;
  setFavoritePicker: Dispatch<SetStateAction<FavoritePicker | null>>;
  tilePicker: TilePicker | null;
  setTilePicker: Dispatch<SetStateAction<TilePicker | null>>;
  selectionPicker: SelectionPicker | null;
  setSelectionPicker: Dispatch<SetStateAction<SelectionPicker | null>>;
  setFocusAfter: Dispatch<SetStateAction<TileFocus | null>>;
  setTriggerFocusRequest: Dispatch<SetStateAction<number>>;
  setCreateAlbumRequest: Dispatch<SetStateAction<number>>;
  pendingAlbumAdd: MutableRefObject<PendingAlbumAdd | null>;
  runTileAction: (fromTile: TileFocus, action: () => Promise<void>) => void;
  tileFavorite: (target: ImageTarget, next: boolean) => Promise<void>;
  addImagesToAlbum: (targets: ImageTarget[], album: Pick<Album, "id" | "name">, scope?: ActionScope) => Promise<void>;
  confirmation: Confirmation | null;
  cancelConfirmation: () => void;
  confirmPermanentAction: () => void | Promise<void>;
}

/** The dialogs and pickers the gallery mounts after its views: their state and actions stay with the gallery. */
export function GalleryDialogs({
  albums, busy, albumEditorDialog, favoritePicker, setFavoritePicker, tilePicker, setTilePicker, selectionPicker, setSelectionPicker,
  setFocusAfter, setTriggerFocusRequest, setCreateAlbumRequest, pendingAlbumAdd, runTileAction, tileFavorite, addImagesToAlbum,
  confirmation, cancelConfirmation, confirmPermanentAction,
}: GalleryDialogsProps) {
  const { t } = useI18n();
  return <>
    {albumEditorDialog}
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
    <GalleryTileAlbumPicker albums={albums} busy={busy}
      request={selectionPicker && { id: selectionPicker.id, jobId: "", note: selectionPicker.note, images: selectionPicker.targets.map((_, index) => ({ index, thumbnailUrl: "" })) }}
      onAdd={(positions, album) => {
        if (!selectionPicker) return;
        const targets = positions.flatMap(position => selectionPicker.targets[position] ?? []);
        setSelectionPicker(null);
        // The bar goes with the selection, and with it the focus the dialog gave back to its button.
        void addImagesToAlbum(targets, album).finally(() => setFocusAfter({ key: "", order: [] }));
      }}
      onNewAlbum={positions => {
        if (!selectionPicker) return;
        pendingAlbumAdd.current = { targets: positions.flatMap(position => selectionPicker.targets[position] ?? []) };
        setSelectionPicker(null);
        setCreateAlbumRequest(value => value + 1);
      }}
      onClose={() => { setSelectionPicker(null); setTriggerFocusRequest(value => value + 1); }} />
    <ConfirmDialog opened={confirmation !== null} onClose={cancelConfirmation} busy={busy}
      title={confirmation?.kind === "empty" ? t("trash.confirm.emptyTitle") : t("trash.confirm.deleteTitle", { count: confirmation?.count ?? 0 })}
      body={t("trash.confirm.body", { count: confirmation?.count ?? 0 })} confirmColor="red"
      confirmLabel={t("trash.confirm.delete", { count: confirmation?.count ?? 0 })}
      confirmDisabled={confirmation === null || confirmation.count === 0} onConfirm={confirmPermanentAction} />
  </>;
}
