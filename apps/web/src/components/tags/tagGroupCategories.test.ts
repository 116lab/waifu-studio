import { describe, expect, it, vi } from "vitest";
import { createTranslator } from "../../i18n/translate";
import {
  categoryColor,
  categoryKey,
  categoryRank,
  categoryTitle,
  compareCategories,
  defaultPickOne,
  loadPickOne,
  PICK_ONE_STORAGE_KEY,
  resolveCategory,
  savePickOne,
  selectGroup,
  STANDARD_CATEGORIES,
} from "./tagGroupCategories";
import { categoriesForGroups } from "./TagGroupFilters";

function memoryStorage(initial: string | null = null) {
  let value = initial;
  return {
    getItem: vi.fn(() => value),
    setItem: vi.fn((_key: string, next: string) => { value = next; }),
    value: () => value,
  };
}

describe("tag group categories", () => {
  it("uses one normalized identity rule and resolves standard and in-use names", () => {
    expect(categoryKey("  OUTFIT  ")).toBe("outfit");
    expect(categoryKey("e\u0301tage")).toBe(categoryKey("Étage"));
    expect(resolveCategory("  SCENE ", []).value).toBe("scene");
    expect(resolveCategory("aRt StYlE", []).value).toBe("art_style");
    expect(resolveCategory(" custom room ", ["Custom Room"]).value).toBe("Custom Room");
    expect(resolveCategory("", []).value).toBe("general");
    expect(resolveCategory("😀".repeat(32), []).valid).toBe(true);
    expect(resolveCategory("😀".repeat(33), []).valid).toBe(false);
  });

  it("assigns stable theme colors and excludes red and gray for custom categories", () => {
    expect(categoryColor("Outfit")).toBe(categoryColor("outfit "));
    expect(categoryColor("Weather")).toBe(categoryColor(" weather "));
    expect(categoryColor("Time of day")).toBe(categoryColor("TIME OF DAY"));
    expect(categoryColor("SCENE")).toBe("green");
    for (const category of ["one", "two", "three", "creative", "room", "😀"]) {
      expect(["red", "gray"]).not.toContain(categoryColor(category));
    }
    expect(STANDARD_CATEGORIES.map(({ value }) => value)).toContain("pose");
  });

  it("loads defaults and overrides safely and saves only deviations", () => {
    expect(loadPickOne()).toEqual({ scene: true, outfit: true, pose: true });
    const storage = memoryStorage(JSON.stringify({ v: 1, pickOne: { scene: false, custom: true } }));
    expect(loadPickOne(storage)).toEqual({ scene: false, outfit: true, pose: true, custom: true });
    for (const value of ["{", JSON.stringify({ v: 2, pickOne: { scene: false } }), JSON.stringify({ v: 1, pickOne: { scene: "yes" } })]) {
      expect(loadPickOne(memoryStorage(value))).toEqual(defaultPickOne());
    }
    expect(loadPickOne({ getItem: () => { throw new Error("blocked"); }, setItem: vi.fn() })).toEqual(defaultPickOne());
    const writeFailure = { getItem: vi.fn(() => null), setItem: () => { throw new Error("blocked"); } };
    expect(() => savePickOne(writeFailure, { scene: false, custom: false })).not.toThrow();
    const saved = memoryStorage();
    savePickOne(saved, { scene: true, outfit: true, pose: true, custom: false, enabled: true });
    expect(saved.setItem).toHaveBeenCalledWith(PICK_ONE_STORAGE_KEY, JSON.stringify({ v: 1, pickOne: { enabled: true } }));
  });

  it("applies pick-one only to click selection of the same category key and kind", () => {
    const groups = [
      { id: "scene-a", category: "Scene", kind: "style" },
      { id: "scene-b", category: "scene ", kind: "style" },
      { id: "scene-neg", category: "scene", kind: "negative" },
      { id: "outfit", category: "outfit", kind: "style" },
    ];
    const isPickOne = (category: string) => categoryKey(category) === "scene";
    expect(selectGroup(["scene-a", "scene-neg", "missing"], groups[1]!, groups, isPickOne)).toEqual(["scene-neg", "missing", "scene-b"]);
    expect(selectGroup(["scene-a", "scene-b", "scene-neg"], groups[0]!, groups, isPickOne)).toEqual(["scene-b", "scene-neg"]);
    expect(selectGroup(["scene-a"], groups[3]!, groups, () => false)).toEqual(["scene-a", "outfit"]);
    expect(selectGroup(["scene-a"], groups[3]!, groups, () => true)).toEqual(["scene-a", "outfit"]);
    expect(selectGroup(["scene-a", "missing"], groups[0]!, groups, isPickOne)).toEqual(["missing"]);
  });

  it("ranks categories in assembly order by value or label, with unknown ones last and alphabetical", () => {
    expect(["Scene", "pose", "ANATOMY", "Art style", "zeta", "alpha", "outfit"].sort(compareCategories))
      .toEqual(["ANATOMY", "pose", "outfit", "Scene", "Art style", "alpha", "zeta"]);
    expect(categoryRank("art_style")).toBe(categoryRank("Art style"));
    expect(categoryRank(" Scene ")).toBeLessThan(categoryRank("composition"));
    expect(categoryRank("unlisted")).toBeGreaterThan(categoryRank("general"));
  });

  it("lists the category filter options in assembly order", () => {
    const options = categoriesForGroups([
      { category: "scene" }, { category: "alpha" }, { category: "Pose" }, { category: "scene" }, { category: "outfit" },
    ]);

    expect(options.map((option) => [option.key, option.count])).toEqual([["pose", 1], ["outfit", 1], ["scene", 2], ["alpha", 1]]);
  });

  it("capitalises the first letter of a category heading and leaves other scripts alone", () => {
    const en = createTranslator("en");
    expect(categoryTitle("action", en)).toBe("Action");
    expect(categoryTitle("art_style", en)).toBe("Art style");
    expect(categoryTitle("Scene", en)).toBe("Scene");
    expect(categoryTitle("場景", en)).toBe("場景");
    expect(categoryTitle("somatic", en)).toBe("Somatic");
  });
});
