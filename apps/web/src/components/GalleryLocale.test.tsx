import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Job } from "../api/client";
import { LOCALE_STORAGE_KEY, useI18n } from "../i18n";
import { makeJob, makeJobImage } from "../test-factories";
import { AppProviders } from "../theme";
import GalleryArea from "./gallery/GalleryArea";
import Layout from "./shell/Layout";
import { loadViewerImages, stubViewerGeometry } from "./viewerTestKit";
import { withJobBatches } from "./jobBatchTestKit";
import { albumCard, moreViews, openAlbum, openAlbums, openTrash, viewTabs } from "./galleryNavTestKit";

Object.defineProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT", { configurable: true, value: true });

let restoreViewerGeometry: (() => void) | undefined;

// User-given text in the fixtures: it must stay as typed in every locale.
const ALBUM = "Summer Trip";
const CHARACTER = "Silver";
const SHARED_GROUP = "Lighting";
const CHARACTER_GROUP = "White shirt";
const PROMPT = "1girl, smile";
const NEGATIVE = "low quality";
const PRESET = "anime";
const MODEL = "anime-model.safetensors";
const LORA = "detail-tweaker-xl";
// The detailed job's tile names its preset and typed prompt after its caption.
const J1_TILE = `j1 已完成，${PRESET} · ${PROMPT}，檢視詳細資料`;
// The groups' tags, which the viewer shows after their names, and the card tag a character's name
// searches for, are user text too.
const CHARACTER_TAG = "silver hair";
const NEGATIVE_GROUP = "Bad";
const NEGATIVE_TAG = "blurry";
const USER_TEXT = [ALBUM, CHARACTER, SHARED_GROUP, CHARACTER_GROUP, NEGATIVE_GROUP, NEGATIVE_TAG, SHARED_GROUP.toLowerCase(), CHARACTER_GROUP.toLowerCase(), CHARACTER_TAG, PROMPT, NEGATIVE, PRESET, MODEL, LORA];

let root: Root | undefined;
let container: HTMLDivElement | undefined;
let live: Job[] = [];
let trash: Job[] = [];
// How adding to an album fails: with the API's own text, or with an error that has no text.
let albumAddFailure: "api" | "empty" | null = null;
let jobsLoadFails = false;
let summaryCount: number | null = null;
// Endpoints that answer with an unhandled server error: a 500 whose code is internal_error, which
// the client turns into an ApiError with no errors and its own English message.
let internalErrors = new Set<"albumAdd" | "trash" | "summary" | "jobs">();
let jobsDetailError = false;
const internalError = () => response({ detail: "Internal Server Error", code: "internal_error" }, 500);

function response(body: unknown, status = 200): Response {
  return { ok: status >= 200 && status < 300, status, json: async () => body } as Response;
}

async function flush(): Promise<void> {
  for (let index = 0; index < 30; index++) await Promise.resolve();
}

function detailedJob(): Job {
  const group = (id: string, name: string) => ({ id, name, kind: "style" as const, tags: [name.toLowerCase()] });
  return makeJob({
    id: "j1",
    preset: PRESET,
    created_at: "2026-01-01T00:00:24Z",
    images: [makeJobImage(0, { url: "/jobs/j1/images/0" }), makeJobImage(1, { url: "/jobs/j1/images/1" })],
    inputs: { prompt: PROMPT, negative_prompt: NEGATIVE, model: MODEL, seed: "12345", steps: 28, regions: { parts: [PROMPT, ""] },
      loras: [{ name: LORA, strength_model: 0.8, strength_clip: 1 }] },
    settings: {
      version: 2,
      prompt: PROMPT,
      negative_prompt: NEGATIVE,
      style_tags: [],
      negative_tags: [],
      tag_groups: [group("g-0", SHARED_GROUP), { id: "g-n", name: NEGATIVE_GROUP, kind: "negative", tags: [NEGATIVE_TAG] }],
      rating: "sensitive",
      characters: [{ id: "c-1", name: CHARACTER, tags: CHARACTER_TAG, weight: 1, tag_groups: [group("g-1", CHARACTER_GROUP)] }],
    },
  });
}

/** A full page of 24 jobs: a detailed one, a failed one, a running one and plain finished ones. */
function liveJobs(): Job[] {
  return [
    detailedJob(),
    makeJob({ id: "j2", state: "failed", created_at: "2026-01-01T00:00:23Z" }),
    makeJob({ id: "j3", state: "running", created_at: "2026-01-01T00:00:22Z" }),
    ...Array.from({ length: 21 }, (_, index) => makeJob({
      id: `j${index + 4}`,
      created_at: new Date(Date.UTC(2026, 0, 1, 0, 0, 21 - index)).toISOString(),
      images: [makeJobImage(0, { url: `/jobs/j${index + 4}/images/0` })],
    })),
  ];
}

function trashedJob(id: string, purgeDays = 12): Job {
  return makeJob({
    id,
    images: [makeJobImage(0, { url: `/jobs/${id}/images/0` })],
    trashed_at: "2026-01-02T00:00:00Z",
    purge_at: new Date(Date.now() + purgeDays * 86_400_000 - 60_000).toISOString(),
  });
}

function stubApi(retentionDays = 30, purgeDays = 12): void {
  live = liveJobs();
  trash = [trashedJob("t1", purgeDays), trashedJob("t2", purgeDays)];
  const album = { id: "a1", name: ALBUM, item_count: 1, created_at: "2026-01-01", updated_at: "2026-01-01", cover: null };
  vi.stubGlobal("fetch", vi.fn(withJobBatches(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input), "https://api.example.test");
    const path = url.pathname;
    const method = init?.method ?? "GET";
    if (path === "/albums" && method === "GET") return response([album]);
    if (path === "/albums" && method === "POST") return response({ detail: "album name already exists", code: "album_name_conflict" }, 409);
    if (path === "/albums/a1/items") {
      return response([{ job_id: "j1", image_index: 0, url: "/jobs/j1/images/0", thumbnail_url: "/jobs/j1/images/0/thumbnail", added_at: "2026-01-01", width: null, height: null, favorite: false }]);
    }
    if (/^\/albums\/a1\/items\/[^/]+\/\d+$/.test(path) && method === "PUT") {
      if (internalErrors.has("albumAdd")) return internalError();
      if (albumAddFailure === "empty") throw new Error("");
      return albumAddFailure === "api" ? response({ detail: "backend unavailable" }, 503) : response(undefined, 204);
    }
    if (path === "/jobs/trash/summary" && internalErrors.has("summary")) return internalError();
    if (path === "/jobs/trash/summary") return response({ count: summaryCount ?? trash.length, retention_days: retentionDays });
    if (path === "/jobs" && method === "GET") {
      if (jobsLoadFails) throw new Error("");
      if (internalErrors.has("jobs")) return internalError();
      if (jobsDetailError) return response({ detail: "backend unavailable" }, 503);
      if (url.searchParams.has("before")) return response([]);
      return response(url.searchParams.get("trashed") === "true" ? trash : live);
    }
    const trashMatch = path.match(/^\/jobs\/([^/]+)\/trash$/);
    if (trashMatch && method === "POST") {
      if (internalErrors.has("trash")) return internalError();
      const moved = { ...live.find(value => value.id === trashMatch[1])!, trashed_at: "2026-01-02T00:00:00Z", purge_at: "2026-02-01T00:00:00Z" };
      live = live.filter(value => value.id !== moved.id);
      trash = [moved, ...trash];
      return response(moved);
    }
    if (/^\/jobs\/[^/]+\/albums$/.test(path)) return response([{ album_id: "a1", image_index: 0 }]);
    const jobMatch = path.match(/^\/jobs\/([^/]+)$/);
    if (jobMatch && method === "GET") {
      const found = [...live, ...trash].find(value => value.id === jobMatch[1]);
      return found ? response(found) : response({ detail: "not found" }, 404);
    }
    throw new Error(`Unexpected request ${method} ${path}`);
  })));
}

function stubPhoneWidth(): void {
  vi.stubGlobal("matchMedia", ((media: string) => ({
    matches: media.includes("max-width: 63.999em") || media.includes("max-width: 47.999em"),
    media,
    onchange: null,
    addListener: () => undefined,
    removeListener: () => undefined,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    dispatchEvent: () => false,
  })) as typeof window.matchMedia);
}

async function renderGallery(retentionDays = 30, purgeDays = 12): Promise<HTMLDivElement> {
  stubApi(retentionDays, purgeDays);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  await act(async () => {
    root?.render(<AppProviders><LocaleSwitch /><GalleryArea initialView="all" /></AppProviders>);
    await flush();
  });
  return container;
}

/** Switches the locale from inside the providers, as the top bar's language menu does. */
function LocaleSwitch() {
  const { locale, setLocale } = useI18n();
  return <button type="button" data-testid="locale-switch" onClick={() => setLocale(locale === "en" ? "zh-Hant" : "en")} />;
}

beforeEach(() => {
  window.localStorage.setItem(LOCALE_STORAGE_KEY, "zh-Hant");
});

afterEach(async () => {
  restoreViewerGeometry?.();
  restoreViewerGeometry = undefined;
  albumAddFailure = null;
  jobsLoadFails = false;
  summaryCount = null;
  internalErrors = new Set();
  jobsDetailError = false;
  if (root !== undefined) await act(async () => root?.unmount());
  root = undefined;
  container?.remove();
  container = undefined;
  document.documentElement.lang = "";
  vi.unstubAllGlobals();
});

/**
 * Latin words left in a region's text and in its aria-label, title, alt and placeholder attributes
 * once the allowed strings are removed: in Traditional Chinese a built-in English label shows up here.
 */
/** Keycaps stay in Latin letters on Taiwanese keyboards, so the Select button's title keeps them. */
const KEYCAPS = ["Shift", "Ctrl", "Esc"];
function englishWords(scope: Element, allowed: string[] = []): string[] {
  allowed = [...allowed, ...KEYCAPS];
  const parts: string[] = [];
  const walker = document.createTreeWalker(scope, NodeFilter.SHOW_TEXT);
  while (walker.nextNode()) {
    const parent = walker.currentNode.parentElement;
    if (parent?.closest("style, script") == null) parts.push(walker.currentNode.textContent ?? "");
  }
  for (const element of [scope, ...Array.from(scope.querySelectorAll("*"))]) {
    for (const name of ["aria-label", "title", "alt", "placeholder"]) {
      const value = element.getAttribute(name);
      if (value !== null) parts.push(value);
    }
  }
  const strip = [...allowed, ...USER_TEXT, "px"].sort((left, right) => right.length - left.length);
  return parts.flatMap(part => {
    let rest = part;
    for (const text of strip) rest = rest.split(text).join(" ");
    return rest.match(/[A-Za-z]{2,}/g) ?? [];
  });
}

function buttonNamed(name: string, scope: ParentNode = document.body): HTMLElement | undefined {
  return Array.from(scope.querySelectorAll<HTMLElement>('button, [role^="menuitem"]'))
    .find(element => (element.getAttribute("aria-label") ?? element.textContent?.trim()) === name);
}

async function click(element: HTMLElement | undefined | null): Promise<void> {
  if (element == null) throw new Error("Expected an element to click");
  await act(async () => {
    element.click();
    await flush();
  });
  await vi.waitFor(() => expect(document.querySelector("[data-lazy-surface-pending]")).toBeNull());
}

function dialogTitled(title: string): HTMLElement {
  const dialog = Array.from(document.body.querySelectorAll<HTMLElement>('[role="dialog"]'))
    .find(candidate => candidate.querySelector(".mantine-Modal-title")?.textContent === title);
  if (dialog === undefined) throw new Error(`Expected a dialog titled ${title}`);
  return dialog;
}

/** The accessible name of the close (X) button of a Mantine dialog or alert. */
function closeLabel(scope: Element): string | null | undefined {
  return scope.querySelector(".mantine-Modal-close, .mantine-Alert-closeButton, .undo-toast .mantine-CloseButton-root")?.getAttribute("aria-label");
}

/** The Albums page, once its tab has opened it. */
function albumList(): HTMLElement {
  return container!.querySelector<HTMLElement>(".gallery-album-page")!;
}

describe("gallery screens in Traditional Chinese", () => {
  it("the layout's Create button and create drawer are translated", async () => {
    stubPhoneWidth();
    vi.stubGlobal("fetch", vi.fn(async () => response({ detail: "unavailable" }, 503)));
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
    await act(async () => {
      root?.render(<AppProviders><Layout gallery={<div />}><div /></Layout></AppProviders>);
    });
    const create = container.querySelector<HTMLElement>('[data-testid="open-create-drawer"]')!;
    expect(create.textContent).toBe("建立");
    await click(create);
    const drawer = document.body.querySelector<HTMLElement>('[data-testid="create-drawer"]')!;
    expect(drawer.querySelector(".mantine-Drawer-title")?.textContent).toBe("建立圖片");
    expect(drawer.querySelector(".mantine-Drawer-close")?.getAttribute("aria-label")).toBe("關閉");
    expect(englishWords(document.body, ["Waifu Studio"])).toEqual([]);
  });

  it("the toolbar, album list, tiles and Load more are translated and album names stay as typed", async () => {
    const gallery = await renderGallery();
    expect(document.documentElement.lang).toBe("zh-Hant");
    const toolbar = gallery.querySelector<HTMLElement>(".gallery-toolbar")!;
    expect(toolbar.querySelector("h2")?.textContent).toBe("圖庫");
    expect(toolbar.textContent).toContain("縮圖大小");
    expect(toolbar.querySelector('[role="slider"]')?.getAttribute("aria-label")).toBe("縮圖大小");
    expect(buttonNamed("重新整理", toolbar)).toBeDefined();
    expect(buttonNamed("選取", toolbar)).toBeDefined();
    expect(buttonNamed("選取", toolbar)?.title).toBe("按住 Shift 點選可選取範圍、Ctrl/⌘+點選可加選或取消、Ctrl/⌘+A 全選、Esc 清除選取");

    const tabs = container!.querySelector<HTMLElement>('nav[aria-label="檢視"]')!;
    expect(viewTabs().map(tab => tab.textContent)).toEqual(["收藏", "全部工作", "相簿", "未加入相簿"]);
    expect(buttonNamed("全部工作", tabs)?.getAttribute("aria-current")).toBe("true");
    expect(moreViews().getAttribute("aria-label")).toBe("其他檢視");
    await click(moreViews());
    expect(document.body.querySelector('.gallery-view-menu [role="menuitem"]')?.textContent).toBe("垃圾桶（2）");
    await click(moreViews());
    // The Albums page names each card by the album as typed, with its count in Traditional Chinese.
    await openAlbums();
    const albums = albumList();
    expect(albumCard(ALBUM).querySelector(".gallery-album-card__count")?.textContent).toBe("1 張圖片");
    expect(buttonNamed(`「${ALBUM}」的相簿選項`, albums)).toBeDefined();
    expect(buttonNamed("新增相簿", albums)).toBeDefined();
    expect(englishWords(albums)).toEqual([]);
    await click(buttonNamed("全部工作", tabs));

    const grid = gallery.querySelector<HTMLElement>('[aria-label="全部工作縮圖"]')!;
    expect(buttonNamed(J1_TILE, grid)?.querySelector(".gallery-tile-prompt")?.textContent).toBe(`${PRESET} · ${PROMPT}`);
    expect(grid.querySelector('[role="checkbox"][aria-label="選取工作 j1"]')).not.toBeNull();
    expect(grid.querySelector('img[alt="工作 j1 的第一張圖片"]')).not.toBeNull();
    expect(buttonNamed("j2 失敗，檢視詳細資料", grid)?.textContent).toContain("失敗");
    // A running job shows nowhere in the gallery.
    expect(buttonNamed("j3 生成中，檢視詳細資料", gallery)).toBeUndefined();
    expect(buttonNamed("j4 已完成，檢視詳細資料", grid)?.textContent).toContain("已完成");
    expect(buttonNamed("載入更多", gallery)).toBeDefined();
    expect(englishWords(gallery)).toEqual([]);
  });

  it("the column control on a phone is translated", async () => {
    stubPhoneWidth();
    const gallery = await renderGallery();
    expect(gallery.querySelector('.gallery-toolbar [role="radiogroup"][aria-label="欄數"]')).not.toBeNull();
    expect(englishWords(gallery.querySelector(".gallery-toolbar")!)).toEqual([]);
  });

  it("the selection bar, the Add to album dialog and the undo toast are translated", async () => {
    const gallery = await renderGallery();
    await click(buttonNamed("選取", gallery));
    expect(buttonNamed("結束選取", gallery)?.getAttribute("aria-pressed")).toBe("true");
    await click(gallery.querySelector<HTMLElement>('[aria-label="選取工作 j4"]'));
    const bar = gallery.querySelector<HTMLElement>('[role="group"][aria-label="選取動作"]')!;
    expect(bar.textContent).toContain("已選取 1 項");
    expect(buttonNamed("移到垃圾桶", bar)).toBeDefined();
    expect(buttonNamed("清除", bar)).toBeDefined();
    await click(buttonNamed("加入相簿…", bar));
    const menu = document.body.querySelector<HTMLElement>('[role="dialog"]')!;
    expect(menu.textContent).toContain("加入相簿");
    expect(menu.textContent).toContain("加入 1 個工作的所有圖片");
    expect(buttonNamed(ALBUM, menu)?.getAttribute("title")).toBe(ALBUM);
    expect(buttonNamed("新增相簿…", menu)).toBeDefined();
    expect(englishWords(bar)).toEqual([]);
    expect(englishWords(menu)).toEqual([]);

    await click(buttonNamed(ALBUM, menu));
    const added = Array.from(gallery.querySelectorAll<HTMLElement>('[role="status"]')).map(status => status.textContent);
    expect(added).toContain(`已將 1 張圖片加入「${ALBUM}」`);

    await click(gallery.querySelector<HTMLElement>('[aria-label="選取工作 j4"]'));
    await click(buttonNamed("移到垃圾桶", gallery.querySelector<HTMLElement>('[role="group"][aria-label="選取動作"]')!));
    const toast = gallery.querySelector<HTMLElement>(".undo-toast")!;
    expect(toast.textContent).toContain("已將 1 個工作移到垃圾桶");
    expect(buttonNamed("復原", toast)).toBeDefined();
    expect(closeLabel(toast)).toBe("關閉");
    expect(englishWords(toast)).toEqual([]);
  });

  it("an album view, its options menu and the album dialogs are translated and keep the album's name", async () => {
    const gallery = await renderGallery();
    await openAlbum(ALBUM);
    expect(gallery.querySelector(".gallery-breadcrumb")?.textContent).toBe(`相簿›${ALBUM}`);
    expect(gallery.querySelector('.gallery-breadcrumb')?.getAttribute("aria-label")).toBe("路徑導覽");
    expect(gallery.querySelector('input[aria-label="新圖片自動加入這個相簿"]')).not.toBeNull();
    const images = gallery.querySelector<HTMLElement>('[role="region"][aria-label="相簿圖片"]')!;
    expect(images.querySelector('img[alt="相簿圖片 1"]')).not.toBeNull();
    expect(buttonNamed("檢視工作 j1 的第 1 張圖片", images)).toBeDefined();
    await click(images.querySelector<HTMLElement>('[aria-label="選取工作 j1 的第 1 張圖片"]'));
    const bar = gallery.querySelector<HTMLElement>('[role="group"][aria-label="選取動作"]')!;
    expect(buttonNamed(`移出「${ALBUM}」`, bar)).toBeDefined();
    expect(bar.textContent).toContain("工作仍會保留在「全部工作」。");
    expect(buttonNamed("將 1 個工作移到垃圾桶", bar)).toBeDefined();
    expect(englishWords(gallery)).toEqual([]);

    await click(buttonNamed(`「${ALBUM}」的相簿選項`, gallery.querySelector<HTMLElement>(".gallery-album-header")!));
    const options = document.body.querySelector<HTMLElement>(`[role="menu"][aria-label="「${ALBUM}」的相簿選項"]`)!;
    expect(Array.from(options.querySelectorAll('[role="menuitem"]'), item => item.textContent?.trim())).toEqual(["重新命名", "刪除相簿"]);
    expect(englishWords(options)).toEqual([]);

    await click(buttonNamed("重新命名", options));
    const rename = dialogTitled("重新命名相簿");
    const input = rename.querySelector<HTMLInputElement>("input")!;
    expect(input.value).toBe(ALBUM);
    expect(rename.querySelector("label")?.textContent).toBe("相簿名稱");
    expect(buttonNamed("取消", rename)).toBeDefined();
    expect(buttonNamed("儲存相簿", rename)).toBeDefined();
    expect(closeLabel(rename)).toBe("關閉");
    expect(englishWords(rename)).toEqual([]);
    await click(buttonNamed("取消", rename));

    await click(buttonNamed(`「${ALBUM}」的相簿選項`, gallery.querySelector<HTMLElement>(".gallery-album-header")!));
    await click(buttonNamed("刪除相簿", document.body.querySelector<HTMLElement>('[role="menu"]')!));
    const remove = dialogTitled("要刪除相簿嗎？");
    expect(remove.textContent).toContain("圖片仍會保留在圖庫中。"); expect(remove.textContent?.match(/要刪除相簿嗎？/g)).toHaveLength(1);
    expect(buttonNamed("刪除相簿", remove)).toBeDefined();
    expect(englishWords(remove)).toEqual([]);
    await click(buttonNamed("取消", remove));

    await openAlbums();
    await click(buttonNamed("新增相簿", albumList()));
    const created = dialogTitled("新增相簿");
    await click(buttonNamed("儲存相簿", created));
    expect(created.querySelector('[role="alert"]')?.textContent).toBe("相簿名稱去除前後空白後須為 1–64 個字元。");
    expect(englishWords(created)).toEqual([]);
  });

  it("the Trash view, its tiles and its confirmations are translated", async () => {
    const gallery = await renderGallery();
    await openTrash();
    const note = gallery.querySelector<HTMLElement>(".gallery-main .mantine-Alert-root")!;
    expect(note.querySelector(".mantine-Alert-title")?.textContent).toBe("垃圾桶");
    expect(note.textContent).toContain("工作會在垃圾桶保留 30 天，之後永久刪除。還原時會放回原本的相簿。");
    const grid = gallery.querySelector<HTMLElement>('[aria-label="垃圾桶縮圖"]')!;
    expect(grid.textContent).toContain("12 天後永久刪除");
    expect(englishWords(gallery)).toEqual([]);

    await click(grid.querySelector<HTMLElement>('[aria-label="選取工作 t1"]'));
    const bar = gallery.querySelector<HTMLElement>('[role="group"][aria-label="選取動作"]')!;
    expect(buttonNamed("還原", bar)).toBeDefined();
    await click(buttonNamed("永久刪除…", bar));
    const confirm = dialogTitled("要永久刪除 1 個工作嗎？");
    expect(confirm.textContent).toContain("1 個工作及其所有圖片將永久刪除，且無法復原。");
    expect(buttonNamed("取消", confirm)).toBeDefined();
    expect(buttonNamed("永久刪除 1 個工作", confirm)).toBeDefined();
    expect(closeLabel(confirm)).toBe("關閉");
    expect(englishWords(confirm)).toEqual([]);
    await click(buttonNamed("取消", confirm));

    await click(buttonNamed("清空垃圾桶", note));
    const empty = dialogTitled("要清空垃圾桶嗎？");
    expect(empty.textContent).toContain("2 個工作及其所有圖片將永久刪除，且無法復原。");
    expect(buttonNamed("永久刪除 2 個工作", empty)).toBeDefined();
    expect(englishWords(empty)).toEqual([]);
  });

  it("the image viewer's header, controls, details and album chips are translated and user text stays as typed", async () => {
    // A 1600 × 1216 image in an 800 × 608 canvas fits at 50%.
    restoreViewerGeometry = stubViewerGeometry({ width: 800, height: 608 }, { width: 1600, height: 1216 });
    const gallery = await renderGallery();
    await click(buttonNamed(J1_TILE, gallery));
    const viewer = dialogTitled("圖片檢視器");
    await act(async () => { loadViewerImages(viewer); });
    const canvas = viewer.querySelector<HTMLElement>(".gallery-viewer__canvas")!;
    expect(canvas.getAttribute("aria-label")).toBe("圖片畫布");
    const zoomText = () => document.getElementById(canvas.getAttribute("aria-describedby") ?? "")?.textContent;
    expect(zoomText()).toBe("縮放 50%");
    expect(viewer.querySelector('[aria-label="圖片檢視器內容"]')).not.toBeNull();
    expect(viewer.textContent).toContain("工作 j1");
    for (const name of ["100%", "資訊", "關閉", "上一張圖片", "下一張圖片", "沿用設定", "用作來源圖片（第 1 張）", "修圖（第 1 張）", "移到垃圾桶"]) {
      expect(buttonNamed(name, viewer), name).toBeDefined();
    }
    expect(viewer.querySelector('img[alt="工作 j1 生成的第 1 張圖片"]')).not.toBeNull();
    expect(viewer.querySelector('[aria-label="圖片縮圖列"] [aria-label="工作 j1 的第 2 張圖片"]')).not.toBeNull();

    const details = viewer.querySelector<HTMLElement>('[aria-label="生成參數"]')!;
    const text = details.textContent ?? "";
    expect(text).toContain(`預設集： ${PRESET}`);
    expect(text).toContain(`模型： ${MODEL}`);
    expect(text).toContain("種子： 12345");
    expect(text).toContain("步數： 28");
    expect(text).toContain("CFG： 未提供");
    expect(text).toContain(`提示詞： ${PROMPT}`);
    expect(text).toContain(`左側提示詞（A）： ${PROMPT}`);
    expect(text).toContain("右側提示詞（B）： 空白");
    expect(text).toContain(`負面提示詞： ${NEGATIVE}`);
    const lines = Array.from(details.children, row => row.textContent ?? "");
    expect(lines).toEqual(expect.arrayContaining([
      "標籤組（共用）：", `${SHARED_GROUP}（風格）：${SHARED_GROUP.toLowerCase()}`, `${NEGATIVE_GROUP}（負面）：${NEGATIVE_TAG}`,
      `「${CHARACTER}」的權重： 1`, `「${CHARACTER}」的標籤組：`, `${CHARACTER_GROUP}（風格）：${CHARACTER_GROUP.toLowerCase()}`,
    ]));
    expect(buttonNamed(`${PRESET}，搜尋使用這個預設集的工作`, details)?.textContent).toBe(PRESET);
    expect(buttonNamed("複製設定", viewer)).toBeDefined();
    // Tags and characters search by keyword, each name starting with the text it shows.
    expect(lines).toEqual(expect.arrayContaining([`角色： ${CHARACTER}`]));
    expect(buttonNamed(`${CHARACTER}，以關鍵字搜尋`, details)?.textContent).toBe(CHARACTER);
    expect(buttonNamed(`${SHARED_GROUP.toLowerCase()}，以此關鍵字搜尋`, details)?.textContent).toBe(SHARED_GROUP.toLowerCase());
    expect(buttonNamed(`${CHARACTER_GROUP.toLowerCase()}，以此關鍵字搜尋`, details)?.textContent).toBe(CHARACTER_GROUP.toLowerCase());
    expect(buttonNamed(`${NEGATIVE_TAG}，以此關鍵字搜尋`, details)?.textContent).toBe(NEGATIVE_TAG);
    expect(text).toContain("內容分級： 敏感");
    expect(text).toContain(`LoRA： ${LORA}（模型強度 0.8，CLIP 強度 1）`);
    expect(buttonNamed("複製", details)).toBeDefined();
    const albums = viewer.querySelector<HTMLElement>('[aria-label="圖片所屬相簿"]')!;
    expect(albums.textContent).toContain("第 1 張圖片的相簿");
    expect(albums.querySelector(`[aria-label="「${ALBUM}」：第 1 張圖片"]`)).not.toBeNull();
    expect(albums.textContent).toContain(ALBUM);
    expect(viewer.textContent).toContain("設定");
    expect(viewer.textContent).toContain("下載");
    expect(closeLabel(viewer)).toBe("關閉");
    expect(englishWords(viewer, ["LoRA", "CLIP", "CFG", "j1"])).toEqual([]);
    // A button's accessible name contains its visible label, so speech input can name it (WCAG 2.5.3).
    for (const button of Array.from(viewer.querySelectorAll<HTMLElement>("button[aria-label]"))) {
      const visible = button.textContent?.trim() ?? "";
      if (/[\p{L}]/u.test(visible)) expect(button.getAttribute("aria-label"), visible).toContain(visible);
    }

    await click(buttonNamed("100%", viewer));
    expect(buttonNamed("符合視窗", viewer)).toBeDefined();
    expect(zoomText()).toBe("縮放 100%");
    await click(buttonNamed("符合視窗", viewer));
    expect(zoomText()).toBe("縮放 50%");
  });

  it("a trashed job's viewer actions and its delete confirmation are translated", async () => {
    const gallery = await renderGallery();
    await openTrash();
    await click(buttonNamed("t1 已完成，12 天後永久刪除，檢視詳細資料", gallery));
    const viewer = dialogTitled("圖片檢視器");
    expect(viewer.textContent).toContain("預設集： 無");
    expect(viewer.textContent).toContain("模型： 未提供");
    expect(buttonNamed("還原", viewer)).toBeDefined();
    await click(buttonNamed("永久刪除…", viewer));
    const confirm = dialogTitled("要永久刪除 1 個工作嗎？");
    expect(confirm.textContent).toContain("1 個工作及其所有圖片將永久刪除，且無法復原。");
    expect(buttonNamed("永久刪除 1 個工作", confirm)).toBeDefined();
    expect(closeLabel(confirm)).toBe("關閉");
    expect(englishWords(confirm)).toEqual([]);
    expect(englishWords(viewer, ["CFG", "t1"])).toEqual([]);
  });

  it("on a phone the viewer's details sheet is translated", async () => {
    stubPhoneWidth();
    const gallery = await renderGallery();
    await click(buttonNamed(J1_TILE, gallery));
    const viewer = dialogTitled("圖片檢視器");
    const handle = viewer.querySelector<HTMLElement>(".gallery-viewer__handle")!;
    expect(handle.textContent).toBe("詳細資料");
    expect(viewer.querySelector(".gallery-viewer__sheet-body")?.getAttribute("aria-label")).toBe("詳細資料");
    await click(handle);
    expect(englishWords(viewer, ["LoRA", "CLIP", "CFG", "j1"])).toEqual([]);
  });
});

describe("gallery messages across a language switch", () => {
  it("a message already on screen follows a language switch", async () => {
    const gallery = await renderGallery();
    await click(buttonNamed("選取", gallery));
    await click(gallery.querySelector<HTMLElement>('[aria-label="選取工作 j4"]'));
    await click(buttonNamed("移到垃圾桶", gallery.querySelector<HTMLElement>('[role="group"][aria-label="選取動作"]')!));
    const toast = () => gallery.querySelector<HTMLElement>(".undo-toast")!;
    expect(toast().textContent).toContain("已將 1 個工作移到垃圾桶");
    await click(gallery.querySelector<HTMLElement>('[data-testid="locale-switch"]'));
    expect(document.documentElement.lang).toBe("en");
    expect(toast().textContent).toContain("1 job moved to the trash");
    expect(buttonNamed("Undo", toast())).toBeDefined();
  });

  it("a result message and an error with a fallback already on screen follow a language switch", async () => {
    const gallery = await renderGallery();
    const switchLocale = () => click(gallery.querySelector<HTMLElement>('[data-testid="locale-switch"]'));
    const statuses = () => Array.from(gallery.querySelectorAll<HTMLElement>('[role="status"]'), status => status.textContent);
    await click(buttonNamed("選取", gallery));
    await click(gallery.querySelector<HTMLElement>('[aria-label="選取工作 j4"]'));
    await click(buttonNamed("加入相簿…", gallery));
    await click(buttonNamed(ALBUM, document.body.querySelector<HTMLElement>('[role="dialog"]')!));
    expect(statuses()).toContain(`已將 1 張圖片加入「${ALBUM}」`);
    await switchLocale();
    expect(statuses()).toContain(`Added 1 image to ${ALBUM}`);
    await switchLocale();

    // An error without text of its own shows the fallback, inside the per-image message.
    albumAddFailure = "empty";
    await click(gallery.querySelector<HTMLElement>('[aria-label="選取工作 j5"]'));
    await click(buttonNamed("加入相簿…", gallery));
    await click(buttonNamed(ALBUM, document.body.querySelector<HTMLElement>('[role="dialog"]')!));
    const alert = () => gallery.querySelector<HTMLElement>('[role="alert"]')?.textContent;
    expect(alert()).toBe("j5 第 1 張圖片：相簿操作失敗。");
    await switchLocale();
    expect(alert()).toBe("j5 image 1: Album request failed.");
  });

  it("a failed job load without a message shows the fallback, which follows a language switch", async () => {
    jobsLoadFails = true;
    const gallery = await renderGallery();
    const alerts = () => Array.from(gallery.querySelectorAll<HTMLElement>('[role="alert"]'), alert => alert.textContent);
    expect(alerts()).toContain("無法載入工作。");
    await click(gallery.querySelector<HTMLElement>('[data-testid="locale-switch"]'));
    expect(alerts()).toContain("Unable to load jobs.");
  });

  it("the viewer's copy notice and the album dialog's name error follow a language switch", async () => {
    vi.stubGlobal("navigator", { ...window.navigator, clipboard: undefined, languages: ["en-US"], language: "en-US" });
    const gallery = await renderGallery();
    const switchLocale = () => click(gallery.querySelector<HTMLElement>('[data-testid="locale-switch"]'));
    await openAlbums();
    await click(buttonNamed("新增相簿", albumList()));
    await click(buttonNamed("儲存相簿", dialogTitled("新增相簿")));
    expect(dialogTitled("新增相簿").querySelector('[role="alert"]')?.textContent).toBe("相簿名稱去除前後空白後須為 1–64 個字元。");
    await switchLocale();
    expect(dialogTitled("New album").querySelector('[role="alert"]')?.textContent).toBe("Album name must contain 1–64 characters after trimming.");
    await click(buttonNamed("Cancel", dialogTitled("New album")));
    await switchLocale();

    await click(buttonNamed("全部工作", container!.querySelector<HTMLElement>('nav[aria-label="檢視"]')!));
    await click(buttonNamed(J1_TILE, gallery));
    await click(buttonNamed("複製", dialogTitled("圖片檢視器")));
    const notice = () => dialogTitled(document.documentElement.lang === "en" ? "Image viewer" : "圖片檢視器").querySelector('[role="alert"]')?.textContent;
    expect(notice()).toBe("這裡無法複製，請改為選取文字");
    await switchLocale();
    expect(notice()).toBe("Copy is blocked here; select the text instead");
  });

  it("an API error's own text is shown as returned inside a translated message", async () => {
    albumAddFailure = "api";
    const gallery = await renderGallery();
    await click(buttonNamed("選取", gallery));
    await click(gallery.querySelector<HTMLElement>('[aria-label="選取工作 j4"]'));
    await click(buttonNamed("加入相簿…", gallery));
    await click(buttonNamed(ALBUM, document.body.querySelector<HTMLElement>('[role="dialog"]')!));
    expect(gallery.querySelector('[role="alert"]')?.textContent).toBe("j4 第 1 張圖片：backend unavailable");
    expect(Array.from(gallery.querySelectorAll('[role="status"]'), status => status.textContent)).toContain(`已將 0 張圖片加入「${ALBUM}」`);
  });
});

describe("API errors by code", () => {
  it("an album name conflict is shown in the language of the page, follows a language switch and keeps the English as the API words it", async () => {
    const gallery = await renderGallery();
    const switchLocale = () => click(gallery.querySelector<HTMLElement>('[data-testid="locale-switch"]'));
    await openAlbums();
    await click(buttonNamed("新增相簿", albumList()));
    const input = dialogTitled("新增相簿").querySelector<HTMLInputElement>("input")!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(input, ALBUM);
      input.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText", data: ALBUM }));
    });
    await click(buttonNamed("儲存相簿", dialogTitled("新增相簿")));
    expect(dialogTitled("新增相簿").querySelector('[role="alert"]')?.textContent).toBe("已有同名的相簿。");
    expect(englishWords(dialogTitled("新增相簿"))).toEqual([]);
    await switchLocale();
    expect(dialogTitled("New album").querySelector('[role="alert"]')?.textContent).toBe("album name already exists");
    await switchLocale();
    expect(dialogTitled("新增相簿").querySelector('[role="alert"]')?.textContent).toBe("已有同名的相簿。");
  });
});

describe("errors without text of their own", () => {
  const alerts = (scope: ParentNode) => Array.from(scope.querySelectorAll<HTMLElement>('[role="alert"]'), alert => alert.textContent);

  it("an album request answered by a 500 with no errors shows the album fallback, not the client's own message", async () => {
    internalErrors = new Set(["albumAdd"]);
    const gallery = await renderGallery();
    await click(buttonNamed("選取", gallery));
    await click(gallery.querySelector<HTMLElement>('[aria-label="選取工作 j4"]'));
    await click(buttonNamed("加入相簿…", gallery));
    await click(buttonNamed(ALBUM, document.body.querySelector<HTMLElement>('[role="dialog"]')!));
    expect(alerts(gallery)).toEqual(["j4 第 1 張圖片：相簿操作失敗。"]);
    expect(gallery.textContent).not.toContain("API request failed");
  });

  it("job, Trash and viewer requests answered by a 500 with no errors show the general fallback", async () => {
    internalErrors = new Set(["trash", "summary"]);
    const gallery = await renderGallery();
    expect(alerts(gallery)).toContain("無法取得垃圾桶數量：操作失敗。");
    await click(buttonNamed("選取", gallery));
    await click(gallery.querySelector<HTMLElement>('[aria-label="選取工作 j4"]'));
    await click(buttonNamed("移到垃圾桶", gallery.querySelector<HTMLElement>('[role="group"][aria-label="選取動作"]')!));
    expect(alerts(gallery)).toContain("j4：操作失敗。");
    await click(gallery.querySelector<HTMLElement>('[data-testid="locale-switch"]'));
    expect(alerts(gallery)).toContain("j4: Request failed.");
    expect(alerts(gallery)).toContain("Trash count unavailable: Request failed.");
    await click(gallery.querySelector<HTMLElement>('[data-testid="locale-switch"]'));

    await click(buttonNamed("結束選取", gallery));
    await click(buttonNamed("j5 已完成，檢視詳細資料", gallery));
    const viewer = dialogTitled("圖片檢視器");
    await click(buttonNamed("移到垃圾桶", viewer));
    expect(alerts(viewer)).toEqual(["操作失敗。"]);
    expect(document.body.textContent).not.toContain("API request failed");
  });

  it("a job list answered by a 500 with no errors shows the job-load fallback", async () => {
    internalErrors = new Set(["jobs"]);
    const gallery = await renderGallery();
    expect(alerts(gallery)).toContain("無法載入工作。");
    expect(gallery.textContent).not.toContain("API request failed");
  });

  it("a job list error with the API's own text shows that text", async () => {
    jobsDetailError = true;
    const gallery = await renderGallery();
    expect(alerts(gallery)).toContain("backend unavailable");
    expect(gallery.textContent).not.toContain("API request failed");
  });
});

describe("gallery counts in English", () => {
  it("a count of one day reads in the singular in the Trash note and on its tiles", async () => {
    window.localStorage.removeItem(LOCALE_STORAGE_KEY);
    const gallery = await renderGallery(1, 1);
    await openTrash();
    expect(gallery.textContent).toContain("Jobs stay in the trash for 1 day, then they are deleted for good.");
    expect(gallery.querySelector('[aria-label="Trash jobs grid"]')?.textContent).toContain("deleted in 1 day");
    expect(gallery.textContent).not.toContain("1 days");
  });

  it("counts of a thousand or more are grouped with the locale's separators", async () => {
    window.localStorage.removeItem(LOCALE_STORAGE_KEY);
    summaryCount = 1500;
    const gallery = await renderGallery();
    await click(moreViews());
    expect(document.body.querySelector('.gallery-view-menu [role="menuitem"]')?.textContent).toBe("Trash (1,500)");
  });
});
