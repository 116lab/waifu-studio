import { useCallback, useRef, useState } from "react";
import { BRIEF_NOTICE_MS, UNDO_TOAST_MS, UndoToast, type ToastClock, type TrashToast, type ViewerRestore } from "./galleryNotices";
import type { FavoriteItem } from "../../api/client";
import type { Notice } from "../../i18n/index";

/**
 * The gallery's Undo toast and the brief line that gives way to it: the state of both, what shows them and
 * what an Undo does. The Undo itself is the gallery's: `undoTrash` and `undoUnfavorite` take what the toast
 * holds, and `returnFocus` is where focus goes when a toast that held it goes away.
 */
export function useUndoToast({ undoTrash, undoUnfavorite, returnFocus }: {
  undoTrash: (toast: TrashToast) => Promise<void>;
  undoUnfavorite: (items: FavoriteItem[]) => Promise<void>;
  returnFocus: (previous: HTMLElement | null) => void;
}) {
  const [toast, setToast] = useState<TrashToast | null>(null);
  // The toast as it is now, for what runs after an await and must not read an old render's.
  const toastNow = useRef<TrashToast | null>(null);
  toastNow.current = toast;
  const toastId = useRef(0);
  // The toast whose Undo is on its way: a second press does nothing, and an action meanwhile starts a new toast.
  const undoingToast = useRef<number | null>(null);
  // Set when an Undo has taken the toast off: focus then goes to the tile it restored, as that Undo decides, not back to where it was.
  const afterUndo = useRef(false);
  const toastClock = useRef<ToastClock>({ id: 0, version: 0, remaining: UNDO_TOAST_MS });
  // Stable, so the toast's timer is not set again on every render of the gallery.
  const dismissToast = useCallback(() => setToast(null), []);
  // A brief line in the toast's place for what an action did that asks nothing, such as images added to an album.
  const [brief, setBrief] = useState<{ id: number; text: Notice; expiresAt: number } | null>(null);
  const briefId = useRef(0);
  const dismissBrief = useCallback(() => setBrief(null), []);

  /** A brief line in the toast's place, in the gallery or the viewer, for a result that asks nothing: it shows a few seconds and goes. */
  function showBrief(text: Notice) {
    // An Undo toast has the place, so a line set while one shows is only announced, not kept to show after it.
    if (toastNow.current !== null) return;
    setBrief({ id: ++briefId.current, text, expiresAt: Date.now() + BRIEF_NOTICE_MS });
  }
  /**
   * Offers Undo for jobs moved to the trash or images taken out of Favorites. While a toast shows, and
   * its Undo is not on its way, they are added to it, so actions in quick succession share one toast
   * and one Undo; otherwise they start a new one.
   */
  function showUndoToast({ ids = [], unfavorited = [], viewerRestore, wholeJobs = false }: { ids?: string[]; unfavorited?: FavoriteItem[]; viewerRestore?: ViewerRestore; wholeJobs?: boolean }) {
    if (ids.length === 0 && unfavorited.length === 0) return;
    afterUndo.current = false;
    const restores = viewerRestore ? [viewerRestore] : [];
    // The toast's place is Undo's: a brief line there gives way to it.
    setBrief(null);
    setToast(current => {
      const fresh = current === null || current.id === undoingToast.current;
      // Each job and each image is held once, so an Undo sends one request for it, however often it was moved or unmarked.
      const heldIds = fresh ? [] : current.ids;
      const heldImages = fresh ? [] : current.unfavorited;
      const newIds = ids.filter((id, index) => !heldIds.includes(id) && ids.indexOf(id) === index);
      const imageKey = (item: FavoriteItem) => `${item.job_id}#${item.image_index}`;
      const newImages = unfavorited.filter((item, index) => !heldImages.some(held => imageKey(held) === imageKey(item)) && unfavorited.findIndex(other => imageKey(other) === imageKey(item)) === index);
      return fresh
        ? { id: ++toastId.current, version: 0, ids: newIds, unfavorited: newImages, viewerRestores: restores, wholeJobs }
        : {
          ...current, version: current.version + 1, ids: [...heldIds, ...newIds], unfavorited: [...heldImages, ...newImages],
          viewerRestores: [...current.viewerRestores, ...restores], wholeJobs: current.wholeJobs || wholeJobs,
        };
    });
  }
  /** Undo of everything the toast holds: the jobs back from the trash, then the images marked again. */
  async function undo(current: TrashToast) {
    if (undoingToast.current !== null) return;
    undoingToast.current = current.id;
    try {
      if (current.ids.length > 0) await undoTrash(current);
      if (current.unfavorited.length > 0) await undoUnfavorite(current.unfavorited);
    } finally {
      undoingToast.current = null;
    }
    // A toast an action started while this Undo was on its way stays; otherwise the toast goes with its Undo.
    if (toastId.current === current.id) afterUndo.current = true;
    setToast(shown => shown?.id === current.id ? null : shown);
  }
  /**
   * The Undo toast, in the gallery or, while the viewer is open, inside it, where `refocus` puts focus back on the
   * viewer. In the gallery, a toast that goes while it holds focus gives it back to the control that had it before,
   * or to the grid when that control is gone, so focus never falls to the page body.
   */
  function undoToast(refocus?: () => void) {
    return <UndoToast toast={toast} clock={toastClock} onUndo={() => { if (toast) void undo(toast); }} onDismiss={dismissToast}
      onRemovedWithFocus={refocus ?? (previous => {
        if (afterUndo.current) { afterUndo.current = false; return; }
        returnFocus(previous);
      })} />;
  }

  return { toast, brief, dismissBrief, showBrief, showUndoToast, undo, undoToast };
}
