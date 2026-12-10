import { useEffect, useMemo, useRef, useState } from "react";
import { localDayRange, type GalleryFilters } from "../../api/client";
import type { MessageKey, Notice } from "../../i18n/index";

export type FilterKind = "" | NonNullable<GalleryFilters["kind"]>;
export type FilterRating = "" | NonNullable<GalleryFilters["rating"]>;

/** The gallery's search conditions as the user typed or chose them; an empty string is no condition. */
export type FilterValues = {
  q: string;
  prompt: string;
  negative_prompt: string;
  preset: string;
  from: string;
  to: string;
  kind: FilterKind;
  rating: FilterRating;
};

export type FilterField = keyof FilterValues;
/** A condition shown as a removable chip; the two dates are one. */
export type FilterCondition = "prompt" | "negative_prompt" | "preset" | "date" | "kind" | "rating";

export const FILTER_KINDS = ["create", "retouch", "extend", "detail"] as const satisfies readonly FilterKind[];
export const FILTER_RATINGS = ["safe", "sensitive", "unrestricted", "none"] as const satisfies readonly FilterRating[];
export const EMPTY_FILTERS: FilterValues = { q: "", prompt: "", negative_prompt: "", preset: "", from: "", to: "", kind: "", rating: "" };

/** Typing waits this long after the last key before the search runs; Enter runs it at once. */
export const FILTER_DEBOUNCE_MS = 300;
export const TYPED_FIELDS = ["q", "prompt", "negative_prompt", "preset", "from", "to"] as const satisfies readonly FilterField[];
export type TypedField = typeof TYPED_FIELDS[number];
// Typed fields that search after the pause; the preset is an exact name, so a part of one is never searched.
const DEBOUNCED = new Set<FilterField>(["q", "prompt", "negative_prompt", "from", "to"]);

const LOCAL_DAY = /^\d{4}-\d{2}-\d{2}$/;

/** The dates' problem, or null when both are empty or days on the calendar from 1970 on, in order. */
export function dateError(from: string, to: string): MessageKey | null {
  const start = from.trim();
  const end = to.trim();
  for (const day of [start, end]) {
    if (day === "") continue;
    if (!LOCAL_DAY.test(day)) return "gallery.filters.invalidDate";
    try { localDayRange(day); } catch { return "gallery.filters.invalidDate"; }
  }
  return start !== "" && end !== "" && start > end ? "gallery.filters.dateOrder" : null;
}

/**
 * The applied conditions: blank text is no condition and non-blank text is kept as typed, as the api
 * reads it; the dates and the chosen values are trimmed.
 */
function normalized(values: FilterValues): FilterValues {
  const text = (value: string) => value.trim() === "" ? "" : value;
  return {
    q: text(values.q), prompt: text(values.prompt), negative_prompt: text(values.negative_prompt),
    preset: values.preset.trim(), from: values.from.trim(), to: values.to.trim(), kind: values.kind, rating: values.rating,
  };
}

/** The request fields for applied conditions, the local days turned into instants. */
export function requestFilters(values: FilterValues): GalleryFilters {
  return {
    ...(values.q ? { q: values.q } : {}),
    ...(values.prompt ? { prompt: values.prompt } : {}),
    ...(values.negative_prompt ? { negative_prompt: values.negative_prompt } : {}),
    ...(values.preset ? { preset: values.preset } : {}),
    ...localDayRange(values.from || undefined, values.to || undefined),
    ...(values.kind ? { kind: values.kind } : {}),
    ...(values.rating ? { rating: values.rating } : {}),
  };
}

/** The conditions the Filters panel holds that are applied, in the panel's order. */
export function activeConditions(values: FilterValues): FilterCondition[] {
  const conditions: FilterCondition[] = [];
  if (values.prompt) conditions.push("prompt");
  if (values.negative_prompt) conditions.push("negative_prompt");
  if (values.preset) conditions.push("preset");
  if (values.from || values.to) conditions.push("date");
  if (values.kind) conditions.push("kind");
  if (values.rating) conditions.push("rating");
  return conditions;
}

/**
 * The gallery's search: the values in the controls, and the applied ones the lists are loaded with.
 * A typed field applies FILTER_DEBOUNCE_MS after its last change, or at once on `apply`; a choice
 * applies at once. The preset applies only on `apply("preset")` (Enter, a picked name or leaving the
 * field), on its chip's removal or on Clear all; every other search keeps the preset applied before.
 * While an input method composes text the wait is held and `apply` does nothing, so phonetic input
 * such as ㄇㄠ is never searched; the composed text applies when composition ends. Dates that are not
 * days on the calendar, or out of order, keep the dates last applied and show an error, so they
 * never reach a request.
 */
export function useGalleryFilters() {
  const [values, setValues] = useState<FilterValues>(EMPTY_FILTERS);
  const [applied, setApplied] = useState<FilterValues>(EMPTY_FILTERS);
  const [error, setError] = useState<Notice | null>(null);
  const latest = useRef(values);
  const timer = useRef<number | null>(null);
  const composing = useRef(false);

  function cancelPending() {
    if (timer.current !== null) window.clearTimeout(timer.current);
    timer.current = null;
  }

  function commit(next: FilterValues = latest.current, withPreset = false) {
    cancelPending();
    const problem = dateError(next.from, next.to);
    setError(problem === null ? null : { key: problem });
    setApplied(current => {
      const dated = problem === null ? next : { ...next, from: current.from, to: current.to };
      const candidate = normalized(withPreset ? dated : { ...dated, preset: current.preset });
      return (Object.keys(candidate) as FilterField[]).every(key => candidate[key] === current[key]) ? current : candidate;
    });
  }

  function update(next: FilterValues, mode: "now" | "wait" | "hold", withPreset = false) {
    latest.current = next;
    setValues(next);
    if (mode === "now") { commit(next, withPreset); return; }
    if (mode === "hold") return;
    cancelPending();
    if (composing.current) return;
    timer.current = window.setTimeout(() => commit(), FILTER_DEBOUNCE_MS);
  }

  function change<K extends FilterField>(field: K, value: FilterValues[K]) {
    update({ ...latest.current, [field]: value }, field === "preset" ? "hold" : DEBOUNCED.has(field) ? "wait" : "now");
  }

  function startComposition() {
    composing.current = true;
    cancelPending();
  }

  /** Composition ended with `value` in `field`; some browsers send its last input event after this. */
  function endComposition(field: TypedField, value: string) {
    composing.current = false;
    latest.current = { ...latest.current, [field]: value };
    setValues(latest.current);
    commit();
  }

  function remove(condition: FilterCondition | "q") {
    const next = condition === "date" ? { ...latest.current, from: "", to: "" } : { ...latest.current, [condition]: "" };
    update(next, "now", condition === "preset");
  }

  function clearAll() {
    update(EMPTY_FILTERS, "now", true);
  }

  /**
   * Puts `search` in place of every condition, in the controls and applied at once, as if typed and
   * entered; says whether that changes the conditions applied, which starts a new load.
   */
  function replace(search: Partial<FilterValues>): boolean {
    composing.current = false;
    const next = { ...EMPTY_FILTERS, ...search };
    const candidate = normalized(next);
    const changed = (Object.keys(candidate) as FilterField[]).some(key => candidate[key] !== applied[key]);
    update(next, "now", true);
    return changed;
  }

  useEffect(() => cancelPending, []);

  const request = useMemo(() => requestFilters(applied), [applied]);
  const key = useMemo(() => JSON.stringify(request), [request]);
  const active = activeConditions(applied);
  return {
    values, applied, request, key, error, active,
    any: active.length > 0 || applied.q !== "",
    change, apply: (field?: TypedField) => { if (!composing.current) commit(latest.current, field === "preset"); }, remove, clearAll, replace, startComposition, endComposition,
  };
}

export type GalleryFilterState = ReturnType<typeof useGalleryFilters>;
