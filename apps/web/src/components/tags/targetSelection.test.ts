import { describe, expect, it } from "vitest";
import {
  countSelected,
  resolveSlotGroups,
  splitIds,
  viewIds,
  type SelectionLists,
} from "./targetSelection";

const entry = (id: string, kind: "style" | "negative" = "style") => ({
  id,
  name: `Name ${id}`,
  kind,
  tags: [`${id} tag`],
});
const entries = [entry("outfit-1"), entry("outfit-2"), entry("pose-1"), entry("bad-hands", "negative"), entry("blurry", "negative")];
const lists = (shared: string[], slots: Record<string, string[]> = {}): SelectionLists => ({ shared, slots });

describe("tag group selection by target", () => {
  it("shows the shared list as it is and gives a slot its own ids plus the shared negatives", () => {
    const current = lists(["outfit-1", "bad-hands", "gone"], { a: ["pose-1"] });

    expect(viewIds(current, entries, null)).toEqual(["outfit-1", "bad-hands", "gone"]);
    expect(viewIds(current, entries, "a")).toEqual(["pose-1", "bad-hands"]);
    expect(viewIds(current, entries, "b")).toEqual(["bad-hands"]);
  });

  it("replaces the shared list wholesale when the shared prompt is the target", () => {
    const next = splitIds(lists(["outfit-1", "gone"], { a: ["pose-1"] }), entries, null, ["outfit-2", "gone"]);

    expect(next).toEqual(lists(["outfit-2", "gone"], { a: ["pose-1"] }));
  });

  it("writes a slot's style ids to that slot and keeps every shared style id", () => {
    const current = lists(["outfit-1", "bad-hands"], { b: ["outfit-2"] });
    const next = splitIds(current, entries, "a", ["pose-1", "bad-hands", "blurry"]);

    expect(next.slots).toEqual({ a: ["pose-1"], b: ["outfit-2"] });
    expect(next.shared).toEqual(["outfit-1", "bad-hands", "blurry"]);
  });

  it("removes a shared negative when the slot view deselects it", () => {
    const next = splitIds(lists(["bad-hands", "blurry"]), entries, "a", ["blurry"]);

    expect(next.shared).toEqual(["blurry"]);
  });

  it("keeps ids whose entries are not loaded in the list they came from", () => {
    const current = lists(["restored-shared", "outfit-1"], { a: ["restored-slot"] });
    const next = splitIds(current, [], "a", ["restored-slot", "pose-1"]);

    expect(next.shared).toEqual(["restored-shared", "outfit-1"]);
    expect(next.slots["a"]).toEqual(["restored-slot", "pose-1"]);
  });

  it("clears only the view when the selector clears its selection", () => {
    const current = lists(["outfit-1", "bad-hands"], { a: ["pose-1"] });

    expect(splitIds(current, entries, "a", [])).toEqual(lists(["outfit-1"], { a: [] }));
  });

  it("lists each id once even when a slot id has become negative", () => {
    const current = lists(["bad-hands"], { a: ["bad-hands"] });

    expect(viewIds(current, entries, "a")).toEqual(["bad-hands"]);
    expect(splitIds(current, entries, "a", ["bad-hands"])).toEqual(lists(["bad-hands"], { a: [] }));
  });

  it("resolves a slot's groups to loaded Style entries in list order", () => {
    const resolved = resolveSlotGroups(["pose-1", "outfit-1", "bad-hands", "deleted"], entries);

    expect(resolved).toEqual([
      { id: "outfit-1", name: "Name outfit-1", kind: "style", tags: ["outfit-1 tag"] },
      { id: "pose-1", name: "Name pose-1", kind: "style", tags: ["pose-1 tag"] },
    ]);
    expect(resolveSlotGroups([], entries)).toEqual([]);
  });

  it("counts the shared ids and the ids of cards that are in a slot", () => {
    const current = lists(["outfit-1", "bad-hands"], { a: ["pose-1"], b: ["outfit-2", "outfit-1"], gone: ["pose-1"] });

    expect(countSelected(current, [])).toBe(2);
    expect(countSelected(current, ["a"])).toBe(3);
    expect(countSelected(current, ["a", "b"])).toBe(5);
  });

  it("counts only ids that match a loaded group when the known ids are given", () => {
    const current = lists(["outfit-1", "deleted-group"], { a: ["pose-1", "deleted-pose"] });
    const known = new Set(["outfit-1", "pose-1"]);

    expect(countSelected(current, ["a"], known)).toBe(2);
    expect(countSelected(current, ["a"])).toBe(4);
  });
});
