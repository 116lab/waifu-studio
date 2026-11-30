import { beforeEach } from "vitest";
import { resetBrowserLanguages } from "./i18n/testLanguages";
import { resetIntersections } from "./components/intersectionTestKit";
import { holdCoalescingWindows } from "./components/coalesceTestKit";

const storageValues = new Map<string, string>();
Object.defineProperties(Storage.prototype, {
  length: { configurable: true, get: () => storageValues.size },
  clear: { configurable: true, writable: true, value: () => storageValues.clear() },
  getItem: { configurable: true, writable: true, value: (key: string) => storageValues.get(key) ?? null },
  key: { configurable: true, writable: true, value: (index: number) => [...storageValues.keys()][index] ?? null },
  removeItem: { configurable: true, writable: true, value: (key: string) => { storageValues.delete(key); } },
  setItem: { configurable: true, writable: true, value: (key: string, value: string) => { storageValues.set(key, String(value)); } },
});
beforeEach(() => storageValues.clear());

// Reset navigator language overrides that a test leaves behind, so each test starts in English;
// tests quote English UI text.
beforeEach(resetBrowserLanguages);

// jsdom has no IntersectionObserver; tests drive the one from intersectionTestKit, which starts each
// test with nothing in view and no observer listed.
resetIntersections();
beforeEach(resetIntersections);

// A coalesced refresh waits a second of real time in the app; tests end each window themselves, so a
// busy machine never ends one in the middle of a burst.
holdCoalescingWindows();
beforeEach(holdCoalescingWindows);

if (typeof window.matchMedia !== "function") {
  Object.defineProperty(window, "matchMedia", {
    configurable: true,
    value: (media: string) =>
      ({
        matches: false,
        media,
        onchange: null,
        addListener: () => undefined,
        removeListener: () => undefined,
        addEventListener: () => undefined,
        removeEventListener: () => undefined,
        dispatchEvent: () => false,
      }) as MediaQueryList,
  });
}

if (typeof document !== "undefined" && typeof document.fonts === "undefined") {
  Object.defineProperty(document, "fonts", {
    configurable: true,
    value: new EventTarget(),
  });
}

if (typeof globalThis.ResizeObserver !== "function") {
  class TestResizeObserver implements ResizeObserver {
    observe(_target: Element): void {}
    unobserve(_target: Element): void {}
    disconnect(): void {}
  }

  Object.defineProperty(globalThis, "ResizeObserver", {
    configurable: true,
    writable: true,
    value: TestResizeObserver,
  });
}

if (typeof HTMLElement.prototype.scrollIntoView !== "function") {
  HTMLElement.prototype.scrollIntoView = () => undefined;
}

if (typeof URL.createObjectURL !== "function") {
  Object.defineProperty(URL, "createObjectURL", {
    configurable: true,
    writable: true,
    value: () => "blob:test-source-image",
  });
}

if (typeof URL.revokeObjectURL !== "function") {
  Object.defineProperty(URL, "revokeObjectURL", {
    configurable: true,
    writable: true,
    value: () => undefined,
  });
}
