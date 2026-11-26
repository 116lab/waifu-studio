import { useCallback, useEffect, useRef } from "react";

/** How long a refresh asked for by a settled job or an action waits for others to join it. */
export const COALESCE_WINDOW_MS = 1000;

/**
 * Starts and stops a coalescing window: the browser's timers. Tests put their own in its place, so a
 * window ends when a test says rather than when a second has passed on a busy machine.
 */
export const coalesceTimer = {
  start: (run: () => void, ms: number): unknown => window.setTimeout(run, ms),
  stop: (handle: unknown): void => window.clearTimeout(handle as number),
};

/**
 * Returns a request that runs `refresh` once, a window after the first request, however many more
 * arrive meanwhile; a request after it has run starts a new window. Nothing runs after unmount: a
 * pending window is cleared, and a request that arrives later, as from an auto-add whose request
 * answers after the gallery has gone, is ignored.
 */
export function useCoalescedRefresh(refresh: () => void): () => void {
  const timer = useRef<unknown>(null);
  const mounted = useRef(false);
  const run = useRef(refresh);
  run.current = refresh;
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      if (timer.current !== null) coalesceTimer.stop(timer.current);
      timer.current = null;
    };
  }, []);
  return useCallback(() => {
    if (!mounted.current || timer.current !== null) return;
    timer.current = coalesceTimer.start(() => {
      timer.current = null;
      run.current();
    }, COALESCE_WINDOW_MS);
  }, []);
}
