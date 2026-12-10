import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LOCALE_STORAGE_KEY } from "../../i18n";
import { AppProviders } from "../../theme";
import { RetouchEntryDialog } from "./RetouchEntryDialog";

Object.defineProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT", { configurable: true, value: true });

let root: Root | null = null;
let host: HTMLElement | null = null;

function render() {
  const handlers = { onPaint: vi.fn(), onExtend: vi.fn(), onClose: vi.fn() };
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
  act(() => { root!.render(<AppProviders><RetouchEntryDialog opened {...handlers} /></AppProviders>); });
  return handlers;
}

const dialog = () => document.body.querySelector<HTMLElement>('[role="dialog"]')!;
const buttons = () => [...dialog().querySelectorAll<HTMLButtonElement>("button")].filter((button) => !button.classList.contains("mantine-Modal-close"));
const settle = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });

beforeEach(() => { window.localStorage.setItem(LOCALE_STORAGE_KEY, "en"); });
afterEach(() => {
  act(() => { root?.unmount(); });
  host?.remove();
  root = null;
  host = null;
  window.localStorage.clear();
});

describe("RetouchEntryDialog", () => {
  it("asks to paint a mask or extend, with Cancel on the left, Extend in the middle and Paint mask on the right with the initial focus", async () => {
    render();
    await settle();
    expect(dialog().textContent).toContain("How do you want to retouch this image?");
    expect(dialog().textContent).toContain("Paint a mask over the part to redraw, or extend the image on one side.");
    const [cancel, extend, paint] = buttons();
    expect(buttons().map((button) => button.textContent?.trim())).toEqual(["Cancel", "Extend…", "Paint mask"]);
    expect(cancel!.getAttribute("data-variant")).toBe("default");
    expect(extend!.getAttribute("data-variant")).toBe("light");
    expect(paint!.getAttribute("data-variant")).not.toBe("default");
    expect(paint!.getAttribute("data-variant")).not.toBe("light");
    expect(paint!.hasAttribute("data-autofocus")).toBe(true);
    expect(cancel!.hasAttribute("data-autofocus")).toBe(false);
    expect(document.activeElement).toBe(paint);
    expect(document.body.querySelector(".mantine-Modal-root")?.classList.contains("ws-touch-targets")).toBe(true);
  });

  it("Paint mask and Extend… each call their own handler only", () => {
    const { onPaint, onExtend, onClose } = render();
    act(() => { buttons()[2]!.click(); });
    expect([onPaint.mock.calls.length, onExtend.mock.calls.length, onClose.mock.calls.length]).toEqual([1, 0, 0]);
    act(() => { buttons()[1]!.click(); });
    expect([onPaint.mock.calls.length, onExtend.mock.calls.length, onClose.mock.calls.length]).toEqual([1, 1, 0]);
  });

  it("Cancel, the close button and Escape all close it without choosing", async () => {
    const { onPaint, onExtend, onClose } = render();
    await settle();
    act(() => { buttons()[0]!.click(); });
    expect(onClose).toHaveBeenCalledTimes(1);
    act(() => { dialog().querySelector<HTMLButtonElement>(".mantine-Modal-close")!.click(); });
    expect(onClose).toHaveBeenCalledTimes(2);
    act(() => { (document.activeElement ?? document.body).dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })); });
    expect(onClose).toHaveBeenCalledTimes(3);
    expect(onPaint).not.toHaveBeenCalled();
    expect(onExtend).not.toHaveBeenCalled();
  });

  it("says it in Traditional Chinese", () => {
    window.localStorage.setItem(LOCALE_STORAGE_KEY, "zh-Hant");
    render();
    expect(dialog().textContent).toContain("要怎麼修這張圖片？");
    expect(dialog().textContent).toContain("在要重畫的範圍上繪製遮罩，或往某一側擴圖。");
    expect(buttons().map((button) => button.textContent?.trim())).toEqual(["取消", "擴圖…", "繪製遮罩"]);
  });
});
