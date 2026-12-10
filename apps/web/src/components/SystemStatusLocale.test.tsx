import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { StatusResponse } from "../api/client";
import { LOCALE_STORAGE_KEY } from "../i18n";
import { AppProviders } from "../theme";
import Layout from "./shell/Layout";
import { englishWords, LocaleSwitch, namesNotStartingWithVisibleText } from "./localeTestKit";
import { formatGibibytes } from "./tools/SystemStatus";

Object.defineProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT", { configurable: true, value: true });

const apiBase = "https://api.example.test/base";

// Data the status reports: it must stay as reported in every locale.
const DEVICE = "NVIDIA GeForce RTX";
const PRESET = "Anime Preset";
const MODEL = "anime-model.safetensors";
const LORA = "Detail Tweaker.safetensors";
const MISSING_LORA = "Missing Style.safetensors";
const COMMANDS = ["docker compose ps", "make up", "scripts/fetch-models.sh"];
// Names, paths and units that are the same in every language.
const TECHNICAL = [
  "ComfyUI", "PyTorch", "GPU", "GiB", "LoRA", "docs/adding-models.md", "models/loras/",
  "presets/deploy.yaml", "local/deploy.yaml", "models", "api",
];
const ALLOWED = [DEVICE, PRESET, MODEL, LORA, MISSING_LORA, ...COMMANDS, ...TECHNICAL];

const reachable: StatusResponse = {
  backend: {
    backend_version: "0.3.0",
    devices: [{ name: DEVICE, vram_free: 7_516_192_768, vram_total: 8_589_934_592 }],
    pytorch_version: "2.6.0",
    queue: { running: 2, pending: 1500 },
    reachable: true,
  },
  deployment: {
    default: PRESET,
    presets: [{ name: PRESET, model: MODEL, model_present: true, loras: [{ name: LORA, present: true }] }],
  },
};

const broken: StatusResponse = {
  backend: { backend_version: null, devices: [], pytorch_version: null, queue: null, reachable: false },
  deployment: {
    default: null,
    presets: [{ name: PRESET, model: MODEL, model_present: false, loras: [
      { name: LORA, present: null },
      { name: MISSING_LORA, present: false },
    ] }],
  },
};

function response(body: unknown, status = 200): Response {
  return { ok: status >= 200 && status < 300, status, json: async () => body } as Response;
}

let root: Root | undefined;
let container: HTMLDivElement | undefined;
let answer: () => Promise<Response>;

async function flush(): Promise<void> {
  for (let index = 0; index < 30; index++) await Promise.resolve();
}

async function renderPage(): Promise<void> {
  vi.stubEnv("VITE_API_BASE", apiBase);
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url === `${apiBase}/status`) return answer();
    if (url === `${apiBase}/models`) return response({ helper: "reachable", busy: false, models: [] });
    throw new Error(`Unexpected request ${url}`);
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
  const found = document.body.querySelector<HTMLElement>('[data-testid="system-status-drawer"]');
  if (found === null) throw new Error("Expected the System status drawer");
  return found;
}

async function openSystem(): Promise<HTMLElement> {
  await click(buttonNamed("系統"));
  return drawer();
}

const headings = (scope: Element) => Array.from(scope.querySelectorAll("h3"), heading => heading.textContent);
const lines = (scope: Element) => Array.from(scope.querySelectorAll("p"), line => line.textContent);

beforeEach(() => {
  window.localStorage.setItem(LOCALE_STORAGE_KEY, "zh-Hant");
  answer = async () => response(reachable);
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

describe("System status in Traditional Chinese", () => {
  it("a reachable backend and a deployed preset are translated and reported names stay as reported", async () => {
    await renderPage();
    const system = await openSystem();
    expect(system.querySelector(".mantine-Drawer-title")?.textContent).toBe("系統狀態");
    expect(system.querySelector(".mantine-Drawer-close")?.getAttribute("aria-label")).toBe("關閉");
    expect(headings(system)).toEqual(["後端", "部署", "遇到問題時"]);
    expect(system.textContent).toContain("ComfyUI 可連線");
    expect(lines(system)).toEqual(expect.arrayContaining([
      "ComfyUI 0.3.0",
      "PyTorch 2.6.0",
      `${DEVICE}：可用 7.0 / 8.0 GiB`,
      "佇列：生成中 2 個工作，排隊中 1,500 個工作",
      `預設模型：${PRESET}`,
      `${PRESET}：${MODEL}`,
      `LoRA ${LORA}`,
      "設定請在 presets/deploy.yaml 修改（local/deploy.yaml 會覆寫它）。",
    ]));
    expect(system.querySelector('[aria-label="裝置"]')).not.toBeNull();
    expect(Array.from(system.querySelectorAll("section .mantine-Badge-root"), badge => badge.textContent))
      .toEqual(["ComfyUI 可連線", "已找到", "已找到"]);
    expect(buttonNamed("重新整理", system)).toBeDefined();
    expect(englishWords(system, ALLOWED)).toEqual([]);
  });

  it("an unreachable backend, unknown values, missing files and their remedies are translated", async () => {
    answer = async () => response(broken);
    await renderPage();
    const system = await openSystem();
    expect(system.textContent).toContain("ComfyUI 無法連線");
    expect(lines(system)).toEqual(expect.arrayContaining([
      "ComfyUI 未知",
      "PyTorch 未知",
      "沒有回報任何 GPU",
      "佇列：未知",
      "預設模型：無",
      "將缺少的模型下載到主機的 models 資料夾：",
      `請將檔案放到 models/loras/${MISSING_LORA}`,
    ]));
    expect(Array.from(system.querySelectorAll("section .mantine-Badge-root"), badge => badge.textContent))
      .toEqual(["ComfyUI 無法連線", "缺少", "未知", "缺少"]);
    for (const command of COMMANDS) expect(buttonNamed(`複製 ${command}`, system)?.textContent).toBe("複製");
    expect(Array.from(system.querySelectorAll("button")).filter(button => button.textContent === "開啟「模型」來下載")).toHaveLength(2);
    expect(englishWords(system, ALLOWED)).toEqual([]);
    expect(namesNotStartingWithVisibleText(system)).toEqual([]);

    await click(buttonNamed("開啟「模型」來下載", system));
    await vi.waitFor(() => expect(document.body.querySelector('[data-testid="models-drawer"] .mantine-Drawer-title')?.textContent).toBe("模型"));
  });

  it("an empty deployment and the loading state are translated", async () => {
    let finish!: () => void;
    answer = () => new Promise(resolve => {
      finish = () => resolve(response({ ...reachable, deployment: { default: null, presets: [] } }));
    });
    await renderPage();
    const system = await openSystem();
    expect(system.querySelector('[role="status"]')?.textContent).toBe("正在讀取狀態…");
    await act(async () => {
      finish();
      await flush();
    });
    expect(system.textContent).toContain("目前沒有部署任何模型。請依照 docs/adding-models.md 操作，然後重新啟動 api 服務。");
    expect(englishWords(system, ALLOWED)).toEqual([]);
  });

  it("a failed read shows the API error by its code or its own text as returned, or the fallback when it has none", async () => {
    answer = async () => response({ detail: "status service is down" }, 503);
    await renderPage();
    const system = await openSystem();
    const alert = () => drawer().querySelector('[role="alert"]')?.textContent;
    expect(alert()).toBe("無法讀取系統狀態。status service is down");

    answer = async () => response({ detail: "presets are not ready", code: "presets_not_ready" }, 503);
    await click(buttonNamed("重新整理", system));
    expect(alert()).toBe("無法讀取系統狀態。預設集尚未就緒，請稍後再試。");

    // Every text of the error keeps its own message, joined as one notice.
    answer = async () => response({ detail: [{ msg: "Field required" }, { msg: "Input should be a valid integer" }], code: "validation_error" }, 422);
    await click(buttonNamed("重新整理", system));
    expect(alert()).toBe("無法讀取系統狀態。請求內容無效：Field required；請求內容無效：Input should be a valid integer");

    answer = async () => response({ detail: "Internal Server Error", code: "internal_error" }, 500);
    await click(buttonNamed("重新整理", system));
    expect(alert()).toBe("無法讀取系統狀態。");
    expect(drawer().textContent).not.toContain("API request failed");
    expect(englishWords(drawer(), ALLOWED)).toEqual([]);
  });
});

describe("System status messages across a language switch", () => {
  it("a status error and the drawer around it follow a language switch", async () => {
    answer = async () => response({ detail: "status service is down" }, 503);
    await renderPage();
    await openSystem();
    const alert = () => drawer().querySelector('[role="alert"]')?.textContent;
    expect(alert()).toBe("無法讀取系統狀態。status service is down");
    await click(document.body.querySelector<HTMLElement>('[data-testid="locale-switch"]'));
    expect(document.documentElement.lang).toBe("en");
    expect(alert()).toBe("Unable to read system status. status service is down");
    expect(drawer().querySelector(".mantine-Drawer-title")?.textContent).toBe("System status");
    expect(buttonNamed("Refresh", drawer())).toBeDefined();
  });
});

describe("gibibytes in each locale", () => {
  it("one decimal place in the number format of the locale", () => {
    expect(formatGibibytes(7_440_695_296, "zh-Hant")).toBe("6.9");
    expect(formatGibibytes(8 * 1024 ** 3, "zh-Hant")).toBe("8.0");
    expect(formatGibibytes(1200 * 1024 ** 3, "en")).toBe("1,200.0");
    expect(formatGibibytes(1200 * 1024 ** 3, "zh-Hant")).toBe("1,200.0");
  });
});
