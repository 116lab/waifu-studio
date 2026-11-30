import { isCharactersMarker, splitAtMarker } from "../character/promptMarker";
import { slotTags, weightedTagGroup, type CharacterSlot } from "../character/slots";

/** Items once each, by their first spelling in any letter case. */
function uniqueItems(items: readonly string[]): string[] {
  const seen = new Set<string>();
  return items.filter((item) => {
    const key = item.trim().toLowerCase();
    if (key === "" || seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/**
 * The prompt the form sends. Each character slot is its own scope: its tags are deduplicated only among
 * themselves, never dropped because the other slot or the outer tags hold the same tag, so two characters
 * who share a tag both keep it. The outer tags (typed, preset, groups, content level) are deduplicated among
 * themselves only.
 */
export function composeTags(
  characters: CharacterSlot[],
  formText: string,
  presetTags: string[],
  groupTags: string[],
  ratingTags: string[],
): string {
  const { tokens, markerIndex } = splitAtMarker(formText);
  const outer = uniqueItems([
    ...tokens,
    ...[...presetTags, ...groupTags, ...ratingTags].filter((tag) => !isCharactersMarker(tag)).map((tag) => tag.trim()),
  ]);
  // The kept outer items keep their order, so those typed before the marker come first.
  const keptBeforeMarker = markerIndex === null ? 0 : uniqueItems(tokens.slice(0, markerIndex)).length;
  const characterTokens = characters.flatMap((slot) => weightedTagGroup(uniqueItems(slotTags(slot)), slot.weight));
  const ordered = markerIndex === null
    ? [...characterTokens, ...outer]
    : [...outer.slice(0, keptBeforeMarker), ...characterTokens, ...outer.slice(keptBeforeMarker)];
  return ordered.join(", ");
}

/** Each slot's region prompt: its own tags once each, whatever the typed prompt or the other slot holds. */
export function composeRegionParts(characters: CharacterSlot[]): string[] {
  return characters.map((slot) => weightedTagGroup(uniqueItems(slotTags(slot)), slot.weight).join(", "));
}
