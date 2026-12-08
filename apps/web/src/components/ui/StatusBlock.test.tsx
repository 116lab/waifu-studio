import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AppProviders } from "../../theme";
import { StatusBlock, type StatusBlockProps } from "./StatusBlock";

Object.defineProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT", { configurable: true, value: true });

let root: Root | null = null;
let host: HTMLElement | null = null;

function render(props: StatusBlockProps): HTMLElement {
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
  act(() => { root!.render(<AppProviders><div data-testid="slot"><StatusBlock {...props} /></div></AppProviders>); });
  return host.querySelector<HTMLElement>("[data-testid=slot]")!;
}

afterEach(() => {
  act(() => { root?.unmount(); });
  host?.remove();
  root = null;
  host = null;
});

describe("StatusBlock", () => {
  it("says loading in a polite status", () => {
    const page = render({ kind: "loading", children: "Loading things…" });
    const status = page.querySelector('[role="status"]');
    expect(status?.textContent).toBe("Loading things…");
    expect(status?.querySelector(".mantine-Loader-root")).not.toBeNull();
  });

  it("says an error in an alert that holds the message only, with Retry beside it when it can be asked again", () => {
    const onRetry = vi.fn();
    const page = render({ kind: "error", children: "It failed", onRetry });
    expect(page.querySelector('[role="alert"]')?.textContent).toBe("It failed");
    const retry = Array.from(page.querySelectorAll("button")).find((button) => button.textContent === "Retry");
    act(() => { retry!.click(); });
    expect(onRetry).toHaveBeenCalledTimes(1);
  });

  it("offers no Retry without a way to ask again", () => {
    const page = render({ kind: "error", children: "It failed" });
    expect(page.querySelector("button")).toBeNull();
  });

  it("says empty in plain text, as a block with a hint, or framed", () => {
    expect(render({ kind: "empty", children: "Nothing here" }).textContent).toBe("Nothing here");
    act(() => { root!.unmount(); }); host!.remove();
    const block = render({ kind: "empty", layout: "block", hint: "Try this", children: "Nothing here" });
    expect(block.textContent).toBe("Nothing hereTry this");
    expect(block.querySelector('[aria-hidden="true"]')).toBeNull();
    act(() => { root!.unmount(); }); host!.remove();
    expect(render({ kind: "empty", layout: "framed", children: "Nothing here" }).querySelector('[aria-hidden="true"]')).not.toBeNull();
  });
});
