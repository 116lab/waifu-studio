import { CREATE_OPEN_KEY } from "./shell/createPanelOpen";

/**
 * Stores that the viewer left the Create panel open. At desktop width the form is then the column beside the gallery,
 * which a suite that fills it in finds on the page; without this the panel starts closed, as it does for a viewer who
 * has not chosen. Storage is emptied before each test, so a suite calls this as it renders.
 */
export function openCreatePanel(): void {
  window.localStorage.setItem(CREATE_OPEN_KEY, "true");
}
