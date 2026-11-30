/** A Prompt item that marks where the character slots' tags go among the typed tags. */
export const CHARACTERS_MARKER = "{characters}";

/** True for a whole item that is the marker; surrounding spaces and letter case do not matter. */
export function isCharactersMarker(token: string): boolean {
  return token.trim().toLowerCase() === CHARACTERS_MARKER;
}

/**
 * Splits prompt text at its top-level commas into trimmed, non-empty items. A comma inside brackets,
 * as in `(red hair, blue eyes:1.2)`, `[a, b]` or `{a, b}`, does not split, so a weighted group stays one
 * item; a backslash-escaped character is text. An opening bracket that is never closed, as in the tag `:(`
 * or a bracket left open by mistake, is plain text, so it never swallows the items after it.
 */
export function splitPromptItems(text: string): string[] {
  return splitPromptSegments(text).map((item) => item.trim()).filter((item) => item !== "");
}

/**
 * Splits prompt text at the same top-level commas as {@link splitPromptItems}, keeping each segment as
 * written, spaces and empty segments included, so joining them with "," gives the text back.
 */
export function splitPromptSegments(text: string): string[] {
  const plain = new Set<number>();
  for (;;) {
    const items: string[] = [];
    const open: number[] = [];
    let start = 0;
    for (let index = 0; index < text.length; index += 1) {
      const char = text[index];
      if (char === "\\") {
        index += 1;
      } else if ((char === "(" || char === "[" || char === "{") && !plain.has(index)) {
        open.push(index);
      } else if ((char === ")" || char === "]" || char === "}") && open.length > 0) {
        open.pop();
      } else if (char === "," && open.length === 0) {
        items.push(text.slice(start, index));
        start = index + 1;
      }
    }
    if (open.length > 0) {
      plain.add(open[0]!);
      continue;
    }
    items.push(text.slice(start));
    return items;
  }
}

/**
 * Splits comma-separated text into trimmed, non-empty tokens without the marker, and says at which
 * of those tokens the first marker stood, or null when there was none. Commas inside brackets do not split.
 */
export function splitAtMarker(text: string): { tokens: string[]; markerIndex: number | null } {
  const tokens: string[] = [];
  let markerIndex: number | null = null;
  for (const token of splitPromptItems(text)) {
    if (isCharactersMarker(token)) {
      markerIndex ??= tokens.length;
      continue;
    }
    tokens.push(token);
  }
  return { tokens, markerIndex };
}
