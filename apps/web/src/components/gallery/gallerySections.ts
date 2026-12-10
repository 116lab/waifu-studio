import type { Locale, Translate } from "../../i18n/index";

/** A run of a view's tiles, in the view's order, whose time falls on one local day. */
export interface GallerySection<T> {
  /** Stable while the run keeps its day: the day, and how many runs of that day came before. */
  key: string;
  /** Local midnight of the run's day, or null for a run whose first tile has no readable time. */
  day: Date | null;
  items: T[];
}

/** Local midnight of the day an api timestamp falls on, in the browser's time zone. */
export function localDay(value: string | null | undefined): Date | null {
  if (!value) return null;
  const time = new Date(value);
  if (Number.isNaN(time.getTime())) return null;
  return new Date(time.getFullYear(), time.getMonth(), time.getDate());
}

function dayKey(day: Date): string {
  return `${day.getFullYear()}-${day.getMonth() + 1}-${day.getDate()}`;
}

/**
 * Splits a view's tiles, in the order given, into runs of one local day. The tiles are never
 * reordered: where the order and the day disagree a day starts a run again. A tile whose time
 * cannot be read stays in the run before it.
 */
export function gallerySections<T>(items: readonly T[], time: (item: T) => string | null | undefined): GallerySection<T>[] {
  const sections: GallerySection<T>[] = [];
  const runs = new Map<string, number>();
  let current: GallerySection<T> | undefined;
  for (const item of items) {
    const day = localDay(time(item));
    if (current !== undefined && (day === null || (current.day !== null && dayKey(current.day) === dayKey(day)))) {
      current.items.push(item);
      continue;
    }
    const base = day === null ? "undated" : dayKey(day);
    const run = runs.get(base) ?? 0;
    runs.set(base, run + 1);
    current = { key: `${base}#${run}`, day, items: [item] };
    sections.push(current);
  }
  return sections;
}

/**
 * A section's heading: Today, Yesterday, or the date in the locale's own form, with the year only
 * when it is not the current one. It is worked out from `now` at each render.
 */
export function gallerySectionLabel(day: Date, now: Date, locale: Locale, t: Translate): string {
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const yesterday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1);
  if (dayKey(day) === dayKey(today)) return t("gallery.section.today");
  if (dayKey(day) === dayKey(yesterday)) return t("gallery.section.yesterday");
  const options: Intl.DateTimeFormatOptions = day.getFullYear() === now.getFullYear()
    ? { month: "short", day: "numeric" }
    : { year: "numeric", month: "short", day: "numeric" };
  return new Intl.DateTimeFormat(locale, options).format(day);
}
