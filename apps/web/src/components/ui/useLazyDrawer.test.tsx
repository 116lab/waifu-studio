import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";
import { useLazyDrawer } from "./useLazyDrawer";

Object.defineProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT", { value: true, configurable: true });

let root: Root | null = null;
let host: HTMLElement | null = null;
let drawer: ReturnType<typeof useLazyDrawer>;

function Probe({ initialLoaded }: { initialLoaded?: boolean }) {
  drawer = useLazyDrawer(initialLoaded);
  return null;
}

function mount(initialLoaded?: boolean) {
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
  act(() => root!.render(<Probe initialLoaded={initialLoaded} />));
}

afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
  root = null;
  host = null;
});

describe("useLazyDrawer", () => {
  it("starts closed and not loaded, or loaded when told it is wanted", () => {
    mount();
    expect([drawer.opened, drawer.loaded, drawer.opener.current]).toEqual([false, false, null]);
    act(() => root!.unmount());
    root = null;
    mount(true);
    expect([drawer.opened, drawer.loaded]).toEqual([false, true]);
  });

  it("opens from a control, asking for the code and remembering the opener", () => {
    mount();
    const button = document.createElement("button");
    act(() => drawer.open(button));
    expect([drawer.opened, drawer.loaded, drawer.opener.current]).toEqual([true, true, button]);
    act(() => drawer.close());
    expect([drawer.opened, drawer.loaded, drawer.opener.current]).toEqual([false, true, button]);
  });

  it("drops the drawer when its code fails to load, so that the next press asks again", () => {
    mount();
    act(() => drawer.open(document.createElement("button")));
    act(() => drawer.fail());
    expect([drawer.opened, drawer.loaded]).toEqual([false, false]);
  });

  it("asks for the code without opening", () => {
    mount();
    act(() => drawer.load());
    expect([drawer.opened, drawer.loaded]).toEqual([false, true]);
  });
});
