import { describe, expect, it } from "vitest";
import type { PromptModule, TagGroup } from "../../api/client";
import {
  databaseGroupEntry,
  deselectPromptEntry,
  entryGroupName,
  entryName,
  filterPromptEntries,
  mergePromptEntries,
  organizePromptEntries,
  promptEntryGroupKey,
  promptEntryKey,
  promptEntrySearchIndex,
  restorePromptEntryIds,
  searchPromptEntries,
  selectPromptEntry,
} from "./promptPackEntries";

const timestamp = "2026-01-01T00:00:00Z";

function databaseGroup(overrides: Partial<TagGroup> & Pick<TagGroup, "id">): TagGroup {
  return {
    id: overrides.id,
    name: overrides.name ?? overrides.id,
    kind: overrides.kind ?? "style",
    category: overrides.category ?? "scene",
    group: overrides.group ?? "", description: "",
    tags: overrides.tags ?? ["clear weather"],
    created_at: timestamp,
    updated_at: timestamp,
  };
}

function moduleEntry(overrides: Partial<PromptModule> & Pick<PromptModule, "id">): PromptModule {
  return {
    id: overrides.id,
    name: overrides.name ?? overrides.id,
    label: overrides.label ?? "",
    group_label: overrides.group_label ?? "",
    description: overrides.description ?? "",
    kind: overrides.kind ?? "style",
    category: overrides.category ?? "scene",
    group: overrides.group ?? "Light rain",
    pick: overrides.pick === undefined ? "one" : overrides.pick,
    pack: overrides.pack ?? "weather-set",
    pack_title: overrides.pack_title ?? "Weather notes",
    tags: overrides.tags ?? ["light rain"],
    source: "pack",
  };
}

function entries(modules: PromptModule[], groups: TagGroup[] = []) {
  return mergePromptEntries(groups, modules);
}

describe("prompt pack entry mapping and selection", () => {
  it("maps both sources into entries without losing their ids, groups, tags, or polarity", () => {
    const db = databaseGroup({ id: "db-1", group: "Orchard", tags: ["pear"] });
    const pack = moduleEntry({
      id: "pack:weather-set:rain-01",
      name: "Rain coat",
      group: "Outer layers",
      kind: "negative",
      category: "outfit",
      pick: "many",
      tags: ["rain coat", "waterproof hem"],
    });
    const [mappedDb, mappedPack] = mergePromptEntries([db], [pack]);

    expect(mappedDb).toMatchObject({ id: "db-1", source: "db", group: "Orchard", tags: ["pear"], pick: null });
    expect(mappedDb?.databaseGroup).toBe(db);
    expect(mappedPack).toMatchObject({
      id: "pack:weather-set:rain-01",
      name: "Rain coat",
      kind: "negative",
      category: "outfit",
      group: "Outer layers",
      tags: ["rain coat", "waterproof hem"],
      source: "pack",
      pack: "weather-set",
      packTitle: "Weather notes",
      pick: "many",
      databaseGroup: null,
    });
  });

  it("pick one evicts only selected entries from the same pack group and polarity", () => {
    const current = entries([
      moduleEntry({ id: "pack:weather-set:coat", group: "Outer layers" }),
      moduleEntry({ id: "pack:weather-set:scarf", group: "Outer layers" }),
      moduleEntry({ id: "pack:weather-set:hat", group: "Headwear" }),
      moduleEntry({ id: "pack:camera-set:coat", pack: "camera-set", group: "Outer layers" }),
      moduleEntry({ id: "pack:weather-set:neg", group: "Outer layers", kind: "negative" }),
    ]);

    expect(selectPromptEntry(
      ["pack:weather-set:coat", "pack:weather-set:hat", "pack:camera-set:coat", "pack:weather-set:neg"],
      current[1]!,
      current,
      () => true,
    )).toEqual(["pack:weather-set:hat", "pack:camera-set:coat", "pack:weather-set:neg", "pack:weather-set:scarf"]);
  });

  it("many never evicts and explicit pack rules stay outside the category rule", () => {
    const db = databaseGroup({ id: "db-scene" });
    const current = entries([
      moduleEntry({ id: "pack:weather-set:many", pick: "many" }),
      moduleEntry({ id: "pack:weather-set:one", group: "Other", pick: "one" }),
      moduleEntry({ id: "pack:weather-set:null", group: "Loose", pick: null }),
    ], [db]);

    expect(selectPromptEntry(["db-scene"], current[1]!, current, () => true))
      .toEqual(["db-scene", "pack:weather-set:many"]);
    expect(selectPromptEntry(["db-scene", "pack:weather-set:many"], current[2]!, current, () => true))
      .toEqual(["db-scene", "pack:weather-set:many", "pack:weather-set:one"]);
    expect(selectPromptEntry(["pack:weather-set:one"], current[0]!, current, () => true))
      .toEqual(["pack:weather-set:one", "db-scene"]);
    expect(selectPromptEntry(["db-scene", "pack:weather-set:many"], current[3]!, current, () => true))
      .toEqual(["pack:weather-set:many", "pack:weather-set:null"]);
  });

  it("keeps database and null-pick entries together under the category-wide rule", () => {
    const current = entries([
      moduleEntry({ id: "pack:weather-set:null-a", group: "", pick: null }),
      moduleEntry({ id: "pack:weather-set:null-b", group: "", pick: null, category: " Scene " }),
    ], [databaseGroup({ id: "db-a" }), databaseGroup({ id: "db-b", category: "Scene" })]);
    const selected = ["db-a", "pack:weather-set:null-a"];

    expect(selectPromptEntry(selected, current[3]!, current, () => true))
      .toEqual(["pack:weather-set:null-b"]);
    expect(selectPromptEntry(["db-a", "db-b"], current[2]!, current, () => true))
      .toEqual(["pack:weather-set:null-a"]);
  });

  it("a stackable entry keeps the other selected entries of its own group", () => {
    const current = entries([
      moduleEntry({ id: "pack:weather-set:stack-a", group: "Stack", pick: "many" }),
      moduleEntry({ id: "pack:weather-set:stack-b", group: "Stack", pick: "many" }),
    ]);

    expect(selectPromptEntry(["pack:weather-set:stack-a"], current[1]!, current, () => true))
      .toEqual(["pack:weather-set:stack-a", "pack:weather-set:stack-b"]);
  });

  it("the category-wide rule never reaches across polarity", () => {
    const current = entries([], [
      databaseGroup({ id: "db-style-a" }),
      databaseGroup({ id: "db-negative", kind: "negative" }),
      databaseGroup({ id: "db-style-b" }),
    ]);

    expect(selectPromptEntry(["db-style-a", "db-negative"], current[2]!, current, () => true))
      .toEqual(["db-negative", "db-style-b"]);
  });

  it("keys a group by source, pack, polarity and name", () => {
    const current = entries([
      moduleEntry({ id: "pack:weather-set:a", group: "Same" }),
      moduleEntry({ id: "pack:weather-set:b", group: "Same" }),
      moduleEntry({ id: "pack:camera-set:a", pack: "camera-set", group: "Same" }),
      moduleEntry({ id: "pack:weather-set:n", group: "Same", kind: "negative" }),
    ], [
      databaseGroup({ id: "db-same", group: "Same" }),
      databaseGroup({ id: "db-same-negative", group: "Same", kind: "negative" }),
    ]);
    const keys = current.map(promptEntryGroupKey);

    expect(keys[2]).toBe(keys[3]);
    expect(new Set(keys).size).toBe(5);
  });

  it("restores ids without applying click rules and deselects only the requested entry", () => {
    const recorded = ["db-a", "pack:weather-set:coat", "pack:weather-set:scarf"];
    expect(restorePromptEntryIds(recorded)).toEqual(recorded);
    expect(restorePromptEntryIds(recorded)).not.toBe(recorded);
    expect(deselectPromptEntry(recorded, "pack:weather-set:coat"))
      .toEqual(["db-a", "pack:weather-set:scarf"]);
    expect(deselectPromptEntry(recorded, "not-recorded")).toEqual(recorded);

    const emptyGroup = databaseGroupEntry(databaseGroup({ id: "db-empty-group", group: "" }));
    expect(emptyGroup.group).toBe("");
    expect(promptEntryGroupKey(emptyGroup)).toBeNull();
    expect(selectPromptEntry(["db-a"], emptyGroup, [databaseGroupEntry(databaseGroup({ id: "db-a" })), emptyGroup], () => true))
      .toEqual(["db-empty-group"]);
  });

  it("filters by group, description, and pack title", () => {
    const current = entries([
      moduleEntry({ id: "pack:weather-set:rain", group: "Rain layers", description: "Warm woven lining" }),
      moduleEntry({ id: "pack:weather-set:fruit", group: "Orchard", pack_title: "Fruit colors" }),
    ]);
    expect(filterPromptEntries(current, "woven", []).map((entry) => entry.id)).toEqual(["pack:weather-set:rain"]);
    expect(filterPromptEntries(current, "rain layers", []).map((entry) => entry.id)).toEqual(["pack:weather-set:rain"]);
    expect(filterPromptEntries(current, "fruit colors", []).map((entry) => entry.id)).toEqual(["pack:weather-set:fruit"]);
  });

  it("organizes entries into categories in assembly order, unknown ones last and alphabetical", () => {
    const current = entries([
      moduleEntry({ id: "pack:s:zeta", category: "zeta" }),
      moduleEntry({ id: "pack:s:scene", category: "scene" }),
      moduleEntry({ id: "pack:s:alpha", category: "Alpha" }),
      moduleEntry({ id: "pack:s:pose", category: " Pose " }),
      moduleEntry({ id: "pack:s:anatomy", category: "anatomy" }),
      moduleEntry({ id: "pack:s:art", category: "Art style" }),
    ]);

    expect(organizePromptEntries(current).map((section) => section.key))
      .toEqual(["anatomy", "pose", "scene", "art style", "alpha", "zeta"]);
  });

  it("keeps ungrouped entries and groups inside their own category section", () => {
    const current = entries([
      moduleEntry({ id: "pack:s:one", group: "Same", category: "outfit" }),
      moduleEntry({ id: "pack:s:two", group: "Same", category: "outfit" }),
      moduleEntry({ id: "pack:s:other", group: "Same", category: "scene" }),
    ], [
      databaseGroup({ id: "db-loose", category: "Outfit" }),
      databaseGroup({ id: "db-grouped", category: "scene", group: "Places" }),
    ]);
    const [outfit, scene] = organizePromptEntries(current);

    expect(outfit).toMatchObject({ key: "outfit", count: 3 });
    expect(outfit?.ungrouped.map((entry) => entry.id)).toEqual(["db-loose"]);
    expect(outfit?.groups.map((group) => group.entries.map((entry) => entry.id))).toEqual([["pack:s:one", "pack:s:two"]]);
    expect(scene).toMatchObject({ key: "scene", count: 2 });
    expect(scene?.ungrouped).toEqual([]);
    expect(scene?.groups.map((group) => [group.name, group.entries.map((entry) => entry.id)])).toEqual([
      ["Places", ["db-grouped"]],
      ["Same", ["pack:s:other"]],
    ]);
  });

  it("keeps the heading and the readable label apart and shows the label first", () => {
    const [pack, plain] = entries([
      moduleEntry({ id: "pack:weather-set:a", name: "Heading text", label: "Plain name", group: "Group heading", group_label: "Plain group" }),
      moduleEntry({ id: "pack:weather-set:b", name: "Only heading", group: "Only group heading" }),
    ]);
    const db = databaseGroupEntry(databaseGroup({ id: "db-a", name: "Stored name", group: "Stored group" }));

    expect(pack).toMatchObject({ name: "Heading text", label: "Plain name", group: "Group heading", groupLabel: "Plain group" });
    expect([entryName(pack!), entryGroupName(pack!)]).toEqual(["Plain name", "Plain group"]);
    expect([entryName(plain!), entryGroupName(plain!)]).toEqual(["Only heading", "Only group heading"]);
    expect([db.label, db.groupLabel, entryName(db), entryGroupName(db)]).toEqual(["", "", "Stored name", "Stored group"]);
  });

  it("filters by the heading, the label, the group heading and the group label", () => {
    const current = entries([
      moduleEntry({ id: "pack:weather-set:a", name: "Heading text", label: "Plain name", group: "Group heading", group_label: "Plain group" }),
      moduleEntry({ id: "pack:weather-set:b", name: "Other", group: "Elsewhere" }),
    ]);
    for (const text of ["heading text", "plain name", "group heading", "plain group"]) {
      expect(filterPromptEntries(current, text, []).map((entry) => entry.id), text).toEqual(["pack:weather-set:a"]);
    }
  });
});

describe("prompt entry search", () => {
  const found = (current: ReturnType<typeof entries>, query: string, limit = 50) =>
    searchPromptEntries(promptEntrySearchIndex(current), query, limit);
  const ids = (current: ReturnType<typeof entries>, query: string) => found(current, query).entries.map((entry) => entry.id);

  it("finds an entry by its key, its label, its heading without a label, its group label and a database group's name, but not by a tag", () => {
    const current = entries(
      [
        moduleEntry({ id: "pack:sd-xl-prompt:framing.close_up", pack: "sd-xl-prompt", name: "特寫", label: "Close-up shot", group: "framing", group_label: "Camera framing", tags: ["close-up", "bokeh"] }),
        moduleEntry({ id: "pack:sd-xl-prompt:light.rim", pack: "sd-xl-prompt", name: "輪廓光", group: "light", tags: ["rim light"] }),
        moduleEntry({ id: "pack:sd-xl-prompt:mood.cafe", pack: "sd-xl-prompt", name: "咖啡館", label: "Café corner", group: "mood", tags: ["cafe"] }),
      ],
      [databaseGroup({ id: "db-orchard", name: "Orchard notes", tags: ["pear trees"] })],
    );

    expect(promptEntryKey(current[1]!)).toBe("framing.close_up");
    expect(promptEntryKey(current[0]!)).toBe("");
    expect(ids(current, "framing.close")).toEqual(["pack:sd-xl-prompt:framing.close_up"]);
    expect(ids(current, "  CLOSE-UP SHOT ")).toEqual(["pack:sd-xl-prompt:framing.close_up"]);
    expect(ids(current, "特寫")).toEqual(["pack:sd-xl-prompt:framing.close_up"]);
    expect(ids(current, "輪廓")).toEqual(["pack:sd-xl-prompt:light.rim"]);
    expect(ids(current, "camera fram")).toEqual(["pack:sd-xl-prompt:framing.close_up"]);
    expect(ids(current, "orchard")).toEqual(["db-orchard"]);
    // The label holds a decomposed é; the query holds the composed one.
    expect(ids(current, "Café")).toEqual(["pack:sd-xl-prompt:mood.cafe"]);
    // Tags are the tree filter's to match.
    expect(ids(current, "bokeh")).toEqual([]);
    expect(ids(current, "pear")).toEqual([]);
    expect(found(current, "   ")).toEqual({ entries: [], total: 0 });
  });

  it("ranks an exact match before a prefix and a prefix before a substring, then Style before Negative, category order and name", () => {
    const current = entries([
      moduleEntry({ id: "pack:p:soft-rim", pack: "p", name: "Soft rim", category: "lighting", group: "a" }),
      moduleEntry({ id: "pack:p:rim-light", pack: "p", name: "Rim light", category: "lighting", group: "a" }),
      moduleEntry({ id: "pack:p:neg-rim", pack: "p", name: "Rim", kind: "negative", category: "composition", group: "a" }),
      moduleEntry({ id: "pack:p:lit-rim", pack: "p", name: "Rim", category: "lighting", group: "a" }),
      moduleEntry({ id: "pack:p:comp-rim", pack: "p", name: "Rim", category: "composition", group: "a" }),
      moduleEntry({ id: "pack:p:rim", pack: "p", name: "Edge", category: "lighting", group: "a" }),
      moduleEntry({ id: "pack:p:other", pack: "p", name: "Other", category: "lighting", group: "rim set" }),
      moduleEntry({ id: "pack:p:prim", pack: "p", name: "Prim", category: "lighting", group: "a" }),
      moduleEntry({ id: "pack:p:rimmed", pack: "p", name: "Banded", label: "Rimmed", category: "lighting", group: "a" }),
    ]);

    expect(ids(current, "rim")).toEqual([
      // Exact on the label, the heading or the key.
      "pack:p:comp-rim", "pack:p:rim", "pack:p:lit-rim", "pack:p:neg-rim",
      // Prefix.
      "pack:p:rim-light", "pack:p:rimmed",
      // Substring.
      "pack:p:prim", "pack:p:soft-rim",
      // The group alone.
      "pack:p:other",
    ]);
  });

  it("returns at most the limit and the number found", () => {
    const current = entries(Array.from({ length: 60 }, (_, index) => moduleEntry({ id: `pack:p:look-${index}`, pack: "p", name: `Look ${String(index).padStart(2, "0")}` })));
    const result = found(current, "look", 50);
    expect(result.total).toBe(60);
    expect(result.entries).toHaveLength(50);
    expect(result.entries[0]?.id).toBe("pack:p:look-0");
  });

  it("orders names that differ by a number by its value", () => {
    const current = entries(["Look 231", "Look 27", "Look 3"].map((name, index) => moduleEntry({ id: `pack:p:item-${index}`, pack: "p", name })));
    expect(found(current, "look").entries.map((entry) => entry.name)).toEqual(["Look 3", "Look 27", "Look 231"]);
  });
});
