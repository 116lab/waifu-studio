import { act, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AppProviders } from "../theme";
import { I18nProvider, useI18n } from "./I18nProvider";
import testSetupSource from "../test-setup.ts?raw";
import { detectLocale, LOCALE_STORAGE_KEY } from "./locale";
import { resetBrowserLanguages } from "./testLanguages";

Object.defineProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT", {
  configurable: true,
  value: true,
});

let root: Root | undefined;
let container: HTMLDivElement | undefined;

afterEach(async () => {
  if (root !== undefined) {
    await act(async () => {
      root?.unmount();
    });
  }
  root = undefined;
  container?.remove();
  container = undefined;
  vi.restoreAllMocks();
});

function setBrowserLanguages(languages: readonly string[], language: string) {
  Object.defineProperties(window.navigator, {
    languages: { configurable: true, get: () => languages },
    language: { configurable: true, get: () => language },
  });
}

function Probe() {
  const { locale, setLocale, t } = useI18n();
  return (
    <div>
      <span data-testid="locale">{locale}</span>
      <span data-testid="name">{t("language.zh-Hant")}</span>
      <button type="button" data-locale="zh-Hant" onClick={() => setLocale("zh-Hant")} />
      <button type="button" data-locale="en" onClick={() => setLocale("en")} />
    </div>
  );
}

async function render(element: ReactElement) {
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  await act(async () => {
    root?.render(element);
  });
}

function text(testId: string) {
  return container?.querySelector(`[data-testid="${testId}"]`)?.textContent;
}

async function click(locale: string) {
  const button = container?.querySelector<HTMLButtonElement>(`button[data-locale="${locale}"]`);
  await act(async () => {
    button?.click();
  });
}

describe("I18nProvider", () => {
  it("sets the html lang to the detected locale on mount without storing it", async () => {
    document.documentElement.lang = "xx";
    setBrowserLanguages(["zh-TW"], "zh-TW");
    await render(
      <I18nProvider>
        <Probe />
      </I18nProvider>,
    );
    expect(text("locale")).toBe("zh-Hant");
    expect(text("name")).toBe("繁體中文");
    expect(document.documentElement.lang).toBe("zh-Hant");
    expect(window.localStorage.getItem(LOCALE_STORAGE_KEY)).toBeNull();
  });

  it("setLocale persists the choice and updates the html lang", async () => {
    await render(
      <I18nProvider>
        <Probe />
      </I18nProvider>,
    );
    expect(document.documentElement.lang).toBe("en");

    await click("zh-Hant");
    expect(text("locale")).toBe("zh-Hant");
    expect(window.localStorage.getItem(LOCALE_STORAGE_KEY)).toBe("zh-Hant");
    expect(document.documentElement.lang).toBe("zh-Hant");

    await click("en");
    expect(window.localStorage.getItem(LOCALE_STORAGE_KEY)).toBe("en");
    expect(document.documentElement.lang).toBe("en");
  });

  it("setLocale still switches when storage writes throw", async () => {
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new DOMException("full", "QuotaExceededError");
    });
    await render(
      <I18nProvider>
        <Probe />
      </I18nProvider>,
    );
    await click("zh-Hant");
    expect(text("locale")).toBe("zh-Hant");
    expect(document.documentElement.lang).toBe("zh-Hant");
  });

  it("tests run in English by default through AppProviders", async () => {
    document.documentElement.lang = "xx";
    await render(
      <AppProviders>
        <Probe />
      </AppProviders>,
    );
    expect(text("locale")).toBe("en");
    expect(document.documentElement.lang).toBe("en");
  });
});

describe("test setup", () => {
  it("resets navigator language overrides to English before each test", async () => {
    const sourceWithoutComments = testSetupSource.replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, "");
    expect(sourceWithoutComments).toMatch(/beforeEach\(\s*resetBrowserLanguages\s*\)/);

    setBrowserLanguages(["zh-TW"], "zh-TW");
    expect(detectLocale()).toBe("zh-Hant");
    resetBrowserLanguages();
    expect(detectLocale()).toBe("en");
    await render(
      <AppProviders>
        <Probe />
      </AppProviders>,
    );
    expect(text("locale")).toBe("en");
    expect(document.documentElement.lang).toBe("en");
  });
});
