import { act } from "react";

async function flush() {
  for (let index = 0; index < 20; index++) await Promise.resolve();
}

/** Presses an element as a click would, letting the renders and requests it starts settle. */
export async function press(element: Element | null | undefined): Promise<void> {
  if (!(element instanceof HTMLElement)) throw new Error("Expected an element to press");
  await act(async () => {
    element.click();
    await flush();
  });
}

/** The tabs of the gallery's row of views, in the order they show. */
export function viewTabs(scope: ParentNode = document.body): HTMLButtonElement[] {
  return Array.from(scope.querySelectorAll<HTMLButtonElement>("nav .gallery-view-tab"));
}

/** The tab named `name`, as its text says, wherever the gallery is mounted. */
export function viewTab(name: string, scope: ParentNode = document.body): HTMLButtonElement {
  const found = viewTabs(scope).find(tab => tab.textContent === name);
  if (found === undefined) throw new Error(`Missing view tab ${name}`);
  return found;
}

/** The menu beside the tabs, which holds Trash. */
export function moreViews(scope: ParentNode = document.body): HTMLButtonElement {
  const found = scope.querySelector<HTMLButtonElement>("nav .gallery-view-more");
  if (found === null) throw new Error("Missing the menu of more views");
  return found;
}

/** Opens Trash from the menu beside the tabs. */
export async function openTrash(scope: ParentNode = document.body): Promise<void> {
  await press(moreViews(scope));
  await press(document.body.querySelector('.gallery-view-menu [role="menuitem"]'));
}

/** The card of the album named `name` on the Albums page. */
export function albumCard(name: string, scope: ParentNode = document.body): HTMLElement {
  const found = Array.from(scope.querySelectorAll<HTMLElement>(".gallery-album-card__open"))
    .find(card => card.querySelector(".gallery-album-card__name")?.textContent === name);
  if (found === undefined) throw new Error(`Missing album card ${name}`);
  return found;
}

/** Opens the Albums page from its tab. */
export async function openAlbums(scope: ParentNode = document.body): Promise<void> {
  await press(scope.querySelector(".gallery-view-tab--albums"));
}

/** Opens the album named `name` from the Albums page. */
export async function openAlbum(name: string, scope: ParentNode = document.body): Promise<void> {
  await openAlbums(scope);
  await press(albumCard(name, scope));
}

/**
 * Opens a view by the name a test gives it: a tab's, Trash, or an album's, with or without its count
 * as the album list showed it, such as "Keep (2)".
 */
export async function openView(name: string, scope: ParentNode = document.body): Promise<void> {
  const tab = viewTabs(scope).find(candidate => candidate.textContent === name);
  if (tab !== undefined) return press(tab);
  if (name.startsWith("Trash") || name.startsWith("垃圾桶")) return openTrash(scope);
  return openAlbum(name.replace(/\s*[(（][\d,]+[)）]$/, ""), scope);
}
