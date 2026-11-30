import type { Notice } from "../../i18n";
import { splitPromptItems } from "../character/promptMarker";
import { appendTags } from "../tags/appendTags";
import { tagsOrNone } from "./submitHelpers";

/** The api's limits on `style_tags` and `negative_tags` and on a slot's `extra` (JobSettingsBase and JobCharacterTagsSnapshot in apps/api). */
const PLAIN_TAG_COUNT_LIMIT = 128;
const PLAIN_TAG_LENGTH_LIMIT = 128;
const EXTRA_LENGTH_LIMIT = 4096;
/** Pack module ids are `pack:{pack}:{key}`; database group ids are UUIDs. */
export const PACK_ENTRY_ID_PREFIX = "pack:";

/** Python counts code points, so a limit is checked the same way. */
function codePoints(text: string): number {
  return [...text].length;
}

/** What became of each recorded tag of a group given back as plain tags. */
type FallbackOutcome = { added: string[]; present: string[]; tooLong: string[]; full: string[] };

function holds(tags: readonly string[], tag: string): boolean {
  return tags.some((held) => held.trim().toLowerCase() === tag.toLowerCase());
}

/** Appends tags to a plain tag list in place, in order, within the api's limits, skipping tags it already holds, ignoring case. */
export function addToPlainList(list: string[], tags: readonly string[]): FallbackOutcome {
  const outcome: FallbackOutcome = { added: [], present: [], tooLong: [], full: [] };
  for (const raw of tags) {
    const tag = raw.trim();
    if (tag === "") continue;
    if (holds(list, tag)) outcome.present.push(tag);
    else if (codePoints(tag) > PLAIN_TAG_LENGTH_LIMIT) outcome.tooLong.push(tag);
    else if (list.length >= PLAIN_TAG_COUNT_LIMIT) outcome.full.push(tag);
    else {
      list.push(tag);
      outcome.added.push(tag);
    }
  }
  return outcome;
}

/** Appends tags to a slot's extra tags, in order, within the api's limit, skipping tags it already holds, ignoring case. */
export function addToExtra(extra: string, tags: readonly string[]): { value: string; outcome: FallbackOutcome } {
  const outcome: FallbackOutcome = { added: [], present: [], tooLong: [], full: [] };
  let value = extra;
  for (const raw of tags) {
    const tag = raw.trim();
    if (tag === "") continue;
    if (holds(splitPromptItems(value), tag)) {
      outcome.present.push(tag);
      continue;
    }
    const next = appendTags(value, [tag]);
    if (codePoints(next) > EXTRA_LENGTH_LIMIT) {
      outcome.full.push(tag);
      continue;
    }
    value = next;
    outcome.added.push(tag);
  }
  return { value, outcome };
}

/**
 * Says where a group's recorded tags went, which were already there and which were left out and why,
 * or nothing when no tag was left to report, as when every recorded tag was blank.
 */
export function fallbackNotice(destination: "style" | "negative" | "extra", outcome: FallbackOutcome): Notice | null {
  const list = (tags: string[]) => tagsOrNone(tags.join(", "));
  const parts: Notice[] = [];
  if (outcome.present.length > 0) parts.push({ key: "generate.reuse.fallback.present", params: { tags: list(outcome.present) } });
  if (outcome.tooLong.length > 0) {
    parts.push({ key: "generate.reuse.fallback.tooLong", params: { max: String(PLAIN_TAG_LENGTH_LIMIT), tags: list(outcome.tooLong) } });
  }
  if (outcome.full.length > 0) {
    parts.push(destination === "extra"
      ? { key: "generate.reuse.fallback.extraFull", params: { max: String(EXTRA_LENGTH_LIMIT), tags: list(outcome.full) } }
      : { key: "generate.reuse.fallback.full", params: { max: String(PLAIN_TAG_COUNT_LIMIT), tags: list(outcome.full) } });
  }
  // A line only says tags were added back when some were.
  if (outcome.added.length > 0) {
    parts.unshift({ key: `generate.reuse.fallback.${destination}`, params: { tags: list(outcome.added) } });
  }
  if (parts.length === 0) return null;
  return parts.reduce((first, second) => ({ key: "generate.reuse.fallback.joined", params: { first, second } }));
}
