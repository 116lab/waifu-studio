/** Where a viewer's choice to keep the desktop Create panel open is remembered. */
export const CREATE_OPEN_KEY = "waifu.layout.createOpen";
/** The key of the pin this panel replaced: a viewer who had pinned it keeps the panel open. */
export const LEGACY_CREATE_PINNED_KEY = "waifu.layout.createPinned";

/** The remembered choice; closed when nothing is stored, or when storage is blocked. */
export function readCreateOpen(): boolean {
  try {
    const stored = window.localStorage.getItem(CREATE_OPEN_KEY);
    if (stored !== null) return stored === "true";
    return window.localStorage.getItem(LEGACY_CREATE_PINNED_KEY) === "true";
  } catch {
    return false;
  }
}

export function writeCreateOpen(open: boolean): void {
  try {
    window.localStorage.setItem(CREATE_OPEN_KEY, String(open));
  } catch {
    /* storage may be blocked; the choice then lasts until the page is reloaded */
  }
}
