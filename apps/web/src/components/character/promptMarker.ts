// Moved to jobs/, which reads recorded prompts with it; kept so promptMarker.test.ts, which intent/character-web.md
// cites by this path, still imports from here.
export { CHARACTERS_MARKER, isCharactersMarker, splitAtMarker, splitPromptItems, splitPromptSegments } from "../jobs/promptMarker";
