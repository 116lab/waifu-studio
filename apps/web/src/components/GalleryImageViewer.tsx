import { Fragment, useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import {
  Anchor, Button, Grid, Group, Image, Kbd, Modal, Paper, Stack, Text, VisuallyHidden,
} from "@mantine/core";
import { useMediaQuery } from "@mantine/hooks";
import { IconChevronDown, IconChevronUp, IconHeart, IconHeartFilled } from "@tabler/icons-react";
import "./gallery-image-viewer.css";
import { ApiError, getJob, imageUrl, sourceUrl, thumbnailUrl, type Album, type Job, type Preset } from "../api/client";
import { LiveStatus } from "./LiveStatus";
import { LazySurface, OpenAfterMount } from "./LazySurface";
import { LazyDetailDialog, preloadDetailDialog } from "./lazySurfaces";
import { requestError } from "./requestError";
import ImageAlbums from "./ImageAlbums";
import { formatNotice, useI18n, type Notice } from "../i18n";
import { loraEntries } from "./loraText";
import { characterHasName, hasSourceImage, recipeText, recordedSize, regionParts } from "./jobRecipe";
import type { FilterValues } from "./useGalleryFilters";
import { canRegenerate, offersVariations } from "./generate/regenerate";
import {
  KEY_PAN_STEP, KEY_ZOOM_STEP, clampView, fitView, isZoomed, panBy, wheelZoomFactor, zoomAbout, zoomPercent,
} from "./viewerZoom";
import { copyRowButton, copyRowText, detailLines, parameterValue, ratingLabel } from "./viewerDetails";
import { editableTarget, pointIn } from "./viewerGestures";
import { useInfoSheet } from "./useInfoSheet";
import { useViewerZoom } from "./useViewerZoom";

export { SHEET_SNAP_DISTANCE, sheetExpandedAfterDrag } from "./useInfoSheet";

export type GalleryViewerEntry = {
  jobId: string;
  imageIndex: number | null;
  job?: Job;
  url?: string;
};

export type GalleryViewerSource = "all" | "album" | "unfiled" | "favorites" | "trash";

/**
 * The heart that marks the image shown as a favorite, pressed while it is one. Like the details'
 * actions it is unavailable by aria-disabled while an action is under way, so it keeps focus. It is
 * left out for a trashed job's unmarked image, which the api will not mark, so as it unmounts it
 * says whether it held focus, before React takes it off the page.
 */
function FavoriteToggle({ pressed, busy, label, onToggle, onRemovedWithFocus }: {
  pressed: boolean; busy: boolean; label: string; onToggle: () => void; onRemovedWithFocus: () => void;
}) {
  const element = useRef<HTMLButtonElement | null>(null);
  const removedWithFocus = useRef(onRemovedWithFocus);
  removedWithFocus.current = onRemovedWithFocus;
  useLayoutEffect(() => {
    const button = element.current;
    return () => {
      if (button !== null && document.activeElement === button) removedWithFocus.current();
    };
  }, []);
  return <Button ref={element} variant="default" size="xs" className="gallery-viewer__favorite" aria-label={label} aria-pressed={pressed}
    aria-disabled={busy || undefined} data-disabled={busy || undefined} onClick={() => { if (!busy) onToggle(); }}>
    {pressed ? <IconHeartFilled size={16} aria-hidden="true" /> : <IconHeart size={16} aria-hidden="true" />}
  </Button>;
}

export default function GalleryImageViewer({
  opened = true,
  sessionId, entries, index, sourceView, albums, onIndexChange, onClose,
  onChanged, onImageFiled, onImageUnfiled, onReuse, onRegenerate, onGenerateVariations, onUseSource, onRetouch, onTrash, onRestore, onDelete, undo, onUndo, notice, announce,
  isFavorite, isFavoritePending, onFavorite, onSearch, presets, onDetailCreated,
}: {
  opened?: boolean;
  sessionId: number;
  entries: GalleryViewerEntry[];
  index: number;
  sourceView: GalleryViewerSource;
  albums: Album[];
  onIndexChange: (index: number) => void;
  onClose: () => void;
  onChanged: () => void;
  /** An image of the shown job was added to an album from the viewer. */
  onImageFiled?: (image: { jobId: string; imageIndex: number }, albumId: string) => void;
  /** An image of the shown job was taken out of its last album from the viewer. */
  onImageUnfiled?: (job: Job, imageIndex: number) => void;
  onReuse?: (job: Job) => void;
  onRegenerate?: (job: Job) => void;
  onGenerateVariations?: (job: Job) => void;
  onUseSource?: (source: { kind: "image"; job_id: string; index: number }) => void;
  onRetouch?: (source: { kind: "image"; job_id: string; index: number }) => void;
  onTrash: (job: Job) => Promise<void>;
  onRestore: (job: Job) => Promise<void>;
  onDelete: (job: Job) => Promise<void>;
  /**
   * The Undo of a move to the trash, shown inside the viewer while it is open, since the gallery's
   * toast lies under it. It is given a function that puts focus back on the viewer's content, for when
   * it goes away while it holds focus.
   */
  undo?: (refocus: () => void) => ReactNode;
  /** The toast's Undo, for Ctrl+Z and ⌘Z while the toast is shown. */
  onUndo?: () => void;
  /** A brief line for the slot while no toast shows, such as images the viewer's chips have added to an album. */
  notice?: ReactNode;
  /**
   * What the viewer's statuses say, the toast's words and the gallery's last result, for the gallery's own lie
   * behind this viewer, outside its modal, where a screen reader does not read them.
   */
  announce?: { toast: string; result: string };
  /** Whether an image of the job is a favorite, as the gallery last knows it. */
  isFavorite?: (job: Job, imageIndex: number) => boolean;
  /** Whether a change of an image's mark, made anywhere in the gallery, is under way. */
  isFavoritePending?: (job: Job, imageIndex: number) => boolean;
  /** Marks or unmarks an image; the gallery shows the change at once and throws when the api refuses it. */
  onFavorite?: (job: Job, imageIndex: number, favorite: boolean) => Promise<void>;
  /** Searches the gallery for a recorded value in place of the search applied; the viewer then closes. */
  onSearch?: (search: Partial<FilterValues>) => void;
  /** The enabled presets, which say which jobs Detail is offered for; none until they are read. */
  presets?: readonly Preset[] | null;
  /** A detail job was created from the viewer's Detail form; the viewer then closes. */
  onDetailCreated?: (job: Job) => void;
}) {
  const { t } = useI18n();
  useEffect(() => { preloadDetailDialog(); }, []);
  const cache = useRef(new Map<string, Promise<Job>>());
  const [job, setJob] = useState<Job | null>(null);
  const [loadError, setLoadError] = useState<Notice | null>(null);
  const [actionError, setActionError] = useState<Notice | null>(null);
  const [copyError, setCopyError] = useState<Notice | null>(null);
  // The image whose Detail form is open, or null.
  const [detailImage, setDetailImage] = useState<number | null>(null);
  // The control that opened the Detail form. The form is unmounted as it closes, so Mantine's own focus
  // return, which runs on a close, never runs, and the focus is given back here.
  const detailOpener = useRef<HTMLElement | null>(null);
  useEffect(() => {
    if (detailImage !== null) return;
    const opener = detailOpener.current;
    detailOpener.current = null;
    if (opener?.isConnected === true) opener.focus({ preventScroll: true });
  }, [detailImage]);
  // Below 48em the details are a bottom sheet that starts collapsed, so the image comes first.
  const isPhone = useMediaQuery("(max-width: 47.999em)", undefined, { getInitialValueInEffect: false });
  const {
    infoOpen, setInfoOpen, sheetHeight, sheetRef, suppressSheetClick, sheetHandle, setSheetHandle,
    onSheetPointerDown, onSheetPointerMove, onSheetPointerEnd,
  } = useInfoSheet(isPhone);
  const sheetBodyId = useId();
  const {
    zoom, canvas, setCanvas, canvasSize, setCanvasSize, measuredCanvas, natural, setNatural, imageRef, geometry,
    applyZoom, liveView, showView, zoomFromCentre, toggleFromCentre,
    onCanvasPointerDown, onCanvasPointerMove, onCanvasPointerEnd, onCanvasDoubleClick,
  } = useViewerZoom(step);
  const zoomTextId = useId();
  const detailReasonId = useId();

  const [activeImageIndex, setActiveImageIndex] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  // The job a Delete permanently confirmation acts on, fixed when it opens: the viewer may move to
  // another image while it is open, and the confirmation must still delete only the job it named.
  const [deleteConfirm, setDeleteConfirm] = useState<Job | null>(null);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  // The image, as `job:index`, whose first album chip the A key asked to focus: the chips take focus
  // once they are shown and their memberships have loaded.
  const [albumFocus, setAlbumFocus] = useState<string | null>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const undoRef = useRef<HTMLDivElement>(null);
  // Whether focus is inside the Undo toast, where Escape is not the viewer's.
  const [focusInUndo, setFocusInUndo] = useState(false);
  const undoShown = undo !== undefined;
  // A toast that goes away while it holds focus sends React no blur, so its focus goes with it.
  useEffect(() => { if (!undoShown) setFocusInUndo(false); }, [undoShown]);
  const entry = entries[index];

  function getCachedJob(selected: GalleryViewerEntry): Promise<Job> {
    if (selected.job) {
      if (!cache.current.has(selected.jobId)) cache.current.set(selected.jobId, Promise.resolve(selected.job));
      return cache.current.get(selected.jobId)!;
    }
    const existing = cache.current.get(selected.jobId);
    if (existing) return existing;
    const request = getJob(selected.jobId);
    cache.current.set(selected.jobId, request);
    return request;
  }

  // A finger's drag on the handle moves the sheet, so its touch moves are cancelled: the browser then
  // makes no scroll or fling of them. touch-action: none alone stops the scroll but not the fling,
  // and Chromium drops the next tap as the one that stops that fling. React's touch listeners are
  // passive and cannot cancel, so this one is added by hand.
  useEffect(() => {
    if (sheetHandle === null) return;
    const cancel = (event: TouchEvent) => { if (event.cancelable) event.preventDefault(); };
    sheetHandle.addEventListener("touchmove", cancel, { passive: false });
    return () => sheetHandle.removeEventListener("touchmove", cancel);
  }, [sheetHandle]);

  useEffect(() => {
    cache.current.clear();
    setInfoOpen(!isPhone);
    applyZoom(null);
  }, [sessionId]);

  // The canvas is measured as it mounts and whenever it changes size. A resize of the window or a turn
  // of the device goes back to fit, since the old view was chosen for a screen that is gone. Other
  // changes, such as the details opening or the header taking another row, keep the view, which is
  // drawn clamped to the new size, so the image is never cut off or off-centre.
  useEffect(() => {
    if (canvas === null) return;
    const measure = () => {
      const width = canvas.clientWidth;
      const height = canvas.clientHeight;
      if (measuredCanvas.current.width === width && measuredCanvas.current.height === height) return;
      measuredCanvas.current = { width, height };
      setCanvasSize(measuredCanvas.current);
    };
    const resetAndMeasure = () => {
      applyZoom(null);
      measure();
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(canvas);
    window.addEventListener("resize", resetAndMeasure);
    window.addEventListener("orientationchange", resetAndMeasure);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", resetAndMeasure);
      window.removeEventListener("orientationchange", resetAndMeasure);
    };
  }, [canvas]);

  // The canvas handles a finger's moves and the wheel itself, so the browser must not also scroll,
  // fling or zoom the page with them. React's touch and wheel listeners are passive and cannot cancel,
  // so these are added by hand; outside the canvas the page behaves as normal.
  useEffect(() => {
    if (canvas === null) return;
    const cancelTouch = (event: TouchEvent) => { if (event.cancelable) event.preventDefault(); };
    const wheel = (event: WheelEvent) => {
      event.preventDefault();
      const current = liveView();
      if (current === null) return;
      const factor = wheelZoomFactor(event.deltaY, event.deltaMode, event.ctrlKey);
      showView(zoomAbout(current.view, current.view.scale * factor, pointIn(canvas, event), current.image, current.canvas), current.image, current.canvas);
    };
    canvas.addEventListener("touchmove", cancelTouch, { passive: false });
    canvas.addEventListener("wheel", wheel, { passive: false });
    return () => {
      canvas.removeEventListener("touchmove", cancelTouch);
      canvas.removeEventListener("wheel", wheel);
    };
  }, [canvas]);

  // Turning the device across 48em switches layouts while the viewer is open; each starts in its
  // own opening state, the side panel shown and the sheet collapsed.
  const layoutWasPhone = useRef(isPhone);
  useEffect(() => {
    if (layoutWasPhone.current === isPhone) return;
    layoutWasPhone.current = isPhone;
    setInfoOpen(!isPhone);
  }, [isPhone]);

  useEffect(() => {
    if (!entry) {
      onClose();
      return;
    }
    setJob(entry.job ?? null);
    setLoadError(null);
    setActionError(null);
    setCopyError(null);
    setAlbumFocus(null);
    applyZoom(null);
    setActiveImageIndex(entry.imageIndex);
    let active = true;
    if (entry.job) {
      cache.current.set(entry.jobId, Promise.resolve(entry.job));
    } else {
      void getCachedJob(entry).then(value => { if (active) setJob(value); })
        .catch(error => { if (active) setLoadError(error instanceof ApiError && error.status === 404 ? { key: "viewer.deletedElsewhere" } : requestError(error)); });
    }
    const neighbors = [entries[index - 1], entries[index + 1]].filter((value): value is GalleryViewerEntry => value !== undefined);
    for (const neighbor of neighbors) {
      void getCachedJob(neighbor).then(value => {
        if (!active || neighbor !== entries[index + 1]) return;
        const image = neighbor.imageIndex === null ? undefined : value.images.find(item => item.index === neighbor.imageIndex);
        if (image) {
          const preload = new window.Image();
          preload.src = imageUrl(image);
        }
      }).catch(() => {});
    }
    return () => { active = false; };
  }, [sessionId, entries, index]);

  const selectedImage = job?.images.find(candidate => candidate.index === activeImageIndex);
  const fullImageUrl = selectedImage ? imageUrl(selectedImage) : entry?.url ?? null;
  const imageSize = natural !== null && natural.url === fullImageUrl ? natural.size : null;
  const measured = imageSize !== null && canvasSize.width > 0 && canvasSize.height > 0;
  // The view shown: the zoomed one kept inside the bounds, or the whole image.
  const view = !measured ? null : zoom === null ? fitView(imageSize, canvasSize) : clampView(zoom, imageSize, canvasSize);
  const zoomed = view !== null && imageSize !== null && isZoomed(view, imageSize, canvasSize);
  geometry.current = measured ? { image: imageSize, canvas: canvasSize } : null;

  // An image already in the cache may be complete before React sees its load event.
  useEffect(() => {
    const element = imageRef.current;
    if (fullImageUrl !== null && element?.complete && element.naturalWidth > 0) {
      setNatural({ url: fullImageUrl, size: { width: element.naturalWidth, height: element.naturalHeight } });
    }
  }, [fullImageUrl]);

  if (!entry) return null;
  const selectedImageIndex = activeImageIndex;
  const image = selectedImage;
  const sourceStored = job !== null && hasSourceImage(job);
  const loras = job === null ? null : loraEntries(job.inputs["loras"]);
  const size = job === null ? null : recordedSize(job);

  /** A recorded value as a link-styled button that searches the gallery for it, or as text where the viewer cannot search. */
  function searchButton(text: string, label: string, search: Partial<FilterValues>) {
    return onSearch === undefined ? text
      // A button centres its text, so a value that wraps is set to the left like the text around it.
      : <Anchor component="button" type="button" fz="inherit" ta="left" className="gallery-viewer__search" aria-label={label} onClick={() => searchFor(search)}>{text}</Anchor>;
  }

  /**
   * Each tag group on a line of its own, its name and kind followed by its tags, or its name and kind
   * alone when it holds none, so a negative group never reads as a style one; each tag searches the
   * gallery by keyword, since the prompt filters match only the typed prompt. Long ones wrap.
   */
  function tagGroupLines(groups: { id: string; name: string; kind: "style" | "negative"; tags: string[] }[]) {
    return groups.map(group => <Text key={group.id} pl="md" style={{ overflowWrap: "anywhere" }}>
      {group.tags.length === 0 ? t("viewer.tagGroupEmpty", { name: group.name, kind: t(`tagGroups.kind.${group.kind}`) }) : <>
        {t("viewer.tagGroupName", { name: group.name, kind: t(`tagGroups.kind.${group.kind}`) })}
        {group.tags.map((tag, position) => <Fragment key={position}>
          {position > 0 && ", "}
          {searchButton(tag, t("viewer.searchKeyword", { tag }), { q: tag })}
        </Fragment>)}
      </>}
    </Text>);
  }

  /** Closes the viewer and searches the gallery for a recorded value. */
  function searchFor(search: Partial<FilterValues>) {
    onSearch?.(search);
    onClose();
  }

  async function copy(text: string) {
    setCopyError(null);
    try {
      if (!navigator.clipboard?.writeText) throw new Error("clipboard unavailable");
      await navigator.clipboard.writeText(text);
    } catch {
      setCopyError({ key: "viewer.copyBlocked" });
    }
  }

  async function runAction(action: () => Promise<void>) {
    setBusy(true);
    setActionError(null);
    try { await action(); }
    catch (error) { setActionError(requestError(error)); }
    finally { setBusy(false); }
  }

  // The details' actions, which their buttons and their keys share; a key acts where its button is
  // offered, whether or not the details are shown. The job they act on is the one shown, once it has
  // loaded and while no action is under way.
  const actionJob = job !== null && !busy ? job : null;
  // A queued or running job cannot go to the trash, which the api refuses with job_active; it is
  // cancelled from the queue. A trashed job can always be deleted for good.
  const removable = job !== null && (job.trashed_at !== null || (job.state !== "queued" && job.state !== "running"));
  // The image Use as source takes, offered for a succeeded job only.
  const sourceIndex = job?.state === "succeeded" ? selectedImageIndex : null;
  // Detail is offered once some preset has a detail workflow; for a job of another preset it is shown disabled with why.
  const detailOffered = onDetailCreated !== undefined && (presets ?? []).some(preset => preset.detail != null);
  const detailOptions = job?.preset == null ? null : presets?.find(preset => preset.name === job.preset)?.detail ?? null;
  const removeLabel = job?.trashed_at != null ? t("viewer.deletePermanently")
    : sourceView === "album" || sourceView === "unfiled" || sourceView === "favorites" ? t("viewer.moveJobToTrash") : t("viewer.moveToTrash");
  // The image shown is a favorite, as the gallery last knows it. A trashed job's image can be unmarked
  // but not marked, as the api allows, so there the heart is offered only while the image is marked.
  const favorite = job !== null && image !== undefined && isFavorite !== undefined && isFavorite(job, image.index);
  const favoriteOffered = onFavorite !== undefined && job !== null && image !== undefined && (job.trashed_at === null || favorite);
  const favoriteLabel = favorite ? t("viewer.favorite.remove") : t("viewer.favorite.add");
  // The heart is unavailable while the viewer is busy or a change of this image, from a tile, is under way.
  const favoriteBusy = busy || (job !== null && image !== undefined && isFavoritePending?.(job, image.index) === true);

  function toggleFavorite(current: Job, imageIndex: number, next: boolean) {
    void runAction(() => onFavorite!(current, imageIndex, next));
  }
  // The image, as `job:index`, whose album chips the details show, or null when they show none.
  const albumsImage = job !== null && albums.length > 0 && image !== undefined ? `${job.id}:${image.index}` : null;
  // The details' action buttons. While an action is under way they are unavailable by aria-disabled and their
  // look, not the disabled attribute, so the one that holds focus keeps it, as one does while a key's move to
  // the trash runs: a browser drops focus from a control that becomes disabled. Each ignores a press meanwhile.
  const busyAware = { "aria-disabled": busy || undefined, "data-disabled": busy || undefined } as const;
  // Retouch for the image shown. On a phone it stands in the sheet's strip beside the handle, so it is in
  // reach with the details collapsed, and the details leave theirs out; elsewhere it is in the details.
  const retouchButton = job !== null && sourceIndex !== null
    ? <Button {...busyAware} variant="light" className="gallery-viewer__retouch" aria-label={t("viewer.retouchLabel", { image: sourceIndex + 1 })} onClick={() => {
      if (busy) return;
      onRetouch?.({ kind: "image", job_id: job.id, index: sourceIndex });
      onClose();
    }}>{t("viewer.retouch")}</Button>
    : null;

  function reuse(current: Job) {
    onReuse?.(current);
    onClose();
  }

  function regenerateJob(current: Job) {
    onRegenerate?.(current);
    onClose();
  }

  function generateVariations(current: Job) {
    onGenerateVariations?.(current);
    onClose();
  }

  function useAsSource(current: Job, imageIndex: number) {
    onUseSource?.({ kind: "image", job_id: current.id, index: imageIndex });
    onClose();
  }

  /** Move to trash, or in Trash the Delete permanently confirmation: a permanent delete is always confirmed. */
  function remove(current: Job) {
    if (current.trashed_at !== null) setDeleteConfirm(current);
    else void runAction(() => onTrash(current));
  }

  /** Shows the details if they are hidden and focuses the first album chip of the image shown. */
  function focusAlbums(imageKey: string) {
    setInfoOpen(true);
    setAlbumFocus(imageKey);
  }

  function step(direction: -1 | 1) {
    const next = index + direction;
    if (next >= 0 && next < entries.length) onIndexChange(next);
  }

  function onContentKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    // A dialog or menu opened from the viewer is portalled outside its content, but React still bubbles
    // its keys through here; only keys pressed in the content itself are the viewer's.
    if (!event.currentTarget.contains(event.target as Node) || editableTarget(event.target)) return;
    // The Undo toast's buttons keep Enter and Space; no viewer key acts from inside it, since one would act
    // on the image shown and could replace the toast, and its Undo, with a new one.
    if (undoRef.current?.contains(event.target as Node)) return;
    // Ctrl+Z, or ⌘Z, is the toast's Undo while it is shown, never repeated by a held key; on a layout whose keys are
    // not Latin letters the physical Z key does it, but not where that key types another Latin letter (W on AZERTY). A text field
    // keeps its own, as it keeps every key.
    if ((event.ctrlKey || event.metaKey) && !event.altKey && !event.shiftKey && (event.key.toLowerCase() === "z" || (event.code === "KeyZ" && !/^[a-z]$/i.test(event.key)))) {
      if (undo === undefined || onUndo === undefined || event.repeat) return;
      event.preventDefault();
      onUndo();
      return;
    }
    const plain = !event.ctrlKey && !event.metaKey && !event.altKey;
    // AltGr, which Windows reports as Ctrl and Alt together, types ? on some layouts.
    const altGraph = event.ctrlKey && event.altKey && !event.metaKey;
    const pan: Record<string, [number, number]> = {
      ArrowLeft: [KEY_PAN_STEP, 0], ArrowRight: [-KEY_PAN_STEP, 0], ArrowUp: [0, KEY_PAN_STEP], ArrowDown: [0, -KEY_PAN_STEP],
    };
    const live = liveView();
    if (plain && (event.key === "+" || event.key === "=")) {
      event.preventDefault();
      zoomFromCentre(KEY_ZOOM_STEP);
    } else if (plain && event.key === "-") {
      event.preventDefault();
      zoomFromCentre(1 / KEY_ZOOM_STEP);
    } else if (plain && event.key === "0") {
      event.preventDefault();
      applyZoom(null);
    } else if (plain && live !== null && isZoomed(live.view, live.image, live.canvas) && Object.hasOwn(pan, event.key)) {
      // A zoomed image pans: an arrow shows more of the image on its side.
      event.preventDefault();
      const [dx, dy] = pan[event.key]!;
      applyZoom(panBy(live.view, dx, dy, live.image, live.canvas));
    } else if (plain && event.key === "ArrowLeft") {
      event.preventDefault();
      step(-1);
    } else if (plain && event.key === "ArrowRight") {
      event.preventDefault();
      step(1);
    } else if ((plain || altGraph) && event.key === "?" && !event.repeat) {
      event.preventDefault();
      setShortcutsOpen(true);
    } else if (plain && !event.shiftKey && !event.repeat && ["r", "s", "a", "f", "delete", "backspace"].includes(event.key.toLowerCase())) {
      // An action's key, never with Shift and never repeated by a held key, which would act again on
      // the next image; it acts only where its button is offered and enabled.
      const key = event.key.toLowerCase();
      let act: (() => void) | null = null;
      if (key === "r" && actionJob !== null) act = () => reuse(actionJob);
      else if (key === "s" && actionJob !== null && sourceIndex !== null) act = () => useAsSource(actionJob, sourceIndex);
      else if (key === "a" && albumsImage !== null && !busy) act = () => focusAlbums(albumsImage);
      else if (key === "f" && actionJob !== null && !favoriteBusy && favoriteOffered && image !== undefined) act = () => toggleFavorite(actionJob, image.index, !favorite);
      else if ((key === "delete" || key === "backspace") && actionJob !== null && removable) act = () => remove(actionJob);
      if (act === null) return;
      event.preventDefault();
      act();
    } else if (event.key.toLowerCase() === "i") {
      event.preventDefault();
      setInfoOpen(value => !value);
    }
  }

  const imageColumn = <Stack h="100%" gap="xs">
    {/* The Undo toast sits between Previous and Next, in a slot as tall as they are that stays in the row
        while empty, so the canvas below keeps its size and the image is never covered as the toast comes and goes. */}
    <div className="gallery-viewer__navbox">
      <Group justify="space-between" wrap="nowrap" gap={4} className="gallery-viewer__nav">
        <Button variant="default" size="xs" aria-label={t("viewer.previous")} disabled={index === 0} onClick={() => onIndexChange(index - 1)}>←</Button>
        <div ref={undoRef} className="gallery-viewer__undo"
          onFocus={() => setFocusInUndo(true)}
          onBlur={event => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setFocusInUndo(false); }}>
          {undo?.(() => contentRef.current?.focus({ preventScroll: true })) ?? notice}
        </div>
        <Button variant="default" size="xs" aria-label={t("viewer.next")} disabled={index === entries.length - 1} onClick={() => onIndexChange(index + 1)}>→</Button>
      </Group>
    </div>
    {/* The image is laid out at its natural size and placed by a transform, so every zoom shows the
        same pixels and a zoomed image can be panned over its whole extent. */}
    <div ref={setCanvas} role="group" aria-label={t("viewer.canvas")} aria-describedby={view === null ? undefined : zoomTextId}
      className="gallery-viewer__canvas" data-zoomed={zoomed}
      onPointerDown={onCanvasPointerDown} onPointerMove={onCanvasPointerMove} onPointerUp={onCanvasPointerEnd} onPointerCancel={onCanvasPointerEnd}
      onDoubleClick={onCanvasDoubleClick}>
      {loadError ? <Text role="alert" c="red">{formatNotice(t, loadError)}</Text>
        : job === null ? <Text role="status">{t("viewer.loadingJob")}</Text>
          : fullImageUrl ? <img key={fullImageUrl} ref={imageRef} src={fullImageUrl} draggable={false} className="gallery-viewer__picture"
            alt={selectedImageIndex === null ? t("viewer.imageAltUnnumbered", { job: job.id }) : t("viewer.imageAlt", { image: selectedImageIndex + 1, job: job.id })}
            onLoad={event => setNatural({ url: fullImageUrl, size: { width: event.currentTarget.naturalWidth, height: event.currentTarget.naturalHeight } })}
            style={view === null || imageSize === null ? { visibility: "hidden" } : {
              width: imageSize.width, height: imageSize.height, transform: `translate(${view.x}px, ${view.y}px) scale(${view.scale})`,
            }} />
            : <Stack align="center" justify="center" mih={240}>
              <Text c="dimmed">{job.error || t("viewer.noImages")}</Text>
              {job.error && <Text size="sm">{t("viewer.noImages")}</Text>}
            </Stack>}
      {/* Read with the canvas, not announced as it changes, so a wheel's steps are not each spoken. */}
      {view !== null && <VisuallyHidden id={zoomTextId}>{t("viewer.zoom", { percent: zoomPercent(view.scale) })}</VisuallyHidden>}
    </div>
    {job && job.images.length > 1 && <Group justify="center" gap="xs" wrap="wrap" aria-label={t("viewer.filmstrip")}>
      {job.images.map(candidate => {
        // A favorite carries a small heart, which is decorative: its name says so after the image's own.
        const marked = isFavorite?.(job, candidate.index) ?? false;
        const name = t("viewer.filmstripItem", { image: candidate.index + 1, job: job.id });
        return <button key={candidate.index} type="button" aria-label={marked ? t("gallery.tile.favoriteName", { name }) : name} className="gallery-viewer__filmstrip-item"
          aria-current={selectedImageIndex === candidate.index ? "true" : undefined} onClick={() => { setActiveImageIndex(candidate.index); setAlbumFocus(null); applyZoom(null); }}
          style={{ width: 56, height: 56, padding: 0, border: selectedImageIndex === candidate.index ? "2px solid var(--mantine-color-violet-4)" : "2px solid transparent", borderRadius: 6, overflow: "hidden", background: "transparent" }}>
          <img src={thumbnailUrl(candidate.thumbnail_url, 256)} alt="" style={{ width: "100%", height: "100%", objectFit: "cover" }} />
          {marked && <IconHeartFilled size={14} aria-hidden="true" className="gallery-favorite-mark gallery-viewer__filmstrip-favorite" />}
        </button>;
      })}
    </Group>}
  </Stack>;

  const details = job === null ? <Text role="status">{t("viewer.loadingDetails")}</Text> : <Stack gap="sm">
    <Group justify="space-between" gap="xs" wrap="nowrap">
      <Text fw={600}>{t("viewer.settings")}</Text>
      <Button size="compact-xs" variant="subtle" style={copyRowButton} onClick={() => void copy(recipeText(job))}>{t("viewer.copySettings")}</Button>
    </Group>
    {actionError && <Text role="alert" c="red">{formatNotice(t, actionError)}</Text>}
    {copyError && <Text role="alert">{formatNotice(t, copyError)}</Text>}
    <Stack gap={4} aria-label={t("viewer.parameters")}>
      <Text style={{ overflowWrap: "anywhere" }}><Text span fw={600}>{t("viewer.label.preset")}</Text> {job.preset !== null && onSearch !== undefined
        ? searchButton(job.preset, t("viewer.searchPreset", { preset: job.preset }), { preset: job.preset })
        : job.preset ?? t("common.none")}</Text>
      <Text><Text span fw={600}>{t("viewer.label.model")}</Text> {parameterValue(job, "model", t)}</Text>
      <Group gap="xs" align="flex-start" wrap="nowrap"><Text style={copyRowText}><Text span fw={600}>{t("viewer.label.seed")}</Text> {parameterValue(job, "seed", t)}</Text><Button size="compact-xs" variant="subtle" style={copyRowButton} onClick={() => void copy(parameterValue(job, "seed", t))}>{t("common.copy")}</Button></Group>
      <Text><Text span fw={600}>{t("viewer.label.steps")}</Text> {parameterValue(job, "steps", t)}</Text>
      <Text><Text span fw={600}>{t("viewer.label.cfg")}</Text> {parameterValue(job, "cfg", t)}</Text>
      {size !== null && <Text><Text span fw={600}>{t("viewer.label.size")}</Text> {t("viewer.size", size)}</Text>}
      <Group gap="xs" align="flex-start" wrap="nowrap"><Text style={{ ...copyRowText, overflowWrap: "anywhere" }}><Text span fw={600}>{t("viewer.label.prompt")}</Text> {parameterValue(job, "prompt", t)}</Text><Button size="compact-xs" variant="subtle" style={copyRowButton} onClick={() => void copy(parameterValue(job, "prompt", t))}>{t("common.copy")}</Button></Group>
      {regionParts(job)?.map((part, index) => (
        <Group key={index} gap="xs" align="flex-start" wrap="nowrap"><Text style={{ ...copyRowText, overflowWrap: "anywhere" }}><Text span fw={600}>{index === 0 ? t("viewer.label.leftPrompt") : t("viewer.label.rightPrompt")}</Text> {part || t("viewer.emptyPrompt")}</Text><Button size="compact-xs" variant="subtle" style={copyRowButton} onClick={() => void copy(part)}>{t("common.copy")}</Button></Group>
      ))}
      <Group gap="xs" align="flex-start" wrap="nowrap"><Text style={{ ...copyRowText, overflowWrap: "anywhere" }}><Text span fw={600}>{t("viewer.label.negativePrompt")}</Text> {parameterValue(job, "negative_prompt", t)}</Text><Button size="compact-xs" variant="subtle" style={copyRowButton} onClick={() => void copy(parameterValue(job, "negative_prompt", t))}>{t("common.copy")}</Button></Group>
      {job.settings !== null && job.settings !== undefined && <>
        <Text><Text span fw={600}>{job.settings.version === 2 && job.settings.characters.some((character) => (character.tag_groups ?? []).length > 0) ? t("viewer.label.tagGroupsShared") : t("viewer.label.tagGroups")}</Text>{job.settings.tag_groups.length === 0 && ` ${t("common.none")}`}</Text>
        {tagGroupLines(job.settings.tag_groups)}
        {job.settings.version === 2 && job.settings.characters.map((character) => {
          const extra = character.extra?.trim() ?? "";
          const groups = character.tag_groups ?? [];
          return <Fragment key={character.id}>
            {/* The name searches by keyword for itself, which the keyword matches among characters' names. */}
            <Text style={{ overflowWrap: "anywhere" }}><Text span fw={600}>{t("viewer.label.character")}</Text> {!characterHasName(character) ? character.name
              : searchButton(character.name, t("viewer.searchCharacter", { name: character.name }), { q: character.name })}</Text>
            <Text style={{ overflowWrap: "anywhere" }}><Text span fw={600}>{t("viewer.label.characterWeight", { name: character.name })}</Text> {String(character.weight ?? 1)}</Text>
            {extra !== "" && <Text style={{ overflowWrap: "anywhere" }}><Text span fw={600}>{t("viewer.label.characterExtra", { name: character.name })}</Text> {extra}</Text>}
            {groups.length > 0 && <>
              <Text style={{ overflowWrap: "anywhere" }}><Text span fw={600}>{t("viewer.label.characterTagGroups", { name: character.name })}</Text></Text>
              {tagGroupLines(groups)}
            </>}
          </Fragment>;
        })}
        <Text><Text span fw={600}>{t("viewer.label.contentLevel")}</Text> {ratingLabel(job.settings.rating, t)}</Text>
      </>}
      {detailLines(job, t)}
      {loras !== null && <Text style={{ overflowWrap: "anywhere" }}><Text span fw={600}>{t("viewer.label.loras")}</Text> {loras.map(lora => t("viewer.lora", lora)).join(t("viewer.loraSeparator"))}</Text>}
      {sourceStored && <>{job.inputs["denoise"] !== undefined && <Text><Text span fw={600}>{t("viewer.label.denoise")}</Text> {parameterValue(job, "denoise", t)}</Text>}<Group gap="xs"><Image src={sourceUrl(job.id)} alt={t("viewer.sourceImage")} w={56} h={56} fit="cover" /><Text size="sm">{t("viewer.sourceImage")}</Text></Group></>}
    </Stack>
    {albumsImage !== null && image && <ImageAlbums key={albumsImage} job={job} albums={albums} imageIndex={image.index}
      focusFirst={albumFocus === albumsImage} onFocused={() => setAlbumFocus(null)} onChanged={(albumId, change) => {
        onChanged();
        if (change.added) onImageFiled?.({ jobId: job.id, imageIndex: change.imageIndex }, albumId);
        else if (!change.filed) onImageUnfiled?.(job, change.imageIndex);
      }} />}
    {fullImageUrl && <Anchor href={fullImageUrl} download={`job-${job.id}-image-${(selectedImageIndex ?? 0) + 1}`} target="_self">{t("viewer.download")}</Anchor>}
    <Stack gap="xs" mt="auto">
      {job.trashed_at !== null ? <Group>
        <Button {...busyAware} onClick={() => { if (!busy) void runAction(() => onRestore(job)); }}>{t("viewer.restore")}</Button>
        <Button {...busyAware} color="red" variant="light" onClick={() => { if (!busy) remove(job); }}>{removeLabel}</Button>
      </Group> : removable && <Button {...busyAware} color="red" variant="light" onClick={() => { if (!busy) remove(job); }}>{removeLabel}</Button>}
      <Group>
        <Button {...busyAware} onClick={() => { if (!busy) reuse(job); }}>{t("viewer.reuse")}</Button>
        {onRegenerate !== undefined && canRegenerate(job) && (
          <Button {...busyAware} variant="light" onClick={() => { if (!busy) regenerateJob(job); }}>{t("viewer.regenerate")}</Button>
        )}
        {onGenerateVariations !== undefined && offersVariations(job, presets) && (
          <Button {...busyAware} variant="light" onClick={() => { if (!busy) generateVariations(job); }}>{t("viewer.generateVariations")}</Button>
        )}
        {sourceIndex !== null && <>
          <Button {...busyAware} variant="light" aria-label={t("viewer.useSourceLabel", { image: sourceIndex + 1 })} onClick={() => { if (!busy) useAsSource(job, sourceIndex); }}>{t("viewer.useSource")}</Button>
          {!isPhone && retouchButton}
          {/* Unavailable, it stays focusable, as the busy actions do, so its reason is announced with it. */}
          {detailOffered && <Button variant="light"
            aria-disabled={busy || detailOptions === null || undefined} data-disabled={busy || detailOptions === null || undefined}
            aria-label={t("viewer.detailLabel", { image: sourceIndex + 1 })}
            aria-describedby={detailOptions === null ? detailReasonId : undefined}
            onClick={(event) => {
              if (busy || detailOptions === null) return;
              detailOpener.current = event.currentTarget;
              setDetailImage(sourceIndex);
            }}>{t("viewer.detail")}</Button>}
        </>}
      </Group>
      {detailOffered && sourceIndex !== null && detailOptions === null
        && <Text id={detailReasonId} size="xs" c="dimmed" data-testid="detail-unavailable">{t("viewer.detail.unavailable")}</Text>}
    </Stack>
  </Stack>;

  // The keys that act in this view, named as their buttons are. Zoom and pan need an image, and each
  // action's key is listed where its button is offered.
  const imageShown = job !== null && fullImageUrl !== null;
  const shortcuts: { id: string; keys: string[]; action: string }[] = [
    { id: "shortcuts", keys: ["?"], action: t("viewer.shortcuts.title") },
    { id: "close", keys: [t("viewer.key.escape")], action: t("common.close") },
    ...entries.length > 1 ? [{ id: "previous", keys: ["←"], action: t("viewer.previous") }, { id: "next", keys: ["→"], action: t("viewer.next") }] : [],
    ...imageShown ? [
      { id: "zoomIn", keys: ["+"], action: t("viewer.shortcuts.zoomIn") },
      { id: "zoomOut", keys: ["-"], action: t("viewer.shortcuts.zoomOut") },
      { id: "fit", keys: ["0"], action: t("viewer.fit") },
      { id: "pan", keys: ["← ↑ → ↓"], action: t("viewer.shortcuts.pan") },
    ] : [],
    { id: "info", keys: ["I"], action: t("viewer.info") },
    ...job !== null ? [
      { id: "reuse", keys: ["R"], action: t("viewer.reuse") },
      ...sourceIndex !== null ? [{ id: "source", keys: ["S"], action: t("viewer.useSource") }] : [],
      ...removable ? [{ id: "remove", keys: [t("viewer.key.delete"), t("viewer.key.backspace")], action: removeLabel }] : [],
    ] : [],
    ...albumsImage !== null ? [{ id: "albums", keys: ["A"], action: t("albums.image.label") }] : [],
    ...favoriteOffered ? [{ id: "favorite", keys: ["F"], action: favoriteLabel }] : [],
    ...undo !== undefined && onUndo !== undefined ? [{ id: "undo", keys: [t("viewer.key.ctrlZ"), t("viewer.key.cmdZ")], action: t("gallery.toast.undo") }] : [],
  ];

  // Each Mantine modal closes on an Escape it sees on the window, and the viewer and the dialogs it
  // opens are not one modal stack, so one Escape would close both: while the delete confirmation, the
  // shortcuts panel or the Detail form is open, its Escape is its own.
  return <Modal opened={opened} fullScreen onClose={onClose} trapFocus closeOnEscape={deleteConfirm === null && !shortcutsOpen && detailImage === null && !focusInUndo} title={t("viewer.title")} transitionProps={{ duration: 0 }} className="gallery-viewer"
    closeButtonProps={{ "aria-label": t("common.close") }}>
    {/* The content takes focus as the viewer opens, so its keys work at once; Tab then reaches its controls. */}
    <Stack ref={contentRef} tabIndex={0} data-autofocus onKeyDown={onContentKeyDown} gap="sm" aria-label={t("viewer.content")} className="gallery-viewer__content">
      {/* The gallery's statuses lie behind this modal, so while it is open these say the toast and the last result. */}
      <LiveStatus className="gallery-viewer__toast-status" text={announce?.toast ?? ""} />
      <LiveStatus className="gallery-viewer__result-status" text={announce?.result ?? ""} />
      {/* The counter and the job take the first row and give way first, the job's id cut short; the
          buttons keep their words whole and move to a second row of their own when the row is too narrow. */}
      <Group justify="space-between" wrap="wrap" gap="sm" className="gallery-viewer__header">
        <Group gap="sm" wrap="nowrap" className="gallery-viewer__position"><Text fw={700} style={{ flexShrink: 0 }}>{t("viewer.position", { index: index + 1, total: entries.length })}</Text><Text c="dimmed" size="sm" truncate="end" title={entry.jobId}>{t("viewer.job", { job: entry.jobId })}</Text></Group>
        <Group gap="xs" wrap="nowrap" className="gallery-viewer__actions">
          {favoriteOffered && <FavoriteToggle pressed={favorite} busy={favoriteBusy} label={favoriteLabel} onToggle={() => toggleFavorite(job!, image!.index, !favorite)}
            onRemovedWithFocus={() => contentRef.current?.focus()} />}
          <Button variant="default" size="xs" className="gallery-viewer__zoom" onClick={toggleFromCentre}>{zoomed ? t("viewer.fit") : t("viewer.actualSize")}</Button>
          <Button variant="default" size="xs" aria-pressed={infoOpen} onClick={() => setInfoOpen(value => !value)}>{t("viewer.info")}</Button>
          <Button variant="default" size="xs" aria-haspopup="dialog" onClick={() => setShortcutsOpen(true)}>{t("viewer.shortcuts")}</Button>
          <Button variant="default" size="xs" onClick={onClose}>{t("common.close")}</Button>
        </Group>
      </Group>
      {isPhone ? <div className="gallery-viewer__stage">
        <div className="gallery-viewer__image">{imageColumn}</div>
        <section ref={sheetRef} className="gallery-viewer__sheet" data-expanded={infoOpen}
          style={sheetHeight === null ? undefined : { height: sheetHeight }}>
          {/* The strip: the handle, which toggles and drags the sheet, and Retouch beside it. */}
          <div className="gallery-viewer__strip">
            <button ref={setSheetHandle} type="button" className="gallery-viewer__handle" aria-expanded={infoOpen} aria-controls={sheetBodyId}
              onPointerDown={onSheetPointerDown} onPointerMove={onSheetPointerMove} onPointerUp={onSheetPointerEnd} onPointerCancel={onSheetPointerEnd}
              onClick={event => {
                // A drag's own click is dropped; a keyboard click (detail 0) never is, since a touch drag ends without one.
                const afterDrag = suppressSheetClick.current;
                suppressSheetClick.current = false;
                if (afterDrag && event.detail !== 0) return;
                setInfoOpen(value => !value);
              }}>
              <span className="gallery-viewer__grip" aria-hidden="true" />
              <span className="gallery-viewer__handle-label">{t("viewer.details")}</span>
              {infoOpen ? <IconChevronDown size={18} aria-hidden="true" /> : <IconChevronUp size={18} aria-hidden="true" />}
            </button>
            {retouchButton}
          </div>
          {/* The details render while expanded, or while a drag shows them on the way up. */}
          <div id={sheetBodyId} className="gallery-viewer__sheet-body" aria-label={t("viewer.details")} hidden={!infoOpen && sheetHeight === null}>
            {(infoOpen || sheetHeight !== null) && details}
          </div>
        </section>
      </div> : <Grid gap="sm" className="gallery-viewer__grid">
        <Grid.Col span={{ base: 12, sm: infoOpen ? 7 : 12, lg: infoOpen ? 8 : 12 }} style={{ minHeight: 0 }}>
          {imageColumn}
        </Grid.Col>
        {infoOpen && <Grid.Col span={{ base: 12, sm: 5, lg: 4 }} style={{ minHeight: 0 }}>
          <Paper withBorder radius="md" p="md" h="100%" style={{ overflowY: "auto" }} aria-label={t("viewer.details")}>
            {details}
          </Paper>
        </Grid.Col>}
      </Grid>}
      <Modal opened={deleteConfirm !== null} onClose={() => setDeleteConfirm(null)} title={t("trash.confirm.deleteTitle", { count: 1 })} centered transitionProps={{ duration: 0 }}
        closeButtonProps={{ "aria-label": t("common.close") }}>
        <Stack gap="md"><Text>{t("viewer.confirm.body")}</Text><Group justify="flex-end">
          <Button variant="default" onClick={() => setDeleteConfirm(null)}>{t("common.cancel")}</Button>
          <Button color="red" disabled={busy || deleteConfirm === null} onClick={() => {
            const confirmed = deleteConfirm;
            if (!confirmed) return;
            setDeleteConfirm(null);
            void runAction(() => onDelete(confirmed));
          }}>{t("trash.confirm.delete", { count: 1 })}</Button>
        </Group></Stack>
      </Modal>
      {detailImage !== null && job !== null && detailOptions !== null && <LazySurface onFailure={() => { detailOpener.current = null; setDetailImage(null); }}>
        <OpenAfterMount opened>{opened => (
          <LazyDetailDialog opened={opened} job={job} index={detailImage} detail={detailOptions}
            onClose={() => setDetailImage(null)}
            onCreated={(created) => { detailOpener.current = null; setDetailImage(null); onDetailCreated?.(created); onClose(); }} />
        )}</OpenAfterMount>
      </LazySurface>}
      <Modal opened={shortcutsOpen} onClose={() => setShortcutsOpen(false)} title={t("viewer.shortcuts.title")} centered transitionProps={{ duration: 0 }}
        closeButtonProps={{ "aria-label": t("common.close") }}>
        <dl className="gallery-viewer__shortcuts">
          {shortcuts.map(row => <div key={row.id} className="gallery-viewer__shortcut">
            <dt>{row.keys.map((name, position) => <Fragment key={name}>{position > 0 && ` ${t("viewer.shortcuts.or")} `}<Kbd>{name}</Kbd></Fragment>)}</dt>
            <dd>{row.action}</dd>
          </div>)}
        </dl>
      </Modal>
    </Stack>
  </Modal>;
}
