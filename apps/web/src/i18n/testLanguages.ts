/** Test helper: resets navigator language overrides so the next test resolves English. */
export function resetBrowserLanguages(): void {
  Object.defineProperties(window.navigator, {
    languages: { configurable: true, get: () => ["en-US"] },
    language: { configurable: true, get: () => "en-US" },
  });
}
