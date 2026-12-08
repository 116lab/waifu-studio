import { useEffect, useRef, useState, type FocusEvent } from "react";

/** The time left to a notice, which a caller may keep so that it carries over when the notice is mounted again. */
export type NoticeClock = { id?: number; version: number; remaining: number };

/** What identifies a notice, and what starts its time again: a new `id`, or a higher `version` for the same one. */
export type NoticeStamp = { id?: number; version: number };

/**
 * The time of a notice that stays for `ms` while neither hovered nor focused: it pauses on hover and on focus
 * inside it and keeps the time it has left, and a new stamp starts the full time again. `notice` is null while
 * there is none. While `active` is false (deferred) the time stands still without starting again, and a hover
 * or focus that was held is let go, as the element that held it has gone. The `clock` is kept by the caller
 * where the same notice must keep its time as it moves between two places; it is otherwise the hook's own.
 * Spread `pauseProps` on the notice's element; `onFocusEnter` runs when focus comes into it from outside.
 */
export function useTimedNotice({ notice, ms, onExpire, active = true, clock, onFocusEnter }: {
  notice: NoticeStamp | null;
  ms: number;
  onExpire: () => void;
  active?: boolean;
  clock?: { current: NoticeClock };
  onFocusEnter?: (event: FocusEvent<HTMLElement>) => void;
}) {
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  const own = useRef<NoticeClock>({ id: undefined, version: Number.NaN, remaining: ms });
  const time = clock ?? own;
  const paused = hovered || focused;
  const running = notice !== null && active;
  const id = notice?.id;
  const version = notice?.version;
  useEffect(() => {
    if (!running) { setHovered(false); setFocused(false); }
  }, [running]);
  // A new notice, or a higher version of the one shown, starts the full time again; the same one mounted
  // again keeps the time it has left. The effects run in this order, so the timer below has already taken
  // off the time spent before the time starts again.
  useEffect(() => {
    if (version === undefined || (time.current.id === id && time.current.version === version)) return;
    time.current = { id, version, remaining: ms };
  }, [id, version]);
  useEffect(() => {
    if (!running || paused) return;
    const started = Date.now();
    const timer = window.setTimeout(onExpire, time.current.remaining);
    return () => {
      window.clearTimeout(timer);
      time.current.remaining = Math.max(0, time.current.remaining - (Date.now() - started));
    };
  }, [id, version, running, paused, onExpire]);
  const pauseProps = {
    onMouseEnter: () => setHovered(true),
    onMouseLeave: () => setHovered(false),
    onFocusCapture: (event: FocusEvent<HTMLElement>) => {
      if (!event.currentTarget.contains(event.relatedTarget as Node | null)) onFocusEnter?.(event);
      setFocused(true);
    },
    onBlurCapture: (event: FocusEvent<HTMLElement>) => {
      if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setFocused(false);
    },
  };
  return { paused, pauseProps };
}
