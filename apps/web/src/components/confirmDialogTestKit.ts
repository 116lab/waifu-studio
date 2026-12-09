import { expect } from "vitest";

/**
 * That a dialog follows the app's confirm dialog (owner D2, 2026-12-08): the safe action on the left, in the default
 * variant and with the initial focus, and the action that confirms on the right, filled red when it destroys something.
 */
export function expectConfirmLayout(dialog: HTMLElement | null | undefined, expected: { safe: string; confirm: string; destructive: boolean }): void {
  expect(dialog).toBeTruthy();
  const buttons = [...dialog!.querySelectorAll<HTMLButtonElement>("button")].filter((button) => !button.classList.contains("mantine-Modal-close"));
  expect(buttons.map((button) => button.textContent?.trim())).toEqual([expected.safe, expected.confirm]);
  expect(buttons[0]!.getAttribute("data-variant")).toBe("default");
  expect(buttons[0]!.hasAttribute("data-autofocus")).toBe(true);
  expect(buttons[1]!.hasAttribute("data-autofocus")).toBe(false);
  expect(buttons[1]!.getAttribute("data-variant")).not.toBe("default");
  expect(buttons[1]!.style.getPropertyValue("--button-bg").includes("red")).toBe(expected.destructive);
}
