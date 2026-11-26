export const LOCALES = ["en", "zh-Hant"] as const;
export type Locale = (typeof LOCALES)[number];

export const DEFAULT_LOCALE: Locale = "en";
export const LOCALE_STORAGE_KEY = "waifu.locale";

const TRADITIONAL_CHINESE_REGIONS = new Set(["tw", "hk", "mo"]);

export function isLocale(value: unknown): value is Locale {
  return typeof value === "string" && (LOCALES as readonly string[]).includes(value);
}

/** Maps a browser language tag to a supported locale, or undefined when it is not supported. */
export function matchLocale(tag: string): Locale | undefined {
  const [language, second] = tag.toLowerCase().split("-");
  if (language === "en") return "en";
  if (language !== "zh" || second === undefined) return undefined;
  if (second === "hant" || TRADITIONAL_CHINESE_REGIONS.has(second)) return "zh-Hant";
  return undefined;
}

/** A valid stored choice wins; otherwise the first supported browser language; otherwise English. */
export function resolveLocale(stored: string | null | undefined, languages: readonly string[]): Locale {
  if (isLocale(stored)) return stored;
  for (const tag of languages) {
    const locale = matchLocale(tag);
    if (locale !== undefined) return locale;
  }
  return DEFAULT_LOCALE;
}

export function browserLanguages(): string[] {
  if (typeof navigator === "undefined") return [];
  const languages = Array.isArray(navigator.languages) ? [...navigator.languages] : [];
  if (typeof navigator.language === "string") languages.push(navigator.language);
  return languages.filter((tag): tag is string => typeof tag === "string");
}

export function readStoredLocale(): Locale | undefined {
  try {
    const value = window.localStorage.getItem(LOCALE_STORAGE_KEY);
    return isLocale(value) ? value : undefined;
  } catch {
    return undefined;
  }
}

export function storeLocale(locale: Locale): void {
  try {
    window.localStorage.setItem(LOCALE_STORAGE_KEY, locale);
  } catch {
    // Storage can be unavailable; the choice then lasts for this page only.
  }
}

export function detectLocale(): Locale {
  return resolveLocale(readStoredLocale(), browserLanguages());
}
