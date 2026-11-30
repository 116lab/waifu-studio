// The browser remembers the content level the user last chose; first use, unknown values
// and blocked storage start at Safe.
const CONTENT_LEVEL_KEY = "waifu.generate.contentLevel";
const CONTENT_LEVELS = ["safe", "sensitive", "unrestricted"];

export function readContentLevel(): string {
  try {
    const value = window.localStorage.getItem(CONTENT_LEVEL_KEY);
    return value !== null && CONTENT_LEVELS.includes(value) ? value : "safe";
  } catch {
    return "safe";
  }
}

export function storeContentLevel(level: string): void {
  try {
    window.localStorage.setItem(CONTENT_LEVEL_KEY, level);
  } catch {
    // Storage can be unavailable; the choice then lasts for this page only.
  }
}
