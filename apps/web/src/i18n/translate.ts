import { en, type Catalog, type MessageKey } from "./messages/en";
import type { Message } from "./messages/types";
import { zhHant } from "./messages/zh-Hant";
import type { Locale } from "./locale";

export type MessageParams = Record<string, string | number>;
export type Translate = (key: MessageKey, params?: MessageParams) => string;

export const catalogs: Record<Locale, Catalog> = {
  en,
  "zh-Hant": zhHant,
};

/**
 * Fills `{name}` placeholders from params. Numbers are formatted for the locale; strings are
 * inserted unchanged, so seeds and ids keep their digits. A missing param leaves its placeholder.
 * A plural message picks its form from the numeric `count` param.
 */
export function formatMessage(locale: Locale, message: Message, params: MessageParams = {}): string {
  const template = typeof message === "string" ? message : selectPluralForm(locale, message, params.count);
  const numbers = new Intl.NumberFormat(locale);
  return template.replace(/\{(\w+)\}/g, (placeholder, name: string) => {
    if (!Object.hasOwn(params, name)) return placeholder;
    const value = params[name];
    return typeof value === "number" ? numbers.format(value) : value;
  });
}

function selectPluralForm(locale: Locale, message: Exclude<Message, string>, count: unknown): string {
  if (typeof count !== "number") return message.other;
  const category = new Intl.PluralRules(locale).select(count);
  return message[category] ?? message.other;
}

/** Whether a key is in the catalogs, for keys built from a value the API sends. */
export function hasMessage(key: string): key is MessageKey {
  return Object.hasOwn(en, key);
}

export function createTranslator(locale: Locale): Translate {
  const catalog = catalogs[locale];
  return (key, params) => formatMessage(locale, catalog[key], params);
}
