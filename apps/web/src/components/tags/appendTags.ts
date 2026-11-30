import { splitPromptItems } from "../character/promptMarker";

/** Appends tags the prompt does not hold yet, ignoring case; a bracketed group in the prompt is one tag. */
export function appendTags(currentPrompt: string, newTags: string[]): string {
  const existingTokens = splitPromptItems(currentPrompt);
  const existingSet = new Set(existingTokens.map((token) => token.toLowerCase()));
  const toAdd: string[] = [];
  for (const raw of newTags) {
    const trimmed = raw.trim();
    if (trimmed && !existingSet.has(trimmed.toLowerCase())) {
      existingSet.add(trimmed.toLowerCase());
      toAdd.push(trimmed);
    }
  }
  if (toAdd.length === 0) return currentPrompt;
  const trimmedPrompt = currentPrompt.trim();
  if (!trimmedPrompt) return toAdd.join(", ");
  return trimmedPrompt.endsWith(",")
    ? `${trimmedPrompt} ${toAdd.join(", ")}`
    : `${trimmedPrompt}, ${toAdd.join(", ")}`;
}
