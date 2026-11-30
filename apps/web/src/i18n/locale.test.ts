import { afterEach, describe, expect, it, vi } from "vitest";
import { detectLocale, LOCALE_STORAGE_KEY, resolveLocale } from "./locale";

function setBrowserLanguages(languages: readonly string[] | undefined, language: string | undefined) {
  Object.defineProperties(window.navigator, {
    languages: { configurable: true, get: () => languages },
    language: { configurable: true, get: () => language },
  });
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("resolveLocale", () => {
  it("maps Taiwan, Hong Kong, Macau and Hant tags to Traditional Chinese", () => {
    for (const tag of ["zh-TW", "zh-HK", "zh-MO", "zh-Hant-TW", "zh-Hant", "ZH-tw", "zh-hant-hk"]) {
      expect(resolveLocale(null, [tag]), tag).toBe("zh-Hant");
    }
  });

  it("skips Simplified Chinese tags and takes the next supported candidate", () => {
    expect(resolveLocale(null, ["zh-CN", "zh-TW"])).toBe("zh-Hant");
    expect(resolveLocale(null, ["zh-CN", "en-US"])).toBe("en");
    for (const tag of ["zh-CN", "zh-Hans", "zh-Hans-TW", "zh-SG", "zh"]) {
      expect(resolveLocale(null, [tag, "en-US"]), tag).toBe("en");
    }
  });

  it("maps English tags to English in browser order", () => {
    expect(resolveLocale(null, ["en-GB", "zh-TW"])).toBe("en");
    expect(resolveLocale(null, ["fr-FR", "EN"])).toBe("en");
  });

  it("falls back to English when no browser language is supported", () => {
    expect(resolveLocale(null, ["fr-FR", "ja-JP", "zh-CN"])).toBe("en");
    expect(resolveLocale(null, [])).toBe("en");
  });

  it("a valid stored choice overrides the browser languages", () => {
    expect(resolveLocale("zh-Hant", ["en-US"])).toBe("zh-Hant");
    expect(resolveLocale("en", ["zh-TW"])).toBe("en");
  });

  it("an invalid stored value is ignored", () => {
    for (const stored of ["fr", "zh-TW", "zh-hant", ""]) {
      expect(resolveLocale(stored, ["zh-TW"]), stored).toBe("zh-Hant");
    }
  });
});

describe("detectLocale", () => {
  it("walks navigator.languages and then navigator.language", () => {
    setBrowserLanguages(["fr-FR", "zh-CN"], "zh-HK");
    expect(detectLocale()).toBe("zh-Hant");
    setBrowserLanguages(undefined, "zh-MO");
    expect(detectLocale()).toBe("zh-Hant");
    setBrowserLanguages(["en-GB"], "zh-TW");
    expect(detectLocale()).toBe("en");
  });

  it("reads a valid stored choice and ignores an invalid one", () => {
    setBrowserLanguages(["en-US"], "en-US");
    window.localStorage.setItem(LOCALE_STORAGE_KEY, "zh-Hant");
    expect(detectLocale()).toBe("zh-Hant");
    window.localStorage.setItem(LOCALE_STORAGE_KEY, "klingon");
    expect(detectLocale()).toBe("en");
  });

  it("uses the browser languages when storage access throws", () => {
    setBrowserLanguages(["zh-TW"], "zh-TW");
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new DOMException("denied", "SecurityError");
    });
    expect(detectLocale()).toBe("zh-Hant");
  });
});
