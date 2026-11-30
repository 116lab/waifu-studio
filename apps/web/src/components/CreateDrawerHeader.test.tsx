import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Preset } from "../api/client";
import App from "../App";
import { LOCALE_STORAGE_KEY } from "../i18n";
import { AppProviders } from "../theme";
import { openCreatePanel } from "./createPanelTestKit";

vi.mock("../seed", () => ({ randomSeed: vi.fn(() => 0) }));

Object.defineProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT", { configurable: true, value: true });

const LONG_NAME = "anime-watercolour-hd-v2-with-a-very-long-preset-name-for-phones";

function preset(name: string): Preset {
  return {
    default: true, img2img: null, inpaint: null, license: "MIT", loras: [], model: "fixture.safetensors", name,
    negative_tags: [], params: { cfg: 7, height: 512, steps: 25, width: 512 },
    size: { width: { default: 512, min: 64, max: 2048 }, height: { default: 512, min: 64, max: 2048 } },
    rating: {}, source_url: "https://example.test/fixture", style_tags: [], workflow: "txt2img",
  };
}

let root: Root | undefined;
let container: HTMLDivElement | undefined;

afterEach(async () => {
  if (root) await act(async () => root!.unmount());
  root = undefined;
  container?.remove();
  container = undefined;
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function response(body: unknown, status = 200): Response {
  return { ok: status >= 200 && status < 300, status, json: async () => body } as Response;
}

/** Below 48em the form is in the bottom drawer, from 48em to 64em in the right drawer, and from 64em beside the gallery. */
function useWidth(tier: "phone" | "tablet" | "desktop"): void {
  vi.stubGlobal("matchMedia", ((media: string) => ({
    matches: (tier !== "desktop" && media.includes("max-width: 63.999em")) || (tier === "phone" && media.includes("max-width: 47.999em")),
    media, onchange: null, addListener: () => undefined, removeListener: () => undefined,
    addEventListener: () => undefined, removeEventListener: () => undefined, dispatchEvent: () => false,
  })) as typeof window.matchMedia);
}

async function flush(): Promise<void> {
  await act(async () => { for (let index = 0; index < 10; index += 1) await Promise.resolve(); });
}

async function render(presets: Promise<Preset[]> | Preset[]): Promise<void> {
  openCreatePanel();
  vi.stubGlobal("fetch", ((input: RequestInfo | URL) => {
    const path = new URL(String(input), "http://api.test").pathname;
    if (path.endsWith("/presets")) return Promise.resolve(presets).then(response);
    if (path.endsWith("/jobs/trash/summary")) return Promise.resolve(response({ count: 0, retention_days: 30 }));
    if (path.endsWith("/characters") || path.endsWith("/albums") || path.endsWith("/jobs")) return Promise.resolve(response([]));
    return Promise.resolve(response({ detail: "unexpected request" }, 404));
  }) satisfies typeof fetch);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  await act(async () => root!.render(<AppProviders><App initialView="all" /></AppProviders>));
  await flush();
}

async function openCreateDrawer(): Promise<HTMLElement> {
  await act(async () => document.querySelector<HTMLButtonElement>('[data-testid="open-create-drawer"]')!.click());
  const drawer = document.body.querySelector<HTMLElement>('[data-testid="create-drawer"] [role="dialog"]')!;
  // The drawer's content stays hidden until its opening transition ends, and nothing hidden takes focus.
  await vi.waitFor(() => expect(getComputedStyle(drawer).display).not.toBe("none"));
  return drawer;
}

/** The header's children by what they are: the title, Close (named in the language shown), or anything else by its test id or tag. */
function headerParts(drawer: HTMLElement): string[] {
  const header = drawer.querySelector(".mantine-Drawer-header")!;
  return Array.from(header.children, (child) => child.matches(".mantine-Drawer-title") ? "title"
    : child.matches(".mantine-Drawer-close") ? "close"
      : child.getAttribute("data-testid") ?? child.tagName.toLowerCase());
}

describe("Create drawer header", () => {
  async function expectTitleAndCloseOnly(tier: "phone" | "tablet"): Promise<void> {
    useWidth(tier);
    await render([preset("anime"), { ...preset("real"), default: false }]);
    const drawer = await openCreateDrawer();
    expect(drawer.closest('[data-testid="create-drawer"]')?.getAttribute("data-tier")).toBe(tier);
    expect(headerParts(drawer)).toEqual(["title", "close"]);
    expect(document.body.querySelector('[data-testid="drawer-preset"]')).toBeNull();
    expect(drawer.querySelector(".mantine-Drawer-header button:not(.mantine-Drawer-close)")).toBeNull();
    const title = document.getElementById(drawer.getAttribute("aria-labelledby")!)!;
    expect(title.textContent).toBe("Create image");
    // The preset is changed in the field under Mode, which comes first in the drawer's fields.
    const fields = drawer.querySelector<HTMLElement>(".generate-panel__fields")!;
    const field = fields.querySelector<HTMLInputElement>("#preset")!;
    expect(field.value).toBe("anime");
    expect(field.compareDocumentPosition(fields.querySelector('[data-testid="character-selection-row"]')!) & Node.DOCUMENT_POSITION_FOLLOWING).not.toBe(0);
  }

  it("holds only the title and Close in the bottom drawer on a phone, the preset field being on the form's first screen", () => expectTitleAndCloseOnly("phone"));

  it("holds only the title and Close in the right drawer on a tablet, the preset field being on the form's first screen", () => expectTitleAndCloseOnly("tablet"));

  it("is the panel's own header from 64em, with no preset button anywhere", async () => {
    useWidth("desktop");
    await render([preset("anime")]);
    expect(document.querySelector('[data-layout-column="form"] #preset')).not.toBeNull();
    expect(document.body.querySelector('[data-testid="drawer-preset"]')).toBeNull();
    expect(document.body.querySelector(".studio-create-drawer__preset, .studio-create-drawer__header-slot")).toBeNull();
  });

  // The focus trap focuses its first focusable element unless one is marked; jsdom runs it while the
  // drawer is still hidden, so the browser layout check sees the focus itself.
  it("marks Close as what opening the drawer focuses", async () => {
    useWidth("phone");
    await render([preset("anime")]);
    const drawer = await openCreateDrawer();
    expect(Array.from(drawer.querySelectorAll("[data-autofocus]"), element => element.getAttribute("aria-label"))).toEqual(["Close"]);
  });

  it("is titled in Traditional Chinese and holds only the title and Close", async () => {
    window.localStorage.setItem(LOCALE_STORAGE_KEY, "zh-Hant");
    useWidth("phone");
    await render([preset("anime")]);
    const drawer = await openCreateDrawer();
    expect(headerParts(drawer)).toEqual(["title", "close"]);
    expect(document.getElementById(drawer.getAttribute("aria-labelledby")!)?.textContent).toBe("建立圖片");
  });
});
