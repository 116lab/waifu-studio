import { useCallback, useEffect, useLayoutEffect, useRef, useState, type PropsWithChildren, type ReactNode } from "react";
import { createPortal } from "react-dom";
import type { Job } from "../api/client";
import { Button, CloseButton, Container, Drawer, Paper, Stack, Title } from "@mantine/core";
import {
  GenerationQueueJobsContext,
  GenerationQueueReportContext,
  steadyQueueJobs,
  type GenerationQueueReport,
} from "./GenerationQueueContext";
import {
  CreateDrawerContext,
  OpenCreateDrawerContext,
  RestoreCreateSubmitFocusContext,
  type OpenCreateReason,
} from "./CreateDrawerContext";
import { readCreateOpen, writeCreateOpen } from "./createPanelOpen";
import { BELOW_PANEL_QUERY, useCreateTier } from "./createTier";
import { captureAnchor, restoreAnchor, type GalleryAnchor } from "./galleryAnchor";
import { LazySurface, LazySurfaceNoticeProvider, OpenAfterMount } from "./LazySurface";
import {
  LazyModelsPanel,
  LazyReverseTagsDrawer,
  LazySystemStatus,
  preloadCreatePanelSurfaces,
} from "./lazySurfaces";
import TopBar from "./TopBar";
import type { JobFailureNoticeState } from "./TopBar";
import { useI18n } from "../i18n";
import "./layout.css";

interface LayoutProps extends PropsWithChildren {
  gallery: ReactNode;
  failureNotice?: JobFailureNoticeState | null;
  onDismissFailureNotice?: () => void;
  onViewFailure?: (job: Job) => void;
}

/** What opening the panel puts focus on, once the form is on screen. */
type PanelFocus = "prompt" | "invalid";

export default function Layout({ children, gallery, failureNotice, onDismissFailureNotice, onViewFailure }: LayoutProps) {
  const { t } = useI18n();
  const [systemStatusOpened, setSystemStatusOpened] = useState(false);
  const [modelsOpened, setModelsOpened] = useState(false);
  const [reverseTagsOpened, setReverseTagsOpened] = useState(false);
  const [systemStatusLoaded, setSystemStatusLoaded] = useState(false);
  const [modelsLoaded, setModelsLoaded] = useState(false);
  const [reverseTagsLoaded, setReverseTagsLoaded] = useState(false);
  const systemStatusOpener = useRef<HTMLElement | null>(null);
  const modelsOpener = useRef<HTMLElement | null>(null);
  const reverseTagsOpener = useRef<HTMLElement | null>(null);
  // From 64em the Create form is a panel beside the gallery, open or closed as the viewer left it; below it, a drawer
  // (from the right from 48em, from the bottom below it) that starts closed on every load and is not carried across
  // 64em, as the panel's state is not carried into it. Between 48em and 64em and below 48em it is the same drawer.
  const [panelOpen, setPanelOpen] = useState(readCreateOpen);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [queue, setQueue] = useState<GenerationQueueReport | null>(null);
  // The gallery reads the queue's jobs; a report that changed none of them, as most polls do, keeps
  // the same value, so the gallery does not render again for it.
  const queueJobs = useRef<Job[] | null>(null);
  queueJobs.current = steadyQueueJobs(queueJobs.current, queue?.jobs ?? null);
  const tier = useCreateTier();
  const docked = tier === "panel";
  const isPhone = tier === "phone";
  const dockedRef = useRef(docked);
  dockedRef.current = docked;

  // The form lives in one element that stays in the page and is never rebuilt, so what was typed, the character slots,
  // the tag choices and a pending Regenerate survive closing and opening and a window that crosses 48em or 64em, and a
  // Regenerate can still submit the form, which a form outside the page cannot. The element moves between the panel's
  // column, which is hidden while the panel is closed, and the body of the drawer.
  const [panelHost] = useState(() => {
    const host = document.createElement("div");
    host.className = "studio-create-host";
    return host;
  });
  const [panelSlot, setPanelSlot] = useState<HTMLElement | null>(null);
  const [drawerSlot, setDrawerSlot] = useState<HTMLElement | null>(null);
  const panelRef = useRef<HTMLElement | null>(null);
  const createButton = useRef<HTMLButtonElement | null>(null);
  const createFab = useRef<HTMLButtonElement | null>(null);
  const galleryColumn = useRef<HTMLDivElement | null>(null);
  // What was last in focus in the Create form's surface and the gallery's last place, kept as they happen: by the time the
  // window is seen to cross 64em the page has been rebuilt for the new tier and the stylesheet has changed what scrolls, so
  // neither can be read then. They are taken as the crossing starts and used once the new tier's page is in place.
  const lastFocus = useRef<HTMLElement | null>(null);
  const lastAnchor = useRef<GalleryAnchor | null>(null);
  const crossing = useRef<{ focus: HTMLElement | null; anchor: GalleryAnchor | null } | null>(null);
  // While a crossing's place is being put back the gallery's layout is still settling, and what it scrolls through is not the
  // viewer's own reading, so no place is taken from it.
  const placing = useRef(false);
  const seenDocked = useRef(docked);
  const panelFocus = useRef<PanelFocus | null>(null);
  const returnFocusToCreate = useRef(false);
  const panelShown = docked && panelOpen;

  const restoreCreateSubmitFocus = useCallback((target: HTMLButtonElement | null, viewerMovedFocus: boolean) => {
    if (target === null || target.disabled || !panelShown || viewerMovedFocus) return;
    if (document.activeElement === document.body) target.focus({ preventScroll: true });
  }, [panelShown]);

  function focusPanel(which: PanelFocus) {
    const field = which === "invalid"
      ? panelHost.querySelector<HTMLElement>("form :is(input, textarea, select):invalid")
      : null;
    (field ?? panelHost.querySelector<HTMLElement>("#prompt, form textarea"))?.focus({ preventScroll: true });
  }

  function openPanel(focus: PanelFocus | null) {
    preloadCreatePanelSurfaces();
    if (panelOpen) {
      if (focus !== null) focusPanel(focus);
      return;
    }
    panelFocus.current = focus;
    writeCreateOpen(true);
    setPanelOpen(true);
  }

  function closePanel() {
    returnFocusToCreate.current = true;
    writeCreateOpen(false);
    setPanelOpen(false);
  }

  // The drawer opens for every asker; from 64em the panel does, except for a Regenerate that goes well, which
  // needs nothing from the form and leaves focus where the viewer acted. It answers whether a successful Regenerate
  // is to close what it opened, which only a drawer it found closed is.
  function openCreate(reason?: OpenCreateReason): boolean {
    if (!docked) {
      preloadCreatePanelSurfaces();
      const wasClosed = !drawerOpen;
      setDrawerOpen(true);
      return reason === "regenerate" && wasClosed;
    }
    if (reason !== "regenerate") openPanel(reason === "regenerate-invalid" ? "invalid" : null);
    return false;
  }

  // A submit that began before the window crossed 64em finishes against the tier it is in by then.
  const closeCreateDrawer = useCallback(() => {
    if (!dockedRef.current) setDrawerOpen(false);
  }, []);

  // The panel reads this from context, so it keeps one identity: a new one on every render of the layout, as
  // each report of the queue causes, would render the whole form again.
  const openCreateRef = useRef(openCreate);
  openCreateRef.current = openCreate;
  const openCreateStable = useCallback((reason?: OpenCreateReason) => openCreateRef.current(reason), []);

  function pressCreate() {
    if (panelOpen) focusPanel("prompt");
    else openPanel("prompt");
  }

  function openSystemStatus(opener: HTMLElement) {
    systemStatusOpener.current = opener;
    setSystemStatusLoaded(true);
    setSystemStatusOpened(true);
  }

  function openModels(opener: HTMLElement) {
    modelsOpener.current = opener;
    setModelsLoaded(true);
    setModelsOpened(true);
  }

  function openReverseTags(opener: HTMLElement) {
    reverseTagsOpener.current = opener;
    setReverseTagsLoaded(true);
    setReverseTagsOpened(true);
  }

  // A drawer is not carried across 64em in either direction; across 48em it is the same drawer and stays as it is.
  useEffect(() => setDrawerOpen(false), [docked]);

  // The last focus in the form's surface: the panel, the drawer, and the two Create buttons, the one in the top bar and the
  // fixed one, each of which is in one tier only and is replaced by the other when the window crosses 64em. A press anywhere
  // outside the surface is the viewer's move away from it, and forgets it; the browser's own blur of an element that the tier
  // change takes out of the page is not.
  useEffect(() => {
    const inCreate = (target: EventTarget | null): target is HTMLElement =>
      target instanceof HTMLElement && target.closest('.studio-create-drawer, [data-layout-column="form"], [data-testid="open-create-panel"], [data-testid="open-create-drawer"]') !== null;
    const onFocus = (event: FocusEvent) => { lastFocus.current = inCreate(event.target) ? event.target : null; };
    const onPress = (event: PointerEvent) => { if (!inCreate(event.target)) lastFocus.current = null; };
    document.addEventListener("focus", onFocus, true);
    document.addEventListener("pointerdown", onPress, true);
    return () => {
      document.removeEventListener("focus", onFocus, true);
      document.removeEventListener("pointerdown", onPress, true);
    };
  }, []);

  // The gallery's place: its first tile in view and that tile's distance from the top of what scrolls, which is the column
  // from 64em and the window below it. Only the scroller of the width the stylesheet has now is read, once a frame.
  useEffect(() => {
    const column = galleryColumn.current;
    if (column === null) return;
    const columnScrolls = () => !(window.matchMedia?.(BELOW_PANEL_QUERY).matches ?? false);
    let frame = 0;
    const schedule = (fromColumn: boolean) => () => {
      if (fromColumn !== columnScrolls() || frame !== 0 || placing.current) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        if (fromColumn !== columnScrolls() || placing.current) return;
        lastAnchor.current = captureAnchor(column, fromColumn ? column.getBoundingClientRect().top : 0);
      });
    };
    const onColumn = schedule(true);
    const onWindow = schedule(false);
    column.addEventListener("scroll", onColumn, { passive: true });
    window.addEventListener("scroll", onWindow, { passive: true });
    return () => {
      column.removeEventListener("scroll", onColumn);
      window.removeEventListener("scroll", onWindow);
      cancelAnimationFrame(frame);
    };
  }, []);

  // The window crossed 64em: the gallery's place is put back in what scrolls it now, as the page is laid out and again each
  // time the gallery's content changes size while the tiles take the width the panel left them, which ends a second and a
  // half after, or at the viewer's first wheel, touch, key press or pointer press, whichever is first, so that it never works
  // against them.
  useLayoutEffect(() => {
    if (seenDocked.current === docked) return;
    seenDocked.current = docked;
    crossing.current = { focus: lastFocus.current, anchor: lastAnchor.current };
    const anchor = lastAnchor.current;
    const column = galleryColumn.current;
    if (anchor === null || column === null) return;
    const put = () => {
      if (dockedRef.current !== docked) return;
      if (docked) restoreAnchor(column, anchor, column.getBoundingClientRect().top, delta => { column.scrollTop += delta; });
      else restoreAnchor(column, anchor, 0, delta => window.scrollBy(0, delta));
    };
    put();
    const observer = typeof ResizeObserver === "function" ? new ResizeObserver(put) : null;
    for (const element of [column.querySelector("[data-layout-gallery-content]"), column.querySelector(".gallery-grid")]) {
      if (element !== null) observer?.observe(element);
    }
    const inputs = ["wheel", "touchstart", "keydown", "pointerdown"] as const;
    placing.current = true;
    const stop = () => {
      placing.current = false;
      observer?.disconnect();
      window.clearTimeout(timer);
      for (const type of inputs) window.removeEventListener(type, stop);
    };
    const timer = window.setTimeout(stop, 1500);
    for (const type of inputs) window.addEventListener(type, stop, { passive: true });
    return stop;
  }, [docked]);

  useLayoutEffect(() => {
    const slot = docked ? panelSlot : drawerSlot;
    if (slot === null) return;
    if (panelHost.parentNode !== slot) slot.append(panelHost);
    // The same field, where the new place shows it (an open panel; a drawer is never carried across 64em); otherwise the
    // button that opens the form here.
    const lost = crossing.current?.focus ?? null;
    if (crossing.current !== null) crossing.current.focus = null;
    if (lost !== null) {
      const shown = docked && panelOpen && panelHost.contains(lost) && lost.isConnected;
      (shown ? lost : docked ? createButton.current : createFab.current)?.focus({ preventScroll: true });
    }
    if (docked && panelFocus.current !== null && panelOpen) {
      focusPanel(panelFocus.current);
      panelFocus.current = null;
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- focusPanel reads only the host, which never changes
  }, [docked, panelOpen, panelSlot, drawerSlot, panelHost]);

  // Closing gives focus back to Create. The Close button is gone by then, and so is the focus the viewer had in it.
  useEffect(() => {
    if (panelOpen || !returnFocusToCreate.current) return;
    returnFocusToCreate.current = false;
    if (docked) createButton.current?.focus({ preventScroll: true });
  }, [panelOpen, docked]);

  // Escape closes the panel, or the drawer, when it is pressed inside it and nothing opened from the form is open. A drawer
  // opened from the form has the focus itself; a list, a popover or a menu opened from a control in it leaves the focus on
  // that control, which says it has one open, and that one takes the Escape. The Create drawer leaves Escape to this, as
  // Mantine's listener is on the window and would close it together with an overlay opened from the form. Pressed anywhere
  // else it is left alone.
  const createShown = docked ? panelOpen : drawerOpen;
  useEffect(() => {
    if (!createShown) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.isComposing || event.keyCode === 229) return;
      const target = event.target;
      if (!(target instanceof Element)) return;
      const inside = docked
        ? panelRef.current?.contains(target) ?? false
        : target.closest(".studio-create-drawer") !== null || target === document.body;
      if (!inside) return;
      const openSurface = systemStatusOpened || modelsOpened || reverseTagsOpened || Array.from(document.querySelectorAll<HTMLElement>(
        '[aria-expanded="true"][aria-haspopup], [role="menu"], [role="listbox"], [role="dialog"]',
      )).some((surface) => surface.getClientRects().length > 0 && surface.closest(".studio-create-drawer") === null);
      if (openSurface || target.closest('[role="menu"], [role="listbox"]') !== null) return;
      if (target.getAttribute("data-mantine-stop-propagation") === "true") return;
      if (target.getAttribute("aria-expanded") === "true" && target.hasAttribute("aria-haspopup")) return;
      if (docked) closePanel();
      else setDrawerOpen(false);
    };
    window.addEventListener("keydown", onKeyDown, { capture: true });
    return () => window.removeEventListener("keydown", onKeyDown, { capture: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- closePanel reads only refs and setters
  }, [createShown, docked, systemStatusOpened, modelsOpened, reverseTagsOpened]);

  const form = (
    <RestoreCreateSubmitFocusContext.Provider value={restoreCreateSubmitFocus}>
      <CreateDrawerContext.Provider value={closeCreateDrawer}>
        <OpenCreateDrawerContext.Provider value={openCreateStable}>
          {children}
        </OpenCreateDrawerContext.Provider>
      </CreateDrawerContext.Provider>
    </RestoreCreateSubmitFocusContext.Provider>
  );

  const panelHeader = (
    <div className="studio-create-panel__header">
      <Title order={2} className="studio-create-panel__title">{t("layout.createTitle")}</Title>
      <CloseButton aria-label={t("common.close")} data-testid="create-panel-close" onClick={closePanel} />
    </div>
  );

  return (
    <LazySurfaceNoticeProvider>
    <div className="studio-shell">
      <TopBar
        queue={queue}
        compact={isPhone}
        failureNotice={failureNotice ?? null}
        onDismissFailureNotice={onDismissFailureNotice}
        onViewFailure={onViewFailure}
        onOpenModels={openModels}
        onOpenSystem={openSystemStatus}
        onOpenReverseTags={openReverseTags}
        create={docked ? { ref: createButton, onPress: pressCreate } : undefined}
      />
      <Container component="main" fluid px={{ base: "md", md: "xl" }} py="md" className="studio-layout">
        <GenerationQueueReportContext.Provider value={setQueue}>
          <GenerationQueueJobsContext.Provider value={queueJobs.current}>
            {/* One tree at every width: the gallery's column is the same element in the same place whether or not the panel is
                docked, so crossing 64em keeps the gallery's view, search, selection and open viewer. Only the panel's
                section is added after it, and the stylesheet lays the column out for the width. */}
            <div className="studio-grid" data-docked={docked} data-open={panelShown}>
              <div ref={galleryColumn} data-layout-column="gallery" className="studio-gallery-column">
                <Stack gap="sm" h="100%">
                  <div data-layout-gallery-content>{gallery}</div>
                </Stack>
              </div>
              {/* Hidden, not removed, while closed: the form stays in the page, so a Regenerate can still submit it. */}
              {docked && (
                <section ref={panelRef} data-layout-column="form" className="studio-form-column" aria-label={t("layout.createTitle")} hidden={!panelOpen}>
                  <Paper withBorder shadow="sm" radius="lg" className="studio-form-paper">
                    <div className="studio-create-column">
                      {panelHeader}
                      <div ref={setPanelSlot} className="studio-create-slot" />
                    </div>
                  </Paper>
                </section>
              )}
            </div>

            {createPortal(form, panelHost)}

            {!docked && (
              <>
                <Button
                  className="studio-create-button"
                  size="md"
                  ref={createFab}
                  onClick={() => setDrawerOpen(true)}
                  aria-expanded={drawerOpen}
                  data-testid="open-create-drawer"
                >
                  {t("layout.create")}
                </Button>
                {/* Built from its parts, its header holding only the title, which names the dialog, and Close. */}
                <Drawer.Root
                  opened={drawerOpen}
                  onClose={() => setDrawerOpen(false)}
                  // Escape is handled with the panel's (above), so one pressed in an overlay the form opened closes that
                  // overlay alone: Mantine's own listener is on the window and would close this drawer with it.
                  closeOnEscape={false}
                  position={isPhone ? "bottom" : "right"}
                  size={isPhone ? "92dvh" : 400}
                  keepMounted
                  keepMountedMode="display-none"
                  className="studio-create-drawer"
                  // One under the other drawers and dialogs (200), which the form opens and which are in the page before this
                  // drawer is, since the form is: they must stand above it whatever the order of their elements.
                  zIndex={199}
                  data-tier={tier}
                  data-testid="create-drawer"
                >
                  <Drawer.Overlay />
                  <Drawer.Content>
                    <Drawer.Header>
                      <Drawer.Title>{t("layout.createTitle")}</Drawer.Title>
                      {/* Opening focuses Close. */}
                      <Drawer.CloseButton aria-label={t("common.close")} data-autofocus />
                    </Drawer.Header>
                    <Drawer.Body><div ref={setDrawerSlot} className="studio-create-slot" /></Drawer.Body>
                  </Drawer.Content>
                </Drawer.Root>
              </>
            )}
          </GenerationQueueJobsContext.Provider>
        </GenerationQueueReportContext.Provider>
      </Container>

      {systemStatusLoaded && <LazySurface onFailure={() => { setSystemStatusOpened(false); setSystemStatusLoaded(false); }}><OpenAfterMount opened={systemStatusOpened} opener={systemStatusOpener.current}>{opened =>
        <LazySystemStatus opened={opened} onClose={() => setSystemStatusOpened(false)} onOpenModels={openModels} />
      }</OpenAfterMount></LazySurface>}
      {modelsLoaded && <LazySurface onFailure={() => { setModelsOpened(false); setModelsLoaded(false); }}><OpenAfterMount opened={modelsOpened} opener={modelsOpener.current}>{opened =>
        <LazyModelsPanel opened={opened} onClose={() => setModelsOpened(false)} />
      }</OpenAfterMount></LazySurface>}
      {reverseTagsLoaded && <LazySurface onFailure={() => { setReverseTagsOpened(false); setReverseTagsLoaded(false); }}><OpenAfterMount opened={reverseTagsOpened} opener={reverseTagsOpener.current}>{opened =>
        <LazyReverseTagsDrawer opened={opened} onClose={() => setReverseTagsOpened(false)} />
      }</OpenAfterMount></LazySurface>}
    </div>
    </LazySurfaceNoticeProvider>
  );
}
