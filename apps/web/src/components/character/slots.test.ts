import { describe, expect, it } from "vitest";
import type { CharacterCard } from "../../api/client";
import {
  characterLabel,
  newDraftCharacter,
  normalizeCharacterWeight,
  slotSnapshot,
  slotTags,
  weightedTagGroup,
} from "./slots";
import { UNSAVED_CHARACTER_LABEL } from "../jobs/unsavedCharacter";

describe("character slot tags", () => {
  const card = { prompt_tags: "silver hair, blue eyes" } as CharacterCard;
  const group = (tags: string[]) => ({ id: "g", name: "G", kind: "style" as const, tags });

  it("puts the card tags first, then the extra tags, then the tags of the slot's groups", () => {
    expect(slotTags({ card, extra: "sitting, smile", groups: [group(["white shirt", "necktie"]), group(["from side"])] }))
      .toEqual(["silver hair", "blue eyes", "sitting", "smile", "white shirt", "necktie", "from side"]);
  });

  it("drops the Prompt marker wherever it came from, including a card made from the Prompt", () => {
    const marked = { prompt_tags: "1girl, {characters}, silver hair" } as CharacterCard;
    expect(slotTags({ card: marked, extra: " {Characters} , smile", groups: [group(["{characters}", "hat"])] }))
      .toEqual(["1girl", "silver hair", "smile", "hat"]);
  });

  it("passes on a card's tags that the palette no longer offers, as they are stored", () => {
    const old = { prompt_tags: "1girl, messy hair, (witch hat:1.2), collar, empty eyes, surgical mask, very long braid" } as CharacterCard;
    expect(slotTags({ card: old, extra: "smile", groups: [] }))
      .toEqual(["1girl", "messy hair", "(witch hat:1.2)", "collar", "empty eyes", "surgical mask", "very long braid", "smile"]);
  });

  it("trims tags, drops empty ones and changes nothing when the slot has no groups", () => {
    expect(slotTags({ card, extra: " , sitting ,", groups: [] })).toEqual(["silver hair", "blue eyes", "sitting"]);
    expect(slotTags({ card, extra: "", groups: [group([" ", " hat "])] })).toEqual(["silver hair", "blue eyes", "hat"]);
  });
});

describe("character slot weights", () => {
  it("wraps a slot's tags as one weighted group and leaves a weight of 1 alone", () => {
    expect(weightedTagGroup(["silver hair", "blue eyes"], 1.2)).toEqual(["(silver hair, blue eyes:1.2)"]);
    expect(weightedTagGroup(["silver hair", "blue eyes"], 0.85)).toEqual(["(silver hair, blue eyes:0.85)"]);
    expect(weightedTagGroup(["silver hair", "blue eyes"], 1)).toEqual(["silver hair", "blue eyes"]);
    expect(weightedTagGroup([], 1.3)).toEqual([]);
  });

  it("accepts numbers and half-typed text, rounds to hundredths and clamps to 0.5 through 1.5", () => {
    expect(normalizeCharacterWeight(1.2)).toBe(1.2);
    expect(normalizeCharacterWeight("1.25")).toBe(1.25);
    expect(normalizeCharacterWeight(1.234)).toBe(1.23);
    expect(normalizeCharacterWeight(3)).toBe(1.5);
    expect(normalizeCharacterWeight("0.1")).toBe(0.5);
    expect(normalizeCharacterWeight("")).toBe(1);
    expect(normalizeCharacterWeight("1.")).toBe(1);
    expect(normalizeCharacterWeight("abc")).toBe(1);
    expect(normalizeCharacterWeight(undefined)).toBe(1);
  });
});

describe("unsaved characters in a slot", () => {
  it("records a draft like a card with a draft flag and its label, and leaves the flag off a card", () => {
    const draft = newDraftCharacter("draft-1", "", "pink hair");
    expect(slotSnapshot({ card: draft, weight: 1.2, extra: "sitting", groups: [], draft: true })).toEqual({
      id: "draft-1",
      name: UNSAVED_CHARACTER_LABEL,
      tags: "pink hair",
      weight: 1.2,
      extra: "sitting",
      draft: true,
    });
    expect(slotSnapshot({ card: newDraftCharacter("draft-2", "Mio"), weight: 1, extra: "", groups: [], draft: true }).name).toBe("Mio");
    const card = { ...newDraftCharacter("card-1", "Saved", "maid"), created_at: "2026-01-01T00:00:00Z" };
    expect(slotSnapshot({ card, weight: 1, extra: "", groups: [] })).not.toHaveProperty("draft");
  });

  it("starts a draft with no album, model or seed and names an unnamed one Unsaved character", () => {
    const draft = newDraftCharacter("draft-1");
    expect([draft.album_id, draft.preset, draft.seed, draft.prompt_tags]).toEqual([null, null, null, ""]);
    expect(characterLabel(draft)).toBe("Unsaved character");
    expect(characterLabel({ name: "  " })).toBe("Unsaved character");
    expect(characterLabel({ name: "Mio" })).toBe("Mio");
  });

  it("keeps a card's bracketed group as one tag", () => {
    const card = { ...newDraftCharacter("c1", "Mio", "1girl, (red hair, blue eyes:1.2), smile") };
    expect(slotTags({ card, extra: "(cat ears, tail:0.9)", groups: [] })).toEqual([
      "1girl",
      "(red hair, blue eyes:1.2)",
      "smile",
      "(cat ears, tail:0.9)",
    ]);
  });
});
