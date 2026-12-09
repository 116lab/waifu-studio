import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AppProviders } from "../../theme";
import { type PromptModule, type TagGroup } from "../../api/client";
import { TagGroupSelector } from "./TagGroupSelector";
import { mergePromptEntries, type PromptEntry } from "./promptPackEntries";
import { PICK_ONE_STORAGE_KEY } from "./tagGroupCategories";
import { expectConfirmLayout } from "../confirmDialogTestKit";

Object.defineProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT", { configurable: true, value: true });

type TestStorage = Storage & { data: Map<string, string> };
function createTestStorage(): TestStorage {
  const data = new Map<string, string>();
  return {
    data,
    get length() { return data.size; },
    clear: vi.fn(() => data.clear()),
    getItem: vi.fn((key: string) => data.get(key) ?? null),
    key: vi.fn((index: number) => [...data.keys()][index] ?? null),
    removeItem: vi.fn((key: string) => { data.delete(key); }),
    setItem: vi.fn((key: string, value: string) => { data.set(key, String(value)); }),
  } as TestStorage;
}

const originalStorageDescriptor = Object.getOwnPropertyDescriptor(window, "localStorage");
let storage: TestStorage;
let root: Root;
let container: HTMLDivElement;
let groups: TagGroup[];
let fetchMock: ReturnType<typeof vi.fn<typeof fetch>>;

function group(id: string, name: string, kind: TagGroup["kind"], category: string, tags: string[]): TagGroup {
  return { id, name, kind, category, group: "", description: "", tags, created_at: "2026-01-01T00:00:00Z", updated_at: "2026-01-01T00:00:00Z" };
}

function response(body: unknown, status = 200) {
  return { ok: status < 400, status, json: async () => body } as Response;
}

function Harness({ initialGroups, initialSelected = [] }: { initialGroups: TagGroup[]; initialSelected?: string[] }) {
  const [selected, setSelected] = useState(initialSelected);
  return <TagGroupSelector selectedIds={selected} onSelectedIdsChange={setSelected} initialGroups={initialGroups} defaultOpened />;
}

async function renderSelector(initialGroups: TagGroup[], initialSelected: string[] = []) {
  groups = JSON.parse(JSON.stringify(initialGroups));
  await act(async () => {
    root.render(<AppProviders><Harness initialGroups={initialGroups} initialSelected={initialSelected} /></AppProviders>);
  });
  return container;
}

async function click(selector: string, scope: ParentNode = document.body) {
  await vi.waitFor(() => expect(scope.querySelector(selector), `expected ${selector}`).not.toBeNull());
  const element = scope.querySelector<HTMLElement>(selector);
  expect(element, `expected ${selector}`).not.toBeNull();
  await act(async () => element!.click());
  return element!;
}

function inputFor(testId: string): HTMLInputElement | HTMLTextAreaElement {
  const element = document.body.querySelector<HTMLElement>(`[data-testid="${testId}"]`);
  if (element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement) return element;
  const input = element?.querySelector<HTMLInputElement | HTMLTextAreaElement>("input, textarea");
  if (!input) throw new Error(`input not found for ${testId}`);
  return input;
}

async function setInput(input: HTMLInputElement | HTMLTextAreaElement, value: string) {
  await act(async () => {
    const prototype = input instanceof HTMLInputElement ? HTMLInputElement.prototype : HTMLTextAreaElement.prototype;
    const setter = Object.getOwnPropertyDescriptor(prototype, "value")?.set;
    setter?.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
    input.dispatchEvent(new Event("change", { bubbles: true }));
  });
}

function groupButton(id: string) {
  return document.body.querySelector<HTMLButtonElement>(`[data-testid="tag-group-${id}"]`);
}

function switchInput(category: string) {
  const root = document.body.querySelector<HTMLElement>(`[data-testid="pick-one-${category}"]`);
  if (root instanceof HTMLInputElement) return root;
  const input = root?.querySelector<HTMLInputElement>("input[type=checkbox]");
  if (!input) throw new Error(`pick-one switch input missing for ${category}`);
  return input;
}

beforeEach(() => {
  storage = createTestStorage();
  storage.clear();
  Object.defineProperty(window, "localStorage", { configurable: true, value: storage });
  groups = [
    group("style-a", "Cel Shading", "style", "art_style", ["anime", "warm glow"]),
    group("negative-a", "Anatomy Fix", "negative", "anatomy", ["bad hands"]),
  ];
  let sequence = 1;
  fetchMock = vi.fn<typeof fetch>(async (input, init) => {
    const url = String(input);
    const method = init?.method ?? "GET";
    if (url.includes("/prompt-modules") && method === "GET") {
      return response({ modules: [], errors: [], error_count: 0 });
    }
    if (url.includes("/tag-groups") && method === "GET") return response(JSON.parse(JSON.stringify(groups)));
    if (url.includes("/tag-groups") && method === "POST") {
      const body = JSON.parse(String(init?.body)) as Partial<TagGroup>;
      const created = group(`created-${sequence++}`, body.name ?? "", body.kind ?? "style", body.category ?? "general", body.tags ?? []);
      groups.unshift(created);
      return response(created, 201);
    }
    if (url.includes("/tag-groups/") && method === "PATCH") {
      const id = url.split("/tag-groups/")[1]?.split("?")[0];
      const body = JSON.parse(String(init?.body)) as Partial<TagGroup>;
      const index = groups.findIndex((item) => item.id === id);
      if (index < 0) return response({ detail: "not found" }, 404);
      groups[index] = { ...groups[index]!, ...body };
      return response(groups[index]);
    }
    if (url.includes("/tag-groups/") && method === "DELETE") {
      groups = groups.filter((item) => !url.includes(item.id));
      return response(null, 204);
    }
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
  if (originalStorageDescriptor) Object.defineProperty(window, "localStorage", originalStorageDescriptor);
  else Reflect.deleteProperty(window, "localStorage");
});

describe("TagGroupSelector v2", () => {
  it("shows kind tabs and counts, keeps restored selections across tabs, and clears both kinds", async () => {
    const fixture = [
      group("scene-a", "Morning", "style", "scene", ["sunrise"]),
      group("scene-b", "Evening", "style", "Scene ", ["sunset"]),
      group("negative-scene", "No Fog", "negative", "scene", ["fog"]),
    ];
    await renderSelector(fixture, ["scene-a", "scene-b", "missing"]);
    expect(container.querySelector('[data-testid="tag-group-tab-style"]')?.textContent).toContain("Style (2) · 2 selected");
    expect(container.querySelector('[data-testid="tag-group-tab-negative"]')?.textContent).toContain("Negative (1)");
    expect(groupButton("scene-a")?.getAttribute("aria-pressed")).toBe("true");
    expect(groupButton("scene-b")?.getAttribute("aria-pressed")).toBe("true");
    const check = container.querySelector<HTMLElement>('[data-testid="tag-group-check-scene-a"]')!;
    expect(check.getAttribute("aria-hidden")).toBe("true");
    expect(check.textContent).toBe("");
    expect(check.querySelector("svg.tabler-icon-check")).not.toBeNull();
    expect(groupButton("scene-a")?.contains(check)).toBe(true);
    // The name comes from the visible text, since the check icon is hidden from assistive technology.
    const visibleName = (element: HTMLElement) => {
      const copy = element.cloneNode(true) as HTMLElement;
      copy.querySelectorAll('[aria-hidden="true"]').forEach((hidden) => hidden.remove());
      return copy.textContent;
    };
    for (const id of ["scene-a", "scene-b"]) {
      expect(groupButton(id)?.getAttribute("aria-label"), id).toBeNull();
      expect(groupButton(id)?.getAttribute("aria-labelledby"), id).toBeNull();
    }
    expect(visibleName(groupButton("scene-a")!)).toBe("SceneMorning");
    expect(visibleName(groupButton("scene-b")!)).toBe("SceneEvening");
    await click('[data-testid="tag-group-tab-negative"]', container);
    await vi.waitFor(() => expect(container.querySelector('[data-testid="tag-group-tab-negative"]')?.getAttribute("aria-selected")).toBe("true"));
    expect(groupButton("scene-a")?.getAttribute("aria-pressed")).toBe("true");
    await click('[data-testid="tag-group-tab-style"]', container);
    await click('[data-testid="btn-clear-tag-groups"]', container);
    expect(groupButton("scene-a")?.getAttribute("aria-pressed")).toBe("false");
    expect(groupButton("negative-scene")?.getAttribute("aria-pressed")).toBe("false");
    expect(container.querySelector('[data-testid="tag-group-selected-count"]')).toBeNull();
  });

  it("filters by name and tag with category AND logic, keeps option counts stable, and clears filters", async () => {
    const fixture = [
      group("shade", "Cel Shading", "style", "art_style", ["flat color"]),
      group("warm-scene", "Golden Hour", "style", "scene", ["warm glow"]),
    ];
    await renderSelector(fixture);
    const filter = inputFor("tag-group-filter");
    await setInput(filter, "WARM");
    expect(groupButton("warm-scene")).not.toBeNull();
    expect(groupButton("shade")).toBeNull();
    expect(container.querySelector('[data-testid="tag-group-tab-style"]')?.textContent).toContain("Style (2)");
    const categoryFilter = inputFor("tag-group-category-filter");
    await act(async () => categoryFilter.click());
    await vi.waitFor(() => expect(document.body.querySelector('[data-testid="category-filter-option-scene"]')).not.toBeNull());
    expect(document.body.querySelector('[data-testid="category-filter-option-scene"]')?.textContent).toContain("Scene (1)");
    await setInput(filter, "Cel");
    expect(document.body.querySelector('[data-testid="category-filter-option-scene"]')?.textContent).toContain("Scene (1)");
    await setInput(filter, "");
    await click('[data-testid="category-filter-option-scene"]');
    expect(groupButton("warm-scene")).not.toBeNull();
    expect(groupButton("shade")).toBeNull();
    await setInput(filter, "Cel");
    expect(container.textContent).toContain("No groups match the filter.");
    await click('[data-testid="btn-clear-tag-group-filters"]', container);
    expect(groupButton("warm-scene")).not.toBeNull();
    expect(groupButton("shade")).not.toBeNull();
    expect(container.querySelector('[data-testid="btn-clear-tag-group-filters"]')).toBeNull();
    expect(categoryFilter).toBeTruthy();
  });

  it("uses pick-one only for clicks, persists switch changes, tolerates storage failure, and reloads storage events", async () => {
    const fixture = [
      group("scene-a", "Scene A", "style", "scene", ["a"]),
      group("scene-b", "Scene B", "style", "Scene", ["b"]),
    ];
    await renderSelector(fixture);
    await click('[data-testid="tag-group-scene-a"]', container);
    await click('[data-testid="tag-group-scene-b"]', container);
    expect(groupButton("scene-a")?.getAttribute("aria-pressed")).toBe("false");
    expect(groupButton("scene-b")?.getAttribute("aria-pressed")).toBe("true");

    await click('[data-testid="btn-manage-tag-groups"]', container);
    await click('[data-testid="btn-manage-categories"]');
    await vi.waitFor(() => expect(document.body.querySelector('[data-testid="pick-one-scene"]')).not.toBeNull());
    expect(switchInput("scene").checked).toBe(true);
    await act(async () => switchInput("scene").click());
    await vi.waitFor(() => expect(switchInput("scene").checked).toBe(false));
    expect(JSON.parse(storage.data.get(PICK_ONE_STORAGE_KEY) ?? "{}").pickOne.scene).toBe(false);
    await click('[aria-label="Close categories"]');
    await click('[aria-label="Close tag group management"]');

    await click('[data-testid="tag-group-scene-a"]', container);
    expect(groupButton("scene-a")?.getAttribute("aria-pressed")).toBe("true");
    expect(groupButton("scene-b")?.getAttribute("aria-pressed")).toBe("true");
    storage.setItem(PICK_ONE_STORAGE_KEY, JSON.stringify({ v: 1, pickOne: { scene: true } }));
    await act(async () => window.dispatchEvent(new StorageEvent("storage", { key: PICK_ONE_STORAGE_KEY })));
    await click('[data-testid="btn-manage-tag-groups"]', container);
    await click('[data-testid="btn-manage-categories"]');
    await vi.waitFor(() => expect(switchInput("scene").checked).toBe(true));
    storage.setItem = vi.fn(() => { throw new Error("storage blocked"); });
    await act(async () => switchInput("scene").click());
    await vi.waitFor(() => expect(switchInput("scene").checked).toBe(false));
  });

  it("colours group buttons by their category", async () => {
    await renderSelector([
      group("sc", "Scene A", "style", "scene", ["a"]),
      group("ou", "Outfit A", "style", "outfit", ["b"]),
      group("cu", "Weather A", "style", "Weather", ["c"]),
    ]);
    const styleOf = (id: string) => groupButton(id)?.getAttribute("style") ?? "";
    expect(styleOf("sc")).toContain("green");
    expect(styleOf("ou")).toContain("pink");
    expect(styleOf("cu")).toContain("orange");
  });

  it("blocks a move into the same category", async () => {
    await renderSelector([group("seasonal-a", "Autumn", "style", "Seasonal", ["leaves"])]);
    await click('[data-testid="btn-manage-tag-groups"]', container);
    await click('[data-testid="btn-manage-categories"]');
    await click('[data-testid="btn-move-category-seasonal"]');
    await vi.waitFor(() => expect(document.body.querySelector('[data-testid="input-move-category-target"]')).not.toBeNull());
    // The move is a confirmation too: Cancel left and focused, as in every confirm, and the primary Move right.
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });
    const moveDialog = document.body.querySelector<HTMLElement>('[data-testid="input-move-category-target"]')!.closest<HTMLElement>('[role="dialog"]');
    expectConfirmLayout(moveDialog, { safe: "Cancel", confirm: "Move 1 group", destructive: false });
    expect(document.activeElement?.textContent).toBe("Cancel");
    await setInput(inputFor("input-move-category-target"), " seasonal ");
    expect(document.body.textContent).toContain("Choose a different category.");
    expect(document.body.querySelector<HTMLButtonElement>('[data-testid="btn-confirm-move-category"]')?.disabled).toBe(true);
    expect(fetchMock.mock.calls.some(([, init]) => init?.method === "PATCH")).toBe(false);
  });

  it("drops a category filter once no group in the tab uses that category", async () => {
    await renderSelector([
      group("dawn", "Dawn", "style", "scene", ["sunrise"]),
      group("cel", "Cel", "style", "art_style", ["flat color"]),
    ]);
    await act(async () => inputFor("tag-group-category-filter").click());
    await click('[data-testid="category-filter-option-scene"]');
    expect(groupButton("dawn")).not.toBeNull();
    expect(groupButton("cel")).toBeNull();

    await click('[data-testid="btn-manage-tag-groups"]', container);
    await click('[data-testid="btn-change-category-dawn"]');
    await click('[data-testid="change-category-dawn-lighting"]');
    await vi.waitFor(() => expect(groups.find((item) => item.id === "dawn")?.category).toBe("lighting"));
    await vi.waitFor(() => expect(groupButton("cel")).not.toBeNull());
    expect(groupButton("dawn")).not.toBeNull();
    expect(container.textContent).not.toContain("No groups match the filter.");
  });

  it("creates normalized categories, blocks overlong input, and PATCHes only category from the menu", async () => {
    await renderSelector(groups);
    await click('[data-testid="btn-manage-tag-groups"]', container);
    await vi.waitFor(() => expect(document.body.querySelector('[data-testid="tag-group-category-saved-as"]')).not.toBeNull());
    expect(document.body.querySelector('[data-testid="tag-group-category-saved-as"]')?.textContent).toContain("Saved as: general");
    await setInput(inputFor("input-tag-group-name"), "Custom room");
    await setInput(inputFor("input-tag-group-tags"), "quiet, warm");
    await setInput(inputFor("select-tag-group-category"), "Custom room");
    expect(document.body.querySelector('[data-testid="tag-group-category-saved-as"]')?.textContent).toContain("Saved as: Custom room");
    await click('[data-testid="btn-save-tag-group"]');
    await vi.waitFor(() => expect(groups.some((item) => item.name === "Custom room" && item.category === "Custom room")).toBe(true));

    await setInput(inputFor("input-tag-group-name"), "Scene group");
    await setInput(inputFor("input-tag-group-tags"), "sunlight");
    await setInput(inputFor("select-tag-group-category"), "sCeNe");
    await click('[data-testid="btn-save-tag-group"]');
    await vi.waitFor(() => expect(groups.some((item) => item.name === "Scene group" && item.category === "scene")).toBe(true));

    await setInput(inputFor("input-tag-group-name"), "Too long");
    await setInput(inputFor("input-tag-group-tags"), "tag");
    await setInput(inputFor("select-tag-group-category"), "😀".repeat(33));
    expect(document.body.textContent).toContain("Category must be 32 characters or fewer.");
    expect(document.body.querySelector<HTMLButtonElement>('[data-testid="btn-save-tag-group"]')?.disabled).toBe(true);

    await click('[data-testid="btn-change-category-style-a"]');
    await vi.waitFor(() => expect(document.body.querySelector('[data-testid="change-category-style-a-scene"]')).not.toBeNull());
    await click('[data-testid="change-category-style-a-scene"]');
    await vi.waitFor(() => expect(groups.find((item) => item.id === "style-a")?.category).toBe("scene"));
    const patchCall = fetchMock.mock.calls.find(([, init]) => init?.method === "PATCH");
    expect(JSON.parse(String(patchCall?.[1]?.body))).toEqual({ category: "scene" });
  });

  it("previews a merge, moves sequentially after a failure, refetches, retries, and keeps the target switch", async () => {
    const fixture = [
      group("move-a", "First", "style", "Seasonal", ["a"]),
      group("move-b", "Second", "style", "seasonal", ["b"]),
      group("move-c", "Third", "negative", "SEASONAL", ["c"]),
      group("target", "Existing", "style", "general", ["g"]),
      group("change", "Change Me", "style", "misc", ["m"]),
    ];
    await renderSelector(fixture, ["change"]);
    const originalFetch = fetchMock.getMockImplementation()!;
    let failSecondOnce = true;
    const sourcePatchOrder: string[] = [];
    fetchMock.mockImplementation(async (input, init) => {
      const url = String(input);
      if (init?.method === "PATCH") {
        const id = url.split("/tag-groups/")[1]?.split("?")[0] ?? "";
        if (id.startsWith("move-")) {
          sourcePatchOrder.push(id);
          if (id === "move-b" && failSecondOnce) {
            failSecondOnce = false;
            return response({ detail: "temporary failure" }, 500);
          }
        }
      }
      return originalFetch(input, init);
    });

    await click('[data-testid="btn-manage-tag-groups"]', container);
    await vi.waitFor(() => expect(document.body.querySelector('[data-testid="btn-change-category-change"]')).not.toBeNull());
    await click('[data-testid="btn-change-category-change"]');
    await vi.waitFor(() => expect(document.body.querySelector('[data-testid="change-category-change-pose"]')).not.toBeNull());
    await click('[data-testid="change-category-change-pose"]');
    await vi.waitFor(() => expect(groups.find((item) => item.id === "change")?.category).toBe("pose"));
    const categoryPatch = fetchMock.mock.calls.find(([, init]) => init?.method === "PATCH");
    expect(JSON.parse(String(categoryPatch?.[1]?.body))).toEqual({ category: "pose" });
    expect(groupButton("change")?.getAttribute("aria-pressed")).toBe("true");

    await click('[data-testid="btn-manage-categories"]');
    await vi.waitFor(() => expect(document.body.querySelector('[data-testid="pick-one-general"]')).not.toBeNull());
    await act(async () => switchInput("general").click());
    await act(async () => switchInput("seasonal").click());
    await click('[data-testid="btn-move-category-seasonal"]');
    await vi.waitFor(() => expect(document.body.querySelector('[data-testid="input-move-category-target"]')).not.toBeNull());
    await setInput(inputFor("input-move-category-target"), "General");
    await vi.waitFor(() => expect(document.body.querySelector('[data-testid="move-category-preview"]')?.textContent).toContain("3 groups"));
    expect(document.body.querySelector('[data-testid="move-category-preview"]')?.textContent).toContain("merge");
    expect(document.body.querySelector('[data-testid="move-category-preview"]')?.textContent).toContain("Pick one at a time will be on");
    await click('[data-testid="btn-confirm-move-category"]');
    await vi.waitFor(() => expect(document.body.querySelector('[data-testid="move-category-result"]')?.textContent).toContain("Moved 2 of 3"));
    expect(sourcePatchOrder).toEqual(["move-a", "move-b", "move-c"]);
    expect(document.body.querySelector('[data-testid="move-category-result"]')?.textContent).toContain("Second");
    await click('[data-testid="btn-retry-failed-moves"]');
    await vi.waitFor(() => expect(document.body.querySelector('[data-testid="move-category-result"]')?.textContent).toContain("Moved 3 of 3"));
    expect(sourcePatchOrder).toEqual(["move-a", "move-b", "move-c", "move-b"]);
    expect(groups.filter((item) => item.category.toLowerCase() === "general")).toHaveLength(4);
    const saved = JSON.parse(storage.data.get(PICK_ONE_STORAGE_KEY) ?? "{}");
    expect(saved.pickOne).toEqual({ general: true });
    expect(fetchMock.mock.calls.filter(([input, init]) =>
      String(input).includes("/tag-groups") && (init?.method ?? "GET") === "GET",
    )).toHaveLength(2);
  });
});

const searchGroups: TagGroup[] = [
  group("db-orchard", "Orchard notes", "style", "scene", ["pear trees"]),
  group("db-blur", "Blur fix", "negative", "quality", ["blurry"]),
];

function searchModule(overrides: Partial<PromptModule> & Pick<PromptModule, "id" | "name">): PromptModule {
  return {
    label: "",
    group_label: "",
    description: "",
    kind: "style",
    category: "composition",
    group: "framing",
    pick: "one",
    pack: "sd-xl-prompt",
    pack_title: "SD XL prompt",
    tags: ["close-up"],
    source: "pack",
    ...overrides,
  };
}

const searchModules: PromptModule[] = [
  searchModule({ id: "pack:sd-xl-prompt:framing.close_up", name: "特寫", label: "Close-up", group_label: "Camera framing", tags: ["close-up", "bokeh"] }),
  searchModule({ id: "pack:sd-xl-prompt:framing.cowboy_shot", name: "七分身", label: "Cowboy shot", group_label: "Camera framing", tags: ["cowboy shot"] }),
  searchModule({ id: "pack:sd-xl-prompt:neg.close_crop", name: "裁切過近", label: "Cropped too close", kind: "negative", category: "quality", group: "neg", group_label: "Cleanup", pick: "many", tags: ["cropped"] }),
];

const CLOSE_UP = "pack:sd-xl-prompt:framing.close_up";
const COWBOY = "pack:sd-xl-prompt:framing.cowboy_shot";
const CLOSE_CROP = "pack:sd-xl-prompt:neg.close_crop";

let selections: string[][];

function SearchHarness({ entries, selected }: { entries: PromptEntry[]; selected: string[] }) {
  const [ids, setIds] = useState(selected);
  return (
    <TagGroupSelector
      selectedIds={ids}
      onSelectedIdsChange={(next) => { selections.push(next); setIds(next); }}
      initialEntries={entries}
      defaultOpened
    />
  );
}

async function renderSearch(entries = mergePromptEntries(searchGroups, searchModules), selected: string[] = []) {
  selections = [];
  await act(async () => {
    root.render(<AppProviders><SearchHarness entries={entries} selected={selected} /></AppProviders>);
  });
}

function searchInput(): HTMLInputElement {
  const input = document.body.querySelector<HTMLInputElement>('input[data-testid="tag-group-search"]');
  if (input === null) throw new Error("search input not found");
  return input;
}

// Lets the effect that marks the best match run once the options have rendered.
async function settle() {
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
}

async function typeSearch(value: string, input = searchInput()) {
  await act(async () => {
    input.focus();
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await settle();
}

async function pressKey(key: string) {
  await act(async () => {
    searchInput().dispatchEvent(new KeyboardEvent("keydown", { key, code: key, bubbles: true }));
  });
  await settle();
}

async function clickSearch() {
  await act(async () => searchInput().click());
  await settle();
}

function option(id: string): HTMLElement | null {
  return document.body.querySelector<HTMLElement>(`[data-testid="tag-group-search-option-${id}"]`);
}

function optionIds(): string[] {
  return Array.from(document.body.querySelectorAll<HTMLElement>('[data-testid^="tag-group-search-option-"]'), (element) =>
    element.dataset.testid!.replace("tag-group-search-option-", ""));
}

async function chooseOption(id: string) {
  const element = option(id);
  if (element === null) throw new Error(`option ${id} not shown`);
  await act(async () => element.click());
}

/** The option the input names as active, by its entry id, or null when it names none. */
function activeOption(): string | null {
  const id = searchInput().getAttribute("aria-activedescendant");
  if (id === null) return null;
  const element = document.getElementById(id);
  expect(element, `the active descendant ${id} exists`).not.toBeNull();
  expect(element!.hasAttribute("data-combobox-selected"), "the active descendant is the option Enter chooses").toBe(true);
  return element!.dataset.testid!.replace("tag-group-search-option-", "");
}

const pressed = (id: string) => groupButton(id)?.getAttribute("aria-pressed");
const tabSelected = (kind: string) => document.body.querySelector(`[data-testid="tag-group-tab-${kind}"]`)?.getAttribute("aria-selected");
const expanded = () => searchInput().getAttribute("aria-expanded");

describe("TagGroupSelector search by key or label", () => {
  it("sits above the tabs with its own label, lists nothing for an empty query and leaves the tree filter alone", async () => {
    await renderSearch();
    const input = searchInput();
    expect(input.getAttribute("aria-label")).toBe("Find by key or label");
    expect(input.getAttribute("role")).toBe("combobox");
    const tabs = document.body.querySelector('[data-testid="tag-group-tab-style"]')!;
    expect(input.compareDocumentPosition(tabs) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

    await act(async () => input.focus());
    expect(optionIds()).toEqual([]);

    await typeSearch("close");
    const filter = document.body.querySelector<HTMLInputElement>('input[data-testid="tag-group-filter"]')!;
    expect(filter.value).toBe("");
    expect(document.body.querySelector('[data-testid="btn-clear-tag-group-filters"]')).toBeNull();

    await typeSearch("cowboy", filter);
    expect(searchInput().value).toBe("close");
  });

  it("does not open or report itself expanded for an arrow key while the query is empty", async () => {
    await renderSearch();
    await act(async () => searchInput().focus());
    await pressKey("ArrowDown");
    expect(expanded()).toBe("false");
    expect(searchInput().hasAttribute("aria-activedescendant")).toBe(false);
    await pressKey("ArrowUp");
    expect(expanded()).toBe("false");
    await clickSearch();
    expect(expanded()).toBe("false");
  });

  it("offers both kinds with their kind, category, key and group, and choosing a negative one keeps the Style tab", async () => {
    await renderSearch();
    await typeSearch("close");
    expect(optionIds()).toEqual([CLOSE_UP, CLOSE_CROP]);
    expect(document.body.querySelector('[role="listbox"]')?.getAttribute("aria-multiselectable")).toBe("true");
    const style = option(CLOSE_UP)!;
    expect(style.querySelector('[data-testid="tag-group-search-kind"]')?.textContent).toBe("Style");
    expect(style.textContent).toBe("StyleCompositionClose-up特寫framing.close_upCamera framing");
    expect(option(CLOSE_CROP)!.querySelector('[data-testid="tag-group-search-kind"]')?.textContent).toBe("Negative");

    expect(tabSelected("style")).toBe("true");
    await chooseOption(CLOSE_CROP);
    expect(tabSelected("style")).toBe("true");
    expect(tabSelected("negative")).toBe("false");
    expect(pressed(CLOSE_CROP)).toBe("true");
    expect(document.body.querySelector('[data-testid="tag-group-tab-negative"]')?.textContent).toBe("Negative (2) · 1 selected");
  });

  it("shows the heading a query matched beside a label that differs from it, and puts it in the title", async () => {
    await renderSearch();
    await typeSearch("特寫");
    expect(optionIds()).toEqual([CLOSE_UP]);
    const found = option(CLOSE_UP)!;
    expect(found.querySelector('[data-testid="tag-group-search-heading"]')?.textContent).toBe("特寫");
    expect(found.getAttribute("title")).toBe("Close-up\n特寫\nframing.close_up\nCamera framing");

    await typeSearch("orchard");
    expect(option("db-orchard")!.querySelector('[data-testid="tag-group-search-heading"]')).toBeNull();
    expect(option("db-orchard")!.getAttribute("title")).toBe("Orchard notes");
  });

  it("finds a database group by its name and shows no key for it", async () => {
    await renderSearch();
    await typeSearch("orchard");
    expect(optionIds()).toEqual(["db-orchard"]);
    expect(option("db-orchard")!.textContent).toBe("StyleSceneOrchard notes");
    await typeSearch("pear");
    expect(optionIds()).toEqual([]);
    expect(document.body.querySelector('[data-testid="tag-group-search-dropdown"]')?.textContent).toBe("No tag groups match.");
    expect(searchInput().hasAttribute("aria-activedescendant")).toBe(false);
  });

  it("chooses through the pick-one rule, so a second entry of a pick-one pack group evicts the first", async () => {
    await renderSearch();
    await typeSearch("close-up");
    await chooseOption(CLOSE_UP);
    expect(pressed(CLOSE_UP)).toBe("true");
    await typeSearch("cowboy");
    await chooseOption(COWBOY);
    expect(selections.at(-1)).toEqual([COWBOY]);
    expect(pressed(CLOSE_UP)).toBe("false");
    expect(pressed(COWBOY)).toBe("true");
  });

  it("marks a selected option and choosing it again deselects it", async () => {
    await renderSearch(undefined, ["db-blur"]);
    await typeSearch("blur");
    const selected = option("db-blur")!;
    expect(selected.getAttribute("aria-selected")).toBe("true");
    expect(selected.querySelector('[data-testid="tag-group-search-check-db-blur"]')).not.toBeNull();
    await chooseOption("db-blur");
    expect(selections.at(-1)).toEqual([]);
    expect(pressed("db-blur")).toBe("false");
    await typeSearch("blur");
    expect(option("db-blur")!.getAttribute("aria-selected")).toBe("false");
    expect(document.body.querySelector('[data-testid="tag-group-search-check-db-blur"]')).toBeNull();
  });

  it("names the option Enter chooses as the active descendant, after typing and after an arrow key and more typing", async () => {
    await renderSearch();
    await typeSearch("framing");
    expect(optionIds()).toEqual([CLOSE_UP, COWBOY]);
    expect(activeOption()).toBe(CLOSE_UP);
    await pressKey("ArrowDown");
    expect(activeOption()).toBe(COWBOY);
    await pressKey("ArrowUp");
    expect(activeOption()).toBe(CLOSE_UP);
    await pressKey("ArrowDown");

    // The list changes under the moved mark: the best match of the new list is marked and named.
    await typeSearch("framing.c");
    expect(activeOption()).toBe(CLOSE_UP);
    await typeSearch("framing.cow");
    expect(optionIds()).toEqual([COWBOY]);
    expect(activeOption()).toBe(COWBOY);
    await pressKey("Enter");
    expect(selections.at(-1)).toEqual([COWBOY]);
    expect(searchInput().hasAttribute("aria-activedescendant")).toBe(false);
  });

  it("moves with the arrow keys, chooses with Enter, then clears the query and keeps focus for the next one", async () => {
    await renderSearch();
    await typeSearch("framing");
    await pressKey("ArrowDown");
    await pressKey("Enter");
    expect(selections.at(-1)).toEqual([COWBOY]);
    expect(searchInput().value).toBe("");
    expect(document.activeElement).toBe(searchInput());
    expect(optionIds()).toEqual([]);

    // Enter alone takes the best match.
    await typeSearch("orchard");
    await pressKey("Enter");
    expect(selections.at(-1)).toEqual([COWBOY, "db-orchard"]);
    expect(document.body.querySelector('[data-testid="selected-prompt-entries"]')?.textContent).toContain("Ungrouped: Orchard notes");

    await typeSearch("blur");
    expect(optionIds()).toEqual(["db-blur"]);
    expect(expanded()).toBe("true");
    await pressKey("Escape");
    expect(expanded()).toBe("false");
    // The closed dropdown stays mounted, hidden.
    expect(document.body.querySelector<HTMLElement>('[data-testid="tag-group-search-dropdown"]')?.style.display).toBe("none");
    expect(searchInput().value).toBe("blur");
  });

  it("marks the best match again when the list reopens after Escape, by click or by an arrow key, not a selected entry", async () => {
    await renderSearch(undefined, [COWBOY]);
    await typeSearch("framing");
    await pressKey("ArrowDown");
    expect(activeOption()).toBe(COWBOY);
    await pressKey("Escape");
    expect(searchInput().hasAttribute("aria-activedescendant")).toBe(false);

    await clickSearch();
    expect(expanded()).toBe("true");
    expect(activeOption()).toBe(CLOSE_UP);
    await pressKey("Escape");

    // The selected entry is not where an arrow key lands when the list reopens.
    await pressKey("ArrowDown");
    expect(expanded()).toBe("true");
    expect(activeOption()).toBe(CLOSE_UP);
    await pressKey("Enter");
    expect(selections.at(-1)).toEqual([CLOSE_UP]);
  });

  it("ignores Enter, the arrow keys and Escape while an input method is composing", async () => {
    // A keydown during composition, flagged by isComposing or, in some browsers, only by keyCode 229.
    const composing = async (key: string, how: "isComposing" | "keyCode") => {
      const event = new KeyboardEvent("keydown", { key, code: key, bubbles: true, isComposing: how === "isComposing" });
      if (how === "keyCode") Object.defineProperty(event, "keyCode", { value: 229 });
      await act(async () => { searchInput().dispatchEvent(event); });
      await settle();
    };
    await renderSearch();
    await typeSearch("framing");
    expect(activeOption()).toBe(CLOSE_UP);
    for (const how of ["isComposing", "keyCode"] as const) {
      await composing("ArrowDown", how);
      expect(activeOption(), how).toBe(CLOSE_UP);
      await composing("ArrowUp", how);
      expect(activeOption(), how).toBe(CLOSE_UP);
      await composing("Enter", how);
      expect(selections, how).toEqual([]);
      await composing("Escape", how);
      expect(expanded(), how).toBe("true");
    }
    // Once composition ends the same keys act again.
    await pressKey("ArrowDown");
    expect(activeOption()).toBe(COWBOY);
  });

  it("lists at most 50 options and says how many it found", async () => {
    const many = Array.from({ length: 213 }, (_, index) =>
      searchModule({ id: `pack:many:look.${index}`, name: `Look ${String(index).padStart(3, "0")}`, pack: "many", group: "looks" }));
    await renderSearch(mergePromptEntries([], many));
    await typeSearch("look");
    expect(optionIds()).toHaveLength(50);
    expect(document.body.querySelector('[data-testid="tag-group-search-more"]')?.textContent).toBe("Showing 50 of 213. Type more to narrow.");
    await typeSearch("look 21");
    expect(optionIds()).toHaveLength(3);
    expect(document.body.querySelector('[data-testid="tag-group-search-more"]')).toBeNull();
  });
});
