import { describe, expect, it } from "vitest";
import { appearanceTagsFromPrompt, isCountTag } from "./cardTags";

describe("tags a new character card starts with", () => {
  it("recognises count tags and nothing that merely contains one", () => {
    for (const tag of ["1girl", "2girls", "6+girls", "1boy", "3boys", "1other", "2others", "solo", " Solo ", "multiple girls", "Multiple Boys", "multiple others", "(1girl:1.2)", "( solo : .8 )", "(2girls)"]) {
      expect(isCountTag(tag), tag).toBe(true);
    }
    for (const tag of ["silver hair", "girl", "1girl in a dress", "(1girl", "silver hair:1.2)", "(1girl:high)", "solo focus", "boy", "girls"]) {
      expect(isCountTag(tag), tag).toBe(false);
    }
  });

  it("drops count tags and the character marker and keeps the rest in order", () => {
    expect(appearanceTagsFromPrompt("1girl, solo, silver hair, {characters}, blue eyes")).toBe("silver hair, blue eyes");
    expect(appearanceTagsFromPrompt("2girls, {Characters}, maid")).toBe("maid");
    expect(appearanceTagsFromPrompt("1girl")).toBe("");
    expect(appearanceTagsFromPrompt("silver hair, {characters}, maid")).toBe("silver hair, maid");
    expect(appearanceTagsFromPrompt("(1girl:1.2), silver hair")).toBe("silver hair");
  });

  it("returns a Prompt with nothing to drop exactly as it was typed", () => {
    expect(appearanceTagsFromPrompt("cat ears,\n  maid")).toBe("cat ears,\n  maid");
    expect(appearanceTagsFromPrompt("A little witch with silver hair")).toBe("A little witch with silver hair");
    expect(appearanceTagsFromPrompt("(1girl, silver hair:1.2), maid")).toBe("(1girl, silver hair:1.2), maid");
    expect(appearanceTagsFromPrompt("")).toBe("");
  });
});
