/** Plural forms chosen with `Intl.PluralRules`; `one` and `other` are always present. */
export type PluralMessage = {
  zero?: string;
  one: string;
  two?: string;
  few?: string;
  many?: string;
  other: string;
};

export type Message = string | PluralMessage;
