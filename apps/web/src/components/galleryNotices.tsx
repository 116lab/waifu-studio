import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { Button, CloseButton, Group, Text } from "@mantine/core";
import type { FavoriteItem } from "../api/client";
import { useI18n, type Translate } from "../i18n";
import type { GalleryViewerEntry } from "./GalleryImageViewer";

/** A job's entries taken out of an open viewer by a move to the trash, and where they were, so Undo puts them back. */
export type ViewerRestore = { sessionId: number; at: number; entries: GalleryViewerEntry[] };
/**
 * The Undo toast: jobs moved to the trash, by `ids`, and images taken out of the Favorites view,
 * `unfavorited`, whose Undo marks them again. A move or an unmark made while it shows is added to it,
 * and each addition counts up `version`, which starts its time again. `wholeJobs` is set when a job was
 * moved from a view of single images, where the user chose an image and the whole job went: the toast then says so.
 */
export type TrashToast = { id: number; version: number; ids: string[]; unfavorited: FavoriteItem[]; viewerRestores: ViewerRestore[]; wholeJobs: boolean };
/** The time left to a toast, kept by the gallery so that it carries over when the toast moves into or out of the viewer. */
export type ToastClock = { id: number; version: number; remaining: number };

/** How long the Undo toast stays while neither hovered nor focused, from its latest action. */
export const UNDO_TOAST_MS = 8000;

/** What the toast says: the jobs moved to the trash, the images taken out of Favorites, or both. */
export function undoToastText(t: Translate, toast: TrashToast): string {
  const trashed = toast.ids.length > 0 ? t(toast.wholeJobs ? "gallery.toast.trashedWhole" : "gallery.toast.trashed", { count: toast.ids.length }) : null;
  const unfavorited = toast.unfavorited.length > 0 ? t("gallery.toast.unfavorited", { count: toast.unfavorited.length }) : null;
  if (trashed !== null && unfavorited !== null) return t("gallery.toast.both", { trashed, unfavorited });
  return trashed ?? unfavorited ?? "";
}

/** How long a brief notice, which asks nothing of the user, stays. */
export const BRIEF_NOTICE_MS = 4000;

/** How many of the gallery's errors the line lists, the latest first; the rest are counted as "and N more". */
export const ERRORS_SHOWN = 3;

/**
 * A line in the toast's place that says what an action did and asks nothing, such as images added to an
 * album, and then goes. It is not a live region: the gallery's own status announces the result.
 */
export function BriefNotice({ notice, onDone }: { notice: { id: number; text: string; expiresAt: number } | null; onDone: () => void }) {
  // Timed from when the line was set, not from when it mounts, so moving between the gallery and the viewer
  // does not start its time again, and a line that ran out before it could show never shows.
  const left = notice === null ? 0 : notice.expiresAt - Date.now();
  useEffect(() => {
    if (notice === null) return;
    const timer = window.setTimeout(onDone, Math.max(0, notice.expiresAt - Date.now()));
    return () => window.clearTimeout(timer);
  }, [notice?.id, notice?.expiresAt, onDone]);
  if (notice === null || left <= 0) return null;
  return <div className="brief-notice"><Text size="sm" className="undo-toast__text">{notice.text}</Text></div>;
}

export function UndoToast({ toast, clock, onUndo, onDismiss, onRemovedWithFocus }: {
  toast: TrashToast | null; clock: { current: ToastClock }; onUndo: () => void; onDismiss: () => void;
  /**
   * Called as the toast goes away while focus is inside it, before React takes it off the page, with the
   * element that held focus before the toast took it, if there was one.
   */
  onRemovedWithFocus?: (previous: HTMLElement | null) => void;
}) {
  const { t } = useI18n();
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  const paused = hovered || focused;
  const started = useRef(0);
  const previousFocus = useRef<HTMLElement | null>(null);
  const removedWithFocus = useRef(onRemovedWithFocus);
  removedWithFocus.current = onRemovedWithFocus;
  // A new toast, or an action added to the one shown, starts the full time again; the same toast
  // moving into or out of the viewer keeps the time it has left. The effects run in this order, so
  // the timer below has already taken off the time spent before the time starts again.
  useEffect(() => {
    if (!toast || (clock.current.id === toast.id && clock.current.version === toast.version)) return;
    clock.current = { id: toast.id, version: toast.version, remaining: UNDO_TOAST_MS };
  }, [toast?.id, toast?.version]);
  useEffect(() => {
    if (!toast || paused) return;
    started.current = Date.now();
    const timer = window.setTimeout(onDismiss, clock.current.remaining);
    return () => {
      window.clearTimeout(timer);
      clock.current.remaining = Math.max(0, clock.current.remaining - (Date.now() - started.current));
    };
  }, [toast?.id, toast?.version, paused, onDismiss]);
  if (!toast) return null;
  // What the toast says is announced by a status that stays mounted (see the gallery's and the viewer's), so
  // text put into it later is announced; a region that came with its text would often not be.
  return <div className="undo-toast"
    onMouseEnter={() => setHovered(true)} onMouseLeave={() => setHovered(false)}
    onFocusCapture={event => {
      // The element that held focus before the toast took it, kept for where focus goes when the toast goes.
      if (!event.currentTarget.contains(event.relatedTarget as Node | null)) previousFocus.current = event.relatedTarget instanceof HTMLElement ? event.relatedTarget : null;
      setFocused(true);
    }} onBlurCapture={event => {
      if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setFocused(false);
    }}>
    <Text size="sm" className="undo-toast__text">{undoToastText(t, toast)}</Text>
    <Group gap={4} wrap="nowrap" className="undo-toast__actions">
      <Button size="compact-sm" variant="subtle" onClick={onUndo}>{t("gallery.toast.undo")}</Button>
      <CloseButton size="md" aria-label={t("common.close")} onClick={onDismiss} />
    </Group>
    <FocusReturn previous={previousFocus} onRemoved={removedWithFocus} />
  </div>;
}

/**
 * Inside the toast, to say whether the toast held focus as it goes. A component's own cleanup runs after
 * React has taken the toast's element off the page, when focus is already on the body; a component inside
 * the toast is cleaned up before its element goes, as Load more's button is.
 */
export function FocusReturn({ previous, onRemoved }: { previous: { current: HTMLElement | null }; onRemoved: { current: ((previous: HTMLElement | null) => void) | undefined } }) {
  const anchor = useRef<HTMLSpanElement | null>(null);
  useLayoutEffect(() => {
    const toast = anchor.current?.parentElement ?? null;
    return () => {
      if (toast !== null && toast.contains(document.activeElement)) onRemoved.current?.(previous.current);
    };
  }, [previous, onRemoved]);
  return <span ref={anchor} hidden />;
}

/**
 * Load more, disabled by look and aria-disabled, not the disabled attribute, so a button that holds
 * keyboard focus keeps it while a load it did not start runs: a browser drops focus from a button that
 * becomes disabled. It ignores a click while disabled, and as it unmounts, before React takes it off
 * the page, it says whether it held focus.
 */
export function LoadMoreButton({ disabled, onClick, onRemovedWithFocus, children }: { disabled: boolean; onClick: () => void; onRemovedWithFocus: () => void; children: ReactNode }) {
  const element = useRef<HTMLButtonElement | null>(null);
  const removedWithFocus = useRef(onRemovedWithFocus);
  removedWithFocus.current = onRemovedWithFocus;
  useLayoutEffect(() => {
    const button = element.current;
    return () => {
      if (button !== null && document.activeElement === button) removedWithFocus.current();
    };
  }, []);
  return <Button ref={element} data-disabled={disabled || undefined} aria-disabled={disabled || undefined}
    onClick={() => { if (!disabled) onClick(); }}>{children}</Button>;
}
