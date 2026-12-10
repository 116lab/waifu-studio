import { act, Component, createElement, useLayoutEffect, useRef, useState, type ComponentType, type ReactNode, type RefObject } from "react";
import { createRoot, type Root } from "react-dom/client";
import { Modal } from "@mantine/core";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AppProviders } from "../theme";
import { useI18n } from "../i18n/I18nProvider";
import { LazySurface, LazySurfaceNoticeProvider, lazySurface, OpenAfterMount } from "./ui/LazySurface";

let root: Root | undefined;
let container: HTMLDivElement | undefined;

Object.defineProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT", { configurable: true, value: true });

async function renderSurface(node: ReactNode, location?: Pick<Location, "reload">): Promise<HTMLDivElement> {
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  await act(async () => {
    root!.render(
      <AppProviders>
        <LazySurfaceNoticeProvider location={location}>{node}</LazySurfaceNoticeProvider>
      </AppProviders>,
    );
    await Promise.resolve();
  });
  return container;
}

afterEach(async () => {
  if (root !== undefined) await act(async () => root!.unmount());
  root = undefined;
  container?.remove();
  container = undefined;
  vi.restoreAllMocks();
});

describe("lazy surface failures", () => {
  it("shows the app-updated notice with Reload and leaves the rest of the page working", async () => {
    const reload = vi.fn();
    const failedFirstSurface = vi.fn();
    const failedSecondSurface = vi.fn();
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const FailedChunk = lazySurface(() => Promise.reject(new TypeError("Failed to fetch dynamically imported module")));
    const AlsoFailedChunk = lazySurface(() => Promise.reject(new TypeError("Importing a module script failed.")));

    const node = await renderSurface(
      <>
        <LocaleSwitch />
        <LazySurface onFailure={failedFirstSurface}><FailedChunk /></LazySurface>
        <LazySurface onFailure={failedSecondSurface}><AlsoFailedChunk /></LazySurface>
        <p>Gallery stays available</p>
      </>,
      { reload },
    );

    const notice = document.body.querySelector('[role="alert"][data-testid="app-updated-notice"]');
    expect(notice).not.toBeNull();
    expect(notice?.textContent).toContain("This app was updated. Reload to continue.");
    expect(document.body.querySelectorAll('[data-testid="app-updated-notice"]')).toHaveLength(1);
    expect(document.body.querySelector('[data-testid="dismiss-app-updated-notice"]')?.textContent).toBe("Close");
    const reloadButton = Array.from(document.body.querySelectorAll("button")).find((button) => button.textContent === "Reload");
    expect(reloadButton).toBeTruthy();
    expect(node.textContent).toContain("Gallery stays available");
    await act(async () => node.querySelector<HTMLButtonElement>("[data-testid='switch-locale']")?.click());
    expect(document.body.querySelector('[data-testid="app-updated-notice"]')?.textContent).toContain("應用程式已更新。請重新載入以繼續。");
    expect(document.body.querySelector('[data-testid="dismiss-app-updated-notice"]')?.textContent).toBe("關閉");
    const localizedReloadButton = Array.from(document.body.querySelectorAll("button")).find((button) => button.textContent === "重新載入");
    expect(localizedReloadButton).toBeTruthy();
    await act(async () => localizedReloadButton?.click());
    expect(reload).toHaveBeenCalledOnce();
    expect(failedFirstSurface).toHaveBeenCalledOnce();
    expect(failedSecondSurface).toHaveBeenCalledOnce();
  });

  it("moves keyboard focus to Reload inside an open dialog and lets Close dismiss the notice", async () => {
    let rejectImport!: (error: Error) => void;
    const FailedChunk = lazySurface(() => new Promise<{ default: () => null }>((_resolve, reject) => {
      rejectImport = reject;
    }));
    const node = await renderSurface(
      <>
        <div role="dialog" aria-modal="true" aria-label="Image viewer">
          <button data-testid="viewer-action">Open detail</button>
        </div>
        <LazySurface onFailure={() => undefined}><FailedChunk /></LazySurface>
      </>,
    );
    const viewerAction = node.querySelector<HTMLButtonElement>("[data-testid='viewer-action']")!;
    viewerAction.focus();
    await act(async () => rejectImport(new TypeError("error loading dynamically imported module")));

    const reload = document.body.querySelector<HTMLButtonElement>('[data-testid="app-updated-notice"] button')!;
    await vi.waitFor(() => expect(document.activeElement).toBe(reload));
    expect(node.querySelector('[role="dialog"]')?.contains(document.querySelector('[data-testid="app-updated-notice"]'))).toBe(true);
    await act(async () => document.body.querySelector<HTMLButtonElement>("[data-testid='dismiss-app-updated-notice']")?.click());
    expect(document.body.querySelector('[data-testid="app-updated-notice"]')).toBeNull();
    expect(node.querySelector("[data-testid='viewer-action']")).not.toBeNull();
    expect(document.activeElement).toBe(viewerAction);
  });

  it("restores focus to the recorded opener when a failed surface closes its modal", async () => {
    let rejectImport!: (error: Error) => void;
    const FailedChunk = lazySurface(() => new Promise<{ default: () => null }>((_resolve, reject) => {
      rejectImport = reject;
    }));

    function ClosingSurface() {
      const [opened, setOpened] = useState(true);
      const [toggle, setToggle] = useState<HTMLButtonElement | null>(null);
      useLayoutEffect(() => {
        if (!opened) {
          document.body.tabIndex = -1;
          document.body.focus();
        }
      }, [opened]);
      return (
        <>
          <button ref={setToggle} data-testid="toggle-tags">Tag groups</button>
          {opened && <div role="dialog" aria-modal="true" aria-label="Tag groups">
            <button data-testid="inside-tags">Tag group contents</button>
          </div>}
          <LazySurface opener={toggle} onFailure={() => setOpened(false)}><FailedChunk /></LazySurface>
        </>
      );
    }

    const bodyTabIndex = document.body.getAttribute("tabindex");
    const node = await renderSurface(<ClosingSurface />);
    const insideTags = node.querySelector<HTMLButtonElement>("[data-testid='inside-tags']")!;
    insideTags.focus();
    await act(async () => rejectImport(new TypeError("error loading dynamically imported module")));

    const notice = document.body.querySelector<HTMLElement>("[data-testid='app-updated-notice']")!;
    await vi.waitFor(() => expect(notice.isConnected).toBe(true));
    const reload = notice.querySelector<HTMLButtonElement>("button")!;
    await vi.waitFor(() => expect(document.activeElement).toBe(reload));
    const toggle = node.querySelector<HTMLButtonElement>("[data-testid='toggle-tags']")!;
    await act(async () => notice.querySelector<HTMLButtonElement>("[data-testid='dismiss-app-updated-notice']")?.click());
    expect(document.body.querySelector("[data-testid='app-updated-notice']")).toBeNull();
    expect(document.activeElement).toBe(toggle);
    if (bodyTabIndex === null) document.body.removeAttribute("tabindex");
    else document.body.setAttribute("tabindex", bodyTabIndex);
  });

  it("remembers the latest outside focus so Close returns there after its modal closes", async () => {
    let rejectImport!: (error: Error) => void;
    const FailedChunk = lazySurface(() => new Promise<{ default: () => null }>((_resolve, reject) => {
      rejectImport = reject;
    }));
    function ClosingDialog() {
      const [opened, setOpened] = useState(true);
      return <>
        <button data-testid="outside-focus">Create opener</button>
        {opened && <div role="dialog" aria-modal="true" aria-label="Create">
          <button data-testid="failed-control">Extend</button>
          <LazySurface onFailure={() => setOpened(false)}><FailedChunk /></LazySurface>
        </div>}
      </>;
    }

    const node = await renderSurface(<ClosingDialog />);
    const failedControl = node.querySelector<HTMLButtonElement>("[data-testid='failed-control']")!;
    await act(async () => failedControl.focus());
    await act(async () => rejectImport(new TypeError("error loading dynamically imported module")));

    const notice = document.body.querySelector<HTMLElement>("[data-testid='app-updated-notice']")!;
    await vi.waitFor(() => expect(notice.isConnected).toBe(true));
    await vi.waitFor(() => expect(notice.closest("[role='dialog']")).toBeNull());
    const outside = node.querySelector<HTMLButtonElement>("[data-testid='outside-focus']")!;
    const close = notice.querySelector<HTMLButtonElement>("[data-testid='dismiss-app-updated-notice']")!;
    await act(async () => outside.focus());
    expect(document.activeElement).toBe(outside);
    await act(async () => close.focus());
    await act(async () => close.click());

    expect(document.body.querySelector("[data-testid='app-updated-notice']")).toBeNull();
    expect(document.activeElement).toBe(outside);
  });

  it("keeps the update notice out of a non-modal dialog", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const FailedChunk = lazySurface(() => Promise.reject(new TypeError("Failed to fetch dynamically imported module")));
    const node = await renderSurface(
      <>
        <div role="dialog" aria-label="Filters"><button>Open filters</button></div>
        <LazySurface onFailure={() => undefined}><FailedChunk /></LazySurface>
      </>,
    );

    await vi.waitFor(() => expect(document.body.querySelector('[data-testid="app-updated-notice"]')).not.toBeNull());
    const popover = node.querySelector('[role="dialog"]')!;
    const notice = document.body.querySelector('[data-testid="app-updated-notice"]')!;
    expect(popover.contains(notice)).toBe(false);
    expect(document.body.contains(notice)).toBe(true);
  });

  it("reports a failed lazy component rendered outside LazySurface", async () => {
    const report = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const FailedChunk = lazySurface(() => Promise.reject(new TypeError("Failed to fetch dynamically imported module")));
    await renderSurface(createElement(FailedChunk));

    await vi.waitFor(() => expect(report).toHaveBeenCalledWith("A failed lazy surface must be wrapped in <LazySurface>."));
    expect(document.body.querySelector('[data-testid="app-updated-notice"]')).toBeNull();
  });

  it("does not show the update notice for an error thrown while rendering a lazy surface", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    function BrokenSurface(): null {
      throw new Error("viewer render failed");
    }
    const LazyBrokenSurface = lazySurface(async () => ({ default: BrokenSurface }));

    await renderSurface(
      <TestErrorBoundary>
        <LazySurface onFailure={() => undefined}><LazyBrokenSurface /></LazySurface>
      </TestErrorBoundary>,
    );

    await vi.waitFor(() => expect(document.body.textContent).toContain("Surface render error caught"));
    expect(document.body.querySelector('[data-testid="app-updated-notice"]')).toBeNull();
  });

  it("lets a rejected non-chunk import reach the app error boundary without showing the update notice", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const onFailure = vi.fn();
    const LazyRejectedSurface = lazySurface(() => Promise.reject(new Error("boom")));

    await renderSurface(
      <TestErrorBoundary>
        <LazySurface onFailure={onFailure}><LazyRejectedSurface /></LazySurface>
      </TestErrorBoundary>,
    );

    await vi.waitFor(() => expect(document.body.textContent).toContain("Surface render error caught"));
    expect(document.body.querySelector('[data-testid="app-updated-notice"]')).toBeNull();
    expect(onFailure).not.toHaveBeenCalled();
  });
});

describe("lazy surface focus", () => {
  it("opens the real lazy modal with focus inside on its first and second open", async () => {
    const openedStates: boolean[] = [];
    focusHarnessOpenedStates = openedStates;
    function FocusHarness() {
      const [opened, setOpened] = useState(false);
      const opener = useRef<HTMLButtonElement>(null);
      const [loaded, setLoaded] = useState(false);
      return <FocusHarnessContents opened={opened} loaded={loaded} opener={opener.current}
        onOpen={() => { setLoaded(true); setOpened(true); }} onClose={() => setOpened(false)} openerRef={opener} />;
    }

    await renderSurface(<FocusHarness />);
    const opener = container!.querySelector<HTMLButtonElement>("[data-testid='open-focus-modal']")!;
    const focusOpener = vi.spyOn(opener, "focus");
    for (const [position, closeBy] of ["Escape", "Close"].entries()) {
      const callsBeforeOpen = focusOpener.mock.calls.length;
      await act(async () => {
        opener.click();
        await Promise.resolve();
      });
      if (position === 0) await act(async () => resolveFocusDialog());
      await vi.waitFor(() => expect(focusOpener.mock.calls.length).toBeGreaterThan(callsBeforeOpen));
      await vi.waitFor(() => expect(document.body.querySelector('[role="dialog"]')).not.toBeNull());
      const closeButton = document.body.querySelector<HTMLButtonElement>("[data-testid='close-focus-modal']")!;
      await vi.waitFor(() => expect(document.activeElement).toBe(closeButton));
      if (closeBy === "Escape") {
        await act(async () => document.activeElement?.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })));
      } else {
        await act(async () => document.body.querySelector<HTMLButtonElement>("[data-testid='close-focus-modal']")?.click());
      }
      await vi.waitFor(() => expect(document.body.querySelector('[role="dialog"]')).toBeNull());
      await vi.waitFor(() => expect(document.activeElement).toBe(opener));
    }
    expect(openedStates[0]).toBe(false);
    expect(openedStates.indexOf(false)).toBeLessThan(openedStates.indexOf(true));
  });
});

let focusHarnessOpenedStates: boolean[] = [];

type FocusDialogProps = { opened: boolean; onClose: () => void };
let resolveFocusDialog: () => void = () => undefined;
const LazyFocusDialog = lazySurface(() => new Promise<{ default: ComponentType<FocusDialogProps> }>((resolve) => {
  resolveFocusDialog = () => resolve({
    default: ({ opened, onClose }) => (
      <Modal opened={opened} onClose={onClose} withCloseButton={false} title="Focus test" transitionProps={{ duration: 0 }}>
        <button data-testid="close-focus-modal" onClick={onClose}>Close</button>
      </Modal>
    ),
  });
}));

function FocusHarnessContents({ opened, loaded, opener, openerRef, onOpen, onClose }: {
  opened: boolean;
  loaded: boolean;
  opener: HTMLButtonElement | null;
  openerRef: RefObject<HTMLButtonElement | null>;
  onOpen: () => void;
  onClose: () => void;
}) {
  return (
    <>
      <button ref={openerRef} data-testid="open-focus-modal" onClick={onOpen}>Open</button>
      {loaded && <LazySurface onFailure={() => undefined}><OpenAfterMount opened={opened} opener={opener}>{surfaceOpened => {
        focusHarnessOpenedStates.push(surfaceOpened);
        return (
        <LazyFocusDialog opened={surfaceOpened} onClose={onClose} />
        );
      }}</OpenAfterMount></LazySurface>}
    </>
  );
}

class TestErrorBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  render() {
    return this.state.failed ? <p>Surface render error caught</p> : this.props.children;
  }
}

function LocaleSwitch() {
  const { setLocale } = useI18n();
  return <button data-testid="switch-locale" onClick={() => setLocale("zh-Hant")} />;
}
