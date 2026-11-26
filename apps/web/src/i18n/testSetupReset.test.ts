import { describe, expect, it } from "vitest";
import { detectLocale } from "./locale";

// Tests in one file run in order: the first leaves a Traditional Chinese browser behind, and the
// second resolves English only if the test setup's reset runs before it.
describe("test setup reset", () => {
  it("a test may leave a non-English navigator override behind", () => {
    Object.defineProperties(window.navigator, {
      languages: { configurable: true, get: () => ["zh-TW"] },
      language: { configurable: true, get: () => "zh-TW" },
    });
    expect(detectLocale()).toBe("zh-Hant");
  });

  it("the next test starts in English without resetting navigator itself", () => {
    expect(detectLocale()).toBe("en");
  });
});
