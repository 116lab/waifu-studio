import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PromptModule, TagGroup } from "../../api/client";
import { LOCALE_STORAGE_KEY } from "../../i18n";
import { AppProviders } from "../../theme";
import { englishWords, LocaleSwitch, namesNotStartingWithVisibleText } from "../localeTestKit";
import { mergePromptEntries, type PromptEntry } from "./promptPackEntries";
import { TagGroupSelector } from "./TagGroupSelector";

Object.defineProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT", { configurable: true, value: true });

const apiBase = "https://api.example.test/base";
const timestamp = "2026-01-01T00:00:00Z";

function group(id: string, name: string, kind: TagGroup["kind"], category: string, tags: string[], extra: Partial<TagGroup> = {}): TagGroup {
  return { id, name, kind, category, group: "", description: "", tags, created_at: timestamp, updated_at: timestamp, ...extra };
}

// What the user and the packs supplied: names, groups, categories they typed, descriptions and tags stay as they are.
const databaseGroups: TagGroup[] = [
  group("db-orchard", "Orchard notes", "style", "scene", ["pear trees"]),
  group("db-weather", "Cloud cover", "style", "scene", ["cloudy sky"], { group: "Sky", description: "Soft daylight only" }),
  group("db-mood", "Quiet mood", "style", "my mood", ["calm"]),
  group("db-blur", "Blur fix", "negative", "quality", ["blurry", "lowres"]),
];
const modules: PromptModule[] = [
  {
    id: "pack:garment:coat", name: "Warm coat", label: "", group_label: "", description: "", kind: "style", category: "outfit",
    group: "Outer layers", pick: "one", pack: "garment", pack_title: "Garment notes", tags: ["woven coat"], source: "pack",
  },
  {
    id: "pack:garment:scarf", name: "Light scarf", label: "", group_label: "", description: "", kind: "style", category: "outfit",
    group: "Outer layers", pick: null, pack: "garment", pack_title: "Garment notes", tags: ["light scarf"], source: "pack",
  },
  {
    id: "pack:motion:run", name: "Running", label: "", group_label: "", description: "", kind: "style", category: "action",
    group: "Motion", pick: "many", pack: "motion", pack_title: "Motion pack", tags: ["running"], source: "pack",
  },
];
const DATA = [
  ...databaseGroups.flatMap(({ name, group: groupName, description, tags, category }) => [name, groupName, description, tags.join(", "), category]),
  "My mood", ...modules.flatMap(({ name, group: groupName, pack_title: title, tags }) => [name, groupName, title ?? "", tags.join(", ")]), "Action",
  "cinematic lighting, soft glow",
  // The search names a pack key by the word `key`, which the catalogs keep in English.
  "key",
].filter(Boolean);

let root: Root | undefined;
let container: HTMLDivElement | undefined;
let groups: TagGroup[];
let fetchMock: ReturnType<typeof vi.fn<typeof fetch>>;
let modulesAnswer: () => Response;
let createAnswer: (body: Partial<TagGroup>) => Response;

function response(body: unknown, status = 200): Response {
  return { ok: status >= 200 && status < 300, status, json: async () => body } as Response;
}

async function flush(): Promise<void> {
  for (let index = 0; index < 30; index++) await Promise.resolve();
}

function Harness({ entries, selected }: { entries?: PromptEntry[]; selected: string[] }) {
  const [ids, setIds] = useState(selected);
  return (
    <>
      <LocaleSwitch />
      <TagGroupSelector selectedIds={ids} onSelectedIdsChange={setIds} initialEntries={entries} defaultOpened />
    </>
  );
}

async function render(entries: PromptEntry[] | null = mergePromptEntries(databaseGroups, modules), selected: string[] = []): Promise<HTMLElement> {
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  await act(async () => {
    root?.render(<AppProviders><Harness entries={entries ?? undefined} selected={selected} /></AppProviders>);
    await flush();
  });
  return container;
}

async function click(target: string | Element | null | undefined): Promise<void> {
  const element = typeof target === "string" ? document.body.querySelector(target) : target;
  if (!(element instanceof HTMLElement)) throw new Error(`Expected an element to click: ${String(target)}`);
  await act(async () => {
    element.click();
    await flush();
  });
}

async function setInput(testId: string, value: string): Promise<void> {
  const holder = document.body.querySelector(`[data-testid="${testId}"]`);
  const element = holder instanceof HTMLInputElement || holder instanceof HTMLTextAreaElement ? holder : holder?.querySelector("input, textarea");
  if (!(element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement)) throw new Error(`Expected input ${testId}`);
  await act(async () => {
    const prototype = element instanceof HTMLInputElement ? HTMLInputElement.prototype : HTMLTextAreaElement.prototype;
    Object.getOwnPropertyDescriptor(prototype, "value")?.set?.call(element, value);
    element.dispatchEvent(new Event("input", { bubbles: true }));
    element.dispatchEvent(new Event("change", { bubbles: true }));
    await flush();
  });
}

async function shown(testId: string): Promise<void> {
  await vi.waitFor(() => expect(document.body.querySelector(`[data-testid="${testId}"]`), testId).not.toBeNull());
}

const text = (testId: string) => document.body.querySelector(`[data-testid="${testId}"]`)?.textContent;
const attribute = (testId: string, name: string) => document.body.querySelector(`[data-testid="${testId}"]`)?.getAttribute(name);
const modalTitles = () => Array.from(document.body.querySelectorAll(".mantine-Modal-title"), title => title.textContent);

function lastModal(): HTMLElement {
  const modals = document.body.querySelectorAll<HTMLElement>(".mantine-Modal-content");
  const found = modals[modals.length - 1];
  if (found === undefined) throw new Error("Expected a modal");
  return found;
}

beforeEach(() => {
  window.localStorage.setItem(LOCALE_STORAGE_KEY, "zh-Hant");
  vi.stubEnv("VITE_API_BASE", apiBase);
  groups = structuredClone(databaseGroups);
  modulesAnswer = () => response({ modules, errors: [], error_count: 0 });
  createAnswer = body => response(group("db-created", body.name ?? "", body.kind ?? "style", body.category ?? "general", body.tags ?? []), 201);
  fetchMock = vi.fn<typeof fetch>(async (input, init) => {
    const path = String(input).replace(apiBase, "");
    const method = init?.method ?? "GET";
    if (path.startsWith("/prompt-modules")) return modulesAnswer();
    if (path === "/tag-groups" && method === "GET") return response(groups);
    if (path === "/tag-groups" && method === "POST") return createAnswer(JSON.parse(String(init?.body)) as Partial<TagGroup>);
    if (path.startsWith("/tag-groups/") && method === "PATCH") {
      const id = path.split("/")[2]!;
      const current = groups.find(item => item.id === id)!;
      Object.assign(current, JSON.parse(String(init?.body)) as Partial<TagGroup>);
      return response(current);
    }
    throw new Error(`Unexpected request ${method} ${path}`);
  });
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(async () => {
  if (root !== undefined) await act(async () => root?.unmount());
  root = undefined;
  container?.remove();
  container = undefined;
  document.documentElement.lang = "";
  window.localStorage.clear();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("tag groups in Traditional Chinese", () => {
  it("translates the selector, its tabs, headings, rules and selected list and keeps names and tags as supplied", async () => {
    const selector = await render(mergePromptEntries(databaseGroups, modules), ["db-weather", "pack:garment:coat", "db-orchard"]);
    expect(text("btn-toggle-tag-groups")).toBe("▼ 🏷️ 標籤組");
    expect(Array.from(selector.querySelectorAll(".mantine-Badge-root")).slice(0, 3).map(badge => badge.textContent))
      .toEqual(["風格 6 個", "負面 1 個", "已選取 3 個"]);
    expect(text("btn-clear-tag-groups")).toBe("清除選取");
    expect(text("btn-manage-tag-groups")).toBe("⚙️ 管理標籤組");
    expect(text("tag-group-tab-style")).toBe("風格（6）· 已選取 3 個");
    expect(text("tag-group-tab-negative")).toBe("負面（1）");
    const headings = Array.from(selector.querySelectorAll('[data-testid^="prompt-category-toggle-"]'), heading => heading.textContent);
    expect(headings.slice(0, 4)).toEqual(["▼Action · 1", "▼服裝 · 2 · 已選取 1 個", "▼場景 · 2 · 已選取 2 個", "▼My mood · 1"]);
    expect(selector.querySelector('[data-group-name="Outer layers"] [data-testid^="prompt-entry-group-toggle-"]')?.textContent)
      .toBe("Outer layers · 2 項 · 已選取 1 個");
    expect(Array.from(selector.querySelectorAll('[data-testid^="prompt-entry-group-rule-"]'), badge => badge.textContent))
      .toEqual(["可疊加", "單選"]);
    expect(Array.from(selector.querySelectorAll('[data-testid^="selected-prompt-entry-"]'), chip => chip.textContent))
      .toEqual(["Outer layers：Warm coat", "未分群組：Orchard notes", "Sky：Cloud cover"]);
    expect(attribute("selected-prompt-entry-db-orchard", "aria-label")).toBe("未分群組：Orchard notes，取消選取");
    expect(text("selected-description-db-weather")).toBe("Cloud cover：Soft daylight only");
    expect(attribute("tag-group-pack:garment:coat", "title")).toBe("標籤：woven coat\n提示詞包：Garment notes");
    expect(text("tag-group-pack:garment:coat")).toBe("服裝Warm coat提示詞包");
    expect(attribute("tag-group-db-blur", "title")).toBe("負面標籤：blurry, lowres");
    expect(attribute("tag-group-filter", "placeholder")).toBe("篩選標籤組");
    expect(attribute("tag-group-filter", "aria-label")).toBe("篩選標籤組");
    expect(selector.querySelector('[data-testid="tag-group-category-filter"]')?.closest(".mantine-InputWrapper-root")?.querySelector("label")?.textContent).toBe("分類");
    expect(text("btn-collapse-categories-style")).toBe("全部收合");
    expect(text("btn-expand-categories-style")).toBe("全部展開");
    expect(englishWords(selector, DATA)).toEqual([]);
    expect(namesNotStartingWithVisibleText(selector)).toEqual([]);

    await setInput("tag-group-filter", "no such group");
    expect(text("btn-clear-tag-group-filters")).toBe("清除篩選");
    expect(selector.textContent).toContain("沒有符合篩選條件的標籤組。");
  });

  it("names the search, each option's kind and category, and the lines for no match and for more matches", async () => {
    const many = Array.from({ length: 60 }, (_, index) => ({ ...modules[0]!, id: `pack:garment:look.${index}`, name: `Look ${index}` }));
    // A custom 「場景」 beside one stored as its marked name is numbered, as the tree names it.
    const customs = [
      group("db-custom", "Custom place", "style", "場景", ["harbour"]),
      group("db-literal", "Literal place", "style", "場景（自訂）", ["pier"]),
    ];
    const selector = await render(mergePromptEntries([...databaseGroups, ...customs], [...modules, ...many]));
    expect(attribute("tag-group-search", "aria-label")).toBe("依 key 或名稱搜尋");
    expect(attribute("tag-group-search", "placeholder")).toBe("依 key 或名稱搜尋");

    await setInput("tag-group-search", "coat");
    expect(text("tag-group-search-option-pack:garment:coat")).toBe("風格服裝Warm coatcoatOuter layers");
    await setInput("tag-group-search", "blur");
    expect(text("tag-group-search-option-db-blur")).toBe("負面畫質Blur fix");
    await setInput("tag-group-search", "place");
    const categories = () => Array.from(document.body.querySelectorAll('[data-testid="tag-group-search-category"]'), (badge) => badge.textContent);
    expect(categories()).toEqual(["場景（自訂 2）", "場景（自訂）"]);
    await setInput("tag-group-search", "orchard");
    expect(categories()).toEqual(["場景"]);
    await setInput("tag-group-search", "no such entry");
    expect(text("tag-group-search-dropdown")).toBe("沒有符合的標籤組。");
    await setInput("tag-group-search", "look");
    expect(text("tag-group-search-more")).toBe("共 60 個符合，只顯示前 50 個；輸入更多文字以縮小範圍。");
    expect(text("tag-group-tab-style")).toBe("風格（68）");
    expect(selector.querySelector('[data-testid="tag-group-tab-style"]')?.getAttribute("aria-selected")).toBe("true");
  });

  it("says how to create the first group of each kind", async () => {
    const selector = await render([]);
    expect(selector.textContent).toContain("還沒有風格標籤組。請用右上角的「管理標籤組」建立。");
    await click('[data-testid="tag-group-tab-negative"]');
    expect(selector.textContent).toContain("還沒有負面標籤組。請用右上角的「管理標籤組」建立。");
    expect(englishWords(selector, DATA)).toEqual([]);
  });

  it("translates group management, saves a translated category name as its stored value, and shows a duplicate name by its code with the note", async () => {
    await render();
    await click('[data-testid="btn-manage-tag-groups"]');
    await shown("input-tag-group-name");
    const manage = lastModal();
    expect(modalTitles()).toContain("⚙️ 管理標籤組");
    expect(manage.querySelector(".mantine-Modal-close")?.getAttribute("aria-label")).toBe("關閉標籤組管理");
    expect(Array.from(manage.querySelectorAll("label"), label => label.textContent)).toEqual(expect.arrayContaining([
      "名稱 *", "分類", "群組", "說明（選填）", "標籤（以逗號分隔） *",
    ]));
    expect(manage.textContent).toContain("新增標籤組");
    expect(manage.textContent).toContain("種類");
    expect(Array.from(manage.querySelectorAll('[data-testid="select-tag-group-kind"] label'), label => label.textContent)).toEqual(["風格", "負面"]);
    expect(attribute("input-tag-group-name", "placeholder")).toBe("例如：電影感光影、人體修正");
    expect(manage.querySelector('[data-testid="input-tag-group-tags"]')?.getAttribute("placeholder")).toBe("例如：cinematic lighting, soft glow");
    expect(text("btn-save-tag-group")).toBe("建立標籤組");
    expect(text("btn-manage-categories")).toBe("管理分類");
    expect(manage.textContent).toContain("現有的標籤組（4）");
    expect(Array.from(document.body.querySelectorAll('[data-testid="tag-group-item-db-blur"] .mantine-Badge-root'), badge => badge.textContent))
      .toEqual(["負面", "畫質"]);
    expect(text("btn-change-category-db-blur")).toBe("變更分類");
    expect(text("btn-edit-tag-group-db-blur")).toBe("編輯");
    expect(text("btn-delete-tag-group-db-blur")).toBe("刪除");
    expect((document.body.querySelector('[data-testid="select-tag-group-category"]') as HTMLInputElement).value).toBe("一般");
    expect(text("tag-group-category-saved-as")).toBe("儲存為：general");
    // "Saved as" names the value that is stored, which is the same in every language.
    expect(englishWords(manage, [...DATA, "儲存為：general"])).toEqual([]);
    expect(namesNotStartingWithVisibleText(manage)).toEqual([]);

    await click('[data-testid="btn-save-tag-group"]');
    expect(manage.textContent).toContain("請輸入標籤組名稱（1 到 64 個字元）。");
    await setInput("input-tag-group-name", "Studio glow");
    await click('[data-testid="btn-save-tag-group"]');
    expect(manage.textContent).toContain("請至少輸入一個標籤。");
    await setInput("select-tag-group-category", "場景");
    expect(text("tag-group-category-saved-as")).toBe("儲存為：scene");
    await setInput("input-tag-group-tags", "rim light，soft glow");
    createAnswer = () => response({ detail: "a style tag group with this name already exists", code: "tag_group_name_conflict", params: { kind: "style" } }, 409);
    await click('[data-testid="btn-save-tag-group"]');
    expect(manage.textContent).toContain("已有同名的「風格」標籤組；同一種類的名稱不可重複，與群組無關。");
    expect(manage.textContent).not.toContain("already exists");
    createAnswer = () => response({}, 500);
    await click('[data-testid="btn-save-tag-group"]');
    expect(manage.textContent).toContain("標籤組操作失敗。");
    const posts = fetchMock.mock.calls.filter(([, init]) => init?.method === "POST").map(([, init]) => JSON.parse(String(init?.body)) as Partial<TagGroup>);
    expect(posts.at(-1)).toMatchObject({ name: "Studio glow", category: "scene", tags: ["rim light", "soft glow"] });

    await click('[data-testid="btn-edit-tag-group-db-blur"]');
    expect(manage.textContent).toContain("編輯標籤組");
    expect(text("btn-save-tag-group")).toBe("儲存變更");
    expect(text("btn-cancel-edit-tag-group")).toBe("取消編輯");

    await click('[data-testid="btn-change-category-db-blur"]');
    await shown("change-category-db-blur-scene");
    const items = Array.from(document.body.querySelectorAll('[data-testid^="change-category-db-blur-"]'), item => item.textContent);
    expect(items).toEqual(expect.arrayContaining(["畫風", "光影", "構圖", "畫質", "人體結構", "一般", "場景", "服裝", "姿勢", "my mood"]));

    await click('[data-testid="btn-delete-tag-group-db-blur"]');
    await shown("btn-confirm-delete-tag-group");
    expect(modalTitles()).toContain("要刪除標籤組嗎？");
    expect(lastModal().textContent).toContain("要刪除標籤組「Blur fix」嗎？此動作無法復原。");
    expect(text("btn-cancel-delete-tag-group")).toBe("取消");
    expect(text("btn-confirm-delete-tag-group")).toBe("刪除");
  });

  it("translates the categories dialog and the move dialog, and moves to a category picked by its translated name", async () => {
    await render();
    await click('[data-testid="btn-manage-tag-groups"]');
    await shown("input-tag-group-name");
    await click('[data-testid="btn-manage-categories"]');
    await shown("pick-one-scene");
    const categories = lastModal();
    expect(modalTitles()).toContain("管理分類");
    expect(categories.querySelector(".mantine-Modal-close")?.getAttribute("aria-label")).toBe("關閉分類管理");
    expect(categories.textContent).toContain("場景風格 2負面 0一次只選一個有明確規則的提示詞包群組會依照自己的規則。移動標籤組…");
    expect(englishWords(categories, DATA)).toEqual([]);

    await click('[data-testid="btn-move-category-my mood"]');
    await shown("input-move-category-target");
    const move = lastModal();
    expect(modalTitles()).toContain("將標籤組移到其他分類");
    expect(move.textContent).toContain("從 my mood 移出（1 個標籤組）");
    expect(move.querySelector("strong")?.textContent).toBe("my mood");
    expect(move.querySelector('[data-testid="input-move-category-target"]')?.getAttribute("placeholder")).toBe("選擇或輸入分類");
    await setInput("input-move-category-target", "服裝");
    expect(text("move-category-saved-as")).toBe("儲存為：outfit");
    expect(text("move-category-preview")).toBe("1 個標籤組將移到 服裝。移動後的標籤組會開啟「一次只選一個」。");
    await setInput("input-move-category-target", "場景");
    expect(text("move-category-preview")).toBe("1 個標籤組將移到 場景。這會與現有的分類合併。移動後的標籤組會開啟「一次只選一個」。");
    expect(text("btn-confirm-move-category")).toBe("移動 1 個標籤組");
    expect(englishWords(move, [...DATA, "my mood", "scene", "outfit"])).toEqual([]);
    await click('[data-testid="btn-confirm-move-category"]');
    expect(JSON.parse(String(fetchMock.mock.calls.find(([, init]) => init?.method === "PATCH")?.[1]?.body))).toEqual({ category: "scene" });
    expect(text("move-category-result")).toBe("已移動 1 / 1 個");
    await setInput("input-move-category-target", "my mood");
    expect(move.textContent).toContain("請選擇不同的分類。");
  });

  it("a prompt-pack warning on screen follows a language switch and keeps the pack errors as given", async () => {
    modulesAnswer = () => response({
      modules: [],
      errors: [
        { path: "packs/a.json", message: "bad group" },
        { path: "packs/b.json", message: "bad tag" },
        { path: "packs/c.json", message: "bad pick" },
      ],
      error_count: 4,
    });
    await render(null);
    await vi.waitFor(() => expect(text("prompt-pack-warning")).toBeTruthy());
    expect(text("prompt-pack-warning")).toBe(
      "部分提示詞包無法載入（4 個錯誤）。packs/a.json: bad group；packs/b.json: bad tag；packs/c.json: bad pick；還有 1 個錯誤",
    );
    await click('[data-testid="locale-switch"]');
    expect(text("prompt-pack-warning")).toBe(
      "Some prompt packs could not be loaded (4 errors). packs/a.json: bad group; packs/b.json: bad tag; packs/c.json: bad pick; 1 more error",
    );
    await click('[data-testid="locale-switch"]');
    expect(text("prompt-pack-warning")).toContain("部分提示詞包無法載入");
  });

  it("names a failed pack request with the API error by its code or its words, or a translated fallback when it has none", async () => {
    modulesAnswer = () => response({ detail: "module service offline" }, 503);
    await render(null);
    await vi.waitFor(() => expect(text("prompt-pack-warning")).toBeTruthy());
    expect(text("prompt-pack-warning")).toBe("無法載入提示詞包（1 個錯誤）。module service offline");
    await act(async () => root?.unmount());
    container?.remove();

    // An api without the route answers with a code the catalogs translate.
    modulesAnswer = () => response({ detail: "Not Found", code: "not_found" }, 404);
    await render(null);
    await vi.waitFor(() => expect(text("prompt-pack-warning")).toBeTruthy());
    expect(text("prompt-pack-warning")).toBe("無法載入提示詞包（1 個錯誤）。api 服務找不到這個路徑。");
    await act(async () => root?.unmount());
    container?.remove();

    // The api answered without saying why: the generic fallback, not "unable to reach".
    modulesAnswer = () => response({}, 500);
    await render(null);
    await vi.waitFor(() => expect(text("prompt-pack-warning")).toBeTruthy());
    expect(text("prompt-pack-warning")).toBe("無法載入提示詞包（1 個錯誤）。操作失敗。");
    await click('[data-testid="locale-switch"]');
    expect(text("prompt-pack-warning")).toBe("Prompt packs could not be loaded (1 error). Request failed.");
    await act(async () => root?.unmount());
    container?.remove();

    // fetch rejects with a TypeError when the api cannot be reached; its browser text is not shown.
    window.localStorage.setItem(LOCALE_STORAGE_KEY, "zh-Hant");
    modulesAnswer = () => { throw new TypeError("Failed to fetch"); };
    await render(null);
    await vi.waitFor(() => expect(text("prompt-pack-warning")).toBeTruthy());
    expect(text("prompt-pack-warning")).toBe("無法載入提示詞包（1 個錯誤）。無法連線到 api 服務。");
    await click('[data-testid="locale-switch"]');
    expect(text("prompt-pack-warning")).toBe("Prompt packs could not be loaded (1 error). Unable to reach the API.");
  });
});

// A custom category stored under the name a standard category has in Chinese.
const customScene = "場景";

/** The checks for a custom category spelled like a translated standard name, run in one locale. */
function customCategoryChecks(locale: "zh-Hant" | "en") {
  const withCustom = () => [...databaseGroups, group("db-custom", "Old street", "style", customScene, ["old street"])];
  const patches = () => fetchMock.mock.calls.filter(([, init]) => init?.method === "PATCH")
    .map(([input, init]) => [String(input).split("/tag-groups/")[1], JSON.parse(String(init?.body)) as Partial<TagGroup>] as const);
  const categoryField = () => (document.body.querySelector('[data-testid="select-tag-group-category"]') as HTMLInputElement).value;
  const savedAs = (value: string) => (locale === "zh-Hant" ? `儲存為：${value}` : `Saved as: ${value}`);
  // In Chinese the custom category shares the standard Scene's name and is marked as custom; in English it does not.
  const standardShown = locale === "zh-Hant" ? "場景" : "Scene";
  const customShown = locale === "zh-Hant" ? "場景（自訂）" : customScene;
  const openManage = async () => {
    await render(mergePromptEntries(withCustom(), []));
    await click('[data-testid="btn-manage-tag-groups"]');
    await shown("btn-manage-categories");
  };
  const openMove = async () => {
    await openManage();
    await click('[data-testid="btn-manage-categories"]');
    await shown("btn-move-category-my mood");
    await click('[data-testid="btn-move-category-my mood"]');
    await shown("input-move-category-target");
  };

  return {
    setUp() {
      window.localStorage.setItem(LOCALE_STORAGE_KEY, locale);
      groups = structuredClone(withCustom());
    },
    async editTagsOnly() {
      await openManage();
      await click('[data-testid="btn-edit-tag-group-db-custom"]');
      expect(categoryField()).toBe(customShown);
      await setInput("input-tag-group-tags", "old street, rain");
      await click('[data-testid="btn-save-tag-group"]');
      expect(patches()).toEqual([["db-custom", expect.objectContaining({ category: customScene, tags: ["old street", "rain"] })]]);
    },
    async editStandard() {
      await openManage();
      await click('[data-testid="btn-edit-tag-group-db-orchard"]');
      expect(categoryField()).toBe(standardShown);
      await setInput("input-tag-group-tags", "pear trees, dusk");
      await click('[data-testid="btn-save-tag-group"]');
      expect(patches()).toEqual([["db-orchard", expect.objectContaining({ category: "scene" })]]);
    },
    async createInCustom() {
      await openManage();
      await setInput("input-tag-group-name", "Night stall");
      await setInput("select-tag-group-category", customShown);
      expect(text("tag-group-category-saved-as")).toBe(savedAs(customScene));
      await setInput("input-tag-group-tags", "night stall");
      await click('[data-testid="btn-save-tag-group"]');
      const post = fetchMock.mock.calls.find(([, init]) => init?.method === "POST")?.[1]?.body;
      expect(JSON.parse(String(post))).toMatchObject({ name: "Night stall", category: customScene });
    },
    async createInStandard() {
      await openManage();
      await setInput("select-tag-group-category", standardShown);
      expect(text("tag-group-category-saved-as")).toBe(savedAs("scene"));
    },
    async moveIntoCustom() {
      await openMove();
      await setInput("input-move-category-target", customShown);
      expect(text("move-category-saved-as")).toBe(savedAs(customScene));
      await click('[data-testid="btn-confirm-move-category"]');
      expect(patches()).toEqual([["db-mood", { category: customScene }]]);
    },
    async moveIntoStandard() {
      await openMove();
      await setInput("input-move-category-target", standardShown);
      expect(text("move-category-saved-as")).toBe(savedAs("scene"));
      await click('[data-testid="btn-confirm-move-category"]');
      expect(patches()).toEqual([["db-mood", { category: "scene" }]]);
    },
    async namesBothApart() {
      const selector = await render(mergePromptEntries(withCustom(), []));
      expect(selector.querySelector(`[data-testid="prompt-category-toggle-${encodeURIComponent("scene")}"]`)?.textContent)
        .toBe(`▼${standardShown} · 2`);
      expect(selector.querySelector(`[data-testid="prompt-category-toggle-${encodeURIComponent(customScene)}"]`)?.textContent)
        .toBe(`▼${customShown} · 1`);
      expect(document.body.querySelector('[data-testid="tag-group-db-custom"] .mantine-Badge-root')?.textContent).toBe(customShown);
      await click('[data-testid="btn-manage-tag-groups"]');
      await shown("btn-change-category-db-mood");
      await click('[data-testid="btn-change-category-db-mood"]');
      await shown("change-category-db-mood-scene");
      expect(text("change-category-db-mood-scene")).toBe(standardShown);
      expect(text(`change-category-db-mood-${customScene}`)).toBe(customShown);
      await click(`[data-testid="change-category-db-mood-${customScene}"]`);
      expect(patches()).toEqual([["db-mood", { category: customScene }]]);
      await click('[data-testid="btn-manage-categories"]');
      await shown("pick-one-scene");
      const rowName = (key: string) => document.body.querySelector(`[data-testid="pick-one-${key}"]`)
        ?.closest(".mantine-Group-root")?.querySelector("p")?.textContent;
      expect(rowName("scene")).toBe(standardShown);
      expect(rowName(customScene)).toBe(customShown);
    },
  };
}

describe("a custom category spelled like a translated standard name, in zh-Hant", () => {
  const checks = customCategoryChecks("zh-Hant");
  beforeEach(checks.setUp);
  it("keeps the stored category when only a group's tags are edited", checks.editTagsOnly);
  it("keeps a standard category when a group in it is edited, whatever the custom one is called", checks.editStandard);
  it("creates a group in the existing custom category when its name is typed", checks.createInCustom);
  it("saves the standard category when its own name is typed", checks.createInStandard);
  it("moves groups into the existing custom category when its name is typed", checks.moveIntoCustom);
  it("moves groups into the standard category when its own name is typed", checks.moveIntoStandard);
  it("names the custom category apart from the standard one in the headings, the menu and the categories dialog", checks.namesBothApart);
});

describe("a custom category spelled like a translated standard name, in en", () => {
  const checks = customCategoryChecks("en");
  beforeEach(checks.setUp);
  it("keeps the stored category when only a group's tags are edited", checks.editTagsOnly);
  it("keeps a standard category when a group in it is edited, whatever the custom one is called", checks.editStandard);
  it("creates a group in the existing custom category when its name is typed", checks.createInCustom);
  it("saves the standard category when its own name is typed", checks.createInStandard);
  it("moves groups into the existing custom category when its name is typed", checks.moveIntoCustom);
  it("moves groups into the standard category when its own name is typed", checks.moveIntoStandard);
  it("names the custom category apart from the standard one in the headings, the menu and the categories dialog", checks.namesBothApart);
});

// A custom category stored as exactly the name the custom 「場景」 is marked with in Chinese.
const literalMarked = "場景（自訂）";

/** The checks for a category stored as a marked name, beside the custom 「場景」 and the standard Scene, run in one locale. */
function literalMarkedChecks(locale: "zh-Hant" | "en") {
  const withBoth = () => [
    ...databaseGroups,
    group("db-custom", "Old street", "style", customScene, ["old street"]),
    group("db-literal", "Lantern alley", "style", literalMarked, ["lantern alley"]),
  ];
  const patches = () => fetchMock.mock.calls.filter(([, init]) => init?.method === "PATCH")
    .map(([input, init]) => [String(input).split("/tag-groups/")[1], JSON.parse(String(init?.body)) as Partial<TagGroup>] as const);
  const savedAs = (value: string) => (locale === "zh-Hant" ? `儲存為：${value}` : `Saved as: ${value}`);
  // The literal category keeps its own name; in Chinese the custom 「場景」 is marked and numbered past it.
  const shownNames = locale === "zh-Hant"
    ? { scene: "場景", custom: "場景（自訂 2）", literal: literalMarked }
    : { scene: "Scene", custom: customScene, literal: literalMarked };
  const openManage = async () => {
    await render(mergePromptEntries(withBoth(), []));
    await click('[data-testid="btn-manage-tag-groups"]');
    await shown("btn-manage-categories");
  };
  const openMove = async () => {
    await openManage();
    await click('[data-testid="btn-manage-categories"]');
    await shown("btn-move-category-my mood");
    await click('[data-testid="btn-move-category-my mood"]');
    await shown("input-move-category-target");
  };

  return {
    setUp() {
      window.localStorage.setItem(LOCALE_STORAGE_KEY, locale);
      groups = structuredClone(withBoth());
    },
    async namesAllThreeApart() {
      const selector = await render(mergePromptEntries(withBoth(), []));
      const heading = (value: string) => selector.querySelector(`[data-testid="prompt-category-toggle-${encodeURIComponent(value)}"]`)?.textContent;
      expect([heading("scene"), heading(customScene), heading(literalMarked)])
        .toEqual([`▼${shownNames.scene} · 2`, `▼${shownNames.custom} · 1`, `▼${shownNames.literal} · 1`]);
      const badge = (id: string) => document.body.querySelector(`[data-testid="tag-group-${id}"] .mantine-Badge-root`)?.textContent;
      expect([badge("db-orchard"), badge("db-custom"), badge("db-literal")]).toEqual([shownNames.scene, shownNames.custom, shownNames.literal]);
      await click('[data-testid="btn-manage-tag-groups"]');
      await shown("btn-change-category-db-mood");
      await click('[data-testid="btn-change-category-db-mood"]');
      await shown("change-category-db-mood-scene");
      expect([text("change-category-db-mood-scene"), text(`change-category-db-mood-${customScene}`), text(`change-category-db-mood-${literalMarked}`)])
        .toEqual([shownNames.scene, shownNames.custom, shownNames.literal]);
      const items = Array.from(document.body.querySelectorAll('[data-testid^="change-category-db-mood-"]'), (item) => item.textContent);
      expect(new Set(items).size).toBe(items.length);
      await click(`[data-testid="change-category-db-mood-${literalMarked}"]`);
      expect(patches()).toEqual([["db-mood", { category: literalMarked }]]);
      await click('[data-testid="btn-manage-categories"]');
      await shown("pick-one-scene");
      const rowName = (key: string) => document.body.querySelector(`[data-testid="pick-one-${key}"]`)
        ?.closest(".mantine-Group-root")?.querySelector("p")?.textContent;
      expect([rowName("scene"), rowName(customScene), rowName(literalMarked)]).toEqual([shownNames.scene, shownNames.custom, shownNames.literal]);
    },
    async createInEach() {
      await openManage();
      await setInput("select-tag-group-category", shownNames.literal);
      expect(text("tag-group-category-saved-as")).toBe(savedAs(literalMarked));
      await setInput("select-tag-group-category", shownNames.custom);
      expect(text("tag-group-category-saved-as")).toBe(savedAs(customScene));
      await setInput("select-tag-group-category", shownNames.scene);
      expect(text("tag-group-category-saved-as")).toBe(savedAs("scene"));
      await setInput("input-tag-group-name", "Paper lanterns");
      await setInput("select-tag-group-category", shownNames.literal);
      await setInput("input-tag-group-tags", "paper lanterns");
      await click('[data-testid="btn-save-tag-group"]');
      const post = fetchMock.mock.calls.find(([, init]) => init?.method === "POST")?.[1]?.body;
      expect(JSON.parse(String(post))).toMatchObject({ name: "Paper lanterns", category: literalMarked });
    },
    async moveIntoLiteral() {
      await openMove();
      await setInput("input-move-category-target", shownNames.custom);
      expect(text("move-category-saved-as")).toBe(savedAs(customScene));
      await setInput("input-move-category-target", shownNames.literal);
      expect(text("move-category-saved-as")).toBe(savedAs(literalMarked));
      await click('[data-testid="btn-confirm-move-category"]');
      expect(patches()).toEqual([["db-mood", { category: literalMarked }]]);
    },
  };
}

describe("a category stored as a marked name beside the custom one it marks, in zh-Hant", () => {
  const checks = literalMarkedChecks("zh-Hant");
  beforeEach(checks.setUp);
  it("names the standard, the custom and the literal category apart in the headings, badges, menu and categories dialog", checks.namesAllThreeApart);
  it("creates a group in each of them by the name it is shown with", checks.createInEach);
  it("moves groups into the literal category by its own name", checks.moveIntoLiteral);
});

describe("a category stored as a marked name beside the custom one it marks, in en", () => {
  const checks = literalMarkedChecks("en");
  beforeEach(checks.setUp);
  it("names the standard, the custom and the literal category apart in the headings, badges, menu and categories dialog", checks.namesAllThreeApart);
  it("creates a group in each of them by the name it is shown with", checks.createInEach);
  it("moves groups into the literal category by its own name", checks.moveIntoLiteral);
});

describe("the move dialog in English", () => {
  it("names a single group in the singular", async () => {
    window.localStorage.setItem(LOCALE_STORAGE_KEY, "en");
    await render();
    await click('[data-testid="btn-manage-tag-groups"]');
    await shown("btn-manage-categories");
    await click('[data-testid="btn-manage-categories"]');
    await shown("btn-move-category-my mood");
    await click('[data-testid="btn-move-category-my mood"]');
    await shown("input-move-category-target");
    expect(lastModal().textContent).toContain("Moving from my mood (1 group)");
    await setInput("input-move-category-target", "Outfit");
    expect(text("move-category-preview")).toBe("1 group will move to Outfit. Pick one at a time will be on for the moved groups.");
    expect(text("btn-confirm-move-category")).toBe("Move 1 group");
  });
});
