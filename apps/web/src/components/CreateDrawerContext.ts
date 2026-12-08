import { createContext } from "react";

/** Closes the drawer after a successful submit; from 64em the panel stays as it is. */
export const CreateDrawerContext = createContext<() => void>(() => {});
/** Restores Generate only when a successful desktop submit disabled it, the viewer did not move focus, and focus fell to body. */
export const RestoreCreateSubmitFocusContext = createContext<(target: HTMLButtonElement | null, viewerMovedFocus: boolean) => void>(() => {});
/**
 * Asks for the Create form. Regenerate asks "regenerate": it needs nothing from the form while it goes well, so
 * from 64em it opens no panel and leaves focus where the viewer acted; the drawer opens as for any other.
 */
export type OpenCreateReason = "regenerate" | "regenerate-invalid";
export const OpenCreateDrawerContext = createContext<(reason?: OpenCreateReason) => boolean>(() => false);
/**
 * Whether the viewer's Retouch can do anything: false once the Create form's selected preset is known to have no
 * retouch workflow. While the presets load, or if they failed to, it stays true and the form says what is wrong.
 */
export const RetouchOfferedContext = createContext(true);
