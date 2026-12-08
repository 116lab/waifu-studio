import { useEffect, useRef } from "react";

/**
 * Reports one part of the app passes to another, such as jobs that settled or were deleted, kept as
 * a log that only grows: `count` is how many entries were ever added and `entries` the latest of
 * them. A reader remembers how many it has read and takes the rest, so reports that React renders
 * together are all read, without forcing a render for each.
 */
export type JobLog<T> = { readonly count: number; readonly entries: readonly T[] };

export const EMPTY_LOG: JobLog<never> = { count: 0, entries: [] };

// Far more than one render can bring, so a reader never misses an entry; older ones are dropped.
const KEPT = 1000;

export function appendLog<T>(log: JobLog<T>, added: readonly T[]): JobLog<T> {
  if (added.length === 0) return log;
  return { count: log.count + added.length, entries: [...log.entries, ...added].slice(-KEPT) };
}

/**
 * Calls `read` with the entries added to the log since the last call, once per change of the log. A
 * reader starts at the log's count when it mounts: what was reported before then, as to a gallery
 * that mounts afresh, which the layout does not do for a window crossing a breakpoint, is not reported again.
 */
export function useLogReader<T>(log: JobLog<T> | null | undefined, read: (entries: T[]) => void) {
  const readCount = useRef(log?.count ?? 0);
  const reader = useRef(read);
  reader.current = read;
  useEffect(() => {
    if (!log || log.count <= readCount.current) return;
    const unread = Math.min(log.count - readCount.current, log.entries.length);
    readCount.current = log.count;
    reader.current(log.entries.slice(log.entries.length - unread));
  }, [log]);
}
