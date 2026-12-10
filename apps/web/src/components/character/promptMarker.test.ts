import { describe, expect, it } from "vitest";
import { isCharactersMarker, splitAtMarker, splitPromptItems, splitPromptSegments } from "../jobs/promptMarker";

describe("character marker in the prompt", () => {
  it("recognises only a whole item spelled {characters}, ignoring outer spaces and letter case", () => {
    expect(isCharactersMarker("{characters}")).toBe(true);
    expect(isCharactersMarker("  {Characters} ")).toBe(true);
    expect(isCharactersMarker("{ characters }")).toBe(false);
    expect(isCharactersMarker("{characters}x")).toBe(false);
    expect(isCharactersMarker("1girl {characters}")).toBe(false);
    expect(isCharactersMarker("({characters}:1.2)")).toBe(false);
    expect(isCharactersMarker("characters")).toBe(false);
  });

  it("returns the tokens without the marker and the position where the first marker stood", () => {
    expect(splitAtMarker("1girl, solo, {characters}, standing, outdoors"))
      .toEqual({ tokens: ["1girl", "solo", "standing", "outdoors"], markerIndex: 2 });
    expect(splitAtMarker("{characters}, standing")).toEqual({ tokens: ["standing"], markerIndex: 0 });
    expect(splitAtMarker("1girl, {characters}")).toEqual({ tokens: ["1girl"], markerIndex: 1 });
  });

  it("keeps the first marker's position, drops every marker and skips empty items", () => {
    expect(splitAtMarker("a, {characters}, , b, {Characters}, c"))
      .toEqual({ tokens: ["a", "b", "c"], markerIndex: 1 });
    expect(splitAtMarker("{characters}")).toEqual({ tokens: [], markerIndex: 0 });
  });

  it("reports no position when the text has no marker and leaves near misses as tokens", () => {
    expect(splitAtMarker("1girl, standing")).toEqual({ tokens: ["1girl", "standing"], markerIndex: null });
    expect(splitAtMarker("1girl {characters}, standing"))
      .toEqual({ tokens: ["1girl {characters}", "standing"], markerIndex: null });
    expect(splitAtMarker("")).toEqual({ tokens: [], markerIndex: null });
  });

  it("does not split at a comma inside brackets, so a weighted group stays one item", () => {
    expect(splitPromptItems("1girl, (red hair, blue eyes:1.2), [a, b], {c, d}, smile")).toEqual([
      "1girl",
      "(red hair, blue eyes:1.2)",
      "[a, b]",
      "{c, d}",
      "smile",
    ]);
    expect(splitPromptItems("((a, b), c:1.1), d")).toEqual(["((a, b), c:1.1)", "d"]);
    expect(splitPromptItems(String.raw`\(a, b\), c`)).toEqual([String.raw`\(a`, String.raw`b\)`, "c"]);
    expect(splitAtMarker("(x, {characters}), {characters}, y")).toEqual({ tokens: ["(x, {characters})", "y"], markerIndex: 1 });
  });

  it("gives the segments as written at the same commas, so joining them gives the text back", () => {
    const text = "1girl,  (red hair, blue eyes:1.2),, :(, smile ";
    expect(splitPromptSegments(text)).toEqual(["1girl", "  (red hair, blue eyes:1.2)", "", " :(", " smile "]);
    expect(splitPromptSegments(text).join(",")).toBe(text);
  });

  it("treats a bracket that is never closed as text, so it does not swallow the items after it", () => {
    expect(splitAtMarker("a, :(, {characters}, b")).toEqual({ tokens: ["a", ":(", "b"], markerIndex: 2 });
    expect(splitPromptItems("masterpiece, (red hair, {characters}, x")).toEqual(["masterpiece", "(red hair", "{characters}", "x"]);
    expect(splitPromptItems(">:(, (blue eyes, smile:1.1), c")).toEqual([">:(", "(blue eyes, smile:1.1)", "c"]);
  });
});
