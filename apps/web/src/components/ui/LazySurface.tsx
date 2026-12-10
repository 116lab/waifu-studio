import {
  Suspense,
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  lazy,
  type ComponentType,
  type LazyExoticComponent,
  type PropsWithChildren,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import { Alert, Button, Group, Text } from "@mantine/core";
import { useI18n } from "../../i18n/index";

const ReportLazySurfaceFailure = createContext<() => void>(() => undefined);
const reportMissingLazySurface = () => {
  if (import.meta.env.DEV) console.error("A failed lazy surface must be wrapped in <LazySurface>.");
};
const HandleLazySurfaceFailure = createContext<() => void>(reportMissingLazySurface);
const RememberSurfaceOpener = createContext<(opener: HTMLElement | null) => void>(() => undefined);

function LazySurfaceChunkFailure() {
  const handleFailure = useContext(HandleLazySurfaceFailure);
  useEffect(handleFailure, [handleFailure]);
  return null;
}

function isChunkLoadFailure(error: unknown): boolean {
  const message = error instanceof Error ? error.message : typeof error === "string" ? error : "";
  return /failed to fetch dynamically imported module|error loading dynamically imported module|importing a module script failed|failed to load module script|loading chunk .+ failed|chunkloaderror|unable to preload css for/i.test(message);
}

/** Converts browser and Vite chunk-load errors into the local update notice while preserving other errors. */
export function lazySurface<T extends ComponentType<any>>(
  load: () => Promise<{ default: T }>,
): LazyExoticComponent<T> {
  return lazy<T>(async () => {
    try {
      return await load();
    } catch (error) {
      if (!isChunkLoadFailure(error)) throw error;
      return { default: LazySurfaceChunkFailure as unknown as T };
    }
  });
}

function isVisible(element: HTMLElement): boolean {
  if (!element.isConnected || element.closest("[hidden], [inert], [aria-hidden='true']") !== null) return false;
  for (let current: HTMLElement | null = element; current !== null; current = current.parentElement) {
    const style = window.getComputedStyle(current);
    if (style.display === "none" || style.visibility === "hidden") return false;
  }
  return true;
}

const VIEWER_CONTROL_SELECTOR = "button, a[href], input:not([type='hidden']), select, textarea, [role='button'], [role='tab']";

function viewerControls(viewer: HTMLElement, notice: HTMLElement): Array<{
  element: HTMLElement;
  bounds: DOMRect;
  critical: boolean;
}> {
  return Array.from(viewer.querySelectorAll<HTMLElement>(VIEWER_CONTROL_SELECTOR)).flatMap((element) => {
    if (element.closest(".lazy-surface-notice") !== null || !isVisible(element)
      || element.matches(":disabled, [aria-disabled='true']")) return [];
    const bounds = element.getBoundingClientRect();
    if (bounds.width === 0 || bounds.height === 0) return [];
    return [{
      element,
      bounds,
      critical: element.classList.contains("gallery-viewer__handle")
        || element.classList.contains("mantine-Modal-close"),
    }];
  });
}

/** Finds the lowest free band under the viewer controls, preserving its sheet toggle and Close if space is tight. */
function measuredViewerPosition(notice: HTMLElement, viewer: HTMLElement): { width: string; left: string; bottom: string } | null {
  const initialBounds = notice.getBoundingClientRect();
  if (initialBounds.height === 0) return null;
  const styles = window.getComputedStyle(notice);
  const safeTop = Number.parseFloat(styles.getPropertyValue("--lazy-surface-viewer-safe-top")) || 0;
  const safeBottom = Number.parseFloat(styles.getPropertyValue("--lazy-surface-viewer-safe-bottom")) || 0;
  const safeLeft = Number.parseFloat(styles.getPropertyValue("--lazy-surface-viewer-safe-left")) || 0;
  const safeRight = Number.parseFloat(styles.getPropertyValue("--lazy-surface-viewer-safe-right")) || 0;
  const gap = 8;
  const maxWidth = Math.max(192, window.innerWidth - safeLeft - safeRight - 24);
  const defaultWidth = Math.min(38 * (Number.parseFloat(window.getComputedStyle(document.documentElement).fontSize) || 16), maxWidth);
  const widths = Array.from(new Set([
    defaultWidth,
    ...[320, 296, 272, 256, 240, 224, 208, 192].map((width) => Math.min(width, maxWidth)),
  ])).sort((left, right) => right - left);
  const positions: Array<{
    width: number;
    left: number;
    top: number;
    height: number;
    totalOverlap: number;
    criticalOverlap: number;
  }> = [];

  for (const width of widths) {
    notice.style.setProperty("--lazy-surface-viewer-width", `${width}px`);
    const noticeBounds = notice.getBoundingClientRect();
    const minLeft = Math.min(Math.max(0, window.innerWidth - noticeBounds.width), 12 + safeLeft);
    const maxLeft = Math.max(minLeft, window.innerWidth - noticeBounds.width - 12 - safeRight);
    const centerLeft = Math.max(minLeft, Math.min(maxLeft, (window.innerWidth - noticeBounds.width) / 2));
    const controls = viewerControls(viewer, notice);
    const clampLeft = (value: number) => Math.max(minLeft, Math.min(maxLeft, value));
    const lefts = new Set([minLeft, maxLeft, centerLeft]);
    for (const { bounds } of controls) {
      lefts.add(clampLeft(bounds.left - noticeBounds.width - gap));
      lefts.add(clampLeft(bounds.right + gap));
    }

    for (const left of lefts) {
      notice.style.setProperty("--lazy-surface-viewer-left", `${left}px`);
      notice.style.setProperty("--lazy-surface-viewer-translate", "0px");
      const positionedBounds = notice.getBoundingClientRect();
      const minTop = Math.min(Math.max(0, window.innerHeight - positionedBounds.height), 12 + safeTop);
      const maxTop = Math.max(minTop, window.innerHeight - positionedBounds.height - 12 - safeBottom);
      const clampTop = (value: number) => Math.max(minTop, Math.min(maxTop, value));
      const tops = new Set([minTop, maxTop]);
      for (const { bounds } of controls) {
        if (bounds.right <= left || bounds.left >= left + positionedBounds.width) continue;
        tops.add(clampTop(bounds.top - positionedBounds.height - gap));
        tops.add(clampTop(bounds.bottom + gap));
      }
      for (const top of tops) {
        let totalOverlap = 0;
        let criticalOverlap = 0;
        for (const { bounds, critical } of controls) {
          const overlapWidth = Math.max(0, Math.min(left + positionedBounds.width, bounds.right) - Math.max(left, bounds.left));
          const overlapHeight = Math.max(0, Math.min(top + positionedBounds.height, bounds.bottom) - Math.max(top, bounds.top));
          const overlap = overlapWidth * overlapHeight;
          totalOverlap += overlap;
          if (critical) criticalOverlap += overlap;
        }
        positions.push({ width, left, top, height: positionedBounds.height, totalOverlap, criticalOverlap });
      }
    }
  }

  const sorted = positions.sort((first, second) => first.criticalOverlap - second.criticalOverlap
    || first.totalOverlap - second.totalOverlap
    || second.width - first.width
    || Math.abs(first.left + first.width / 2 - window.innerWidth / 2)
      - Math.abs(second.left + second.width / 2 - window.innerWidth / 2)
    || second.top - first.top);
  const selected = sorted[0];
  if (selected === undefined) return null;
  return {
    width: `${selected.width}px`,
    left: `${selected.left}px`,
    bottom: `${Math.max(0, window.innerHeight - selected.top - selected.height - safeBottom)}px`,
  };
}

function isModalDialog(element: HTMLElement): boolean {
  return element.matches("[role='dialog'][aria-modal='true'], [role='alertdialog'][aria-modal='true']") && isVisible(element);
}

function topmostOpenModal(): HTMLElement | null {
  const dialogs = Array.from(document.querySelectorAll<HTMLElement>(
    "[role='dialog'][aria-modal='true'], [role='alertdialog'][aria-modal='true']",
  ));
  return dialogs.reverse().find(isModalDialog) ?? null;
}

function firstFocusTarget(dialog: HTMLElement): HTMLElement {
  const autofocus = dialog.querySelector<HTMLElement>("[data-autofocus]");
  if (autofocus !== null && isVisible(autofocus) && !autofocus.matches(":disabled")) return autofocus;
  const focusable = dialog.querySelector<HTMLElement>(
    "button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), a[href], [tabindex]:not([tabindex='-1'])",
  );
  return focusable !== null && isVisible(focusable) ? focusable : dialog;
}

function focus(element: HTMLElement): void {
  element.focus({ preventScroll: true });
}

/** Keeps one translated update notice in the topmost visible modal while keeping its focus trap active. */
export function LazySurfaceNoticeProvider({
  children,
  location = window.location,
}: PropsWithChildren<{ location?: Pick<Location, "reload"> }>) {
  const { t } = useI18n();
  const [shown, setShown] = useState(false);
  const [restoreAfterClose, setRestoreAfterClose] = useState(false);
  const [portalTarget, setPortalTarget] = useState<HTMLElement>(() => document.body);
  const [portalTargetVersion, refreshPortalTarget] = useState(0);
  const noticeContainer = useRef<HTMLDivElement>(null);
  const reloadButton = useRef<HTMLButtonElement>(null);
  const focusBeforeNotice = useRef<HTMLElement | null>(null);
  const focusBeforeReload = useRef<HTMLElement | null>(null);
  const lastFocusOutsideNotice = useRef<HTMLElement | null>(null);
  const focusReloadAfterHostSettles = useRef<boolean | null>(null);
  const surfaceOpener = useRef<HTMLElement | null>(null);

  const reportFailure = useCallback(() => {
    if (!shown) {
      const active = document.activeElement instanceof HTMLElement
        ? document.activeElement
        : document.body;
      focusBeforeNotice.current = active;
      focusBeforeReload.current = null;
      lastFocusOutsideNotice.current = active;
      focusReloadAfterHostSettles.current = active === document.body
        || active.closest("[role='dialog'], [role='alertdialog']") !== null;
    }
    setShown(true);
  }, [shown]);

  useEffect(() => {
    if (!shown) return;
    const rememberOutsideFocus = (event: FocusEvent) => {
      const target = event.target;
      if (!(target instanceof HTMLElement) || target.closest(".lazy-surface-notice") !== null) return;
      if (isVisible(target)) lastFocusOutsideNotice.current = target;
    };
    document.addEventListener("focusin", rememberOutsideFocus, true);
    return () => document.removeEventListener("focusin", rememberOutsideFocus, true);
  }, [shown]);

  const rememberOpener = useCallback((opener: HTMLElement | null) => {
    if (opener?.isConnected) surfaceOpener.current = opener;
  }, []);

  useEffect(() => {
    if (!shown) return;
    const observer = new MutationObserver(() => refreshPortalTarget((version) => version + 1));
    observer.observe(document.body, {
      subtree: true,
      childList: true,
      attributes: true,
      attributeFilter: ["aria-hidden", "aria-modal", "class", "role", "style", "hidden", "inert"],
    });
    return () => observer.disconnect();
  }, [shown]);

  useLayoutEffect(() => {
    const target = shown ? topmostOpenModal() ?? document.body : document.body;
    setPortalTarget((current) => current === target ? current : target);
  }, [shown, portalTargetVersion]);

  useEffect(() => {
    if (!shown) return;
    const desiredTarget = topmostOpenModal() ?? document.body;
    if (portalTarget !== desiredTarget) return;
    const focusReload = focusReloadAfterHostSettles.current;
    if (focusReload === null) return;
    focusReloadAfterHostSettles.current = null;
    if (!focusReload) return;
    focusBeforeReload.current = document.activeElement instanceof HTMLElement
      ? document.activeElement
      : document.body;
    reloadButton.current?.focus({ preventScroll: true });
  }, [shown, portalTarget]);

  useLayoutEffect(() => {
    if (shown || !restoreAfterClose) return;
    const previous = focusBeforeNotice.current;
    const beforeReload = focusBeforeReload.current;
    const lastOutside = lastFocusOutsideNotice.current;
    const dialog = topmostOpenModal();
    const modalTarget = dialog === null
      ? null
      : [surfaceOpener.current, previous, beforeReload, lastOutside].find((element) =>
        element !== null && element !== document.body && dialog.contains(element) && isVisible(element),
      ) ?? null;
    const target = previous === document.body && (lastOutside === null || lastOutside === document.body)
      ? document.body
      : modalTarget !== null
        ? modalTarget
        : previous !== null && previous !== document.body && isVisible(previous)
          ? previous
          : beforeReload !== null && beforeReload !== document.body && isVisible(beforeReload)
            ? beforeReload
            : lastOutside !== null && lastOutside !== document.body && isVisible(lastOutside)
              ? lastOutside
              : dialog !== null
                ? firstFocusTarget(dialog)
                : surfaceOpener.current !== null && isVisible(surfaceOpener.current)
                  ? surfaceOpener.current
                  : document.body;
    focus(target);
    focusBeforeNotice.current = null;
    focusBeforeReload.current = null;
    lastFocusOutsideNotice.current = null;
    focusReloadAfterHostSettles.current = null;
    setRestoreAfterClose(false);
  }, [shown, restoreAfterClose]);

  const closeNotice = useCallback(() => {
    setRestoreAfterClose(true);
    setShown(false);
  }, []);
  const noticeTarget = shown && portalTarget !== document.body && isModalDialog(portalTarget)
    ? portalTarget
    : document.body;
  const noticeHost = noticeTarget === document.body
    ? "page"
    : noticeTarget.matches(".gallery-viewer") || noticeTarget.closest(".gallery-viewer") !== null
      ? "viewer" : "modal";

  useLayoutEffect(() => {
    const notice = noticeContainer.current;
    if (!shown || notice === null) return;

    if (noticeTarget === document.body) {
      let resizeObserver: ResizeObserver | null = null;
      let observedAnchors = new Set<HTMLElement>();
      const galleryArea = document.querySelector<HTMLElement>(".gallery-area");
      const phoneToastLane = galleryArea?.querySelector<HTMLElement>('.gallery-notices[data-place="foot"]') ?? null;
      const updatePosition = () => {
        const anchors: HTMLElement[] = [];
        const selectionBar = galleryArea?.querySelector<HTMLElement>(".gallery-selection-bar") ?? null;
        if (selectionBar !== null && isVisible(selectionBar)) anchors.push(selectionBar);
        if (phoneToastLane !== null && isVisible(phoneToastLane)
          && Array.from(phoneToastLane.children).some((child) => child instanceof HTMLElement
            && isVisible(child) && child.getBoundingClientRect().height > 0)) {
          anchors.push(phoneToastLane);
        }

        const top = anchors.reduce((lowest, anchor) => {
          const bounds = anchor.getBoundingClientRect();
          return bounds.height > 0 ? Math.min(lowest, bounds.top) : lowest;
        }, Number.POSITIVE_INFINITY);
        const nextBottom = Number.isFinite(top) ? `${Math.max(0, window.innerHeight - top + 12)}px` : "";
        if (notice.style.getPropertyValue("--lazy-surface-page-bottom") !== nextBottom) {
          if (nextBottom === "") notice.style.removeProperty("--lazy-surface-page-bottom");
          else notice.style.setProperty("--lazy-surface-page-bottom", nextBottom);
        }

        if (typeof ResizeObserver !== "undefined") {
          resizeObserver ??= new ResizeObserver(updatePosition);
          const nextAnchors = new Set(anchors);
          if (nextAnchors.size !== observedAnchors.size
            || Array.from(nextAnchors).some((anchor) => !observedAnchors.has(anchor))) {
            resizeObserver.disconnect();
            observedAnchors = nextAnchors;
            for (const anchor of observedAnchors) resizeObserver.observe(anchor);
          }
        }
      };
      const mutationObserver = new MutationObserver(updatePosition);
      if (galleryArea !== null) {
        mutationObserver.observe(galleryArea, {
          attributes: true,
          attributeFilter: ["data-selection-bar"],
          childList: true,
        });
      }
      if (phoneToastLane !== null) {
        mutationObserver.observe(phoneToastLane, {
          subtree: true,
          childList: true,
          attributes: true,
          attributeFilter: ["aria-hidden", "class", "hidden", "style"],
        });
      }
      window.addEventListener("resize", updatePosition);
      updatePosition();
      return () => {
        mutationObserver.disconnect();
        resizeObserver?.disconnect();
        window.removeEventListener("resize", updatePosition);
        notice.style.removeProperty("--lazy-surface-page-bottom");
      };
    }

    if (noticeHost === "viewer") {
      const viewer = noticeTarget.matches(".gallery-viewer")
        ? noticeTarget
        : noticeTarget.closest<HTMLElement>(".gallery-viewer");
      if (viewer === null) return;
      let resizeObserver: ResizeObserver | null = null;
      let observedControls = new Set<HTMLElement>();
      const updatePosition = () => {
        const position = measuredViewerPosition(notice, viewer);
        const nextBottom = position?.bottom ?? "";
        const nextWidth = position?.width ?? "";
        const nextLeft = position?.left ?? "";
        if (notice.style.getPropertyValue("--lazy-surface-viewer-width") !== nextWidth) {
          if (nextWidth === "") notice.style.removeProperty("--lazy-surface-viewer-width");
          else notice.style.setProperty("--lazy-surface-viewer-width", nextWidth);
        }
        if (notice.style.getPropertyValue("--lazy-surface-viewer-left") !== nextLeft) {
          if (nextLeft === "") notice.style.removeProperty("--lazy-surface-viewer-left");
          else notice.style.setProperty("--lazy-surface-viewer-left", nextLeft);
        }
        if (notice.style.getPropertyValue("--lazy-surface-viewer-translate") !== (position === null ? "" : "0px")) {
          if (position === null) notice.style.removeProperty("--lazy-surface-viewer-translate");
          else notice.style.setProperty("--lazy-surface-viewer-translate", "0px");
        }
        if (notice.style.getPropertyValue("--lazy-surface-viewer-bottom") !== nextBottom) {
          if (nextBottom === "") notice.style.removeProperty("--lazy-surface-viewer-bottom");
          else notice.style.setProperty("--lazy-surface-viewer-bottom", nextBottom);
        }
        if (typeof ResizeObserver !== "undefined") {
          resizeObserver ??= new ResizeObserver(updatePosition);
          const nextControls = new Set([notice, ...viewerControls(viewer, notice).map(({ element }) => element)]);
          if (nextControls.size !== observedControls.size
            || Array.from(nextControls).some((control) => !observedControls.has(control))) {
            resizeObserver.disconnect();
            observedControls = nextControls;
            for (const control of observedControls) resizeObserver.observe(control);
          }
        }
      };
      const mutationObserver = new MutationObserver((records) => {
        if (records.some(({ target }) => {
          const element = target instanceof Element ? target : target.parentElement;
          return element?.closest(".lazy-surface-notice") === null;
        })) updatePosition();
      });
      mutationObserver.observe(viewer, {
        subtree: true,
        childList: true,
        attributes: true,
        attributeFilter: ["aria-disabled", "aria-expanded", "class", "data-expanded", "disabled", "hidden", "style"],
      });
      window.addEventListener("resize", updatePosition);
      updatePosition();
      return () => {
        mutationObserver.disconnect();
        resizeObserver?.disconnect();
        window.removeEventListener("resize", updatePosition);
        notice.style.removeProperty("--lazy-surface-viewer-width");
        notice.style.removeProperty("--lazy-surface-viewer-left");
        notice.style.removeProperty("--lazy-surface-viewer-translate");
        notice.style.removeProperty("--lazy-surface-viewer-bottom");
      };
    }
  }, [shown, noticeTarget, noticeHost]);

  return (
    <ReportLazySurfaceFailure.Provider value={reportFailure}>
      <RememberSurfaceOpener.Provider value={rememberOpener}>
        {children}
        {shown && createPortal(
          <div ref={noticeContainer} className="lazy-surface-notice" data-host={noticeHost}>
            <Alert color="yellow" variant="light" role="alert" data-testid="app-updated-notice">
              <Group justify="space-between" align="center" wrap="wrap" gap="sm">
                <Text size="sm">{t("app.updated")}</Text>
                <Group gap="xs">
                  <Button ref={reloadButton} size="compact-sm" onClick={() => location.reload()}>{t("app.reload")}</Button>
                  <Button size="compact-sm" variant="subtle" data-testid="dismiss-app-updated-notice"
                    onClick={closeNotice}>{t("common.close")}</Button>
                </Group>
              </Group>
            </Alert>
          </div>,
          noticeTarget,
        )}
      </RememberSurfaceOpener.Provider>
    </ReportLazySurfaceFailure.Provider>
  );
}

/** Lets Mantine observe the closed-to-open transition after a lazy component has mounted. */
export function OpenAfterMount({ opened, opener, children }: {
  opened: boolean;
  opener?: HTMLElement | null;
  children: (opened: boolean) => ReactNode;
}) {
  const rememberOpener = useContext(RememberSurfaceOpener);
  const [mounted, setMounted] = useState(false);
  useEffect(() => {
    if (!opened) {
      setMounted(false);
      return;
    }
    const target = opener ?? (document.activeElement instanceof HTMLElement ? document.activeElement : null);
    if (target !== null && target !== document.body && target.isConnected) {
      rememberOpener(target);
      target.focus({ preventScroll: true });
    }
    setMounted(true);
  }, [opened, opener, rememberOpener]);
  return children(opened && mounted);
}

/** Suspense frame for a lazy surface; the lazy importer handles recognized chunk-load errors. */
export function LazySurface({ children, onFailure, opener, pending = <span data-lazy-surface-pending aria-hidden="true" /> }: PropsWithChildren<{
  onFailure: () => void;
  opener?: HTMLElement | null;
  pending?: ReactNode;
}>) {
  const reportFailure = useContext(ReportLazySurfaceFailure);
  const rememberOpener = useContext(RememberSurfaceOpener);
  const failed = useRef(false);
  useEffect(() => {
    if (opener !== undefined && opener !== null) rememberOpener(opener);
  }, [opener, rememberOpener]);
  const handleFailure = useCallback(() => {
    if (failed.current) return;
    failed.current = true;
    reportFailure();
    onFailure();
  }, [onFailure, reportFailure]);
  return (
    <HandleLazySurfaceFailure.Provider value={handleFailure}>
      <Suspense fallback={pending}>{children}</Suspense>
    </HandleLazySurfaceFailure.Provider>
  );
}
