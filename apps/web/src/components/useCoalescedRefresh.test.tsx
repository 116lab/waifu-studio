import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useBrowserCoalescingTimer } from "./coalesceTestKit";
import { COALESCE_WINDOW_MS, useCoalescedRefresh } from "./useCoalescedRefresh";

Object.defineProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT", { configurable: true, value: true });

let root: Root | undefined;
let request: () => void = () => {};

function Requester({ refresh }: { refresh: () => void }) {
  request = useCoalescedRefresh(refresh);
  return null;
}

// These tests hold the window's own timing, so they use the browser's timers, faked, rather than the
// windows the vitest setup holds for every other test.
beforeEach(() => {
  vi.useFakeTimers();
  useBrowserCoalescingTimer();
});
afterEach(async () => {
  await act(async () => root?.unmount());
  root = undefined;
  vi.useRealTimers();
});

describe("coalesced refresh", () => {
  it("runs once a window after the first of a burst of requests, and a later request starts a new window", async () => {
    const refresh = vi.fn();
    root = createRoot(document.createElement("div"));
    await act(async () => root!.render(<Requester refresh={refresh} />));
    request(); request(); request();
    await act(async () => { vi.advanceTimersByTime(COALESCE_WINDOW_MS - 1); });
    expect(refresh).not.toHaveBeenCalled();
    await act(async () => { vi.advanceTimersByTime(1); });
    expect(refresh).toHaveBeenCalledTimes(1);
    request();
    await act(async () => { vi.advanceTimersByTime(COALESCE_WINDOW_MS); });
    expect(refresh).toHaveBeenCalledTimes(2);
  });

  it("runs nothing after unmount, neither a window under way nor a request that arrives later", async () => {
    const refresh = vi.fn();
    root = createRoot(document.createElement("div"));
    await act(async () => root!.render(<Requester refresh={refresh} />));
    const kept = request;
    kept();
    await act(async () => root!.unmount());
    root = undefined;
    // As an auto-add whose album request answers after the gallery has gone asks for a refresh.
    kept();
    await act(async () => { vi.advanceTimersByTime(COALESCE_WINDOW_MS * 3); });
    expect(refresh).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });
});
