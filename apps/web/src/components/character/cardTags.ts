import { splitAtMarker } from "../jobs/promptMarker";

const COUNT = "(?:solo|\\d+\\+?(?:girl|girls|boy|boys|other|others)|multiple (?:girls|boys|others))";
// A bare count tag, or one wrapped on its own in weight syntax such as (1girl:1.2).
const COUNT_TAG = new RegExp(`^(?:${COUNT}|\\(\\s*${COUNT}\\s*(?::\\s*\\d*\\.?\\d+)?\\s*\\))$`, "i");

/** True for a tag that counts the people in the picture, such as 1girl, 2girls, 1boy or solo, also when weighted on its own. */
export function isCountTag(tag: string): boolean {
  return COUNT_TAG.test(tag.trim());
}

/**
 * The part of a Prompt that a new character card starts with: its tags without count tags and the
 * character marker, so cards stay combinable. A Prompt with nothing to drop comes back unchanged.
 */
export function appearanceTagsFromPrompt(prompt: string): string {
  const { tokens, markerIndex } = splitAtMarker(prompt);
  const kept = tokens.filter((tag) => !isCountTag(tag));
  return markerIndex === null && kept.length === tokens.length ? prompt : kept.join(", ");
}
