import type { Notice } from "../../i18n";
import type { PromptModule, TagGroup } from "../../api/client";
import { categoryKey, categoryLabel, categoryRank, compareCategories } from "./tagGroupCategories";

export type PromptEntry = {
  id: string;
  name: string;
  label: string;
  kind: TagGroup["kind"];
  category: string;
  group: string;
  groupLabel: string;
  tags: string[];
  description: string;
  source: "db" | "pack";
  pick: "one" | "many" | null;
  pack: string | null;
  packTitle: string | null;
  databaseGroup: TagGroup | null;
};

export type LoadedPromptEntries = {
  entries: PromptEntry[];
  packWarning: Notice | null;
};

export function databaseGroupEntry(group: TagGroup): PromptEntry {
  return {
    id: group.id,
    name: group.name,
    label: "",
    kind: group.kind,
    category: group.category,
    group: group.group,
    groupLabel: "",
    tags: group.tags,
    description: group.description,
    source: "db",
    pick: null,
    pack: null,
    packTitle: null,
    databaseGroup: group,
  };
}

export function promptModuleEntry(module: PromptModule): PromptEntry {
  return {
    id: module.id,
    name: module.name,
    label: module.label,
    kind: module.kind,
    category: module.category,
    group: module.group,
    groupLabel: module.group_label,
    tags: module.tags,
    description: module.description,
    source: "pack",
    pick: module.pick,
    pack: module.pack,
    packTitle: module.pack_title,
    databaseGroup: null,
  };
}

export function mergePromptEntries(
  groups: readonly TagGroup[],
  modules: readonly PromptModule[],
): PromptEntry[] {
  return [...groups.map(databaseGroupEntry), ...modules.map(promptModuleEntry)];
}

export function entryDatabaseGroup(entry: PromptEntry): TagGroup | null {
  return entry.databaseGroup;
}

function hasPackRule(entry: PromptEntry): boolean {
  return entry.source === "pack" && entry.pick !== null;
}

function isCategoryRuleEntry(entry: PromptEntry): boolean {
  return !hasPackRule(entry);
}

export function restorePromptEntryIds(recordedIds: readonly string[]): string[] {
  return [...recordedIds];
}

export function deselectPromptEntry(selectedIds: readonly string[], id: string): string[] {
  return selectedIds.filter((selectedId) => selectedId !== id);
}

export function selectPromptEntry(
  selectedIds: readonly string[],
  entry: PromptEntry,
  entries: readonly PromptEntry[],
  isPickOne: (category: string) => boolean,
): string[] {
  if (selectedIds.includes(entry.id)) {
    return deselectPromptEntry(selectedIds, entry.id);
  }

  let evicted = new Set<string>();
  if (entry.source === "pack" && entry.pick === "one") {
    evicted = new Set(entries
      .filter((candidate) => candidate.source === "pack"
        && candidate.pack === entry.pack
        && candidate.group === entry.group
        && candidate.kind === entry.kind)
      .map((candidate) => candidate.id));
  } else if (isCategoryRuleEntry(entry) && isPickOne(entry.category)) {
    evicted = new Set(entries
      .filter((candidate) => isCategoryRuleEntry(candidate)
        && candidate.kind === entry.kind
        && categoryKey(candidate.category) === categoryKey(entry.category))
      .map((candidate) => candidate.id));
  }

  return [...selectedIds.filter((id) => !evicted.has(id)), entry.id];
}

export function filterPromptEntries(
  entries: readonly PromptEntry[],
  text: string,
  categoryKeys: readonly string[],
): PromptEntry[] {
  const needle = text.trim().toLowerCase();
  return entries.filter((entry) => {
    const textMatch = !needle || [
      entry.name,
      entry.label,
      entry.group,
      entry.groupLabel,
      entry.description,
      entry.packTitle ?? "",
      ...entry.tags,
    ].some((value) => value.toLowerCase().includes(needle));
    const categoryMatch = categoryKeys.length === 0
      || categoryKeys.includes(categoryKey(entry.category));
    return textMatch && categoryMatch;
  });
}

/** A pack entry's key, the part of its id after `pack:<pack>:`; a database group has none. */
export function promptEntryKey(entry: Pick<PromptEntry, "id" | "source" | "pack">): string {
  if (entry.source !== "pack") return "";
  const prefix = `pack:${entry.pack ?? ""}:`;
  return entry.id.startsWith(prefix) ? entry.id.slice(prefix.length) : entry.id;
}

function searchText(text: string): string {
  return text.normalize("NFC").toLowerCase();
}

type SearchItem = {
  entry: PromptEntry;
  own: string[];
  grouping: string[];
  kindRank: number;
  categoryRank: number;
  categoryLabel: string;
  shown: string;
};

/** Entries prepared once for `searchPromptEntries`, so a keystroke does not normalize every field again. */
export type PromptEntrySearchIndex = readonly SearchItem[];

export function promptEntrySearchIndex(entries: readonly PromptEntry[]): PromptEntrySearchIndex {
  return entries.map((entry) => ({
    entry,
    own: [promptEntryKey(entry), entryName(entry), entry.name].filter(Boolean).map(searchText),
    grouping: [entry.groupLabel, entry.group].filter(Boolean).map(searchText),
    kindRank: entry.kind === "style" ? 0 : 1,
    categoryRank: categoryRank(entry.category),
    categoryLabel: categoryLabel(entry.category),
    shown: entryName(entry),
  }));
}

// Numeric, so "Look 27" comes before "Look 231".
const searchCollator = new Intl.Collator(undefined, { numeric: true });

/**
 * Finds entries by key, shown label, heading, group label or group, ignoring case and comparing NFC
 * forms; tags are left to the filter. An exact match on the key, label or heading ranks first, then a
 * prefix match, then a substring match, then a match on the group alone; ties go Style before Negative,
 * then in category order, then by shown name. Returns at most `limit` entries and the number found.
 */
export function searchPromptEntries(
  index: PromptEntrySearchIndex,
  query: string,
  limit: number,
): { entries: PromptEntry[]; total: number } {
  const needle = searchText(query.trim());
  if (!needle) return { entries: [], total: 0 };
  const found: { item: SearchItem; tier: number }[] = [];
  for (const item of index) {
    const tier = item.own.some((value) => value === needle) ? 0
      : item.own.some((value) => value.startsWith(needle)) ? 1
        : item.own.some((value) => value.includes(needle)) ? 2
          : item.grouping.some((value) => value.includes(needle)) ? 3
            : -1;
    if (tier !== -1) found.push({ item, tier });
  }
  found.sort((a, b) => a.tier - b.tier
    || a.item.kindRank - b.item.kindRank
    || a.item.categoryRank - b.item.categoryRank
    || searchCollator.compare(a.item.categoryLabel, b.item.categoryLabel)
    || searchCollator.compare(a.item.shown, b.item.shown));
  return { entries: found.slice(0, limit).map(({ item }) => item.entry), total: found.length };
}

export function promptEntryGroupKey(entry: PromptEntry): string | null {
  if (!entry.group) return null;
  return entry.source === "pack"
    ? JSON.stringify(["pack", entry.pack, entry.kind, entry.group])
    : JSON.stringify(["db", entry.kind, entry.group]);
}

export type PromptEntrySection = {
  category: string;
  key: string;
  count: number;
  ungrouped: PromptEntry[];
  groups: { key: string; name: string; entries: PromptEntry[] }[];
};

export function organizePromptEntries(entries: readonly PromptEntry[]): PromptEntrySection[] {
  const sections = new Map<string, PromptEntrySection>();
  for (const entry of entries) {
    const key = categoryKey(entry.category);
    let section = sections.get(key);
    if (section === undefined) {
      section = { category: entry.category, key, count: 0, ungrouped: [], groups: [] };
      sections.set(key, section);
    }
    section.count += 1;
    const groupKey = promptEntryGroupKey(entry);
    if (groupKey === null) {
      section.ungrouped.push(entry);
      continue;
    }
    let group = section.groups.find((candidate) => candidate.key === groupKey);
    if (group === undefined) {
      group = { key: groupKey, name: entry.group, entries: [] };
      section.groups.push(group);
    }
    group.entries.push(entry);
  }
  return [...sections.values()].sort((a, b) => compareCategories(a.category, b.category));
}

// Pack entries may carry a readable label next to the verbatim heading; the heading stays available in tooltips and the filter.
export function entryName(entry: PromptEntry): string {
  return entry.label || entry.name;
}

export function entryGroupName(entry: Pick<PromptEntry, "group" | "groupLabel">): string {
  return entry.groupLabel || entry.group;
}
