import { act, useMemo, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Job } from "../api/client";
import { LOCALE_STORAGE_KEY, type Notice } from "../i18n";
import { makeJob } from "../test-factories";
import { AppProviders } from "../theme";
import { QueueReportContext } from "./queue/QueueContext";
import { queueReport } from "./queueReportTestKit";
import { intersect } from "./intersectionTestKit";
import Layout from "./shell/Layout";
import { JOB_FAILURE_NOTICE_MS, type JobFailureNoticeState } from "./shell/TopBar";
import { restoreQueueBadgeFocusIfLost } from "./queue/QueueBadge";

Object.defineProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT", {
  configurable: true,
  value: true,
});

let root: Root | undefined;
let container: HTMLDivElement | undefined;
let modalBlocker: HTMLElement | undefined;

afterEach(async () => {
  // A test that fails midway leaves the popover's click swallowing armed on the document; a cancelled pointer ends it.
  document.dispatchEvent(new Event("pointercancel"));
  if (root !== undefined) {
    await act(async () => {
      root?.unmount();
    });
  }
  root = undefined;
  container?.remove();
  container = undefined;
  modalBlocker?.remove();
  modalBlocker = undefined;
  document.documentElement.lang = "";
  vi.unstubAllGlobals();
  vi.useRealTimers();
  window.localStorage.removeItem(LOCALE_STORAGE_KEY);
});

/** Stands in for the queue's provider: gives the context the bar reads a fixed queue. */
function QueueReporter({ jobs, requestCancel, batchConfirming = false, cancelFailures = [], children }: {
  jobs: Job[];
  requestCancel: (id: string) => void;
  batchConfirming?: boolean;
  cancelFailures?: readonly Notice[];
  children: ReactNode;
}) {
  const report = useMemo(() => queueReport(jobs, { requestCancel, batchConfirming, cancelFailures }),
    [jobs, requestCancel, batchConfirming, cancelFailures]);
  return <QueueReportContext.Provider value={report}>{children}</QueueReportContext.Provider>;
}

function stubPhoneWidth(): void {
  vi.stubGlobal("matchMedia", ((media: string) => ({
    matches: media.includes("max-width: 63.999em") || media.includes("max-width: 47.999em"),
    media,
    onchange: null,
    addListener: () => undefined,
    removeListener: () => undefined,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    dispatchEvent: () => false,
  })) as typeof window.matchMedia);
}

async function renderBar(
  jobs: Job[] = [],
  requestCancel: (id: string) => void = () => undefined,
  failureNotice: JobFailureNoticeState | null = null,
  onDismissFailureNotice: () => void = () => undefined,
  onViewFailure: (job: Job) => void = () => undefined,
) {
  // Opening Models or System loads their data; any answer is enough for the bar's tests.
  vi.stubGlobal("fetch", vi.fn(async () => ({ ok: false, status: 503, json: async () => ({ detail: "unavailable" }) })));
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  await act(async () => {
    root?.render(
      <AppProviders>
        <QueueReporter jobs={jobs} requestCancel={requestCancel}>
          <Layout gallery={<div />} failureNotice={failureNotice} onDismissFailureNotice={onDismissFailureNotice} onViewFailure={onViewFailure} />
        </QueueReporter>
      </AppProviders>,
    );
  });
  return container;
}

async function rerenderFailureNotice(
  failureNotice: JobFailureNoticeState | null,
  onDismissFailureNotice: () => void = () => undefined,
  onViewFailure: (job: Job) => void = () => undefined,
): Promise<void> {
  await act(async () => {
    root?.render(
      <AppProviders>
        <QueueReporter jobs={[]} requestCancel={() => undefined}>
          <Layout gallery={<div />} failureNotice={failureNotice}
            onDismissFailureNotice={onDismissFailureNotice} onViewFailure={onViewFailure} />
        </QueueReporter>
      </AppProviders>,
    );
  });
}

function bar(): HTMLElement {
  const header = container?.querySelector<HTMLElement>("header.studio-topbar");
  if (header === null || header === undefined) throw new Error("Expected the top bar");
  return header;
}

function buttonNamed(name: string, scope: ParentNode = document.body): HTMLElement | undefined {
  return Array.from(scope.querySelectorAll<HTMLElement>('button, [role^="menuitem"]'))
    .find((element) => (element.getAttribute("aria-label") ?? element.textContent?.trim()) === name);
}

async function waitForSelector(selector: string): Promise<HTMLElement> {
  await vi.waitFor(() => expect(document.body.querySelector(selector)).not.toBeNull());
  return document.body.querySelector<HTMLElement>(selector)!;
}

async function waitForFirstDrawerTitle(title: string): Promise<void> {
  await vi.waitFor(() => expect(document.body.querySelector<HTMLElement>(".mantine-Drawer-title")?.textContent)
    .toBe(title));
}

async function waitForDrawerTitle(title: string): Promise<void> {
  await vi.waitFor(() => expect(Array.from(document.body.querySelectorAll<HTMLElement>(".mantine-Drawer-title"))
    .some((candidate) => candidate.textContent === title)).toBe(true));
}

async function openMenu(trigger: HTMLElement): Promise<HTMLElement> {
  await act(async () => trigger.click());
  return waitForSelector('[role="menu"]');
}

describe("Top bar", () => {
  it("keeps the title as the page heading without a subtitle and offers Models, System and the language", async () => {
    await renderBar();
    const header = bar();
    const headings = document.body.querySelectorAll("h1");
    expect(headings).toHaveLength(1);
    expect(header.contains(headings[0]!)).toBe(true);
    expect(headings[0]?.textContent).toBe("Waifu Studio");
    expect(document.body.textContent).not.toContain("Create a character, then follow each generation in your gallery.");
    expect(buttonNamed("Models", header)).toBeDefined();
    expect(buttonNamed("System", header)).toBeDefined();
    expect(buttonNamed("Language: English", header)?.textContent).toBe("English");
    expect(buttonNamed("Generation queue: nothing generating", header)).toBeDefined();
    expect(buttonNamed("More", header)).toBeUndefined();
    // No left navigation: the layout adds no navigation landmark or sidebar of its own.
    expect(document.body.querySelector('nav, aside, [role="navigation"], [role="complementary"]')).toBeNull();
  });

  it("keeps a mounted empty status region and fills it when a failure notice appears", async () => {
    const notice: JobFailureNoticeState = {
      jobs: [makeJob({ id: "failed-notice", state: "failed", error: "Renderer stopped." })],
      version: 1,
    };
    await renderBar();
    const status = container!.querySelector<HTMLElement>("[data-testid='job-failure-announcer']")!;
    expect(status).not.toBeNull();
    expect(status.textContent).toBe("");
    expect(container!.querySelector('[data-testid="job-failure-notice"]')).toBeNull();

    await rerenderFailureNotice(notice);
    expect(status.textContent).toBe("1 job failed");
    const card = container!.querySelector<HTMLElement>('[data-testid="job-failure-notice"]')!;
    expect(card.hasAttribute("role")).toBe(false);
    expect(card.hasAttribute("aria-live")).toBe(false);
    expect(card.textContent).toContain("1 job failed");
    expect(card.contains(document.activeElement)).toBe(false);
  });

  it("pauses on hover and focus, then resumes the remaining time", async () => {
    vi.useFakeTimers();
    const onDismiss = vi.fn();
    const notice: JobFailureNoticeState = {
      jobs: [makeJob({ id: "failed-notice", state: "failed", error: "Renderer stopped." })],
      version: 1,
    };
    await renderBar([], () => undefined, notice, onDismiss);
    const card = container!.querySelector<HTMLElement>('[data-testid="job-failure-notice"]')!;
    const view = buttonNamed("View", card)!;

    await act(async () => { await vi.advanceTimersByTimeAsync(3000); });
    await act(async () => { card.dispatchEvent(new MouseEvent("mouseover", { bubbles: true })); });
    await act(async () => { await vi.advanceTimersByTimeAsync(JOB_FAILURE_NOTICE_MS); });
    expect(onDismiss).not.toHaveBeenCalled();
    await act(async () => { card.dispatchEvent(new MouseEvent("mouseout", { bubbles: true })); });
    await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
    await act(async () => { view.focus(); });
    await act(async () => { await vi.advanceTimersByTimeAsync(JOB_FAILURE_NOTICE_MS); });
    expect(onDismiss).not.toHaveBeenCalled();
    await act(async () => { view.blur(); });
    expect(document.activeElement).not.toBe(view);
    await act(async () => { await vi.advanceTimersByTimeAsync(4000); });
    expect(onDismiss).toHaveBeenCalledTimes(1);
  });

  it("hides and unannounces the failure notice while the Models drawer covers the bar", async () => {
    const notice: JobFailureNoticeState = {
      jobs: [makeJob({ id: "failed-notice", state: "failed", error: "Renderer stopped." })],
      version: 1,
    };
    await renderBar([], () => undefined, notice);
    await act(async () => buttonNamed("Models", bar())?.click());
    await waitForFirstDrawerTitle("Models");

    const status = container!.querySelector<HTMLElement>("[data-testid='job-failure-announcer']")!;
    await vi.waitFor(() => {
      expect(container!.querySelector('[data-testid="job-failure-notice"]')).toBeNull();
      expect(status.textContent).toBe("");
    });

    const modal = document.querySelector<HTMLElement>('[aria-modal="true"]');
    expect(modal).not.toBeNull();
    await act(async () => buttonNamed("Close", modal!)?.click());
    await vi.waitFor(() => expect(container!.querySelector('[data-testid="job-failure-notice"]')).not.toBeNull());
    expect(status.textContent).toBe("1 job failed");
  });

  it("keeps the failure notice's remaining timer across a modal deferral", async () => {
    vi.useFakeTimers();
    const onDismiss = vi.fn();
    const notice: JobFailureNoticeState = {
      jobs: [makeJob({ id: "failed-notice", state: "failed", error: "Renderer stopped." })],
      version: 1,
    };
    await renderBar([], () => undefined, notice, onDismiss);
    const status = container!.querySelector<HTMLElement>("[data-testid='job-failure-announcer']")!;
    await act(async () => { await vi.advanceTimersByTimeAsync(3000); });

    modalBlocker = document.createElement("div");
    modalBlocker.setAttribute("role", "dialog");
    modalBlocker.setAttribute("aria-modal", "true");
    await act(async () => { document.body.append(modalBlocker!); });
    expect(container!.querySelector('[data-testid="job-failure-notice"]')).toBeNull();
    expect(status.textContent).toBe("");
    await act(async () => { await vi.advanceTimersByTimeAsync(JOB_FAILURE_NOTICE_MS * 2); });
    expect(onDismiss).not.toHaveBeenCalled();

    await act(async () => { modalBlocker?.remove(); });
    expect(container!.querySelector('[data-testid="job-failure-notice"]')).not.toBeNull();
    expect(status.textContent).toBe("1 job failed");
    await act(async () => { await vi.advanceTimersByTimeAsync(4999); });
    expect(onDismiss).not.toHaveBeenCalled();
    await act(async () => { await vi.advanceTimersByTimeAsync(1); });
    expect(onDismiss).toHaveBeenCalledTimes(1);
  });

  it("lets the visitor dismiss a failure notice", async () => {
    const onDismiss = vi.fn();
    const notice: JobFailureNoticeState = {
      jobs: [makeJob({ id: "failed-notice", state: "lost", error: "Worker disappeared." })],
      version: 1,
    };
    await renderBar([], () => undefined, notice, onDismiss);
    const status = container!.querySelector<HTMLElement>('[data-testid="job-failure-notice"]')!;
    await act(async () => buttonNamed("Close", status)!.click());
    expect(onDismiss).toHaveBeenCalledTimes(1);
  });

  it("restarts the next notice timer after closing while the Close button is focused", async () => {
    vi.useFakeTimers();
    const firstDismiss = vi.fn();
    const secondDismiss = vi.fn();
    const first: JobFailureNoticeState = { jobs: [makeJob({ id: "failed-one", state: "failed" })], version: 1 };
    const second: JobFailureNoticeState = { jobs: [makeJob({ id: "failed-two", state: "failed" })], version: 2 };
    await renderBar([], () => undefined, first, firstDismiss);
    const close = buttonNamed("Close", container!.querySelector('[data-testid="job-failure-notice"]')!)!;
    await act(async () => { close.focus(); close.click(); });
    expect(firstDismiss).toHaveBeenCalledTimes(1);
    await rerenderFailureNotice(null);
    await rerenderFailureNotice(second, secondDismiss);
    await act(async () => { await vi.advanceTimersByTimeAsync(JOB_FAILURE_NOTICE_MS); });
    expect(secondDismiss).toHaveBeenCalledTimes(1);
  });

  it("restarts the next notice timer after View while the first notice is hovered", async () => {
    vi.useFakeTimers();
    const firstDismiss = vi.fn();
    const secondDismiss = vi.fn();
    const firstView = vi.fn();
    const first: JobFailureNoticeState = { jobs: [makeJob({ id: "failed-one", state: "failed" })], version: 1 };
    const second: JobFailureNoticeState = { jobs: [makeJob({ id: "failed-two", state: "failed" })], version: 2 };
    await renderBar([], () => undefined, first, firstDismiss, firstView);
    const card = container!.querySelector<HTMLElement>('[data-testid="job-failure-notice"]')!;
    const view = buttonNamed("View", card)!;
    await act(async () => { card.dispatchEvent(new MouseEvent("mouseover", { bubbles: true })); });
    await act(async () => { view.click(); });
    expect(firstView).toHaveBeenCalledTimes(1);
    expect(firstDismiss).toHaveBeenCalledTimes(1);
    await rerenderFailureNotice(null);
    await rerenderFailureNotice(second, secondDismiss);
    await act(async () => { await vi.advanceTimersByTimeAsync(JOB_FAILURE_NOTICE_MS); });
    expect(secondDismiss).toHaveBeenCalledTimes(1);
  });

  it("translates the coalesced failure count and View action into Traditional Chinese", async () => {
    window.localStorage.setItem(LOCALE_STORAGE_KEY, "zh-Hant");
    const notice: JobFailureNoticeState = {
      jobs: [
        makeJob({ id: "failed-one", state: "failed" }),
        makeJob({ id: "lost-two", state: "lost" }),
      ],
      version: 1,
    };
    await renderBar([], () => undefined, notice);

    const status = container!.querySelector<HTMLElement>('[data-testid="job-failure-notice"]')!;
    expect(status.textContent).toContain("2 個工作失敗");
    expect(buttonNamed("查看", status)).toBeDefined();
  });

  it("Models and System open their drawers from the bar", async () => {
    await renderBar();
    await act(async () => buttonNamed("Models", bar())?.click());
    await waitForFirstDrawerTitle("Models");
    await act(async () => root?.unmount());
    root = undefined;
    container?.remove();
    container = undefined;
    await renderBar();
    await act(async () => buttonNamed("System", bar())?.click());
    await waitForDrawerTitle("System status");
  });

  it("switching the language changes the bar's text and the html lang and stores the choice", async () => {
    await renderBar([makeJob({ id: "one", state: "running" })]);
    expect(document.documentElement.lang).toBe("en");
    const menu = await openMenu(buttonNamed("Language: English", bar())!);
    const english = buttonNamed("English", menu)!;
    expect(english.getAttribute("role")).toBe("menuitemradio");
    expect(english.getAttribute("aria-checked")).toBe("true");
    expect(english.getAttribute("lang")).toBe("en");
    const chinese = buttonNamed("繁體中文", menu)!;
    expect(chinese.getAttribute("aria-checked")).toBe("false");
    expect(chinese.getAttribute("lang")).toBe("zh-Hant");
    await act(async () => chinese.click());

    const header = bar();
    expect(document.documentElement.lang).toBe("zh-Hant");
    expect(window.localStorage.getItem(LOCALE_STORAGE_KEY)).toBe("zh-Hant");
    expect(buttonNamed("模型", header)).toBeDefined();
    expect(buttonNamed("系統", header)).toBeDefined();
    expect(buttonNamed("語言：繁體中文", header)?.textContent).toBe("繁體中文");
    expect(buttonNamed("生成佇列：1 個進行中的工作", header)).toBeDefined();
    expect(buttonNamed("Models", header)).toBeUndefined();

    const back = await openMenu(buttonNamed("語言：繁體中文", header)!);
    await act(async () => buttonNamed("English", back)!.click());
    expect(document.documentElement.lang).toBe("en");
    expect(buttonNamed("Models", bar())).toBeDefined();
  });

  it("the badge names its count with the locale's plural forms", async () => {
    const jobs = [makeJob({ id: "a", state: "running" })];
    await renderBar(jobs);
    expect(buttonNamed("Generation queue: 1 active job", bar())?.textContent).toBe("1");
    await act(async () => root?.render(
      <AppProviders>
        <QueueReporter jobs={[...jobs, makeJob({ id: "b", state: "queued" })]} requestCancel={() => undefined}>
          <Layout gallery={<div />} />
        </QueueReporter>
      </AppProviders>,
    ));
    expect(buttonNamed("Generation queue: 2 active jobs", bar())?.textContent).toBe("2");
  });

  it("the queue popover is a labelled dialog that lists jobs, asks the panel to cancel and hands focus to the badge", async () => {
    // jsdom has no layout, so Mantine keeps the floating dropdown at display: none and focus cannot
    // enter it; initial focus, Tab trapping and focus return on Escape are held by the browser check.
    const requestCancel = vi.fn();
    await renderBar(
      [
        makeJob({ id: "q-1", state: "running", inputs: { prompt: "a witch" } }),
        makeJob({ id: "q-2", state: "queued", inputs: { prompt: "a knight" } }),
      ],
      requestCancel,
    );
    const badge = buttonNamed("Generation queue: 2 active jobs", bar())!;
    await act(async () => badge.click());
    const popover = await waitForSelector('[data-testid="queue-popover"]');
    expect(popover.getAttribute("role")).toBe("dialog");
    const heading = document.getElementById(popover.getAttribute("aria-labelledby") ?? "")!;
    expect(heading.textContent).toBe("Active jobs");
    expect(popover.contains(heading)).toBe(true);
    expect(heading.hasAttribute("data-autofocus")).toBe(true);
    expect(heading.getAttribute("tabindex")).toBe("-1");
    expect(popover.querySelector('[data-popover-row="q-1"]')?.textContent).toContain("a witch");

    // The confirmation returns focus to what had it when it opened, so the row button, which
    // unmounts with the popover, hands focus to the badge before asking the panel to cancel.
    (document.activeElement as HTMLElement | null)?.blur();
    await act(async () => buttonNamed("Cancel generation", popover)!.click());
    expect(requestCancel).toHaveBeenCalledWith("q-1");
    expect(badge.getAttribute("aria-expanded")).toBe("false");
    expect(document.activeElement).toBe(badge);
  });

  it("a failed cancel opens the popover shut by then, once for each new failure, and a line that only goes does not open it", async () => {
    const jobs = [makeJob({ id: "q-1", state: "queued", preset: "anime", inputs: { prompt: "a witch" } })];
    const requestCancel = () => undefined;
    const failure = (reason: string): Notice => ({
      key: "queue.cancel.failed", params: { prompt: "a witch", preset: "anime", error: { text: reason } },
    });
    const draw = (cancelFailures: readonly Notice[]) => act(async () => {
      root?.render(
        <AppProviders>
          <QueueReporter jobs={jobs} requestCancel={requestCancel} cancelFailures={cancelFailures}>
            <Layout gallery={<div />} />
          </QueueReporter>
        </AppProviders>,
      );
    });
    await renderBar(jobs, requestCancel);
    const badge = buttonNamed("Generation queue: 1 active job", bar())!;
    expect(badge.getAttribute("aria-expanded")).toBe("false");
    const first = failure("comfyui refused");
    await draw([first]);
    // Nothing opened it: the failure did, with the heading that takes focus on opening, and the line in an alert.
    expect(badge.getAttribute("aria-expanded")).toBe("true");
    const popover = await waitForSelector('[data-testid="queue-popover"]');
    expect(popover.querySelector('[role="alert"]')?.textContent).toBe("Could not cancel “a witch” (anime): comfyui refused");
    expect(document.getElementById(popover.getAttribute("aria-labelledby") ?? "")?.hasAttribute("data-autofocus")).toBe(true);
    // Shut by the user, it stays shut for the same failure drawn again, and when the line goes.
    await act(async () => badge.click());
    expect(badge.getAttribute("aria-expanded")).toBe("false");
    await draw([first]);
    await draw([]);
    expect(badge.getAttribute("aria-expanded")).toBe("false");
    // A new failure opens it again.
    await draw([failure("comfyui refused again")]);
    expect(badge.getAttribute("aria-expanded")).toBe("true");
  });

  it("each popover row puts the prompt, then the preset and state, then Details and Cancel generation on a line of their own", async () => {
    await renderBar([
      makeJob({ id: "q-1", state: "running", preset: "anime", inputs: { prompt: "a witch" } }),
      makeJob({ id: "q-2", state: "queued", preset: null, inputs: { prompt: "a knight" } }),
    ]);
    await act(async () => buttonNamed("Generation queue: 2 active jobs", bar())!.click());
    const popover = await waitForSelector('[data-testid="queue-popover"]');
    for (const [id, state] of [["q-1", "anime · running"], ["q-2", "none · queued"]] as const) {
      const body = popover.querySelector<HTMLElement>(`[data-popover-row="${id}"] .studio-queue-popover__body`)!;
      expect(Array.from(body.children, (child) => child.className.includes("studio-queue-popover__prompt") ? "prompt"
        : child.className.includes("studio-queue-popover__state") ? child.textContent : child.className.includes("studio-queue-popover__actions") ? "actions" : "other"))
        .toEqual(["prompt", state, "actions"]);
      const actions = body.querySelector<HTMLElement>(".studio-queue-popover__actions")!;
      expect(Array.from(actions.querySelectorAll("button"), (button) => button.textContent)).toEqual(["Details", "Cancel generation"]);
      // The state is plain text that wraps, not one truncated to an ellipsis, so none of it is hidden.
      expect(body.querySelector(".studio-queue-popover__state")?.className).not.toContain("truncate");
    }
  });

  it("Escape returns focus to the badge when Mantine's saved return target is body", async () => {
    await renderBar([makeJob({ id: "q-1", state: "running" })]);
    const badge = buttonNamed("Generation queue: 1 active job", bar())!;
    (document.activeElement as HTMLElement | null)?.blur();
    document.body.tabIndex = -1;
    document.body.focus();
    expect(document.activeElement).toBe(document.body);
    await act(async () => badge.click());
    const popover = await waitForSelector('[data-testid="queue-popover"]');
    // Mantine keeps the dropdown display:none in jsdom; expose it only so the focus return is testable.
    popover.style.display = "block";
    const heading = document.getElementById(popover.getAttribute("aria-labelledby") ?? "")!;
    await act(async () => heading.focus());
    expect(document.activeElement).toBe(heading);
    await act(async () => {
      heading.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    });
    await vi.waitFor(() => expect(badge.getAttribute("aria-expanded")).toBe("false"));
    await vi.waitFor(() => expect(document.activeElement === badge,
      `active target: ${(document.activeElement as HTMLElement | null)?.tagName}.${(document.activeElement as HTMLElement | null)?.className}`
    ).toBe(true));
  });

  it("recovers the badge when the exiting dropdown still contains the focused heading", async () => {
    await renderBar([makeJob({ id: "q-1", state: "running" })]);
    const badge = buttonNamed("Generation queue: 1 active job", bar())!;
    await act(async () => badge.click());
    const popover = await waitForSelector('[data-testid="queue-popover"]');
    popover.style.display = "block";
    const heading = document.getElementById(popover.getAttribute("aria-labelledby") ?? "")!;
    await act(async () => heading.focus());
    expect(popover.contains(document.activeElement)).toBe(true);

    // Mantine may call onExitTransitionEnd before it removes this heading.
    restoreQueueBadgeFocusIfLost(document.activeElement, popover, badge);
    expect(document.activeElement).toBe(badge);
    expect(popover.contains(heading)).toBe(true);
  });

  it("does not move focus from another usable control during queue recovery", async () => {
    await renderBar([makeJob({ id: "q-1", state: "running" })]);
    const badge = buttonNamed("Generation queue: 1 active job", bar())!;
    await act(async () => badge.click());
    const popover = await waitForSelector('[data-testid="queue-popover"]');
    popover.style.display = "block";
    const other = document.createElement("button");
    other.textContent = "Other usable control";
    bar().append(other);
    await act(async () => other.focus());

    restoreQueueBadgeFocusIfLost(document.activeElement, popover, badge);
    expect(document.activeElement).toBe(other);
  });

  it("the queue popover explains an empty queue", async () => {
    await renderBar();
    const badge = buttonNamed("Generation queue: nothing generating", bar())!;
    expect(badge.textContent).toBe("0");
    await act(async () => badge.click());
    const popover = await waitForSelector('[data-testid="queue-popover"]');
    expect(popover.textContent).toContain("Nothing is generating. New jobs show up here and finish into the gallery.");
    expect(popover.querySelector("[data-popover-row]")).toBeNull();
  });

  it("below 48em Models, System and the language move into a named More menu", async () => {
    stubPhoneWidth();
    await renderBar();
    const header = bar();
    expect(buttonNamed("Models", header)).toBeUndefined();
    expect(buttonNamed("System", header)).toBeUndefined();
    expect(buttonNamed("Language: English", header)).toBeUndefined();
    expect(buttonNamed("Generation queue: nothing generating", header)).toBeDefined();
    const more = buttonNamed("More", header)!;
    expect(more.tagName).toBe("BUTTON");
    expect(more.getAttribute("aria-haspopup")).toBe("menu");

    let menu = await openMenu(more);
    expect(Array.from(menu.querySelectorAll('[role^="menuitem"]')).map((item) => item.textContent?.trim()))
      .toEqual(["Reverse tags", "Models", "System", "English", "繁體中文"]);
    expect(menu.textContent).toContain("Language");
    await act(async () => buttonNamed("Models", menu)!.click());
    await waitForDrawerTitle("Models");

    menu = await openMenu(more);
    await act(async () => buttonNamed("繁體中文", menu)!.click());
    expect(document.documentElement.lang).toBe("zh-Hant");
    expect(buttonNamed("更多", bar())).toBe(more);
    menu = await openMenu(more);
    expect(Array.from(menu.querySelectorAll('[role^="menuitem"]')).map((item) => item.textContent?.trim()))
      .toEqual(["反推標籤", "模型", "系統", "English", "繁體中文"]);
    expect(menu.textContent).toContain("語言");
    expect(menu.textContent).not.toMatch(/Models|System|Language|Reverse/);
  });

  it("Reverse tags opens its drawer from the bar, and from the More menu below 48em", async () => {
    await renderBar();
    const button = buttonNamed("Reverse tags", bar())!;
    expect(button.tagName).toBe("BUTTON");
    await act(async () => button.click());
    const drawer = await waitForSelector('[data-testid="reverse-tags-drawer"] .mantine-Drawer-content');
    expect(drawer.querySelector(".mantine-Drawer-title")?.textContent).toBe("Reverse tags");
    await act(async () => root?.unmount());
    root = undefined;
    container?.remove();

    stubPhoneWidth();
    await renderBar();
    expect(buttonNamed("Reverse tags", bar())).toBeUndefined();
    const menu = await openMenu(buttonNamed("More", bar())!);
    await act(async () => buttonNamed("Reverse tags", menu)!.click());
    await waitForSelector('[data-testid="reverse-tags-drawer"] .mantine-Drawer-content');
  });
});

describe("Top bar's queue popover on a touch screen", () => {
  /** A touch screen, by its primary pointer: no hover and a coarse pointer, as the tiles' controls tell it. */
  function stubFeatures(features: string[]): void {
    vi.stubGlobal("matchMedia", ((media: string) => ({
      matches: media.split(",").map(part => part.trim()).some(part => features.includes(part)),
      media,
      onchange: null,
      addListener: () => undefined,
      removeListener: () => undefined,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
      dispatchEvent: () => false,
    })) as typeof window.matchMedia);
  }
  const TOUCH = ["(hover: none)", "(pointer: coarse)"];

  /** Takes the page down, to render another in the same test. */
  async function unmountAll(): Promise<void> {
    await act(async () => root?.unmount());
    root = undefined;
    container?.remove();
    container = undefined;
    document.body.innerHTML = "";
  }

  /** The bar over a gallery whose one button counts the presses that reach it, with the popover open. */
  async function renderOverGallery(batchConfirming = false) {
    const pressed = vi.fn();
    vi.stubGlobal("fetch", vi.fn(async () => ({ ok: false, status: 503, json: async () => ({ detail: "unavailable" }) })));
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
    await act(async () => {
      root?.render(
        <AppProviders>
          <QueueReporter jobs={[makeJob({ id: "q-1", state: "queued", inputs: { prompt: "a witch" } })]} requestCancel={() => undefined} batchConfirming={batchConfirming}>
            <Layout gallery={<button type="button" onClick={pressed}>Open image</button>} />
          </QueueReporter>
        </AppProviders>,
      );
    });
    const badge = buttonNamed("Generation queue: 1 active job", bar())!;
    // A click focuses the button in a browser; jsdom's click() does not.
    badge.focus();
    await act(async () => badge.click());
    await waitForSelector('[data-testid="queue-popover"]');
    return { badge, pressed, gallery: buttonNamed("Open image")! };
  }

  /** The events of a touch on `target`, in a browser's order: the press, the release, then the click. */
  const press = (target: Element, type: "pointerdown" | "pointerup" | "pointercancel") =>
    act(async () => { target.dispatchEvent(new Event(type, { bubbles: true, cancelable: true })); });
  const click = (target: Element) => act(async () => { target.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true })); });
  async function tap(target: Element): Promise<void> {
    await press(target, "pointerdown");
    await act(async () => {
      target.dispatchEvent(new Event("touchstart", { bubbles: true }));
      target.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
    });
    await press(target, "pointerup");
    await click(target);
  }

  it("closes on a press outside and swallows its click, so nothing beneath is pressed, and the next tap goes through", async () => {
    stubFeatures(TOUCH);
    const { badge, pressed, gallery } = await renderOverGallery();
    // A browser gives focus to what the tap pressed, before the click.
    await press(gallery, "pointerdown");
    gallery.focus();
    await press(gallery, "pointerup");
    await click(gallery);
    expect(badge.getAttribute("aria-expanded")).toBe("false");
    expect(pressed).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(badge);
    // The swallowing was for that tap alone.
    await tap(gallery);
    expect(pressed).toHaveBeenCalledTimes(1);
    // Nothing lies over the page to take a tap or a wheel.
    expect(document.body.querySelector(".studio-queue-popover__overlay")).toBeNull();
  });

  it("does not swallow a click once the gesture ends without one, as a swipe that scrolls does, or after a short wait", async () => {
    stubFeatures(TOUCH);
    const { badge, pressed, gallery } = await renderOverGallery();
    // A swipe: the press closes the popover, the browser takes over to scroll and cancels the pointer.
    await press(gallery, "pointerdown");
    expect(badge.getAttribute("aria-expanded")).toBe("false");
    await press(gallery, "pointercancel");
    await click(gallery);
    expect(pressed).toHaveBeenCalledTimes(1);

    // A press released with no click after it: the swallowing lapses.
    vi.useFakeTimers();
    try {
      await act(async () => badge.click());
      await waitForSelector('[data-testid="queue-popover"]');
      await press(gallery, "pointerdown");
      await press(gallery, "pointerup");
      await act(async () => { vi.advanceTimersByTime(500); });
      await click(gallery);
      expect(pressed).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it("lets a tap that follows one without a click through at once, as a tap on a slider that cancels its touch ends one", async () => {
    stubFeatures(TOUCH);
    const { badge, pressed, gallery } = await renderOverGallery();
    // A control that acts on the press and sends no click: pointer down and up, nothing more.
    const slider = document.createElement("div");
    document.body.append(slider);
    await press(slider, "pointerdown");
    await press(slider, "pointerup");
    expect(badge.getAttribute("aria-expanded")).toBe("false");
    // The next tap comes within the swallowing's wait, with no timer advanced, and is an ordinary one.
    await tap(gallery);
    expect(pressed).toHaveBeenCalledTimes(1);
    slider.remove();
  });

  it("prevents the default of a finger's press outside, not of a mouse's, and stops that touch's start on its way, once", async () => {
    stubFeatures(TOUCH);
    const { gallery } = await renderOverGallery();
    const reached = vi.fn();
    gallery.addEventListener("touchstart", reached);
    const finger = new Event("pointerdown", { bubbles: true, cancelable: true });
    Object.defineProperty(finger, "pointerType", { value: "touch" });
    await act(async () => { gallery.dispatchEvent(finger); });
    expect(finger.defaultPrevented).toBe(true);
    await act(async () => { gallery.dispatchEvent(new Event("touchstart", { bubbles: true })); });
    expect(reached).not.toHaveBeenCalled();
    await act(async () => { gallery.dispatchEvent(new Event("touchstart", { bubbles: true })); });
    expect(reached).toHaveBeenCalledTimes(1);
    gallery.removeEventListener("touchstart", reached);
    // The gesture ends without a click, as a swipe does, so the swallowing does not outlive the page.
    await press(gallery, "pointercancel");
    await unmountAll();

    // A mouse on a screen that is touch by its primary pointer keeps its press, and its touch start is never stopped.
    const mouse = await renderOverGallery();
    const heard = vi.fn();
    mouse.gallery.addEventListener("touchstart", heard);
    const event = new Event("pointerdown", { bubbles: true, cancelable: true });
    Object.defineProperty(event, "pointerType", { value: "mouse" });
    await act(async () => { mouse.gallery.dispatchEvent(event); });
    expect(event.defaultPrevented).toBe(false);
    expect(mouse.badge.getAttribute("aria-expanded")).toBe("false");
    await act(async () => { mouse.gallery.dispatchEvent(new Event("touchstart", { bubbles: true })); });
    expect(heard).toHaveBeenCalledTimes(1);
    // Its click goes on to what it hits, as on a screen with a mouse alone.
    await press(mouse.gallery, "pointerup");
    await click(mouse.gallery);
    expect(mouse.pressed).toHaveBeenCalledTimes(1);
  });

  it("ignores a press inside the popover or on the badge, and while the batch confirmation is open", async () => {
    stubFeatures(TOUCH);
    const { badge, pressed, gallery } = await renderOverGallery();
    const popover = document.body.querySelector<HTMLElement>('[data-testid="queue-popover"]')!;
    const inside = new Event("pointerdown", { bubbles: true, cancelable: true });
    await act(async () => { popover.querySelector("p")!.dispatchEvent(inside); });
    expect(inside.defaultPrevented, "a press inside the popover is left its default").toBe(false);
    const onBadge = new Event("pointerdown", { bubbles: true, cancelable: true });
    await act(async () => { badge.dispatchEvent(onBadge); });
    expect(onBadge.defaultPrevented, "a press on the badge is left its default").toBe(false);
    expect(badge.getAttribute("aria-expanded")).toBe("true");
    await click(gallery);
    expect(pressed).toHaveBeenCalledTimes(1);
    await unmountAll();

    const confirming = await renderOverGallery(true);
    const during = new Event("pointerdown", { bubbles: true, cancelable: true });
    await act(async () => { confirming.gallery.dispatchEvent(during); });
    expect(during.defaultPrevented, "a press during the batch confirmation is left its default").toBe(false);
    await tap(confirming.gallery);
    expect(confirming.badge.getAttribute("aria-expanded")).toBe("true");
    expect(confirming.pressed).toHaveBeenCalledTimes(1);
  });

  it("with a mouse a click outside closes the popover and goes on to what it hits", async () => {
    stubFeatures(["(hover: hover)", "(pointer: fine)"]);
    const { badge, pressed, gallery } = await renderOverGallery();
    await press(gallery, "pointerdown");
    await act(async () => {
      gallery.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
      gallery.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
    });
    await press(gallery, "pointerup");
    await click(gallery);
    expect(badge.getAttribute("aria-expanded")).toBe("false");
    expect(pressed).toHaveBeenCalledTimes(1);
  });

  it("is a touch screen by its primary pointer only, as the tiles' controls decide, so another coarse pointer leaves the click through", async () => {
    stubFeatures(["(any-pointer: coarse)", "(hover: hover)", "(pointer: fine)"]);
    const { pressed, gallery } = await renderOverGallery();
    await tap(gallery);
    expect(pressed).toHaveBeenCalledTimes(1);
    await unmountAll();
    for (const feature of ["(pointer: coarse)", "(hover: none)"]) {
      stubFeatures([feature]);
      const touch = await renderOverGallery();
      await tap(touch.gallery);
      expect(touch.pressed, feature).not.toHaveBeenCalled();
      await unmountAll();
    }
  });

  it("closes when its badge scrolls out of view and gives focus back to the badge", async () => {
    stubFeatures(TOUCH);
    const { badge } = await renderOverGallery();
    await act(async () => intersect(true));
    expect(badge.getAttribute("aria-expanded")).toBe("true");
    (document.activeElement as HTMLElement | null)?.blur();
    await act(async () => intersect(false));
    expect(badge.getAttribute("aria-expanded")).toBe("false");
    await vi.waitFor(() => expect(document.activeElement).toBe(badge));
    // Opened again, it stays open while the badge is in view.
    await act(async () => intersect(true));
    await act(async () => badge.click());
    expect(badge.getAttribute("aria-expanded")).toBe("true");
  });
});
