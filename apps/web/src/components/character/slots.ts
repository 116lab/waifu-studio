import type { CharacterCard } from "../../api/client";
import type { PromptEntry } from "../tags/promptPackEntries";
import { isCharactersMarker, splitPromptItems } from "../jobs/promptMarker";
import { UNSAVED_CHARACTER_LABEL } from "../jobs/unsavedCharacter";

export const CHARACTER_SLOT_LABELS = ["A", "B"] as const;
export const CHARACTER_SLOT_COUNT = CHARACTER_SLOT_LABELS.length;
export const DEFAULT_CHARACTER_WEIGHT = 1;
export const MIN_CHARACTER_WEIGHT = 0.5;
export const MAX_CHARACTER_WEIGHT = 1.5;

/** A Style tag group assigned to one slot, as it was when the job was submitted. */
export type SlotGroup = Pick<PromptEntry, "id" | "name" | "kind" | "tags">;

// Defined in jobs/, which reads recorded settings with it; slots.test.ts imports it from here.
export { UNSAVED_CHARACTER_LABEL };

/** `draft` marks a character that lives only in the slot, edited like a card but never saved as one. */
export type CharacterSlot = { card: CharacterCard; weight: number; extra: string; groups: SlotGroup[]; draft?: boolean };

/** A new draft: an unsaved character with no album, model, seed or preset. */
export function newDraftCharacter(id: string, name = "", promptTags = ""): CharacterCard {
  return { id, name, prompt_tags: promptTags, seed: null, preset: null, album_id: null, created_at: "", updated_at: "" };
}

/** The name shown for a character; a draft without a name reads "Unsaved character". */
export function characterLabel(card: Pick<CharacterCard, "name">): string {
  return card.name.trim() === "" ? UNSAVED_CHARACTER_LABEL : card.name;
}

/**
 * A slot's tags in order: the card's tags, the slot's own extra tags, then the tags of its groups.
 * The Prompt marker is dropped wherever it came from, because a card made from the Prompt can hold it.
 * A comma inside brackets does not split, so a weighted group a card holds stays one tag.
 */
export function slotTags({ card, extra, groups }: Pick<CharacterSlot, "card" | "extra" | "groups">): string[] {
  return [...splitPromptItems(card.prompt_tags), ...splitPromptItems(extra), ...groups.flatMap((group) => group.tags)]
    .map((tag) => tag.trim())
    .filter((tag) => tag !== "" && !isCharactersMarker(tag));
}

/** Turns a weight field value, which may be a half-typed string, into a usable weight. */
export function normalizeCharacterWeight(value: number | string | undefined): number {
  const number = typeof value === "string" && value.trim() !== "" ? Number(value) : value;
  if (typeof number !== "number" || !Number.isFinite(number)) return DEFAULT_CHARACTER_WEIGHT;
  return Math.min(MAX_CHARACTER_WEIGHT, Math.max(MIN_CHARACTER_WEIGHT, Math.round(number * 100) / 100));
}

/** One slot's tags as a single weighted group; a weight of 1 leaves the tags as they are. */
export function weightedTagGroup(tags: string[], weight: number): string[] {
  if (tags.length === 0 || weight === DEFAULT_CHARACTER_WEIGHT) return tags;
  return [`(${tags.join(", ")}:${weight})`];
}

/** What a job records about one slot: weight, extra tags and groups appear only when they were used, and a draft says so. */
export function slotSnapshot({ card, weight, extra, groups, draft = false }: CharacterSlot) {
  return {
    id: card.id,
    name: draft ? characterLabel(card) : card.name,
    tags: card.prompt_tags,
    weight,
    ...(extra.trim() === "" ? {} : { extra }),
    ...(groups.length === 0
      ? {}
      : { tag_groups: groups.map(({ id, name, kind, tags }) => ({ id, name, kind, tags: [...tags] })) }),
    ...(draft ? { draft: true } : {}),
  };
}
