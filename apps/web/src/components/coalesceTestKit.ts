import { coalesceTimer } from "./useCoalescedRefresh";

const browserTimer = { ...coalesceTimer };
const waiting = new Map<number, () => void>();
let handles = 0;

/**
 * Holds every coalescing window until the test ends it with `endCoalescingWindows`, so no assertion
 * depends on how fast the machine runs: a window never ends by itself in the middle of a burst. The
 * vitest setup holds them for every test.
 */
export function holdCoalescingWindows(): void {
  waiting.clear();
  coalesceTimer.start = run => {
    handles += 1;
    waiting.set(handles, run);
    return handles;
  };
  coalesceTimer.stop = handle => { waiting.delete(handle as number); };
}

/** Puts the browser's timers back, for a test of the window's own timing under fake timers. */
export function useBrowserCoalescingTimer(): void {
  waiting.clear();
  coalesceTimer.start = browserTimer.start;
  coalesceTimer.stop = browserTimer.stop;
}

/** How many windows are open now. */
export function openCoalescingWindows(): number {
  return waiting.size;
}

/** Ends every open window, as the time running out would; call it inside `act`. */
export function endCoalescingWindows(): void {
  const runs = [...waiting.values()];
  waiting.clear();
  for (const run of runs) run();
}
