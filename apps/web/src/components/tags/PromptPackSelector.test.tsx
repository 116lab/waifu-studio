import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AppProviders } from "../../theme";
import type { PromptModule, TagGroup } from "../../api/client";
import { TagGroupSelector } from "./TagGroupSelector";
import { mergePromptEntries, type PromptEntry } from "./promptPackEntries";

Object.defineProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT", { configurable: true, value: true });

const timestamp = "2026-01-01T00:00:00Z";
const databaseGroups: TagGroup[] = [
  { id: "db-orchard", name: "Orchard notes", kind: "style", category: "scene", group: "", description: "", tags: ["pear trees"], created_at: timestamp, updated_at: timestamp },
  { id: "db-weather", name: "Cloud cover", kind: "style", category: "scene", group: "Sky", description: "", tags: ["cloudy sky"], created_at: timestamp, updated_at: timestamp },
];

function packModule(overrides: Partial<PromptModule> & Pick<PromptModule, "id">): PromptModule {
  return {
    id: overrides.id,
    name: overrides.name ?? overrides.id,
    label: overrides.label ?? "",
    group_label: overrides.group_label ?? "",
    description: overrides.description ?? "",
    kind: overrides.kind ?? "style",
    category: overrides.category ?? "outfit",
    group: overrides.group ?? "Outer layers",
    pick: overrides.pick === undefined ? "one" : overrides.pick,
    pack: overrides.pack ?? "garment-notes",
    pack_title: overrides.pack_title ?? "Garment notes",
    tags: overrides.tags ?? ["woven coat"],
    source: "pack",
  };
}

const modules: PromptModule[] = [
  packModule({ id: "pack:garment-notes:coat", name: "Warm coat", description: "woven lining" }),
  packModule({ id: "pack:garment-notes:scarf", name: "Light scarf" }),
  packModule({ id: "pack:garment-notes:camera", name: "Side view", group: "Camera angles", pick: "many", category: "composition" }),
  packModule({ id: "pack:weather-notes:orchard", name: "Fruit colors", group: "Orchard", pack: "weather-notes", pack_title: "Weather and fruit", pick: "many", category: "lighting" }),
];

function response(body: unknown, status = 200): Response {
  return { ok: status >= 200 && status < 300, status, json: async () => body } as Response;
}

let root: Root;
let container: HTMLDivElement;
let groups: TagGroup[];
let fetchMock: ReturnType<typeof vi.fn<typeof fetch>>;
let failNextCreate = false;

function Harness({
  entries,
  selected = [],
}: {
  entries: PromptEntry[];
  selected?: string[];
}) {
  const [ids, setIds] = useState(selected);
  return <TagGroupSelector selectedIds={ids} onSelectedIdsChange={setIds} initialEntries={entries} defaultOpened />;
}

async function render(entries = mergePromptEntries(databaseGroups, modules), selected: string[] = []) {
  await act(async () => {
    root.render(<AppProviders><Harness entries={entries} selected={selected} /></AppProviders>);
  });
  return container;
}

async function click(selector: string, scope: ParentNode = document.body) {
  await vi.waitFor(() => expect(scope.querySelector(selector), `expected ${selector}`).not.toBeNull());
  const element = scope.querySelector<HTMLElement>(selector)!;
  await act(async () => element.click());
  return element;
}

async function setInput(element: HTMLInputElement | HTMLTextAreaElement, value: string) {
  await act(async () => {
    const prototype = element instanceof HTMLInputElement ? HTMLInputElement.prototype : HTMLTextAreaElement.prototype;
    const setter = Object.getOwnPropertyDescriptor(prototype, "value")?.set;
    setter?.call(element, value);
    element.dispatchEvent(new Event("input", { bubbles: true }));
    element.dispatchEvent(new Event("change", { bubbles: true }));
  });
}

function selectorInput(testId: string): HTMLInputElement {
  const element = document.body.querySelector<HTMLElement>(`[data-testid="${testId}"]`);
  if (element instanceof HTMLInputElement) return element;
  const input = element?.querySelector<HTMLInputElement>("input");
  if (!input) throw new Error(`input not found: ${testId}`);
  return input;
}

beforeEach(() => {
  groups = JSON.parse(JSON.stringify(databaseGroups));
  failNextCreate = false;
  fetchMock = vi.fn<typeof fetch>(async (input, init) => {
    const url = String(input);
    const method = init?.method ?? "GET";
    if (url.includes("/tag-groups") && method === "GET") return response(groups);
    if (url.includes("/prompt-modules") && method === "GET") return response({ modules, errors: [], error_count: 0 });
    if (url.includes("/tag-groups") && method === "POST") {
      const body = JSON.parse(String(init?.body)) as Partial<TagGroup>;
      if (failNextCreate) {
        failNextCreate = false;
        return response({ detail: "a style tag group with this name already exists", code: "tag_group_name_conflict", params: { kind: "style" } }, 409);
      }
      const created: TagGroup = {
        id: "db-created",
        name: body.name ?? "",
        kind: body.kind ?? "style",
        category: body.category ?? "general",
        group: body.group ?? "", description: body.description ?? "",
        tags: body.tags ?? [],
        created_at: timestamp,
        updated_at: timestamp,
      };
      groups.unshift(created);
      return response(created, 201);
    }
    if (url.includes("/tag-groups/") && method === "PATCH") {
      const id = url.split("/tag-groups/")[1]?.split("?")[0];
      const body = JSON.parse(String(init?.body)) as Partial<TagGroup>;
      const index = groups.findIndex((group) => group.id === id);
      if (index < 0) return response({ detail: "not found" }, 404);
      groups[index] = { ...groups[index]!, ...body, updated_at: timestamp };
      return response(groups[index]);
    }
    if (url.includes("/tag-groups/") && method === "DELETE") return response(null, 204);
    return response({ detail: "unhandled" }, 500);
  });
  vi.stubGlobal("fetch", fetchMock);
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  document.body.innerHTML = "";
  vi.unstubAllGlobals();
});

describe("prompt pack entries in the tag group selector", () => {
  it("shows pack markers, tooltip titles, category colors, counts, rule badges, collapse state, and selected entries", async () => {
    await render(undefined, ["pack:garment-notes:coat"]);
    const coat = container.querySelector<HTMLButtonElement>('[data-testid="tag-group-pack:garment-notes:coat"]')!;
    expect(coat.textContent).toContain("pack");
    expect(coat.title).toContain("Pack: Garment notes");
    expect(coat.getAttribute("style")).toContain("pink");
    expect(container.querySelector('[data-testid="tag-group-tab-style"]')?.textContent).toContain("Style (6) · 1 selected");
    const outerLayers = container.querySelector('[data-group-name="Outer layers"]')!;
    expect(outerLayers.textContent).toContain("2 entries · 1 selected");
    expect(container.querySelector('[data-testid*="prompt-entry-group-rule-"]')?.textContent).toBe("pick one");
    expect(outerLayers.querySelector("button")?.getAttribute("aria-expanded")).toBe("true");
    expect(container.querySelector('[data-group-name="Camera angles"] button')?.getAttribute("aria-expanded")).toBe("false");
    expect(container.querySelector('[data-testid="tag-group-pack:garment-notes:camera"]')).toBeNull();
    const ungrouped = container.querySelector('[data-testid="tag-group-db-orchard"]')!;
    const sky = container.querySelector('[data-group-name="Sky"]')!;
    expect(ungrouped.compareDocumentPosition(sky) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    await click('[data-group-name="Camera angles"] button', container);
    await vi.waitFor(() => expect(container.querySelector('[data-testid="tag-group-pack:garment-notes:camera"]')).not.toBeNull());
    expect(container.querySelector('[data-group-name="Camera angles"]')?.textContent).toContain("stackable");
    expect(container.querySelector('[data-testid="selected-prompt-entry-pack:garment-notes:coat"]')?.textContent).toContain("Outer layers: Warm coat");
    await click('[data-testid="selected-prompt-entry-pack:garment-notes:coat"]', container);
    await vi.waitFor(() => expect(container.querySelector('[data-testid="selected-prompt-entries"]')).toBeNull());
  });

  const categoryHeadings = () => Array.from(container.querySelectorAll('[data-testid^="prompt-category-toggle-"]'))
    .map((element) => element.textContent?.replace("▼", "").replace("▶", "").trim());

  it("orders categories by assembly order and puts ungrouped entries ahead of groups inside a category", async () => {
    await render();
    expect(categoryHeadings()).toEqual(["Outfit · 2", "Scene · 2", "Composition · 1", "Lighting · 1"]);
    const custom = packModule({ id: "pack:garment-notes:custom", name: "Custom", group: "Custom group", category: "action" });
    await act(async () => root.render(<AppProviders><Harness entries={mergePromptEntries(databaseGroups, [...modules, custom])} /></AppProviders>));
    expect(categoryHeadings()).toEqual(["Action · 1", "Outfit · 2", "Scene · 2", "Composition · 1", "Lighting · 1"]);
    const scene = container.querySelector('[data-testid="prompt-category-scene"]')!;
    const ungrouped = scene.querySelector('[data-testid="tag-group-db-orchard"]')!;
    const group = scene.querySelector('[data-group-name="Sky"]')!;
    expect(ungrouped.compareDocumentPosition(group) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(container.querySelector('[data-testid="prompt-category-outfit"] [data-group-name="Outer layers"]')).not.toBeNull();
  });

  it("collapses and expands a category, all categories at once, and lets a filter reopen them", async () => {
    await render(undefined, ["pack:garment-notes:coat"]);
    const toggle = (key: string) => container.querySelector<HTMLElement>(`[data-testid="prompt-category-toggle-${key}"]`)!;
    expect(toggle("scene").getAttribute("aria-expanded")).toBe("true");
    await click('[data-testid="prompt-category-toggle-scene"]', container);
    await vi.waitFor(() => expect(toggle("scene").getAttribute("aria-expanded")).toBe("false"));
    expect(container.querySelector('[data-testid="tag-group-db-orchard"]')).toBeNull();
    expect(container.querySelector('[data-group-name="Sky"]')).toBeNull();
    expect(toggle("outfit").getAttribute("aria-expanded")).toBe("true");
    expect(toggle("outfit").textContent).toContain("Outfit · 2 · 1 selected");

    await click('[data-testid="btn-collapse-categories-style"]', container);
    await vi.waitFor(() => expect(container.querySelector('[data-testid="tag-group-pack:garment-notes:coat"]')).toBeNull());
    expect(Array.from(container.querySelectorAll('[data-testid^="prompt-category-toggle-"]')).every((element) => element.getAttribute("aria-expanded") === "false")).toBe(true);

    await setInput(selectorInput("tag-group-filter"), "Cloud cover");
    await vi.waitFor(() => expect(container.querySelector('[data-group-name="Sky"]')).not.toBeNull());
    expect(toggle("scene").getAttribute("aria-expanded")).toBe("true");
    expect(container.querySelector('[data-testid="btn-expand-categories-style"]')).toBeNull();
    await setInput(selectorInput("tag-group-filter"), "");
    await vi.waitFor(() => expect(container.querySelector('[data-group-name="Sky"]')).toBeNull());

    await click('[data-testid="btn-expand-categories-style"]', container);
    await vi.waitFor(() => expect(container.querySelector('[data-testid="tag-group-db-orchard"]')).not.toBeNull());
    expect(Array.from(container.querySelectorAll('[data-testid^="prompt-category-toggle-"]')).every((element) => element.getAttribute("aria-expanded") === "true")).toBe(true);
  });

  it("shows the readable label first, keeps the heading in the tooltip, and filters by both", async () => {
    const labelled = packModule({
      id: "pack:garment-notes:labelled",
      name: "Poetic heading (Poetic English)",
      label: "Plain label",
      group: "Poetic group",
      group_label: "Plain group",
    });
    await render(mergePromptEntries(databaseGroups, [labelled]), ["pack:garment-notes:labelled"]);
    const button = container.querySelector<HTMLButtonElement>('[data-testid="tag-group-pack:garment-notes:labelled"]')!;
    expect(button.textContent).toContain("Plain label");
    expect(button.textContent).not.toContain("Poetic");
    expect(button.title.split("\n")[0]).toBe("Poetic heading (Poetic English)");
    const card = container.querySelector('[data-group-name="Poetic group"]')!;
    const heading = card.querySelector("button")!;
    expect(heading.textContent).toContain("Plain group · 1 entry · 1 selected");
    expect(heading.title).toBe("Poetic group");
    expect(container.querySelector('[data-testid="selected-prompt-entry-pack:garment-notes:labelled"]')?.textContent).toContain("Plain group: Plain label");
    for (const text of ["Poetic English", "Plain label", "Poetic group", "Plain group"]) {
      await setInput(selectorInput("tag-group-filter"), text);
      await vi.waitFor(() => expect(container.querySelector('[data-testid="tag-group-pack:garment-notes:labelled"]'), text).not.toBeNull());
      expect(container.querySelector('[data-testid="tag-group-db-orchard"]'), text).toBeNull();
    }
  });

  it("shows the heading itself when a pack entry has no label", async () => {
    await render(undefined, ["pack:garment-notes:coat"]);
    const button = container.querySelector<HTMLButtonElement>('[data-testid="tag-group-pack:garment-notes:coat"]')!;
    expect(button.textContent).toContain("Warm coat");
    expect(button.title.split("\n")[0]).toMatch(/^Tags: /);
    expect(container.querySelector('[data-group-name="Outer layers"] button')?.hasAttribute("title")).toBe(false);
  });

  it("keeps the open state of a group name apart in each category", async () => {
    const sameName = [
      { id: "db-scene-places", name: "Park bench", kind: "style" as const, category: "scene", group: "Places", description: "", tags: ["bench"], created_at: timestamp, updated_at: timestamp },
      { id: "db-pose-places", name: "Sitting", kind: "style" as const, category: "pose", group: "Places", description: "", tags: ["sitting"], created_at: timestamp, updated_at: timestamp },
    ];
    await render(mergePromptEntries(sameName, []));
    const cards = Array.from(container.querySelectorAll('[data-group-name="Places"]'));
    expect(cards).toHaveLength(2);
    const [pose, scene] = cards as HTMLElement[];
    expect(pose!.closest('[data-testid^="prompt-category-"]')?.getAttribute("data-testid")).toBe("prompt-category-pose");
    await click('button', pose!);
    await vi.waitFor(() => expect(pose!.querySelector('[data-testid="tag-group-db-pose-places"]')).not.toBeNull());
    expect(scene!.querySelector('[data-testid="tag-group-db-scene-places"]')).toBeNull();
    expect(scene!.querySelector("button")?.getAttribute("aria-expanded")).toBe("false");
  });

  it("lists the selected entries in category order", async () => {
    await render(undefined, ["db-orchard", "pack:weather-notes:orchard", "pack:garment-notes:coat"]);
    const order = Array.from(container.querySelectorAll('[data-testid^="selected-prompt-entry-"]')).map((element) => element.getAttribute("data-testid"));
    expect(order).toEqual([
      "selected-prompt-entry-pack:garment-notes:coat",
      "selected-prompt-entry-db-orchard",
      "selected-prompt-entry-pack:weather-notes:orchard",
    ]);
  });

  it("matches group, description, and pack title, and opens only matching filtered groups", async () => {
    await render();
    const filter = selectorInput("tag-group-filter");
    await setInput(filter, "Outer layers");
    await vi.waitFor(() => expect(container.querySelector('[data-testid="tag-group-pack:garment-notes:coat"]')).not.toBeNull());
    expect(container.querySelector('[data-group-name="Outer layers"] button')?.getAttribute("aria-expanded")).toBe("true");
    expect(container.querySelector('[data-group-name="Camera angles"]')).toBeNull();

    await setInput(filter, "woven lining");
    await vi.waitFor(() => expect(container.querySelector('[data-testid="tag-group-pack:garment-notes:coat"]')).not.toBeNull());
    expect(container.querySelector('[data-group-name="Camera angles"]')).toBeNull();

    await setInput(filter, "Weather and fruit");
    await vi.waitFor(() => expect(container.querySelector('[data-testid="tag-group-pack:weather-notes:orchard"]')).not.toBeNull());
    expect(container.querySelector('[data-group-name="Orchard"] button')?.getAttribute("aria-expanded")).toBe("true");
    expect(container.querySelector('[data-group-name="Outer layers"]')).toBeNull();
  });

  it("filters by category and keeps only matching groups open", async () => {
    await render();
    const category = selectorInput("tag-group-category-filter");
    await act(async () => category.click());
    await vi.waitFor(() => expect(document.body.querySelector('[data-testid="category-filter-option-composition"]')).not.toBeNull());
    await click('[data-testid="category-filter-option-composition"]');
    await vi.waitFor(() => expect(container.querySelector('[data-testid="tag-group-pack:garment-notes:camera"]')).not.toBeNull());
    expect(container.querySelector('[data-group-name="Camera angles"] button')?.getAttribute("aria-expanded")).toBe("true");
    expect(container.querySelector('[data-group-name="Outer layers"]')).toBeNull();
  });

  it("shows the effective category rule for a pack group with no explicit rule", async () => {
    const unruled = packModule({ id: "pack:neutral-set:free", group: "Loose entries", pick: null, category: "scene" });
    await render(mergePromptEntries(databaseGroups, [unruled]));
    expect(container.querySelector('[data-group-name="Loose entries"]')?.textContent).toContain("pick one");
  });

  it("shows a dismissible warning when the module request fails and keeps database entries visible", async () => {
    fetchMock.mockImplementation(async (input, init) => {
      if (String(input).includes("/prompt-modules")) return response({ detail: "module service offline" }, 503);
      if (String(input).includes("/tag-groups")) return response(groups);
      return response({ detail: "unhandled" }, 500);
    });
    await act(async () => {
      root.render(<AppProviders><TagGroupSelector selectedIds={[]} onSelectedIdsChange={vi.fn()} defaultOpened /></AppProviders>);
    });
    await vi.waitFor(() => expect(container.querySelector('[data-testid="prompt-pack-warning"]')).not.toBeNull());
    expect(container.querySelector('[data-testid="prompt-pack-warning"]')?.textContent).toContain("module service offline");
    expect(container.querySelector('[data-testid="tag-group-db-orchard"]')).not.toBeNull();
    await click('[data-testid="prompt-pack-warning"] button', container);
    await vi.waitFor(() => expect(container.querySelector('[data-testid="prompt-pack-warning"]')).toBeNull());
  });

  it("shows the first module errors and the total count while retaining database groups", async () => {
    fetchMock.mockImplementation(async (input, init) => {
      if (String(input).includes("/prompt-modules")) return response({
        modules: [],
        errors: [
          { path: "packs/bad.pack.json", message: "invalid group" },
          { path: "packs/old.pack.json", message: "unknown field" },
        ],
        error_count: 7,
      });
      if (String(input).includes("/tag-groups")) return response(groups);
      return response({ detail: "unhandled" }, 500);
    });
    await act(async () => {
      root.render(<AppProviders><TagGroupSelector selectedIds={[]} onSelectedIdsChange={vi.fn()} defaultOpened /></AppProviders>);
    });
    await vi.waitFor(() => expect(container.querySelector('[data-testid="prompt-pack-warning"]')).not.toBeNull());
    const warning = container.querySelector('[data-testid="prompt-pack-warning"]')!;
    expect(warning.textContent).toContain("7 errors");
    expect(warning.textContent).toContain("packs/bad.pack.json: invalid group");
    expect(warning.textContent).toContain("packs/old.pack.json: unknown field");
    expect(warning.textContent).toContain("5 more errors");
    expect(container.querySelector('[data-group-name="Sky"]')).not.toBeNull();
    await click('[data-testid="prompt-pack-warning"] button', container);
    await vi.waitFor(() => expect(container.querySelector('[data-testid="prompt-pack-warning"]')).toBeNull());
  });

  async function renderWithModuleErrors(errorCount: number, count = errorCount): Promise<string> {
    const errors = Array.from({ length: errorCount }, (_, index) => ({
      path: `packs/broken-${index + 1}.pack.json`,
      message: `problem ${index + 1}`,
    }));
    fetchMock.mockImplementation(async (input) => {
      if (String(input).includes("/prompt-modules")) return response({ modules: [], errors, error_count: count });
      if (String(input).includes("/tag-groups")) return response(groups);
      return response({ detail: "unhandled" }, 500);
    });
    await act(async () => {
      root.render(<AppProviders><TagGroupSelector selectedIds={[]} onSelectedIdsChange={vi.fn()} defaultOpened /></AppProviders>);
    });
    await vi.waitFor(() => expect(container.querySelector('[data-testid="prompt-pack-warning"]')).not.toBeNull());
    return container.querySelector('[data-testid="prompt-pack-warning"]')!.textContent ?? "";
  }

  it("names three module errors and counts one more in the singular", async () => {
    const text = await renderWithModuleErrors(4);
    expect(text).toContain("(4 errors)");
    for (const number of [1, 2, 3]) expect(text).toContain(`problem ${number}`);
    expect(text).not.toContain("problem 4");
    expect(text).toContain("1 more error");
    expect(text).not.toContain("1 more errors");
  });

  it("adds no count of further errors when all of them are named", async () => {
    const text = await renderWithModuleErrors(3);
    expect(text).toContain("(3 errors)");
    for (const number of [1, 2, 3]) expect(text).toContain(`problem ${number}`);
    expect(text).not.toContain("more error");
  });

  it("keeps database groups visible when a successful module response is empty", async () => {
    fetchMock.mockImplementation(async (input) => {
      if (String(input).includes("/prompt-modules")) return response({ modules: [], errors: [], error_count: 0 });
      if (String(input).includes("/tag-groups")) return response(groups);
      return response({ detail: "unhandled" }, 500);
    });
    await act(async () => {
      root.render(<AppProviders><TagGroupSelector selectedIds={[]} onSelectedIdsChange={vi.fn()} defaultOpened /></AppProviders>);
    });
    await vi.waitFor(() => expect(container.querySelector('[data-testid="tag-group-db-orchard"]')).not.toBeNull());
    expect(container.querySelector('[data-testid="prompt-pack-warning"]')).toBeNull();
  });

  it("shows no rule badge on a database group and names an ungrouped entry in the selected line", async () => {
    await render(undefined, ["db-orchard", "db-weather"]);
    expect(container.querySelector('[data-group-name="Sky"]')).not.toBeNull();
    expect(container.querySelector('[data-group-name="Sky"] [data-testid*="prompt-entry-group-rule-"]')).toBeNull();
    expect(container.querySelector('[data-testid="selected-prompt-entry-db-orchard"]')?.textContent).toContain("Ungrouped: Orchard notes");
    expect(container.querySelector('[data-testid="selected-prompt-entry-db-weather"]')?.textContent).toContain("Sky: Cloud cover");
  });

  it("keeps the category and pack badges at full width beside a long name", async () => {
    const long = packModule({ id: "pack:garment-notes:long", name: "L".repeat(68), group: "Long names" });
    await render(mergePromptEntries(databaseGroups, [long]), ["pack:garment-notes:long"]);
    const badges = Array.from(container.querySelectorAll('[data-testid="tag-group-pack:garment-notes:long"] .mantine-Badge-root'));
    expect(badges).toHaveLength(2);
    expect(badges[1]?.textContent).toBe("pack");
    for (const badge of badges) expect(badge.getAttribute("style")).toContain("flex-shrink: 0");
  });

  it("explains that explicit pack rules override the category setting", async () => {
    await render();
    await click('[data-testid="btn-manage-tag-groups"]', container);
    await click('[data-testid="btn-manage-categories"]', document.body);
    await vi.waitFor(() => expect(document.body.textContent).toContain("Pack groups with an explicit rule follow that rule."));
  });

  it("creates and edits database groups with the Group field and omits pack entries from management", async () => {
    const databaseEntry = mergePromptEntries(databaseGroups, modules);
    await render(databaseEntry);
    await click('[data-testid="btn-manage-tag-groups"]', container);
    await vi.waitFor(() => expect(document.body.querySelector('[data-testid="tag-group-item-db-weather"]')).not.toBeNull());
    expect(document.body.querySelector('[data-testid="tag-group-item-pack:garment-notes:coat"]')).toBeNull();
    expect(document.body.querySelector('[data-testid="tag-group-item-db-weather"]')?.textContent).toContain("Sky");

    await setInput(selectorInput("input-tag-group-name"), "Evening walk");
    await setInput(selectorInput("input-tag-group-group"), "Walk scenes");
    await setInput(document.body.querySelector<HTMLTextAreaElement>('[data-testid="input-tag-group-tags"]')!, "clouds, dusk");
    await click('[data-testid="btn-save-tag-group"]');
    await vi.waitFor(() => expect(groups.some((group) => group.name === "Evening walk")).toBe(true));
    const post = fetchMock.mock.calls.find(([, init]) => init?.method === "POST");
    expect(JSON.parse(String(post?.[1]?.body))).toMatchObject({ group: "Walk scenes" });

    await click('[data-testid="btn-edit-tag-group-db-weather"]', document.body);
    await setInput(selectorInput("input-tag-group-group"), "High sky");
    await click('[data-testid="btn-save-tag-group"]', document.body);
    await vi.waitFor(() => expect(groups.find((group) => group.id === "db-weather")?.group).toBe("High sky"));
    const patch = fetchMock.mock.calls.find(([, init]) => init?.method === "PATCH");
    expect(JSON.parse(String(patch?.[1]?.body))).toMatchObject({ group: "High sky" });
  });

  it("shows a description beside an unselected entry so it can be read before choosing", async () => {
    const conflict = packModule({ id: "pack:garment-notes:conflict", name: "Layered coat", group: "Conflicts", pick: "many", description: "Conflicts with Warm coat" });
    const sameLabel = [
      packModule({ id: "pack:garment-notes:plain", name: "Plain heading", label: "Coat", group: "Conflicts", pick: "many" }),
      packModule({ id: "pack:garment-notes:warned", name: "Warned heading", label: "Coat", group: "Conflicts", pick: "many", description: "Clashes with scarves" }),
    ];
    await render(mergePromptEntries(databaseGroups, [conflict, ...sameLabel]));
    await click('[data-group-name="Conflicts"] button', container);
    await vi.waitFor(() => expect(container.querySelector('[data-testid="entry-description-pack:garment-notes:conflict"]')?.textContent).toBe("Conflicts with Warm coat"));
    const warned = container.querySelector('[data-testid="described-entry-pack:garment-notes:warned"]')!;
    expect(warned.querySelector('[data-testid="tag-group-pack:garment-notes:warned"]')).not.toBeNull();
    expect(warned.textContent).toContain("Clashes with scarves");
    expect(container.querySelector('[data-testid="described-entry-pack:garment-notes:plain"]')).toBeNull();
    expect(container.querySelector('[data-testid="tag-group-pack:garment-notes:plain"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="tag-group-pack:garment-notes:conflict"]')?.getAttribute("aria-pressed")).toBe("false");
    expect(container.querySelector('[data-testid="selected-prompt-entries"]')).toBeNull();
    expect(container.querySelector('[data-testid="entry-description-db-orchard"]')).toBeNull();
  });

  it("shows a pack module description in its tooltip and under the Selected list", async () => {
    await render(undefined, ["pack:garment-notes:coat"]);
    const coat = container.querySelector<HTMLButtonElement>('[data-testid="tag-group-pack:garment-notes:coat"]')!;
    expect(coat.title).toContain("woven lining");
    expect(container.querySelector('[data-testid="selected-description-pack:garment-notes:coat"]')?.textContent).toBe("Warm coat: woven lining");
    await click('[data-testid="tag-group-pack:garment-notes:scarf"]', container);
    await vi.waitFor(() => expect(container.querySelector('[data-testid="selected-prompt-entry-pack:garment-notes:coat"]')).toBeNull());
    expect(container.querySelector('[data-testid^="selected-description-"]')).toBeNull();
  });

  it("saves, shows, filters and clears a database group description, and refuses an overlong one", async () => {
    await render(mergePromptEntries(databaseGroups, []));
    await click('[data-testid="btn-manage-tag-groups"]', container);
    await vi.waitFor(() => expect(document.body.querySelector('[data-testid="input-tag-group-description"]')).not.toBeNull());
    const description = () => document.body.querySelector<HTMLTextAreaElement>('[data-testid="input-tag-group-description"]')!;
    await setInput(selectorInput("input-tag-group-name"), "Evening walk");
    await setInput(document.body.querySelector<HTMLTextAreaElement>('[data-testid="input-tag-group-tags"]')!, "dusk");
    await setInput(description(), "d".repeat(1025));
    await click('[data-testid="btn-save-tag-group"]', document.body);
    await vi.waitFor(() => expect(document.body.textContent).toContain("Description must be 1024 characters or fewer."));
    expect(fetchMock.mock.calls.some(([, init]) => init?.method === "POST")).toBe(false);

    await setInput(description(), "  Loses detail at night  ");
    await click('[data-testid="btn-save-tag-group"]', document.body);
    await vi.waitFor(() => expect(groups.some((group) => group.name === "Evening walk")).toBe(true));
    const created = groups.find((group) => group.name === "Evening walk")!;
    expect(created.description).toBe("Loses detail at night");
    await vi.waitFor(() => expect(document.body.querySelector(`[data-testid="tag-group-description-${created.id}"]`)?.textContent).toBe("Loses detail at night"));
    expect(document.body.querySelector<HTMLButtonElement>(`[data-testid="tag-group-${created.id}"]`)?.title).toContain("Loses detail at night");

    await setInput(selectorInput("tag-group-filter"), "detail at night");
    await vi.waitFor(() => expect(container.querySelector('[data-testid="tag-group-db-orchard"]')).toBeNull());
    expect(container.querySelector(`[data-testid="tag-group-${created.id}"]`)).not.toBeNull();

    await click(`[data-testid="tag-group-${created.id}"]`, container);
    await vi.waitFor(() => expect(container.querySelector(`[data-testid="selected-description-${created.id}"]`)?.textContent).toBe("Evening walk: Loses detail at night"));

    await click(`[data-testid="btn-edit-tag-group-${created.id}"]`, document.body);
    expect(description().value).toBe("Loses detail at night");
    await setInput(description(), "");
    await click('[data-testid="btn-save-tag-group"]', document.body);
    await vi.waitFor(() => expect(document.body.querySelector(`[data-testid="tag-group-description-${created.id}"]`)).toBeNull());
    const patch = fetchMock.mock.calls.find(([, init]) => init?.method === "PATCH");
    expect(JSON.parse(String(patch?.[1]?.body))).toMatchObject({ description: "" });
  });

  it("sends a 128-character group and refuses a longer one", async () => {
    await render(mergePromptEntries(databaseGroups, []));
    await click('[data-testid="btn-manage-tag-groups"]', container);
    await vi.waitFor(() => expect(document.body.querySelector('[data-testid="input-tag-group-name"]')).not.toBeNull());
    await setInput(selectorInput("input-tag-group-name"), "Bounded group");
    await setInput(document.body.querySelector<HTMLTextAreaElement>('[data-testid="input-tag-group-tags"]')!, "pears");
    await setInput(selectorInput("input-tag-group-group"), "g".repeat(129));
    await click('[data-testid="btn-save-tag-group"]', document.body);
    await vi.waitFor(() => expect(document.body.textContent).toContain("Group must be 128 characters or fewer."));
    expect(fetchMock.mock.calls.some(([, init]) => init?.method === "POST")).toBe(false);

    await setInput(selectorInput("input-tag-group-group"), "g".repeat(128));
    await click('[data-testid="btn-save-tag-group"]', document.body);
    await vi.waitFor(() => expect(groups.some((group) => group.group === "g".repeat(128))).toBe(true));
  });

  it("explains that duplicate names are unique per kind regardless of group", async () => {
    await render(mergePromptEntries(databaseGroups, []));
    await click('[data-testid="btn-manage-tag-groups"]', container);
    await vi.waitFor(() => expect(document.body.querySelector('[data-testid="input-tag-group-name"]')).not.toBeNull());
    failNextCreate = true;
    await setInput(selectorInput("input-tag-group-name"), "Orchard notes");
    await setInput(document.body.querySelector<HTMLTextAreaElement>('[data-testid="input-tag-group-tags"]')!, "pears");
    await click('[data-testid="btn-save-tag-group"]', document.body);
    await vi.waitFor(() => expect(document.body.querySelector('[role="alert"]')?.textContent).toContain("names are unique per kind regardless of group"));
  });
});
