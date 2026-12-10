import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ModelRow, ModelsListResponse } from "../api/client";
import { LOCALE_STORAGE_KEY } from "../i18n";
import { AppProviders } from "../theme";
import Layout from "./shell/Layout";
import ModelsPanel from "./tools/ModelsPanel";
import { englishWords, LocaleSwitch, namesNotStartingWithVisibleText } from "./localeTestKit";

Object.defineProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT", { configurable: true, value: true });

const apiBase = `${window.location.origin}/api`;
const token = "test-admin-token-with-at-least-24-characters";

// Data from the model lock: it must stay as written in every locale.
const CHECKPOINT = "Anime Style XL.safetensors";
const DOWNLOADING = "big-download.safetensors";
const VERIFYING = "checking.safetensors";
const FAILED = "broken.safetensors";
const LOCAL_LORA = "My Detail LoRA.safetensors";
const LICENCE = "OpenRAIL++ Licence";
const COMMANDS = [
  "openssl rand -hex 24",
  "docker compose --profile models up -d --build models-helper",
  "docker compose --profile models up -d models-helper",
  "docker compose restart api",
];
// Names, paths, settings and units that are the same in every language.
const TECHNICAL = [
  "WAIFU_MODELS_DOWNLOAD_TOKEN", "WAIFU_ADMIN_TOKEN", ".env", "docs/adding-models.md", "models/loras/",
  "models/", "local/models.lock.yaml", "ComfyUI", "GiB", "SHA-256", "VAE", "LoRA", "api",
];
const ALLOWED = [CHECKPOINT, DOWNLOADING, VERIFYING, FAILED, LOCAL_LORA, LICENCE, ...COMMANDS, ...TECHNICAL];

function model(overrides: Partial<ModelRow>): ModelRow {
  return {
    filename: CHECKPOINT,
    kind: "checkpoint",
    size: 8 * 1024 ** 3,
    license: LICENCE,
    source_url: "https://models.example.test/style",
    needed: false,
    needs_token: false,
    downloadable: true,
    state: "missing",
    bytes_done: null,
    total: null,
    reason: null,
    ...overrides,
  };
}

const rows: ModelRow[] = [
  model({ needed: true, needs_token: true }),
  model({ filename: DOWNLOADING, kind: "vae", state: "downloading", operation: "download", bytes_done: 3 * 1024 ** 3, total: 1200 * 1024 ** 3, size: 1200 * 1024 ** 3 }),
  model({ filename: VERIFYING, kind: "upscaler", state: "downloading", operation: "verify", bytes_done: 1024 ** 3, total: 2 * 1024 ** 3 }),
  model({ filename: FAILED, kind: "other", state: "failed", reason: "sha256_mismatch" }),
  model({ filename: LOCAL_LORA, kind: "lora", state: "wrong_size", downloadable: false }),
];

function response(body: unknown, status = 200): Response {
  return { ok: status >= 200 && status < 300, status, json: async () => body } as Response;
}

let root: Root | undefined;
let container: HTMLDivElement | undefined;
let listing: ModelsListResponse;
let listFails = false;
let actionResponse: () => Response;

async function flush(): Promise<void> {
  for (let index = 0; index < 30; index++) await Promise.resolve();
}

async function renderPage(): Promise<void> {
  vi.stubEnv("VITE_API_BASE", apiBase);
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url === `${apiBase}/models` && (init?.method ?? "GET") === "GET") {
      if (listFails) throw new Error("");
      return response(listing);
    }
    if (url.startsWith(`${apiBase}/models/`)) return actionResponse();
    if (url === `${apiBase}/jobs` || url.startsWith(`${apiBase}/jobs?`)) return response([]);
    throw new Error(`Unexpected request ${init?.method ?? "GET"} ${url}`);
  }));
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  await act(async () => {
    root?.render(<AppProviders><LocaleSwitch /><Layout gallery={<div />}><div /></Layout></AppProviders>);
    await flush();
  });
}

function buttonNamed(name: string, scope: ParentNode = document.body): HTMLButtonElement | undefined {
  return Array.from(scope.querySelectorAll<HTMLButtonElement>("button"))
    .find(button => (button.getAttribute("aria-label") ?? button.textContent?.trim()) === name);
}

async function click(element: HTMLElement | undefined | null): Promise<void> {
  if (element == null) throw new Error("Expected an element to click");
  await act(async () => {
    element.click();
    await flush();
  });
}

function drawer(): HTMLElement {
  const found = document.body.querySelector<HTMLElement>('[data-testid="models-drawer"]');
  if (found === null) throw new Error("Expected the Models drawer");
  return found;
}

async function openModels(): Promise<HTMLElement> {
  await click(buttonNamed("模型"));
  return drawer();
}

async function enterToken(): Promise<void> {
  const input = drawer().querySelector<HTMLInputElement>('input[type="password"]')!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(input, token);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

beforeEach(() => {
  window.localStorage.setItem(LOCALE_STORAGE_KEY, "zh-Hant");
  listing = { helper: "reachable", busy: false, models: rows };
  listFails = false;
  actionResponse = () => response(rows[0]);
});

afterEach(async () => {
  if (root !== undefined) await act(async () => root?.unmount());
  root = undefined;
  container?.remove();
  container = undefined;
  document.documentElement.lang = "";
  window.localStorage.clear();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("Models in Traditional Chinese", () => {
  it("the drawer, token prompt, table, states, progress and actions are translated and model data stays as written", async () => {
    await renderPage();
    const models = await openModels();
    expect(models.querySelector(".mantine-Drawer-title")?.textContent).toBe("模型");
    expect(models.querySelector(".mantine-Drawer-close")?.getAttribute("aria-label")).toBe("關閉");
    expect(models.querySelector('label')?.textContent).toBe("管理員權杖");
    expect(buttonNamed("清除權杖", models)).toBeDefined();
    expect(models.textContent).toContain("權杖是 .env 檔中的 WAIFU_ADMIN_TOKEN，長度至少需 24 個字元。");
    expect(models.textContent).toContain("請輸入至少 24 個字元的管理員權杖，才能使用操作。");
    expect(buttonNamed("複製 openssl rand -hex 24", models)?.textContent).toBe("複製");

    const table = models.querySelector<HTMLElement>('section[aria-label="已鎖定的模型"]')!;
    expect(Array.from(table.querySelectorAll("th"), cell => cell.textContent)).toEqual(["檔名", "類型", "大小", "授權", "狀態", "操作"]);
    const row = (filename: string) => Array.from(table.querySelectorAll("tbody tr"))
      .find(candidate => candidate.querySelector("td")?.textContent === filename)!;
    const cells = (filename: string) => Array.from(row(filename).querySelectorAll("td"), cell => cell.textContent);

    expect(cells(CHECKPOINT).slice(0, 3)).toEqual([CHECKPOINT, "主模型", "8.0 GiB"]);
    expect(cells(CHECKPOINT)[3]).toBe(`${LICENCE} 來源`);
    expect(cells(CHECKPOINT)[4]).toContain("缺少");
    expect(cells(CHECKPOINT)[4]).toContain("必要");
    expect(cells(CHECKPOINT)[4]).toContain("輔助程式需要下載權杖（WAIFU_MODELS_DOWNLOAD_TOKEN）");
    expect(buttonNamed(`下載 ${CHECKPOINT}`, row(CHECKPOINT))?.textContent).toBe("下載");
    expect(buttonNamed(`驗證 ${CHECKPOINT}`, row(CHECKPOINT))?.textContent).toBe("驗證");

    expect(cells(DOWNLOADING).slice(1, 3)).toEqual(["VAE", "1,200.0 GiB"]);
    expect(cells(DOWNLOADING)[4]).toContain("下載中");
    expect(cells(DOWNLOADING)[4]).toContain("3.0 / 1,200.0 GiB");
    expect(row(DOWNLOADING).querySelector(`[role="progressbar"]`)?.getAttribute("aria-label")).toBe(`下載進度：${DOWNLOADING}`);
    expect(buttonNamed(`取消下載（保留已下載部分） ${DOWNLOADING}`, row(DOWNLOADING))?.textContent).toBe("取消下載（保留已下載部分）");
    expect(buttonNamed(`取消下載並刪除已下載部分 ${DOWNLOADING}`, row(DOWNLOADING))?.textContent).toBe("取消下載並刪除已下載部分");

    expect(cells(VERIFYING)[1]).toBe("放大模型");
    expect(cells(VERIFYING)[4]).toContain("驗證中");
    expect(row(VERIFYING).querySelector(`[role="progressbar"]`)?.getAttribute("aria-label")).toBe(`驗證進度：${VERIFYING}`);
    expect(buttonNamed(`取消驗證 ${VERIFYING}`, row(VERIFYING))?.textContent).toBe("取消驗證");

    expect(cells(FAILED)[1]).toBe("其他");
    expect(cells(FAILED)[4]).toContain("失敗");
    expect(cells(FAILED)[4]).toContain("下載的檔案未通過 SHA-256 檢查。");

    expect(cells(LOCAL_LORA)[1]).toBe("LoRA");
    expect(cells(LOCAL_LORA)[4]).toContain("大小不符");
    expect(cells(LOCAL_LORA)[5]).toContain(`請將檔案放到 models/loras/${LOCAL_LORA}`);

    expect(models.textContent).toContain("下載的檔案會放到主機的 models/ 資料夾，也就是 ComfyUI 讀取的資料夾。");
    expect(buttonNamed("重新整理", models)).toBeDefined();
    expect(englishWords(models, ALLOWED)).toEqual([]);
    expect(namesNotStartingWithVisibleText(models)).toEqual([]);
  });

  it("the discard confirmation reads in Traditional Chinese and names the model", async () => {
    await renderPage();
    const models = await openModels();
    await enterToken();
    await act(async () => buttonNamed(`取消下載並刪除已下載部分 ${DOWNLOADING}`, models)!.click());
    const asked = Array.from(document.body.querySelectorAll<HTMLElement>('[role="dialog"]'))
      .find(found => found.textContent?.includes("要刪除已下載的部分嗎？") === true && found.getAttribute("data-testid") !== "models-drawer")!;
    expect(asked.textContent).toContain(`${DOWNLOADING} 目前已下載的部分會被刪除，重新下載時要從頭開始。`);
    expect(Array.from(asked.querySelectorAll("button"), button => button.getAttribute("aria-label") ?? button.textContent))
      .toEqual(["關閉", "繼續下載", "取消下載並刪除已下載部分"]);
    expect(englishWords(asked, ALLOWED)).toEqual([]);
  });

  it("the remaining row states and the busy notice are translated", async () => {
    listing = {
      helper: "reachable",
      busy: true,
      models: (["partial", "present", "verified", "unverified", "unknown"] as const).map(state => model({ filename: `${state}.safetensors`, state })),
    };
    await renderPage();
    const models = await openModels();
    const badges = Array.from(models.querySelectorAll("tbody .mantine-Badge-root"), badge => badge.textContent);
    expect(badges).toEqual(["部分下載", "已存在", "已驗證", "未驗證", "未知"]);
    expect(models.querySelector('[role="status"]')?.textContent).toBe("另一項操作正在進行");
    expect(englishWords(models, [...ALLOWED, ...listing.models.map(row => row.filename)])).toEqual([]);
  });

  it("a kind, state or failure reason the catalogs do not know is shown as the API sent it", async () => {
    // Values a newer api could send: unknown to this client's types and catalogs.
    const newer = { kind: "embedding", state: "quarantined", reason: "license_blocked" } as unknown as Partial<ModelRow>;
    listing = {
      helper: "reachable",
      busy: false,
      models: [
        model({ filename: "newer.safetensors", ...newer }),
        model({ filename: FAILED, state: "failed", reason: (newer as { reason: ModelRow["reason"] }).reason }),
      ],
    };
    await renderPage();
    const models = await openModels();
    const cells = (filename: string) => Array.from(Array.from(models.querySelectorAll("tbody tr"))
      .find(candidate => candidate.querySelector("td")?.textContent === filename)!.querySelectorAll("td"), cell => cell.textContent);
    expect(cells("newer.safetensors")[1]).toBe("embedding");
    expect(cells("newer.safetensors")[4]).toBe("quarantined");
    expect(cells(FAILED)[1]).toBe("主模型");
    expect(cells(FAILED)[4]).toBe("失敗license_blocked");
  });

  it("the unreachable, stale and rejected helper notices are translated", async () => {
    listing = { helper: "unreachable", busy: null, models: [model({ state: "unknown" })] };
    await renderPage();
    let models = await openModels();
    const unreachable = models.querySelector<HTMLElement>(".mantine-Alert-root")!;
    expect(unreachable.querySelector(".mantine-Alert-title")?.textContent).toBe("下載輔助程式未在執行。");
    expect(unreachable.textContent).toContain("輔助程式閒置一段時間後會自行停止（預設 30 分鐘）。");
    expect(buttonNamed("複製 docker compose --profile models up -d models-helper", unreachable)).toBeDefined();
    expect(englishWords(models, ALLOWED)).toEqual([]);

    listing = { helper: "stale", busy: null, models: [model({ state: "unknown" })] };
    await click(buttonNamed("重新整理", models));
    models = drawer();
    const stale = models.querySelector<HTMLElement>(".mantine-Alert-root")!;
    expect(stale.querySelector(".mantine-Alert-title")?.textContent).toBe("輔助程式與 api 服務讀取的模型鎖定檔不同。");
    expect(stale.textContent).toContain("變更儲存庫的模型鎖定檔後，請重新建置並重新啟動輔助程式：");
    expect(stale.textContent).toContain("變更 local/models.lock.yaml 後，請重新啟動 api 服務：");
    expect(stale.textContent).toContain("如果輔助程式的鎖定檔較舊，也請重新啟動輔助程式。");
    expect(englishWords(models, ALLOWED)).toEqual([]);

    listing = { helper: "rejected", busy: null, models: [model({ state: "unknown" })] };
    await click(buttonNamed("重新整理", models));
    models = drawer();
    expect(models.querySelector(".mantine-Alert-root")?.textContent)
      .toBe("輔助程式拒絕了 api 服務使用的管理員權杖。請檢查 .env 中的 WAIFU_ADMIN_TOKEN，並重新啟動兩者。");
    expect(englishWords(models, ALLOWED)).toEqual([]);
  });

  it("the empty list, the load failure and the action errors are translated", async () => {
    listing = { helper: "reachable", busy: false, models: [] };
    await renderPage();
    let models = await openModels();
    expect(models.textContent).toContain("目前沒有鎖定的模型。請參閱 docs/adding-models.md。");

    listFails = true;
    await click(buttonNamed("重新整理", models));
    models = drawer();
    expect(models.querySelector('[role="alert"]')?.textContent).toBe("無法讀取模型清單。");
    expect(englishWords(models, ALLOWED)).toEqual([]);

    listFails = false;
    listing = { helper: "reachable", busy: false, models: [model({})] };
    await click(buttonNamed("重新整理", models));
    await enterToken();
    const alert = () => drawer().querySelector<HTMLElement>('[role="alert"]');
    const expectAction = async (answer: Response, message: string) => {
      actionResponse = () => answer;
      await click(buttonNamed(`下載 ${CHECKPOINT}`, drawer()));
      expect(alert()?.querySelector(".mantine-Alert-title")?.textContent).toBe("操作失敗");
      expect(alert()?.querySelector("p")?.textContent).toBe(message);
    };
    await expectAction(response({ detail: "forbidden", code: "forbidden" }, 403), "管理員權杖遭拒，或這個頁面的主機或來源網址不在允許清單中。");
    await expectAction(response({ detail: "admin token is not configured", code: "admin_token_not_configured" }, 403), "api 服務沒有設定管理員權杖。請在 .env 設定 WAIFU_ADMIN_TOKEN，並重新啟動 api 服務。");
    await expectAction(response({ detail: "busy", code: "model_busy" }, 409), "另一項操作正在進行。");
    await expectAction(response({ detail: "already_present", code: "model_already_present" }, 409), "這個模型已經存在，請改用「驗證」。");
    await expectAction(response({ detail: "not_present", code: "model_not_present" }, 409), "請先下載。");
    await expectAction(response({ detail: "stale", code: "models_lock_stale" }, 409), "輔助程式與 api 服務讀取的模型鎖定檔不同。請重新啟動兩者（見上方提示）後再試一次。");
    await expectAction(response({ detail: "unknown model", code: "unknown_model" }, 404), "找不到這個模型。");
    await expectAction(response({ detail: "helper rejected the request", code: "helper_rejected" }, 502), "輔助程式拒絕了 api 服務的權杖。");
    await expectAction(response({ detail: "helper unreachable", code: "helper_unreachable" }, 503), "無法連線到下載輔助程式。");
    await expectAction(response({ detail: "request body is not allowed", code: "request_body_not_allowed" }, 422), "這個請求不可附帶內容。");
    await expectAction(response({ detail: "down" }, 503), "無法連線到下載輔助程式。");
    await expectAction(response({ detail: "Internal Server Error", code: "internal_error" }, 500), "操作失敗。");
    expect(buttonNamed("關閉模型錯誤訊息", alert()!)?.textContent).toBe("關閉");
    expect(englishWords(drawer(), ALLOWED)).toEqual([]);
    expect(namesNotStartingWithVisibleText(drawer())).toEqual([]);
  });

  it("the cross-origin token notice and the poll failure notice are translated", async () => {
    listing = { helper: "reachable", busy: false, models: [model({}), rows[1]!] };
    vi.useFakeTimers();
    await renderPage();
    const models = await openModels();
    await enterToken();
    vi.stubEnv("VITE_API_BASE", "https://other.example.test/api");
    await click(buttonNamed(`下載 ${CHECKPOINT}`, models));
    expect(drawer().querySelector('[role="alert"] p')?.textContent).toBe("管理員權杖只會傳送到與此頁面同源的網址。");
    vi.stubEnv("VITE_API_BASE", apiBase);

    // The downloading row keeps the list polling every two seconds; a failed poll keeps the rows.
    listFails = true;
    await act(async () => vi.advanceTimersByTimeAsync(2000));
    expect(Array.from(drawer().querySelectorAll('[role="status"]'), status => status.textContent))
      .toContain("無法重新整理，目前顯示最後一次取得的狀態。");
    expect(drawer().textContent).toContain(DOWNLOADING);
    expect(englishWords(drawer(), ALLOWED)).toEqual([]);
  });
});

describe("Models messages across a language switch", () => {
  it("an action error already on screen and the drawer around it follow a language switch", async () => {
    listing = { helper: "reachable", busy: false, models: [model({})] };
    actionResponse = () => response({ detail: "Internal Server Error", code: "internal_error" }, 500);
    await renderPage();
    await openModels();
    await enterToken();
    await click(buttonNamed(`下載 ${CHECKPOINT}`, drawer()));
    const alert = () => drawer().querySelector<HTMLElement>('[role="alert"]')!;
    expect(alert().querySelector(".mantine-Alert-title")?.textContent).toBe("操作失敗");
    expect(alert().querySelector("p")?.textContent).toBe("操作失敗。");
    await click(document.body.querySelector<HTMLElement>('[data-testid="locale-switch"]'));
    expect(document.documentElement.lang).toBe("en");
    expect(alert().querySelector(".mantine-Alert-title")?.textContent).toBe("Request failed");
    expect(alert().querySelector("p")?.textContent).toBe("Request failed.");
    expect(buttonNamed("Dismiss model error", alert())?.textContent).toBe("Dismiss");
    expect(drawer().querySelector(".mantine-Drawer-title")?.textContent).toBe("Models");
    expect(buttonNamed(`Download ${CHECKPOINT}`, drawer())?.textContent).toBe("Download");
  });
});

describe("Models cards on a phone in Traditional Chinese", () => {
  it("name every field, the actions and the states in Traditional Chinese and keep model data as written", async () => {
    vi.stubGlobal("matchMedia", ((media: string) => ({
      matches: media.includes("max-width: 47.999em") || media.includes("max-width: 61.999em") || media.includes("max-width: 63.999em"),
      media,
      onchange: null,
      addListener: () => undefined,
      removeListener: () => undefined,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
      dispatchEvent: () => false,
    })) as typeof window.matchMedia);
    vi.stubEnv("VITE_API_BASE", apiBase);
    vi.stubGlobal("fetch", vi.fn(async () => response(listing)));
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
    await act(async () => {
      root?.render(<AppProviders><ModelsPanel opened onClose={() => undefined} /></AppProviders>);
      await flush();
    });
    await enterToken();
    const models = drawer();
    expect(models.querySelector("table")).toBeNull();
    const list = models.querySelector<HTMLElement>('section[aria-label="已鎖定的模型"]')!;
    const card = (filename: string) => Array.from(list.querySelectorAll<HTMLElement>("[data-model-card]"))
      .find(candidate => document.getElementById(candidate.getAttribute("aria-labelledby") ?? "")?.textContent === filename)!;
    const fields = (filename: string) => Object.fromEntries(Array.from(card(filename).querySelectorAll("dt"), term => [term.textContent, term.nextElementSibling?.textContent]));

    expect(fields(CHECKPOINT)).toEqual({ 類型: "主模型", 狀態: "缺少必要輔助程式需要下載權杖（WAIFU_MODELS_DOWNLOAD_TOKEN）", 大小: "8.0 GiB", 授權: `${LICENCE} 來源` });
    expect(card(CHECKPOINT).querySelector('[role="group"]')?.getAttribute("aria-label")).toBe("操作");
    expect(buttonNamed(`下載 ${CHECKPOINT}`, card(CHECKPOINT))?.textContent).toBe("下載");
    expect(buttonNamed(`驗證 ${CHECKPOINT}`, card(CHECKPOINT))?.textContent).toBe("驗證");
    expect(fields(DOWNLOADING)["狀態"]).toBe("下載中3.0 / 1,200.0 GiB");
    expect(card(DOWNLOADING).querySelector('[role="progressbar"]')?.getAttribute("aria-label")).toBe(`下載進度：${DOWNLOADING}`);
    expect(buttonNamed(`取消下載（保留已下載部分） ${DOWNLOADING}`, card(DOWNLOADING))?.textContent).toBe("取消下載（保留已下載部分）");
    expect(buttonNamed(`取消下載並刪除已下載部分 ${DOWNLOADING}`, card(DOWNLOADING))?.textContent).toBe("取消下載並刪除已下載部分");
    expect(buttonNamed(`取消驗證 ${VERIFYING}`, card(VERIFYING))?.textContent).toBe("取消驗證");
    expect(fields(FAILED)["狀態"]).toBe("失敗下載的檔案未通過 SHA-256 檢查。");
    expect(card(LOCAL_LORA).textContent).toContain(`請將檔案放到 models/loras/${LOCAL_LORA}`);
    expect(englishWords(models, ALLOWED)).toEqual([]);
    expect(namesNotStartingWithVisibleText(models)).toEqual([]);
  });
});
