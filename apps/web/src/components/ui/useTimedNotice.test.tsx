import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useTimedNotice, type NoticeClock } from "./useTimedNotice";

Object.defineProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT", { value: true, configurable: true });

type Props = { notice: { id?: number; version: number } | null; active?: boolean; clock?: { current: NoticeClock }; onExpire: () => void };

function Probe({ notice, active, clock, onExpire }: Props) {
  const { pauseProps } = useTimedNotice({ notice, ms: 8000, onExpire, active, clock });
  return <div data-testid="notice" {...pauseProps}><button>inside</button></div>;
}

let root: Root | null = null;
let host: HTMLElement | null = null;

function render(props: Props) {
  host ??= document.body.appendChild(document.createElement("div"));
  root ??= createRoot(host);
  act(() => { root!.render(<Probe {...props} />); });
}

afterEach(() => {
  act(() => { root?.unmount(); });
  host?.remove();
  root = null;
  host = null;
  vi.useRealTimers();
});

describe("useTimedNotice", () => {
  it("expires after the time, pauses on hover and focus and keeps the time left", () => {
    vi.useFakeTimers();
    const onExpire = vi.fn();
    render({ notice: { version: 1 }, onExpire });
    const card = document.querySelector<HTMLElement>("[data-testid=notice]")!;
    act(() => { vi.advanceTimersByTime(5000); });
    act(() => { card.dispatchEvent(new MouseEvent("mouseover", { bubbles: true })); });
    act(() => { vi.advanceTimersByTime(60000); });
    expect(onExpire).not.toHaveBeenCalled();
    act(() => { card.dispatchEvent(new MouseEvent("mouseout", { bubbles: true })); });
    act(() => { vi.advanceTimersByTime(2999); });
    expect(onExpire).not.toHaveBeenCalled();
    const button = card.querySelector("button")!;
    act(() => { button.focus(); });
    act(() => { vi.advanceTimersByTime(60000); });
    expect(onExpire).not.toHaveBeenCalled();
    act(() => { button.blur(); });
    act(() => { vi.advanceTimersByTime(1); });
    expect(onExpire).toHaveBeenCalledTimes(1);
  });

  it("starts the full time again for a higher version, and stands still while not active", () => {
    vi.useFakeTimers();
    const onExpire = vi.fn();
    render({ notice: { version: 1 }, onExpire });
    act(() => { vi.advanceTimersByTime(7000); });
    render({ notice: { version: 2 }, onExpire });
    act(() => { vi.advanceTimersByTime(7000); });
    expect(onExpire).not.toHaveBeenCalled();
    render({ notice: { version: 2 }, active: false, onExpire });
    act(() => { vi.advanceTimersByTime(60000); });
    expect(onExpire).not.toHaveBeenCalled();
    render({ notice: { version: 2 }, onExpire });
    act(() => { vi.advanceTimersByTime(999); });
    expect(onExpire).not.toHaveBeenCalled();
    act(() => { vi.advanceTimersByTime(1); });
    expect(onExpire).toHaveBeenCalledTimes(1);
  });

  it("keeps the time left in a clock the caller holds when the notice is mounted again", () => {
    vi.useFakeTimers();
    const onExpire = vi.fn();
    const clock = { current: { id: 0, version: 0, remaining: 8000 } };
    render({ notice: { id: 3, version: 1 }, clock, onExpire });
    act(() => { vi.advanceTimersByTime(6000); });
    act(() => { root!.unmount(); });
    root = null;
    expect(clock.current.remaining).toBe(2000);
    render({ notice: { id: 3, version: 1 }, clock, onExpire });
    act(() => { vi.advanceTimersByTime(1999); });
    expect(onExpire).not.toHaveBeenCalled();
    act(() => { vi.advanceTimersByTime(1); });
    expect(onExpire).toHaveBeenCalledTimes(1);
  });

  it("does not hold a hover that was let go while the notice was away", () => {
    vi.useFakeTimers();
    const onExpire = vi.fn();
    render({ notice: { version: 1 }, onExpire });
    const card = document.querySelector<HTMLElement>("[data-testid=notice]")!;
    act(() => { card.dispatchEvent(new MouseEvent("mouseover", { bubbles: true })); });
    render({ notice: null, onExpire });
    render({ notice: { version: 2 }, onExpire });
    act(() => { vi.advanceTimersByTime(8000); });
    expect(onExpire).toHaveBeenCalledTimes(1);
  });
});
