import { act, createElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AppProviders } from "../theme";
import { useI18n } from "../i18n/I18nProvider";
import GeneratePanel from "./GeneratePanel";
import { withQueue } from "./generatePanelTestKit";

const PanelWithQueue = withQueue(GeneratePanel);

const deferredTagSelector = vi.hoisted(() => {
  let resolve!: (module: unknown) => void;
  const promise = new Promise<unknown>((done) => { resolve = done; });
  return { promise, resolve: (module: unknown) => resolve(module) };
});

vi.mock("./lazySurfaces", async (importOriginal) => {
  const original = await importOriginal<typeof import("./lazySurfaces")>();
  const { lazy } = await import("react");
  return {
    ...original,
    preloadTagGroupSelector: () => undefined,
    LazyTagGroupSelector: lazy(() => deferredTagSelector.promise as never),
  };
});

vi.mock("../api/client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../api/client")>()),
  getPresets: vi.fn(async () => []),
  listJobs: vi.fn(async () => []),
  addAlbumItem: vi.fn(async () => ({})),
  listCharacters: vi.fn(async () => []),
  listPromptModules: vi.fn(async () => ({ modules: [], errors: [], error_count: 0 })),
  listTagGroups: vi.fn(async () => []),
}));

let root: Root | undefined;
let container: HTMLDivElement | undefined;
Object.defineProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT", { configurable: true, value: true });

async function renderPanel(): Promise<HTMLDivElement> {
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  await act(async () => {
    root!.render(<AppProviders><LocaleSwitch /><PanelWithQueue /></AppProviders>);
    await Promise.resolve();
  });
  return container;
}

afterEach(async () => {
  if (root !== undefined) await act(async () => root!.unmount());
  root = undefined;
  container?.remove();
  container = undefined;
  window.localStorage.clear();
});

describe("GeneratePanel tag-group loading", () => {
  it("gives the pending selector its own label in both catalogs", async () => {
    const target = await renderPanel();
    const toggle = target.querySelector<HTMLButtonElement>('[data-testid="btn-toggle-tag-groups"]');
    expect(toggle).not.toBeNull();
    await act(async () => toggle?.click());

    const status = () => document.body.querySelector('[role="status"][aria-label]');
    await vi.waitFor(() => expect(status()?.getAttribute("aria-label")).toBe("Loading tag groups…"));
    await act(async () => document.body.querySelector<HTMLButtonElement>("[data-testid='switch-locale']")?.click());
    await vi.waitFor(() => expect(status()?.getAttribute("aria-label")).toBe("正在載入標籤組…"));

    await act(async () => deferredTagSelector.resolve({
      default: function ReadySelector(): ReactNode {
        return createElement("div", { "data-testid": "selector-ready" });
      },
    }));
    await vi.waitFor(() => expect(document.body.querySelector("[data-testid='selector-ready']")).not.toBeNull());
  });
});

function LocaleSwitch() {
  const { setLocale } = useI18n();
  return <button data-testid="switch-locale" onClick={() => setLocale("zh-Hant")} />;
}
