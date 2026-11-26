import type { SlotGroup } from "../character/slots";
import type { PromptEntry } from "./promptPackEntries";

/** Selected tag group ids by target: the shared prompt, and one list per character card. */
export type SelectionLists = { shared: string[]; slots: Record<string, string[]> };

type EntryKinds = Pick<PromptEntry, "id" | "kind">;

function kindsById(entries: readonly EntryKinds[]): Map<string, PromptEntry["kind"]> {
  return new Map(entries.map((entry) => [entry.id, entry.kind]));
}

function unique(ids: readonly string[]): string[] {
  return [...new Set(ids)];
}

export function slotIds(lists: SelectionLists, cardId: string): string[] {
  return lists.slots[cardId] ?? [];
}

/**
 * The ids the selector shows as selected for one target. A slot sees its own ids plus the shared
 * negative groups, because negative groups always apply to the whole picture.
 */
export function viewIds(
  lists: SelectionLists,
  entries: readonly EntryKinds[],
  cardId: string | null,
): string[] {
  if (cardId === null) return lists.shared;
  const kinds = kindsById(entries);
  return unique([
    ...slotIds(lists, cardId),
    ...lists.shared.filter((id) => kinds.get(id) === "negative"),
  ]);
}

/**
 * Writes the selector's new list for one target back into the lists. Only entries known to be
 * negative are routed to the shared list; ids that are not in the loaded entries stay in the list
 * they came from, and the shared style ids are never touched while a slot is the target.
 */
export function splitIds(
  lists: SelectionLists,
  entries: readonly EntryKinds[],
  cardId: string | null,
  next: readonly string[],
): SelectionLists {
  if (cardId === null) return { ...lists, shared: [...next] };
  const kinds = kindsById(entries);
  const isNegative = (id: string) => kinds.get(id) === "negative";
  return {
    shared: unique([...lists.shared.filter((id) => !isNegative(id)), ...next.filter(isNegative)]),
    slots: { ...lists.slots, [cardId]: unique(next.filter((id) => !isNegative(id))) },
  };
}

/** A slot's loaded Style entries in list order; anything deleted, not loaded or no longer Style adds nothing. */
export function resolveSlotGroups(
  ids: readonly string[],
  entries: readonly Pick<PromptEntry, "id" | "name" | "kind" | "tags">[],
): SlotGroup[] {
  const wanted = new Set(ids);
  return entries
    .filter((entry) => wanted.has(entry.id) && entry.kind === "style")
    .map(({ id, name, kind, tags }) => ({ id, name, kind, tags: [...tags] }));
}

/**
 * Every selected id across the shared list and the lists of the cards that are currently in a slot.
 * With `known`, an id that is not in it (a group deleted since it was picked) is not counted.
 */
export function countSelected(
  lists: SelectionLists,
  selectedCardIds: readonly string[],
  known?: ReadonlySet<string>,
): number {
  const counted = (ids: readonly string[]) => known === undefined ? ids.length : ids.filter((id) => known.has(id)).length;
  return selectedCardIds.reduce((total, id) => total + counted(slotIds(lists, id)), counted(lists.shared));
}
