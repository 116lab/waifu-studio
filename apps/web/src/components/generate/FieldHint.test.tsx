import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AppProviders } from "../../theme";
import { FieldHint } from "./FieldHint";

Object.defineProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT", { configurable: true, value: true });

let root: Root | undefined;
let container: HTMLDivElement | undefined;

afterEach(async () => {
  if (root !== undefined) await act(async () => root?.unmount());
  root = undefined;
  container?.remove();
  container = undefined;
  document.body.replaceChildren();
});

const popover = () => document.body.querySelector(".generate-panel__hint-popover");

describe("FieldHint", () => {
  it("takes an Escape that closes a hint shown by the pointer, so the focused element elsewhere does not also act on it", async () => {
    const elsewhere = vi.fn();
    const onWindow = vi.fn();
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
    await act(async () => {
      root?.render(<AppProviders>
        <FieldHint label="Content">The tags each level adds.</FieldHint>
        <div onKeyDown={(event) => { if (event.key === "Escape") elsewhere(); }}><button type="button" id="elsewhere">Tile</button></div>
      </AppProviders>);
    });
    window.addEventListener("keydown", onWindow);
    try {
      const control = document.body.querySelector<HTMLButtonElement>('button[aria-label="About Content"]')!;
      const tile = document.body.querySelector<HTMLButtonElement>("#elsewhere")!;
      tile.focus();
      await act(async () => {
        control.dispatchEvent(new PointerEvent("pointerover", { bubbles: true, pointerType: "mouse" }));
      });
      await vi.waitFor(() => expect(popover()).not.toBeNull());
      expect(document.activeElement).toBe(tile);

      await act(async () => { tile.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })); });
      await vi.waitFor(() => expect(popover()).toBeNull());
      expect(elsewhere).not.toHaveBeenCalled();
      expect(onWindow).not.toHaveBeenCalled();

      // An Escape that ends an input method's composition, as Safari reports it (keyCode 229), is left to the input
      // method: the hint stays open and the press goes on to the focused element.
      await act(async () => {
        control.dispatchEvent(new PointerEvent("pointerover", { bubbles: true, pointerType: "mouse" }));
      });
      await vi.waitFor(() => expect(popover()).not.toBeNull());
      await act(async () => { tile.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", keyCode: 229, bubbles: true })); });
      expect(popover()).not.toBeNull();
      expect(elsewhere).toHaveBeenCalledTimes(1);
      await act(async () => { tile.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })); });
      await vi.waitFor(() => expect(popover()).toBeNull());
      expect(elsewhere).toHaveBeenCalledTimes(1);
      elsewhere.mockClear();
      onWindow.mockClear();

      // With no hint open, the next Escape is the focused element's.
      await act(async () => { tile.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })); });
      expect(elsewhere).toHaveBeenCalledTimes(1);
      expect(onWindow).toHaveBeenCalledTimes(1);
    } finally {
      window.removeEventListener("keydown", onWindow);
    }
  });
});
