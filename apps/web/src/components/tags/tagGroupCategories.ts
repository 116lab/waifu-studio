import type { CSSProperties } from "react";
import type { MessageKey, Translate } from "../../i18n";
import { catalogs } from "../../i18n/translate";

export type TagGroupCategory = {
  value: string;
  label: string;
  color: string;
};

// `label` is the English name, which identifies a stored category as before; the name shown comes
// from the catalogs.
export const STANDARD_CATEGORIES: TagGroupCategory[] = [
  { value: "art_style", label: "Art style", color: "grape" },
  { value: "lighting", label: "Lighting", color: "yellow" },
  { value: "composition", label: "Composition", color: "teal" },
  { value: "quality", label: "Quality", color: "blue" },
  { value: "anatomy", label: "Anatomy", color: "orange" },
  { value: "general", label: "General", color: "gray" },
  { value: "scene", label: "Scene", color: "green" },
  { value: "outfit", label: "Outfit", color: "pink" },
  { value: "pose", label: "Pose", color: "cyan" },
];

function standardCategory(value: string): TagGroupCategory | undefined {
  const key = categoryKey(value);
  return STANDARD_CATEGORIES.find((category) => categoryKey(category.value) === key || categoryKey(category.label) === key);
}

function standardNameKey(category: TagGroupCategory): MessageKey {
  return `tagGroups.category.${category.value}` as MessageKey;
}

/** Standard category names in every offered language, so a translated name typed or picked resolves to its value. */
function translatedStandard(key: string): TagGroupCategory | undefined {
  return STANDARD_CATEGORIES.find((category) =>
    Object.values(catalogs).some((catalog) => categoryKey(String(catalog[standardNameKey(category)])) === key));
}

/**
 * The name shown for a category: a standard one in the active language, any other as it is stored.
 * A custom category spelled like a standard category's name in the active language is marked as
 * custom, so the two can be told apart and each can be picked by its name.
 */
export function categoryName(value: string, t: Translate): string {
  const standard = standardCategory(value);
  if (standard !== undefined) return t(standardNameKey(standard));
  const key = categoryKey(value);
  const shadowed = STANDARD_CATEGORIES.some((category) => categoryKey(t(standardNameKey(category))) === key);
  return shadowed ? t("tagGroups.customCategory", { name: value }) : value;
}

/** Gives the name a category is shown with. */
export type CategoryNamer = (value: string) => string;

/**
 * Names every category in `values` so that no two of them read the same. A standard category takes
 * its name in the active language and a custom one its stored value, which wins because it is what
 * the user typed; a custom category marked as custom (see `categoryName`) whose marked name is
 * already another category's name is numbered instead, as 「場景（自訂 2）」. A value outside
 * `values` is named on its own by `categoryName`.
 */
export function categoryNamer(values: readonly string[], t: Translate): CategoryNamer {
  const customs = new Map<string, string>();
  for (const value of values) {
    const key = categoryKey(value);
    if (key !== "" && standardCategory(value) === undefined && !customs.has(key)) customs.set(key, value);
  }
  const taken = new Set(STANDARD_CATEGORIES.map((category) => categoryKey(t(standardNameKey(category)))));
  const marked = [...customs].filter(([key]) => taken.has(key));
  const names = new Map<string, string>();
  for (const [key, value] of customs) {
    if (taken.has(key)) continue;
    names.set(key, value);
    taken.add(key);
  }
  for (const [key, value] of marked.sort(([a], [b]) => a.localeCompare(b))) {
    let name = t("tagGroups.customCategory", { name: value });
    for (let number = 2; taken.has(categoryKey(name)); number++) {
      name = t("tagGroups.customCategoryNumbered", { name: value, number });
    }
    names.set(key, name);
    taken.add(categoryKey(name));
  }
  return (value) => (standardCategory(value) === undefined ? names.get(categoryKey(value)) : undefined) ?? categoryName(value, t);
}

/** Resolves what was typed or picked by the names categories are shown with, then as `resolveCategory` does. */
export function resolveShownCategory(
  input: string,
  known: readonly string[],
  nameOf: CategoryNamer,
): { value: string; matched: boolean; valid: boolean } {
  const key = categoryKey(input);
  const shown = key === "" ? undefined : known.find((candidate) => categoryKey(nameOf(candidate)) === key);
  return resolveCategory(shown ?? input, known);
}

/** Heading text for a category section: its name with the first letter capitalised. */
export function categoryTitle(value: string, t: Translate, nameOf: CategoryNamer = (candidate) => categoryName(candidate, t)): string {
  const name = nameOf(value);
  return name.charAt(0).toUpperCase() + name.slice(1);
}

// Display order of categories: the order a prompt is usually assembled in. Categories not listed follow, alphabetically.
export const CATEGORY_ORDER: readonly string[] = [
  "anatomy",
  "action",
  "effect",
  "pose",
  "outfit",
  "modifier",
  "scene",
  "composition",
  "lighting",
  "expression",
  "somatic",
  "art_style",
  "quality",
  "general",
];

export const DEFAULT_PICK_ONE: Readonly<Record<string, boolean>> = {
  scene: true,
  outfit: true,
  pose: true,
};

export const PICK_ONE_STORAGE_KEY = "waifu-studio.tag-groups.pick-one";

export type PickOneOverrides = Record<string, boolean>;
export type PickOneStorage = Pick<Storage, "getItem" | "setItem">;

export function categoryKey(text: string): string {
  return text.normalize("NFC").trim().toLowerCase();
}

export function resolveCategory(
  input: string,
  known: readonly string[],
): { value: string; matched: boolean; valid: boolean } {
  const value = input.normalize("NFC").trim() || "general";
  if (Array.from(value).length > 32) return { value, matched: false, valid: false };
  const key = categoryKey(value);
  const standard = standardCategory(value);
  if (standard) return { value: standard.value, matched: true, valid: true };
  // A category already in use wins over a translated standard name spelled the same, so a custom
  // category stored as 「場景」 keeps its groups and can still be chosen.
  const existing = known.find((candidate) => categoryKey(candidate) === key);
  if (existing !== undefined) return { value: existing, matched: true, valid: true };
  const translated = translatedStandard(key);
  if (translated) return { value: translated.value, matched: true, valid: true };
  return { value, matched: false, valid: true };
}

export function categoryLabel(value: string): string {
  return STANDARD_CATEGORIES.find((category) =>
    categoryKey(category.value) === categoryKey(value) || categoryKey(category.label) === categoryKey(value),
  )?.label ?? value;
}

export function categoryRank(value: string): number {
  const key = categoryKey(value);
  const index = CATEGORY_ORDER.findIndex((candidate) =>
    categoryKey(candidate) === key || categoryKey(categoryLabel(candidate)) === key,
  );
  return index === -1 ? CATEGORY_ORDER.length : index;
}

export function compareCategories(a: string, b: string): number {
  return categoryRank(a) - categoryRank(b) || categoryLabel(a).localeCompare(categoryLabel(b));
}

const CUSTOM_COLORS = ["indigo", "lime", "violet", "cyan", "pink", "teal", "yellow", "orange", "grape", "blue", "green"] as const;

export function categoryColor(value: string): string {
  const standard = STANDARD_CATEGORIES.find((category) =>
    categoryKey(category.value) === categoryKey(value) || categoryKey(category.label) === categoryKey(value),
  );
  if (standard) return standard.color;
  let hash = 0x811c9dc5;
  const key = categoryKey(value);
  for (const byte of new TextEncoder().encode(key)) {
    hash = Math.imul(hash ^ byte, 0x01000193) >>> 0;
  }
  return CUSTOM_COLORS[hash % CUSTOM_COLORS.length]!;
}

/** Keep outlined category labels readable when their parent supplies a colored selected surface. */
export function categoryBadgeContrastStyle(
  color: string,
  state: "highlighted" | "selected",
  active: boolean,
): CSSProperties | undefined {
  if (!active || (state === "highlighted" && color === "yellow")) return undefined;
  return {
    color: "var(--mantine-color-gray-0)",
    borderColor: "var(--mantine-color-gray-0)",
    ...(state === "selected" ? { backgroundColor: "var(--mantine-color-dark-9)" } : {}),
  };
}

export function defaultPickOne(): PickOneOverrides {
  return { ...DEFAULT_PICK_ONE };
}

export function loadPickOne(storage?: PickOneStorage | null): PickOneOverrides {
  if (!storage) return defaultPickOne();
  try {
    const raw = storage.getItem(PICK_ONE_STORAGE_KEY);
    if (raw === null) return defaultPickOne();
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return defaultPickOne();
    const record = parsed as { v?: unknown; pickOne?: unknown };
    if (record.v !== 1 || !record.pickOne || typeof record.pickOne !== "object" || Array.isArray(record.pickOne)) return defaultPickOne();
    const entries = Object.entries(record.pickOne as Record<string, unknown>);
    const values = entries.map(([, value]) => value);
    if (values.some((value) => typeof value !== "boolean")) return defaultPickOne();
    const overrides = Object.fromEntries(entries.map(([key, value]) => [categoryKey(key), value as boolean]));
    return { ...defaultPickOne(), ...overrides };
  } catch {
    return defaultPickOne();
  }
}

export function savePickOne(storage: PickOneStorage | null | undefined, settings: PickOneOverrides): void {
  if (!storage) return;
  try {
    const overrides = Object.fromEntries(Object.entries(settings).filter(([key, value]) => (DEFAULT_PICK_ONE[key] ?? false) !== value));
    storage.setItem(PICK_ONE_STORAGE_KEY, JSON.stringify({ v: 1, pickOne: overrides }));
  } catch {
    // The hook retains session state even when persistence is unavailable.
  }
}

export function selectGroup(
  selectedIds: readonly string[],
  group: { id: string; category: string; kind: string },
  groups: readonly { id: string; category: string; kind: string }[],
  isPickOne: (category: string) => boolean,
): string[] {
  if (selectedIds.includes(group.id)) return selectedIds.filter((id) => id !== group.id);
  const evicted = isPickOne(group.category)
    ? new Set(groups.filter((item) => item.kind === group.kind && categoryKey(item.category) === categoryKey(group.category)).map((item) => item.id))
    : new Set<string>();
  return [...selectedIds.filter((id) => !evicted.has(id)), group.id];
}
