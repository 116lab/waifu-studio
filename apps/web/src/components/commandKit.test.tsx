import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { AppProviders } from "../theme";
import { CopyableCommand } from "./tools/commandKit";

Object.defineProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT", {
  configurable: true,
  value: true,
});

let root: Root;
let container: HTMLDivElement;

beforeEach(() => {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

describe("CopyableCommand", () => {
  it("keeps its Copy button at full size next to a long command", () => {
    const command = `docker compose --profile models up -d --build models-helper ${"x".repeat(120)}`;
    act(() => {
      root.render(
        <AppProviders>
          <CopyableCommand command={command} wrapCode />
          <CopyableCommand command={command} />
        </AppProviders>,
      );
    });

    const buttons = Array.from(container.querySelectorAll<HTMLButtonElement>("button"));
    expect(buttons).toHaveLength(2);
    for (const button of buttons) {
      expect(button.textContent).toBe("Copy");
      expect(button.style.flexShrink).toBe("0");
      const code = button.previousElementSibling as HTMLElement;
      expect(code.tagName).toBe("CODE");
      expect(code.style.minWidth).toBe("0px");
      expect(code.style.flexGrow).toBe("1");
    }
    expect((buttons[0]!.previousElementSibling as HTMLElement).style.overflowWrap).toBe("anywhere");
  });
});
