import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { getPresets, listCharacters, listJobs, listTagGroups, type Preset } from "../api/client";
import { LOCALE_STORAGE_KEY } from "../i18n";
import { AppProviders } from "../theme";
import { makeJob } from "../test-factories";
import GeneratePanel from "./GeneratePanel";
import { withQueue } from "./generatePanelTestKit";

const PanelWithQueue = withQueue(GeneratePanel);

vi.mock("../api/client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../api/client")>()),
  getPresets: vi.fn(async () => []),
  listJobs: vi.fn(async () => []),
  addAlbumItem: vi.fn(async () => ({})),
  listCharacters: vi.fn(async () => []),
  listPromptModules: vi.fn(async () => ({ modules: [], errors: [], error_count: 0 })),
  listTagGroups: vi.fn(async () => []),
}));
vi.mock("../seed", () => ({ randomSeed: vi.fn(() => 17) }));
// jsdom cannot paint on a canvas, so the editor hands back a fixed mask, as in GeneratePanel.retouch.test.tsx.
vi.mock("./retouch/MaskEditor", () => ({
  MaskEditor: ({ opened, onDone }: { opened: boolean; onDone: (blob: Blob, coverage: number) => void }) => opened
    ? <button type="button" data-testid="fake-mask-done" onClick={() => onDone(new Blob(["painted"], { type: "image/png" }), 12.3)}>done</button>
    : null,
}));
// The real dialog draws on a canvas; this one hands back a fixed extended image and mask.
vi.mock("./retouch/ExtendDialog", () => ({
  ExtendDialog: ({ opened, onApply, onClose }: {
    opened: boolean;
    onApply: (result: { file: File; mask: Blob; coverage: number }) => void;
    onClose: () => void;
  }) => opened
    ? <button type="button" data-testid="fake-extend-apply" onClick={() => {
      onApply({ file: new File(["extended"], "extended.png", { type: "image/png" }), mask: new Blob(["room"], { type: "image/png" }), coverage: 30 });
      onClose();
    }}>apply</button>
    : null,
}));

Object.defineProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT", { configurable: true, value: true });

type FetchMock = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;

const PRESET: Preset = {
  name: "retouch-preset",
  model: "retouch-model.safetensors",
  workflow: "create-flow",
  license: "Test licence",
  source_url: "https://example.test/model",
  style_tags: ["clean lines"],
  negative_tags: ["blurry"],
  rating: { safe: { style: ["general rating"], negative: ["nsfw"] } },
  params: { steps: 28, cfg: 6, width: 832, height: 1216 },
  size: { width: { default: 832, min: 64, max: 2048 }, height: { default: 1216, min: 64, max: 2048 } },
  inpaint: { workflow: "inpaint-flow", denoise: { default: 0.65, min: 0.2, max: 0.8 }, params: { cfg: 6, steps: 28 } },
  default: true,
};

let root: Root | undefined;
let container: HTMLDivElement | undefined;

function jsonResponse(body: unknown, status = 200): Response {
  return { ok: status >= 200 && status < 300, status, json: async () => body } as Response;
}

async function flush(): Promise<void> {
  for (let index = 0; index < 20; index++) await Promise.resolve();
}

async function click(element: Element | null | undefined): Promise<void> {
  if (!(element instanceof HTMLElement)) throw new Error("Expected an element to click");
  await act(async () => {
    element.click();
    await flush();
  });
  await vi.waitFor(() => expect(document.querySelector("[data-lazy-surface-pending]")).toBeNull());
}

const byTestId = (id: string) => document.body.querySelector<HTMLElement>(`[data-testid="${id}"]`);

afterEach(async () => {
  if (root !== undefined) await act(async () => root?.unmount());
  root = undefined;
  container?.remove();
  container = undefined;
  document.body.replaceChildren();
  document.documentElement.lang = "";
  window.localStorage.clear();
  vi.unstubAllGlobals();
});

describe("job requests in each language", () => {
  it("a Retouch job with an unsaved character, an uploaded source and a painted mask sends the same request body in English and in Traditional Chinese", async () => {
    const bodies: string[] = [];
    for (const locale of ["en", "zh-Hant"] as const) {
      window.localStorage.setItem(LOCALE_STORAGE_KEY, locale);
      vi.mocked(getPresets).mockResolvedValue([PRESET]);
      vi.mocked(listJobs).mockResolvedValue([]);
      vi.mocked(listCharacters).mockResolvedValue([]);
      vi.mocked(listTagGroups).mockResolvedValue([]);
      vi.stubGlobal("crypto", { randomUUID: () => "fixed-key" });
      const fetchMock = vi.fn<FetchMock>().mockResolvedValue(jsonResponse(makeJob({ id: "posted", state: "queued" }), 201));
      vi.stubGlobal("fetch", fetchMock);

      container = document.createElement("div");
      document.body.append(container);
      root = createRoot(container);
      await act(async () => {
        root?.render(<AppProviders><PanelWithQueue /></AppProviders>);
        await flush();
      });
      const target = container;
      await vi.waitFor(() => expect(target.querySelector<HTMLInputElement>("#preset")?.value).toBe(PRESET.name));
      expect(target.querySelector('[data-testid="character-slot-A"]')?.textContent).toMatch(/^A · \S/);
      await click(target.querySelector('[data-testid="btn-open-character-drawer"]'));
      await vi.waitFor(() => expect(byTestId("character-drawer")).not.toBeNull());
      await click(byTestId("btn-add-draft-character"));
      await click(byTestId("btn-apply-draft"));
      const characterDrawer = byTestId("character-drawer");
      const closeCharacterDrawer = characterDrawer?.closest('[role="dialog"]')?.querySelector('[aria-label="Close"]');
      if (closeCharacterDrawer !== null && closeCharacterDrawer !== undefined) await click(closeCharacterDrawer);
      await click(target.querySelector('[data-testid="mode-switch"] input[value="retouch"]'));
      const file = target.querySelector<HTMLInputElement>('[data-testid="retouch-source-file"]')!;
      Object.defineProperty(file, "files", { configurable: true, value: [new File(["source-bytes"], "festival.png", { type: "image/png" })] });
      await act(async () => { file.dispatchEvent(new Event("change", { bubbles: true })); });
      await click(byTestId("paint-mask"));
      await click(byTestId("fake-mask-done"));
      await vi.waitFor(() => expect(target.querySelector<HTMLButtonElement>('button[type="submit"]')?.disabled).toBe(false));
      await act(async () => {
        target.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
        await flush();
      });
      const posts = () => fetchMock.mock.calls.filter(([input, init]) => String(input).endsWith("/jobs") && init?.method === "POST");
      await vi.waitFor(() => expect(posts()).toHaveLength(1));
      bodies.push(String(posts()[0]![1]!.body));
      await act(async () => root?.unmount());
      root = undefined;
      container.remove();
      container = undefined;
      document.body.replaceChildren();
    }
    expect(bodies[1]).toBe(bodies[0]);
    const request = JSON.parse(bodies[0]!);
    expect(request).toMatchObject({
      settings: { mode: "retouch" },
      source: { kind: "upload" },
      mask: { kind: "upload" },
    });
    // An unnamed unsaved character is recorded under its English label in every language.
    expect(request.settings.characters).toEqual([
      expect.objectContaining({ name: "Unsaved character", draft: true }),
    ]);
  });

  it("an extended Retouch source records the same Extend origin in English and in Traditional Chinese", async () => {
    const bodies: string[] = [];
    for (const locale of ["en", "zh-Hant"] as const) {
      window.localStorage.setItem(LOCALE_STORAGE_KEY, locale);
      vi.mocked(getPresets).mockResolvedValue([PRESET]);
      vi.stubGlobal("crypto", { randomUUID: () => "fixed-key" });
      const fetchMock = vi.fn<FetchMock>().mockResolvedValue(jsonResponse(makeJob({ id: "posted", state: "queued" }), 201));
      vi.stubGlobal("fetch", fetchMock);
      container = document.createElement("div");
      document.body.append(container);
      root = createRoot(container);
      await act(async () => {
        root?.render(<AppProviders><PanelWithQueue /></AppProviders>);
        await flush();
      });
      const target = container;
      await vi.waitFor(() => expect(target.querySelector<HTMLInputElement>("#preset")?.value).toBe(PRESET.name));
      await click(target.querySelector('[data-testid="mode-switch"] input[value="retouch"]'));
      const file = target.querySelector<HTMLInputElement>('[data-testid="retouch-source-file"]')!;
      Object.defineProperty(file, "files", { configurable: true, value: [new File(["source-bytes"], "festival.png", { type: "image/png" })] });
      await act(async () => { file.dispatchEvent(new Event("change", { bubbles: true })); });
      await vi.waitFor(() => expect(byTestId("extend-image")?.hasAttribute("disabled")).toBe(false));
      await click(byTestId("extend-image"));
      await click(byTestId("fake-extend-apply"));
      await vi.waitFor(() => expect(target.querySelector<HTMLButtonElement>('button[type="submit"]')?.disabled).toBe(false));
      await act(async () => {
        target.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
        await flush();
      });
      const posts = () => fetchMock.mock.calls.filter(([input, init]) => String(input).endsWith("/jobs") && init?.method === "POST");
      await vi.waitFor(() => expect(posts()).toHaveLength(1));
      bodies.push(String(posts()[0]![1]!.body));
      await act(async () => root?.unmount());
      root = undefined;
      container.remove();
      container = undefined;
      document.body.replaceChildren();
    }
    expect(bodies[1]).toBe(bodies[0]);
    expect(JSON.parse(bodies[0]!).settings).toMatchObject({ mode: "retouch", source_origin: "extend" });
  });
});
