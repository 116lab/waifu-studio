import { useCallback, useRef, useState } from "react";

/**
 * State with a ref that holds its latest value as soon as it is set, so a callback that resumes
 * after an await can add to what the field holds now, including what the user typed meanwhile.
 */
export function useLatestState<T>(initial: T): [T, (next: T | ((current: T) => T)) => void, { readonly current: T }] {
  const [value, setValue] = useState(initial);
  const latest = useRef(initial);
  const set = useCallback((next: T | ((current: T) => T)) => {
    latest.current = typeof next === "function" ? (next as (current: T) => T)(latest.current) : next;
    setValue(latest.current);
  }, []);
  return [value, set, latest];
}
