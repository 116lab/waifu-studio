import type { TagAnalysis } from "../../api/client";

/** WD14 tags whose underscores are part of the face they draw, kept as written. */
const KAOMOJI = new Set([
  "0_0", "(o)_(o)", "+_+", "+_-", "._.", "<o>_<o>", "<|>_<|>", "=_=", ">_<", "3_3", "6_9", ">_o",
  "@_@", "^_^", "o_o", "u_u", "x_x", "|_|", "||_||",
]);

/**
 * A WD14 tag as this app's prompts write it: words joined by spaces, as in `long hair`, while a
 * kaomoji such as `^_^` keeps its underscores. Nothing else changes, parentheses included.
 */
export function promptTag(tag: string): string {
  return KAOMOJI.has(tag) ? tag : tag.replaceAll("_", " ");
}

/**
 * A WD14 tag as it is copied into a prompt: written as `promptTag` does, with its parentheses
 * escaped, because ComfyUI reads bare parentheses as weighting; `saber_(fate)` is copied as
 * `saber \(fate\)`, not as `fate` weighted by 1.1.
 */
export function copiedTag(tag: string): string {
  return promptTag(tag).replace(/[()]/g, (bracket) => `\\${bracket}`);
}

/** The character tags, then the general tags, each in score order as shown, as they are copied into a prompt. */
export function promptTags(analysis: TagAnalysis): string[] {
  return [...analysis.character, ...analysis.general].map((item) => copiedTag(item.tag));
}

/** The tags of `promptTags` joined by ", ". */
export function tagsPrompt(analysis: TagAnalysis): string {
  return promptTags(analysis).join(", ");
}

export const RATING_ORDER = ["general", "sensitive", "questionable", "explicit"] as const;
