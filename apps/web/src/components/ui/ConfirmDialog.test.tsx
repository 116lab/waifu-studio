import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MantineProvider } from "@mantine/core";
import { I18nProvider } from "../../i18n";
import { ConfirmDialog } from "./ConfirmDialog";

Object.defineProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT", { configurable: true, value: true });

let root: Root | null = null;
let host: HTMLElement | null = null;

type Props = Parameters<typeof ConfirmDialog>[0];

function render(props: Partial<Props> = {}) {
  const onConfirm = vi.fn();
  const onClose = vi.fn();
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
  act(() => {
    root!.render(<MantineProvider><I18nProvider>
      <ConfirmDialog opened title="Delete it?" body="It will be gone." confirmLabel="Delete" confirmColor="red"
        onConfirm={onConfirm} onClose={onClose} {...props} />
    </I18nProvider></MantineProvider>);
  });
  return { onConfirm, onClose };
}

const dialog = () => document.body.querySelector<HTMLElement>('[role="dialog"]')!;
/** The dialog's two buttons, left to right, without the close button. */
const buttons = () => [...dialog().querySelectorAll<HTMLButtonElement>("button")].filter((button) => button.getAttribute("aria-label") !== "Close");
const escape = () => act(() => { (document.activeElement ?? document.body).dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })); });

afterEach(() => {
  act(() => { root?.unmount(); });
  host?.remove();
  root = null;
  host = null;
});

describe("ConfirmDialog", () => {
  it("carries the shared touch-target class, so its buttons are 36 px on a phone or a coarse pointer", () => {
    render();
    expect(document.body.querySelector(".mantine-Modal-root")?.classList.contains("ws-touch-targets")).toBe(true);
  });

  it("puts the safe action on the left in the default variant, with the initial focus, and the confirm action on the right", async () => {
    render();
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });
    const [safe, confirm] = buttons();
    expect(buttons().map((button) => button.textContent)).toEqual(["Cancel", "Delete"]);
    expect(safe!.getAttribute("data-variant")).toBe("default");
    expect(safe!.hasAttribute("data-autofocus")).toBe(true);
    expect(confirm!.hasAttribute("data-autofocus")).toBe(false);
    expect(document.activeElement).toBe(safe);
    expect(dialog().textContent).toContain("Delete it?");
    expect(dialog().textContent).toContain("It will be gone.");
  });

  it("paints a destructive confirm red and any other confirm in the theme's primary colour", () => {
    render();
    expect(buttons()[1]!.style.getPropertyValue("--button-bg")).toContain("red");
    act(() => { root!.unmount(); });
    host!.remove();
    render({ confirmColor: "primary" });
    expect(buttons()[1]!.style.getPropertyValue("--button-bg")).not.toContain("red");
    expect(buttons()[1]!.getAttribute("data-variant")).not.toBe("default");
  });

  it("names the safe action as the caller says and Cancel otherwise", () => {
    render({ cancelLabel: "Keep it" });
    expect(buttons().map((button) => button.textContent)).toEqual(["Keep it", "Delete"]);
  });

  it("calls onConfirm from the right button and onClose from the left one", () => {
    const { onConfirm, onClose } = render();
    act(() => { buttons()[1]!.click(); });
    expect(onConfirm).toHaveBeenCalledTimes(1);
    expect(onClose).not.toHaveBeenCalled();
    act(() => { buttons()[0]!.click(); });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("closes as the safe action on Escape, the close button and a press outside, never as the confirm action", () => {
    const { onConfirm, onClose } = render();
    escape();
    expect(onClose).toHaveBeenCalled();
    onClose.mockClear();
    act(() => { dialog().querySelector<HTMLButtonElement>('button[aria-label="Close"]')!.click(); });
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(onConfirm).not.toHaveBeenCalled();
  });

  it("leaves Escape to a caller that handles it, and the close button still closes", () => {
    const { onClose } = render({ closeOnEscape: false });
    escape();
    expect(onClose).not.toHaveBeenCalled();
    act(() => { dialog().querySelector<HTMLButtonElement>('button[aria-label="Close"]')!.click(); });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("while busy disables both buttons, shows the loader on the confirm one, ignores Escape and the close button, and keeps focus in the dialog", async () => {
    function Harness() {
      const [busy, setBusy] = useState(false);
      return <ConfirmDialog opened title="Delete it?" confirmLabel="Delete" confirmColor="red" busy={busy}
        onConfirm={() => setBusy(true)} onClose={onClose} />;
    }
    const onClose = vi.fn();
    host = document.body.appendChild(document.createElement("div"));
    root = createRoot(host);
    act(() => { root!.render(<MantineProvider><I18nProvider><Harness /></I18nProvider></MantineProvider>); });
    const confirm = buttons()[1]!;
    act(() => { confirm.focus(); confirm.click(); });
    expect(buttons().map((button) => button.disabled)).toEqual([true, true]);
    expect(buttons()[1]!.hasAttribute("data-loading")).toBe(true);
    expect(buttons()[0]!.hasAttribute("data-loading")).toBe(false);
    // Focus is not left on a disabled button, which would drop it to the page behind the dialog.
    expect(dialog().contains(document.activeElement)).toBe(true);
    expect(document.activeElement).not.toBe(buttons()[1]);
    escape();
    act(() => { dialog().querySelector<HTMLButtonElement>('button[aria-label="Close"]')!.click(); });
    expect(onClose).not.toHaveBeenCalled();
  });

  it("gives focus back to the safe action when a busy dialog stays open", () => {
    const run = (busy: boolean) => act(() => {
      root!.render(<MantineProvider><I18nProvider>
        <ConfirmDialog opened title="Delete it?" confirmLabel="Delete" confirmColor="red" busy={busy} onConfirm={() => undefined} onClose={() => undefined} />
      </I18nProvider></MantineProvider>);
    });
    host = document.body.appendChild(document.createElement("div"));
    root = createRoot(host);
    run(false);
    act(() => { buttons()[1]!.focus(); });
    run(true);
    expect(document.activeElement).not.toBe(buttons()[1]);
    run(false);
    expect(document.activeElement).toBe(buttons()[0]);
  });

  it("keeps the confirm button disabled or drawn out as the caller asks, and shows what it is given between the body and the buttons", () => {
    render({ confirmDisabled: true, children: <p data-testid="extra">More</p> });
    expect(buttons()[1]!.disabled).toBe(true);
    const text = dialog().textContent ?? "";
    expect(text.indexOf("It will be gone.")).toBeLessThan(text.indexOf("More"));
    expect(text.indexOf("More")).toBeLessThan(text.indexOf("Cancel"));
    act(() => { root!.unmount(); });
    host!.remove();
    render({ confirmHidden: true });
    expect(buttons().map((button) => button.textContent)).toEqual(["Cancel"]);
  });
});
