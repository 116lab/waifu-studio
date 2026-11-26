import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CharacterCard } from "../../api/client";
import { LOCALE_STORAGE_KEY } from "../../i18n";
import { AppProviders } from "../../theme";
import { englishWords, LocaleSwitch, namesNotStartingWithVisibleText } from "../localeTestKit";
import { allMoeTags, MOE_CATEGORIES } from "../palette/moeAttributes";
import CharacterDrawer from "./CharacterDrawer";

Object.defineProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT", { configurable: true, value: true });

const apiBase = "https://api.example.test/base";

// What the user saved: it must stay as it was typed in every language.
const CARD: CharacterCard = {
  id: "char-1",
  name: "Megumin Arch",
  prompt_tags: "arch mage, crimson eyes, witch hat",
  seed: 12345,
  preset: "waifu-v1",
  album_id: "alb-1",
  created_at: "2026-01-01T00:00:00Z",
  updated_at: "2026-01-01T00:00:00Z",
};
const PLAIN_CARD: CharacterCard = { ...CARD, id: "char-2", name: "Plain Aqua", prompt_tags: "", seed: null, preset: null, album_id: null };
const ALBUM = "Explosion Album";
const TYPED_PROMPT = "red scarf";
const USER_DATA = [CARD.name, CARD.prompt_tags, CARD.preset!, PLAIN_CARD.name, ALBUM, TYPED_PROMPT];
// Prompt tags: the palette's options write them, and examples show them as they are written.
const PROMPT_TAGS = [
  ...allMoeTags(MOE_CATEGORIES).map(({ tag }) => tag),
  "blue hair, short hair, maid, maid headdress, blue eyes",
  "{characters}",
];
const ALLOWED = [...USER_DATA, ...PROMPT_TAGS];

let root: Root | undefined;
let container: HTMLDivElement | undefined;
let listAnswer: () => Response;
let createAnswer: (body: Record<string, unknown>) => Response;
let fetchMock: ReturnType<typeof vi.fn<typeof fetch>>;

function response(body: unknown, status = 200): Response {
  return { ok: status < 400, status, json: async () => body } as Response;
}

async function flush(): Promise<void> {
  for (let index = 0; index < 30; index++) await Promise.resolve();
}

async function renderDrawer(props: Partial<Parameters<typeof CharacterDrawer>[0]> = {}): Promise<void> {
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  await act(async () => {
    root?.render(
      <AppProviders>
        <LocaleSwitch />
        <CharacterDrawer opened onClose={() => {}} selectedCharacterIds={[CARD.id]} onAddDraft={() => {}} {...props} />
      </AppProviders>,
    );
    await flush();
  });
}

async function click(element: Element | null | undefined): Promise<void> {
  if (!(element instanceof HTMLElement)) throw new Error("Expected an element to click");
  await act(async () => {
    element.click();
    await flush();
  });
}

const byTestId = (id: string) => document.body.querySelector<HTMLElement>(`[data-testid="${id}"]`);

function drawer(): HTMLElement {
  const found = document.body.querySelector<HTMLElement>(".mantine-Drawer-content");
  if (found === null) throw new Error("Expected the character drawer");
  return found;
}

function modal(): HTMLElement {
  const found = document.body.querySelector<HTMLElement>(".mantine-Modal-content");
  if (found === null) throw new Error("Expected the character modal");
  return found;
}

async function typeInto(element: HTMLInputElement | HTMLTextAreaElement, value: string): Promise<void> {
  await act(async () => {
    const prototype = element instanceof HTMLInputElement ? HTMLInputElement.prototype : HTMLTextAreaElement.prototype;
    Object.getOwnPropertyDescriptor(prototype, "value")!.set!.call(element, value);
    element.dispatchEvent(new Event("input", { bubbles: true }));
    await flush();
  });
}

const labelTexts = (scope: Element) => Array.from(scope.querySelectorAll("label"), label => label.textContent);

beforeEach(() => {
  window.localStorage.setItem(LOCALE_STORAGE_KEY, "zh-Hant");
  vi.stubEnv("VITE_API_BASE", apiBase);
  listAnswer = () => response([CARD, PLAIN_CARD]);
  createAnswer = body => response({ ...CARD, ...body, id: "char-new" }, 201);
  fetchMock = vi.fn<typeof fetch>(async (input, init) => {
    const path = String(input).replace(apiBase, "");
    const method = init?.method ?? "GET";
    if (path === "/albums") return response([{ id: "alb-1", name: ALBUM, item_count: 1, created_at: CARD.created_at }]);
    if (path === "/characters" && method === "GET") return listAnswer();
    if (path === "/characters" && method === "POST") return createAnswer(JSON.parse(String(init?.body)) as Record<string, unknown>);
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

describe("character drawer in Traditional Chinese", () => {
  it("translates the card list and keeps card names, tags, presets and albums as saved", async () => {
    await renderDrawer();
    const list = drawer();
    expect(list.querySelector(".mantine-Drawer-title")?.textContent).toBe("✨ 角色卡2");
    expect(list.querySelector(".mantine-Drawer-close")?.getAttribute("aria-label")).toBe("關閉");
    expect(byTestId("btn-create-character")?.textContent).toBe("新增角色");
    expect(byTestId("btn-add-draft-character")?.textContent).toBe("未儲存的角色");
    expect(byTestId("character-selection-count")?.textContent).toBe("已選取 1 個");
    expect(byTestId("btn-clear-character-selection")?.textContent).toBe("清除選取");
    const card = byTestId(`character-card-${CARD.id}`)!;
    expect(Array.from(card.querySelectorAll(".mantine-Badge-root"), badge => badge.textContent)).toEqual([
      "已選取", `模型：${CARD.preset}`, "種子：12345", `相簿：${ALBUM}`,
    ]);
    expect(byTestId(`character-tags-${CARD.id}`)?.textContent).toBe(CARD.prompt_tags);
    expect(card.textContent).toContain(CARD.name);
    expect(Array.from(byTestId(`character-card-${PLAIN_CARD.id}`)!.querySelectorAll(".mantine-Badge-root"), badge => badge.textContent))
      .toEqual(["模型：無", "種子：隨機", "相簿：無"]);
    expect(byTestId(`character-tags-${PLAIN_CARD.id}`)?.textContent).toBe("沒有外觀標籤");
    expect(byTestId(`btn-edit-character-${CARD.id}`)?.textContent).toBe("編輯");
    expect(byTestId(`btn-delete-character-${CARD.id}`)?.textContent).toBe("刪除");
    expect(byTestId(`btn-use-model-seed-${CARD.id}`)?.textContent).toBe("套用模型與種子");
    expect(englishWords(list, ALLOWED)).toEqual([]);
    expect(namesNotStartingWithVisibleText(list)).toEqual([]);
  });

  it("says when both slots are full and when there are no cards", async () => {
    listAnswer = () => response([]);
    await renderDrawer({ selectedCharacterIds: ["a", "b"] });
    expect(drawer().querySelector('[role="status"]')?.textContent).toBe("最多可選 2 個角色；請先移除一個再選其他角色。");
    expect(drawer().textContent).toContain("還沒有角色。先寫好提示詞，再把它存成角色。");
    expect(englishWords(drawer(), ALLOWED)).toEqual([]);
  });

  it("translates the editor, its fields and its palette, and saves the name and tags as typed", async () => {
    await renderDrawer({ currentPrompt: `1girl, {characters}, ${TYPED_PROMPT}` });
    await click(byTestId("btn-create-character"));
    const editor = modal();
    expect(editor.querySelector(".mantine-Modal-title")?.textContent).toBe("新增角色卡");
    expect(labelTexts(editor)).toEqual(expect.arrayContaining([
      "名稱 *", "外觀提示詞標籤", "固定種子（選填）", "慣用預設集（選填）", "綁定相簿（選填）",
    ]));
    expect(editor.textContent).toContain("取自提示詞，但不含人數標籤與 {characters}。");
    expect(editor.textContent).toContain("選擇特徵會把它加到上方的標籤；再選一次則會移除。");
    expect(byTestId("input-character-name")?.getAttribute("placeholder")).toBe("例如：雷姆、小鳥遊六花");
    expect(byTestId("input-character-prompt")?.getAttribute("placeholder"))
      .toBe("例如：blue hair, short hair, maid, maid headdress, blue eyes");
    expect(byTestId("input-character-seed")?.getAttribute("placeholder")).toBe("留空則使用隨機種子");
    expect(byTestId("btn-save-character")?.textContent).toBe("儲存角色卡");
    expect(englishWords(editor, ALLOWED)).toEqual([]);
    expect(namesNotStartingWithVisibleText(editor)).toEqual([]);

    await typeInto(byTestId("input-character-name") as HTMLInputElement, "  六花 Rikka  ");
    await click(byTestId("tag-btn-white-hair"));
    expect((byTestId("input-character-prompt") as HTMLTextAreaElement).value).toBe("red scarf, white hair");
    await click(byTestId("btn-save-character"));
    const body = JSON.parse(String(fetchMock.mock.calls.find(([, init]) => init?.method === "POST")?.[1]?.body)) as Record<string, unknown>;
    expect(body).toMatchObject({ name: "六花 Rikka", prompt_tags: "red scarf, white hair" });
  });

  it("translates the unsaved character editor and the delete confirmation", async () => {
    const draft: CharacterCard = { ...PLAIN_CARD, id: "draft-1", name: "" };
    await renderDrawer({ draftToEdit: draft });
    const editor = modal();
    expect(editor.querySelector(".mantine-Modal-title")?.textContent).toBe("未儲存的角色");
    expect(byTestId("input-character-name")?.getAttribute("placeholder")).toBe("未儲存的角色");
    expect(editor.textContent).toContain("存成角色卡之前可以不填。");
    expect(editor.textContent).toContain("存成角色卡之前，只用在這個欄位。");
    expect(byTestId("btn-save-draft-as-card")?.textContent).toBe("存成角色卡");
    expect(byTestId("btn-apply-draft")?.textContent).toBe("完成");
    expect(englishWords(editor, ALLOWED)).toEqual([]);
    await typeInto(byTestId("input-character-name") as HTMLInputElement, "x".repeat(65));
    await click(byTestId("btn-apply-draft"));
    expect(modal().querySelector('[role="alert"]')?.textContent).toBe("角色名稱最多 64 個字元。");
    await click(Array.from(modal().querySelectorAll("button")).find(button => button.textContent === "取消"));

    await click(byTestId(`btn-delete-character-${CARD.id}`));
    const confirm = modal();
    expect(confirm.querySelector(".mantine-Modal-title")?.textContent).toBe("要刪除角色卡嗎？");
    expect(confirm.textContent).toContain(`要刪除角色「${CARD.name}」嗎？角色卡會被永久移除，無法復原。`);
    expect(byTestId("btn-confirm-delete-character")?.textContent).toBe("刪除");
    expect(englishWords(confirm, ALLOWED)).toEqual([]);
  });

  it("translates validation errors and a name conflict by its code, shows an unknown code's text as returned, with a translated fallback when there is none", async () => {
    await renderDrawer();
    await click(byTestId("btn-create-character"));
    await click(byTestId("btn-save-character"));
    expect(byTestId("character-modal-error")?.textContent).toBe("角色卡名稱須為 1 到 64 個字元。");
    await typeInto(byTestId("input-character-name") as HTMLInputElement, "Rikka");
    await typeInto(byTestId("input-character-seed") as HTMLInputElement, "-1");
    await click(byTestId("btn-save-character"));
    expect(byTestId("character-modal-error")?.textContent).toBe("種子必須是非負整數。");
    await typeInto(byTestId("input-character-seed") as HTMLInputElement, "9007199254740992");
    await click(byTestId("btn-save-character"));
    expect(byTestId("character-modal-error")?.textContent).toBe("種子不可超過 9007199254740991。");

    await typeInto(byTestId("input-character-seed") as HTMLInputElement, "");
    createAnswer = () => response({ detail: "character card with this name already exists", code: "character_name_conflict" }, 409);
    await click(byTestId("btn-save-character"));
    expect(byTestId("character-modal-error")?.textContent).toBe("已有同名的角色卡。");
    // A code the client does not know is shown as the API returned it.
    createAnswer = () => response({ detail: "character cards are read-only", code: "characters_read_only" }, 409);
    await click(byTestId("btn-save-character"));
    expect(byTestId("character-modal-error")?.textContent).toBe("character cards are read-only");
    createAnswer = () => response({}, 500);
    await click(byTestId("btn-save-character"));
    expect(byTestId("character-modal-error")?.textContent).toBe("角色卡操作失敗。");
  });

  it("a load error with a fallback and an editor error already on screen follow a language switch", async () => {
    listAnswer = () => response({}, 500);
    await renderDrawer();
    expect(byTestId("character-drawer-error")?.textContent).toBe("角色卡操作失敗。重試");
    await click(byTestId("btn-create-character"));
    await click(byTestId("btn-save-character"));
    expect(byTestId("character-modal-error")?.textContent).toBe("角色卡名稱須為 1 到 64 個字元。");

    await click(byTestId("locale-switch"));
    expect(byTestId("character-modal-error")?.textContent).toBe("Character card name must be 1 to 64 characters.");
    expect(byTestId("character-drawer-error")?.textContent).toBe("Character request failed.Retry");
    expect(modal().querySelector(".mantine-Modal-title")?.textContent).toBe("New character card");

    await click(byTestId("locale-switch"));
    expect(byTestId("character-modal-error")?.textContent).toBe("角色卡名稱須為 1 到 64 個字元。");
    expect(byTestId("character-drawer-error")?.textContent).toBe("角色卡操作失敗。重試");
  });
});

describe("a selected card with a long name", () => {
  it("keeps the Selected badge at full width and lets the name wrap inside its own box", async () => {
    await renderDrawer();
    const name = byTestId(`character-name-${CARD.id}`)!;
    const badge = byTestId(`character-card-${CARD.id}`)!.querySelector<HTMLElement>(".mantine-Badge-root")!;
    expect(badge.textContent).toBe("已選取");
    // The toggle's label does not wrap, so the name has to ask for it; jsdom cannot measure widths.
    expect(name.style.whiteSpace).toBe("normal");
    expect(name.style.overflowWrap).toBe("anywhere");
    expect(name.style.minWidth).toBe("0px");
    expect(badge.style.flexShrink).toBe("0");
  });
});

describe("character editor Select positioning", () => {
  it("keeps the preset and album option lists fixed to the viewport", async () => {
    await renderDrawer();
    await click(byTestId(`btn-edit-character-${CARD.id}`));

    const fields = Array.from(modal().querySelectorAll<HTMLInputElement>('[role="combobox"]'));
    expect(fields).toHaveLength(2);
    for (const field of fields) {
      await click(field);
      expect(field.getAttribute("aria-expanded")).toBe("true");
      const listId = field.getAttribute("aria-controls");
      expect(listId).not.toBeNull();
      const list = document.getElementById(listId!);
      expect(list?.getAttribute("role")).toBe("listbox");
      const dropdown = list?.closest<HTMLElement>(".mantine-Popover-dropdown");
      expect(dropdown?.getAttribute("data-fixed")).toBe("true");
    }
  });
});
