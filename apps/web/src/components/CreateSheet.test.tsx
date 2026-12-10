import { act, useContext, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { CreateJobRequest, Job, Preset } from "../api/client";
import App, { clearConsumedRequest } from "../App";
import { LOCALE_STORAGE_KEY } from "../i18n";
import { makeJob, makeJobImage } from "../test-factories";
import { AppProviders } from "../theme";
import { CREATE_OPEN_KEY, LEGACY_CREATE_PINNED_KEY, readCreateOpen } from "./shell/createPanelOpen";
import { OpenCreateDrawerContext } from "./CreateDrawerContext";
import GeneratePanel from "./GeneratePanel";
import { QueueProvider } from "./queue/QueueProvider";
import type { TagsToAdd } from "./jobs/CreateRequestsContext";
import Layout from "./shell/Layout";
import layoutCss from "./shell/layout.css?raw";

vi.mock("../seed", () => ({ randomSeed: vi.fn(() => 0) }));

Object.defineProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT", { configurable: true, value: true });

const PRESET: Preset = {
  default: true, img2img: null, inpaint: null, license: "MIT", loras: [], model: "fixture.safetensors",
  name: "anime", negative_tags: [], params: { cfg: 7, height: 512, steps: 25, width: 512 },
  size: { width: { default: 512, min: 64, max: 2048 }, height: { default: 512, min: 64, max: 2048 } },
  rating: {}, source_url: "https://example.test/fixture", style_tags: [], workflow: "txt2img",
};
const RETOUCH_PRESET: Preset = {
  ...PRESET,
  inpaint: { workflow: "inpaint", denoise: { default: 0.65, min: 0.2, max: 0.8 }, params: { cfg: 7, steps: 25 } },
};

const FINISHED: Job = makeJob({
  id: "made-1", state: "succeeded", workflow: "txt2img", preset: "anime",
  images: [makeJobImage(0, { url: "/jobs/made-1/images/0" })],
  inputs: { prompt: "1girl, silver hair", negative_prompt: "", steps: 25, cfg: 7, width: 512, height: 512, seed: 7, loras: [] },
  settings: {
    version: 2, prompt: "1girl, silver hair", negative_prompt: "", style_tags: [], negative_tags: [],
    tag_groups: [], rating: null, characters: [],
  },
});

let root: Root | undefined;
let container: HTMLDivElement | undefined;
let posted: unknown[] = [];
/** The status the api answers a job's POST with; 201 creates it. */
let postStatus = 201;
let postGate: Promise<void> | null = null;

afterEach(async () => {
  vi.useRealTimers();
  if (root) await act(async () => root!.unmount());
  root = undefined;
  container?.remove();
  container = undefined;
  document.body.removeAttribute("tabindex");
  posted = [];
  postStatus = 201;
  postGate = null;
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function response(body: unknown, status = 200): Response {
  return { ok: status >= 200 && status < 300, status, json: async () => body } as Response;
}

function holdPost(): () => void {
  let release!: () => void;
  postGate = new Promise<void>((resolve) => { release = resolve; });
  return release;
}

/** From 64em the form is in the panel beside the gallery; a tablet, from 48em, and a phone are below it. */
type Width = "panel" | "tablet" | "phone";
let width: Width = "panel";
let widthListeners: Array<{ media: string; listener: (event: { matches: boolean }) => void }> = [];
const matchesWidth = (media: string) =>
  (media.includes("max-width: 63.999em") && width !== "panel") || (media.includes("max-width: 47.999em") && width === "phone");

function useWidth(next: boolean | Width): void {
  width = next === true ? "phone" : next === false ? "panel" : next;
  widthListeners = [];
  vi.stubGlobal("matchMedia", ((media: string) => ({
    get matches() { return matchesWidth(media); },
    media, onchange: null, addListener: () => undefined, removeListener: () => undefined,
    addEventListener: (_type: string, listener: (event: { matches: boolean }) => void) => { widthListeners.push({ media, listener }); },
    removeEventListener: (_type: string, listener: unknown) => { widthListeners = widthListeners.filter(entry => entry.listener !== listener); },
    dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia);
}

/** The window is resized to a tier, as a browser tells the page. */
async function resizeWindow(next: Width): Promise<void> {
  width = next;
  await act(async () => { for (const { media, listener } of widthListeners) listener({ matches: matchesWidth(media) }); });
  await flush();
}

/** The window is narrowed below 48em. */
async function narrowWindow(): Promise<void> {
  await resizeWindow("phone");
}

async function flush(): Promise<void> {
  await act(async () => { for (let index = 0; index < 10; index += 1) await Promise.resolve(); });
}

function stubApi(jobs: Job[], active: Job[], preset: Preset = PRESET, recordPostedJobs = false): void {
  vi.stubGlobal("fetch", ((input: RequestInfo | URL, init?: RequestInit) => {
    const path = new URL(String(input), "http://api.test").pathname;
    if (init?.method === "POST" && path.endsWith("/jobs")) {
      const request = JSON.parse(String(init.body)) as CreateJobRequest;
      posted.push(request);
      if (postStatus !== 201) return Promise.resolve(response({ detail: "queue is full" }, postStatus));
      const created = makeJob({
        id: `new-${posted.length}`, state: "queued", workflow: request.workflow,
        preset: request.preset ?? null, inputs: request.inputs ?? {}, settings: request.settings ?? null,
      });
      if (recordPostedJobs) jobs.unshift(created);
      const answer = response(created, 201);
      return postGate === null ? Promise.resolve(answer) : postGate.then(() => answer);
    }
    if (path.endsWith("/presets")) return Promise.resolve(response([preset]));
    if (path.endsWith("/jobs/trash/summary")) return Promise.resolve(response({ count: 0, retention_days: 30 }));
    if (path.endsWith("/jobs")) return Promise.resolve(response(new URL(String(input), "http://api.test").searchParams.get("active") === "true" ? active : jobs));
    if (path.endsWith("/characters") || path.endsWith("/albums")) return Promise.resolve(response([]));
    return Promise.resolve(response({ detail: "unexpected request" }, 404));
  }) satisfies typeof fetch);
}

/** What the viewer's browser holds for the panel: nothing, the panel's own choice, the pin it replaced, or storage that refuses to be read. */
type Stored = null | boolean | "legacy-pinned" | "legacy-unpinned" | "blocked";

async function render({ open, jobs = [], active = [], compact = false, tier, preset = PRESET, recordPostedJobs = false }: {
  open: Stored;
  jobs?: Job[];
  active?: Job[];
  compact?: boolean;
  tier?: Width;
  preset?: Preset;
  recordPostedJobs?: boolean;
}): Promise<void> {
  useWidth(tier ?? compact);
  stubApi(jobs, active, preset, recordPostedJobs);
  if (open === "blocked") vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => { throw new Error("blocked"); });
  else if (open === "legacy-pinned") window.localStorage.setItem(LEGACY_CREATE_PINNED_KEY, "true");
  else if (open === "legacy-unpinned") window.localStorage.setItem(LEGACY_CREATE_PINNED_KEY, "false");
  else if (open !== null) window.localStorage.setItem(CREATE_OPEN_KEY, String(open));
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  await act(async () => root!.render(<AppProviders><App initialView="all" /></AppProviders>));
  await flush();
}

function main(): HTMLElement {
  return document.querySelector<HTMLElement>("main.studio-layout")!;
}

function createButton(): HTMLButtonElement {
  return document.querySelector<HTMLButtonElement>('[data-testid="open-create-panel"]')!;
}

function panel(): HTMLElement | null {
  return document.querySelector<HTMLElement>('[data-layout-column="form"]');
}

function prompt(): HTMLTextAreaElement {
  return document.querySelector<HTMLTextAreaElement>("#prompt")!;
}

function type(field: HTMLTextAreaElement, value: string): void {
  Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set?.call(field, value);
  field.dispatchEvent(new Event("input", { bubbles: true }));
}

function typeInput(field: HTMLInputElement, value: string): void {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(field, value);
  field.dispatchEvent(new Event("input", { bubbles: true }));
}

/** Whether the panel is on screen: its column is there and not hidden. */
function panelIsOpen(): boolean {
  const column = panel();
  return column !== null && !column.hidden;
}

async function openPanel(): Promise<HTMLElement> {
  createButton().focus();
  await act(async () => createButton().click());
  expect(panelIsOpen()).toBe(true);
  return panel()!;
}

async function pressEscape(from: Element): Promise<void> {
  await act(async () => { from.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true })); });
}

function buttonNamed(scope: ParentNode, name: string): HTMLButtonElement {
  const found = Array.from(scope.querySelectorAll<HTMLButtonElement>("button")).find(button =>
    (button.getAttribute("aria-label") ?? button.textContent?.trim()) === name);
  if (found === undefined) throw new Error(`Expected a ${name} button`);
  return found;
}

function closeButton(): HTMLButtonElement {
  return buttonNamed(panel()!, "Close");
}

async function openViewer(): Promise<HTMLElement> {
  await act(async () => document.querySelector<HTMLButtonElement>('button.gallery-tile-action[aria-label^="made-1 succeeded, "]')!.click());
  await flush();
  await vi.waitFor(() => expect(Array.from(document.body.querySelectorAll<HTMLElement>('[role="dialog"]')).some(dialog => dialog.textContent?.includes("Image viewer"))).toBe(true));
  return Array.from(document.body.querySelectorAll<HTMLElement>('[role="dialog"]')).find(dialog => dialog.textContent?.includes("Image viewer"))!;
}

async function regenerateFromMenu(): Promise<HTMLButtonElement> {
  const more = document.querySelector<HTMLButtonElement>('button[aria-label="More actions for job made-1"]')!;
  await act(async () => { more.focus(); more.click(); });
  await flush();
  const entry = Array.from(document.body.querySelectorAll<HTMLElement>('[role="menuitem"]')).find(item => item.textContent?.trim() === "Regenerate")!;
  await act(async () => entry.click());
  await flush();
  await flush();
  return more;
}

describe("Create panel", () => {
  it("preserves a newer one-shot request when an earlier request is consumed", async () => {
    const first = { id: "first" };
    const newer = { id: "newer" };
    function Probe() {
      const [request, setRequest] = useState<{ id: string } | null>(first);
      return <button data-testid="consume-old-request" onClick={() => {
        setRequest(newer);
        clearConsumedRequest(setRequest, first);
      }}>{request?.id ?? "cleared"}</button>;
    }
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
    await act(async () => root!.render(<Probe />));
    await act(async () => document.querySelector<HTMLButtonElement>('[data-testid="consume-old-request"]')!.click());
    expect(document.querySelector('[data-testid="consume-old-request"]')?.textContent).toBe("newer");
  });

  it("starts closed for a viewer who has not chosen, and Create opens it beside the gallery with focus on the prompt", async () => {
    await render({ open: null });
    expect(readCreateOpen()).toBe(false);
    expect(createButton().textContent).toBe("Create");
    expect(panelIsOpen()).toBe(false);
    expect(document.querySelector(".studio-grid")?.getAttribute("data-open")).toBe("false");
    expect(document.querySelector('[data-testid="open-create-drawer"]')).toBeNull();

    const region = await openPanel();
    // The panel is part of the page: a labelled region with the gallery in the room left, no dialog and no overlay.
    expect(region.tagName).toBe("SECTION");
    expect(region.getAttribute("aria-label")).toBe("Create image");
    expect(region.querySelector("h2")?.textContent).toBe("Create image");
    expect(region.querySelector("form")?.querySelector("h2")).toBeNull();
    expect(region.contains(prompt())).toBe(true);
    expect(document.activeElement).toBe(prompt());
    expect(main().hasAttribute("inert")).toBe(false);
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    expect(document.body.querySelector(".mantine-Drawer-overlay")).toBeNull();
    expect(document.querySelector(".studio-grid")?.getAttribute("data-open")).toBe("true");
    expect(layoutCss).toMatch(/:root\s*\{[^}]*--studio-create-width:\s*clamp\(360px,\s*calc\(50vw\s*-\s*152px\),\s*440px\);/);
    expect(layoutCss).toMatch(/\.studio-grid\[data-open="true"\]\s*\{[^}]*var\(--studio-create-width\)/);
  });

  it("moves focus to the prompt when Create is pressed while the panel is open, and does not close it", async () => {
    await render({ open: true });
    expect(panelIsOpen()).toBe(true);
    expect(document.activeElement).not.toBe(prompt());
    await act(async () => createButton().click());
    expect(document.activeElement).toBe(prompt());
    await act(async () => createButton().click());
    expect(panelIsOpen()).toBe(true);
    expect(document.activeElement).toBe(prompt());
  });

  it("keeps what was typed when the panel closes and opens again, since the form is never rebuilt", async () => {
    await render({ open: false });
    await openPanel();
    const field = prompt();
    await act(async () => type(field, "a little witch"));
    await act(async () => closeButton().click());
    expect(panelIsOpen()).toBe(false);
    await openPanel();
    expect(prompt()).toBe(field);
    expect(prompt().value).toBe("a little witch");
  });

  it("keeps the form in the page while the panel is closed, so the gallery has the whole width and a Regenerate can submit it", async () => {
    await render({ open: null });
    expect(panel()?.hidden).toBe(true);
    expect(panel()?.contains(prompt())).toBe(true);
    expect(prompt().form?.isConnected).toBe(true);
  });

  it("remembers whether the panel is open, with a pin from before counting as open", async () => {
    await render({ open: null });
    await openPanel();
    expect(window.localStorage.getItem(CREATE_OPEN_KEY)).toBe("true");
    await act(async () => closeButton().click());
    expect(window.localStorage.getItem(CREATE_OPEN_KEY)).toBe("false");
    await openPanel();

    // A reload keeps it.
    await act(async () => root!.unmount());
    root = createRoot(container!);
    await act(async () => root!.render(<AppProviders><App initialView="all" /></AppProviders>));
    await flush();
    expect(panelIsOpen()).toBe(true);
    await act(async () => closeButton().click());
    await act(async () => root!.unmount());
    root = createRoot(container!);
    await act(async () => root!.render(<AppProviders><App initialView="all" /></AppProviders>));
    await flush();
    expect(panelIsOpen()).toBe(false);
  });

  it("opens for a viewer who had pinned the old panel and never chose again, and the new choice wins over the old pin", async () => {
    await render({ open: "legacy-pinned" });
    expect(readCreateOpen()).toBe(true);
    expect(panelIsOpen()).toBe(true);
    await act(async () => root!.unmount());
    root = undefined;
    container!.remove();
    window.localStorage.clear();
    window.localStorage.setItem(LEGACY_CREATE_PINNED_KEY, "true");
    window.localStorage.setItem(CREATE_OPEN_KEY, "false");
    await render({ open: false });
    expect(readCreateOpen()).toBe(false);
    expect(panelIsOpen()).toBe(false);
    await act(async () => root!.unmount());
    root = undefined;
    container!.remove();
    window.localStorage.clear();
    await render({ open: "legacy-unpinned" });
    expect(panelIsOpen()).toBe(false);
  });

  it("starts closed and still opens and closes for the session when storage is blocked", async () => {
    await render({ open: "blocked" });
    expect(panelIsOpen()).toBe(false);
    expect(readCreateOpen()).toBe(false);
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new Error("blocked"); });
    await openPanel();
    expect(panelIsOpen()).toBe(true);
    await act(async () => closeButton().click());
    expect(panelIsOpen()).toBe(false);
  });

  it("closes by Close and by Escape inside the panel, and gives focus back to Create", async () => {
    await render({ open: false });
    await openPanel();
    await act(async () => closeButton().click());
    expect(panelIsOpen()).toBe(false);
    expect(document.activeElement).toBe(createButton());

    await openPanel();
    await pressEscape(prompt());
    expect(panelIsOpen()).toBe(false);
    expect(document.activeElement).toBe(createButton());
  });

  it("is not closed by Escape from the page, the top bar or the gallery, nor by a press on the gallery", async () => {
    await render({ open: true, jobs: [FINISHED] });
    await pressEscape(document.body);
    await pressEscape(createButton());
    await pressEscape(document.querySelector<HTMLElement>('[data-layout-column="gallery"]')!);
    await act(async () => document.querySelector<HTMLElement>('[data-layout-column="gallery"]')!.click());
    expect(panelIsOpen()).toBe(true);
    expect(window.localStorage.getItem(CREATE_OPEN_KEY)).not.toBe("false");
  });

  it("leaves the gallery usable while the panel is open: not inert, no overlay, and a tile still opens", async () => {
    await render({ open: true, jobs: [FINISHED] });
    expect(main().hasAttribute("inert")).toBe(false);
    expect(main().closest("[inert]")).toBeNull();
    expect(document.body.querySelector(".mantine-Drawer-overlay")).toBeNull();
    const viewer = await openViewer();
    expect(viewer).toBeDefined();
    expect(panelIsOpen()).toBe(true);
  });

  it("is not closed by Escape while a top bar drawer is open", async () => {
    await render({ open: true });
    await act(async () => buttonNamed(document.body, "System").click());
    await vi.waitFor(() => expect(Array.from(document.body.querySelectorAll<HTMLElement>('[role="dialog"]')).some(dialog => dialog.textContent?.includes("System status"))).toBe(true));
    const drawer = Array.from(document.body.querySelectorAll<HTMLElement>('[role="dialog"]'))
      .find(dialog => dialog.textContent?.includes("System status"));
    expect(drawer).toBeDefined();
    await flush();
    await pressEscape(prompt());
    expect(panelIsOpen()).toBe(true);
    expect(drawer?.textContent).toContain("System status");
  });

  it("is not closed by the Escape of a drawer opened from the form", async () => {
    await render({ open: true });
    await act(async () => document.querySelector<HTMLButtonElement>('[data-testid="btn-open-character-drawer"]')!.click());
    await flush();
    await vi.waitFor(() => expect(Array.from(document.body.querySelectorAll<HTMLElement>('[role="dialog"]')).some(dialog => dialog.textContent?.includes("Character"))).toBe(true));
    const inner = Array.from(document.body.querySelectorAll<HTMLElement>('[role="dialog"]')).find(dialog => dialog.textContent?.includes("Character"));
    expect(inner).toBeDefined();
    await pressEscape(inner!.querySelector("button, input, [tabindex]") ?? inner!);
    expect(panelIsOpen()).toBe(true);
  });

  it("leaves Escape to a list or a popover opened from a control in the panel, which closes alone", async () => {
    await render({ open: true });
    // Mantine marks a control whose open list or menu has the Escape; the panel leaves it alone.
    prompt().setAttribute("data-mantine-stop-propagation", "true");
    await pressEscape(prompt());
    expect(panelIsOpen()).toBe(true);
    prompt().removeAttribute("data-mantine-stop-propagation");
    // The preset list, opened by focusing its field, which says it has the list open.
    const field = document.querySelector<HTMLInputElement>("#preset")!;
    await act(async () => field.focus());
    await flush();
    expect(field.getAttribute("aria-expanded")).toBe("true");
    await pressEscape(field);
    expect(panelIsOpen()).toBe(true);
    await act(async () => field.blur());
    // The preset information popover, whose button keeps the focus and says it has the popover open.
    const info = document.querySelector<HTMLButtonElement>('[data-testid="preset-info-button"]')!;
    await act(async () => info.click());
    await vi.waitFor(() => expect(document.querySelector('[data-testid="preset-info-popover"]')).not.toBeNull());
    expect(info.getAttribute("aria-expanded")).toBe("true");
    await pressEscape(info);
    expect(panelIsOpen()).toBe(true);
    // The popover closed on that Escape, so the next one closes the panel.
    await vi.waitFor(() => expect(info.getAttribute("aria-expanded")).toBe("false"));
    await pressEscape(info);
    expect(panelIsOpen()).toBe(false);
  });

  it("ignores the IME composition-ending Escape with keyCode 229", async () => {
    await render({ open: true });
    const event = new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true });
    Object.defineProperty(event, "keyCode", { value: 229 });
    expect(event.isComposing).toBe(false);
    await act(async () => prompt().dispatchEvent(event));
    expect(panelIsOpen()).toBe(true);
  });

  it("keeps the form running while the panel has never been opened, so the badge counts an active job", async () => {
    const running = makeJob({ id: "run-1", state: "running", preset: "anime", inputs: { prompt: "1girl" } });
    await render({ open: null, jobs: [running], active: [running] });
    expect(panelIsOpen()).toBe(false);
    expect(document.querySelector('[data-testid="queue-badge"]')?.textContent).toBe("1");
  });

  it("opens for Reuse settings and for Use as source image from the viewer", async () => {
    await render({ open: null, jobs: [FINISHED] });
    expect(panelIsOpen()).toBe(false);
    for (const label of ["Reuse settings", "Use as source image (image 1)"]) {
      const viewer = await openViewer();
      await act(async () => buttonNamed(viewer, label).click());
      await flush();
      await vi.waitFor(() => expect(panelIsOpen()).toBe(true));
      if (label === "Reuse settings") expect(prompt().value).toBe("1girl, silver hair");
      await act(async () => closeButton().click());
      expect(panelIsOpen()).toBe(false);
      expect(document.activeElement).toBe(createButton());
    }
  });

  it("opens for Retouch from the viewer, with the mask editor above it", async () => {
    await render({ open: null, jobs: [FINISHED], preset: RETOUCH_PRESET });
    const viewer = await openViewer();
    await act(async () => buttonNamed(viewer, "Retouch image 1").click());
    await flush();
    await vi.waitFor(() => expect(Array.from(document.body.querySelectorAll<HTMLElement>('[role="dialog"]')).some(dialog => dialog.textContent?.includes("Paint mask"))).toBe(true));
    const editor = Array.from(document.body.querySelectorAll<HTMLElement>('[role="dialog"]'))
      .find(dialog => dialog.textContent?.includes("Paint mask"))!;
    expect(editor).toBeDefined();
    expect(panelIsOpen()).toBe(true);
    await act(async () => buttonNamed(editor, "Close").click());
    await vi.waitFor(() => expect(editor.isConnected).toBe(false));
    expect(panelIsOpen()).toBe(true);
  });

  it("asks for no drawer while the panel is open, so a window narrowed below 64em does not open a drawer unasked", async () => {
    function Asker() {
      const open = useContext(OpenCreateDrawerContext);
      return <button type="button" data-testid="asker" onClick={() => open()}>ask</button>;
    }
    useWidth(false);
    stubApi([], []);
    window.localStorage.setItem(CREATE_OPEN_KEY, "true");
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
    await act(async () => root!.render(<AppProviders><Layout gallery={<div />}><Asker /></Layout></AppProviders>));
    await flush();
    await act(async () => document.querySelector<HTMLButtonElement>('[data-testid="asker"]')!.click());
    await narrowWindow();
    expect(document.querySelector('[data-testid="open-create-drawer"]')!.getAttribute("aria-expanded")).toBe("false");
    // Asked for below 64em, the drawer opens.
    await act(async () => document.querySelector<HTMLButtonElement>('[data-testid="asker"]')!.click());
    expect(document.querySelector('[data-testid="open-create-drawer"]')!.getAttribute("aria-expanded")).toBe("true");
  });

  it("an Add tags request fills the prompt without opening the drawer below 64em or the panel from it", async () => {
    function Host() {
      const [request, setRequest] = useState<TagsToAdd | null>(null);
      return (
        <QueueProvider>
          <Layout gallery={<button type="button" data-testid="add-tags" onClick={() => setRequest({ field: "prompt", tags: ["smile"] })}>add</button>}>
            <GeneratePanel addTags={request} onAddTagsConsumed={(consumed) => clearConsumedRequest(setRequest, consumed)} />
          </Layout>
        </QueueProvider>
      );
    }
    for (const tier of ["phone", "tablet", "panel"] as const) {
      useWidth(tier);
      stubApi([], []);
      window.localStorage.setItem(CREATE_OPEN_KEY, "false");
      container = document.createElement("div");
      document.body.append(container);
      root = createRoot(container);
      await act(async () => root!.render(<AppProviders><Host /></AppProviders>));
      await flush();
      const before = prompt().value;
      await act(async () => document.querySelector<HTMLButtonElement>('[data-testid="add-tags"]')!.click());
      await flush();
      expect(prompt().value).toBe(`${before}, smile`);
      if (tier === "panel") expect(panelIsOpen()).toBe(false);
      else expect(document.querySelector('[data-testid="open-create-drawer"]')!.getAttribute("aria-expanded")).toBe("false");
      await act(async () => root!.unmount());
      container.remove();
      root = undefined;
      window.localStorage.clear();
    }
  });

  it("keeps the remembered state across a narrow window: widening again finds the panel as it was left", async () => {
    await render({ open: true });
    await narrowWindow();
    expect(document.querySelector('[data-testid="open-create-drawer"]')!.getAttribute("aria-expanded")).toBe("false");
    expect(window.localStorage.getItem(CREATE_OPEN_KEY)).toBe("true");
    await resizeWindow("panel");
    expect(panelIsOpen()).toBe(true);
  });

  it("Regenerate opens no panel, posts, and leaves focus on the control the viewer used", async () => {
    await render({ open: null, jobs: [FINISHED] });
    const more = await regenerateFromMenu();
    expect(posted).toHaveLength(1);
    expect(panelIsOpen()).toBe(false);
    await vi.waitFor(() => expect(document.activeElement).toBe(more));
  });

  it("a successful Regenerate does not close a panel it did not open", async () => {
    await render({ open: true, jobs: [FINISHED] });
    await regenerateFromMenu();
    expect(posted).toHaveLength(1);
    expect(panelIsOpen()).toBe(true);
  });

  it("Regenerate leaves a phone drawer open when the viewer opened it", async () => {
    await render({ open: false, compact: true, jobs: [FINISHED] });
    const viewer = await openViewer();
    await act(async () => viewer.querySelector<HTMLButtonElement>(".gallery-viewer__handle")!.click());
    await flush();
    const drawerButton = document.querySelector<HTMLButtonElement>('[data-testid="open-create-drawer"]')!;
    await act(async () => drawerButton.click());
    await flush();
    expect(drawerButton.getAttribute("aria-expanded")).toBe("true");

    const releasePost = holdPost();
    await act(async () => { await buttonNamed(viewer, "Regenerate").click(); await flush(); });
    expect(posted).toHaveLength(1);
    expect(drawerButton.getAttribute("aria-expanded")).toBe("true");
    await act(async () => { releasePost(); await flush(); });
    await vi.waitFor(() => expect(drawerButton.getAttribute("aria-expanded")).toBe("true"));
  });

  it("a Regenerate that opened the phone drawer closes it once it has gone through", async () => {
    await render({ open: false, compact: true, jobs: [FINISHED] });
    const viewer = await openViewer();
    await act(async () => viewer.querySelector<HTMLButtonElement>(".gallery-viewer__handle")!.click());
    await flush();
    await act(async () => { await buttonNamed(viewer, "Regenerate").click(); await flush(); });
    await flush();
    expect(posted).toHaveLength(1);
    expect(document.querySelector('[data-testid="open-create-drawer"]')!.getAttribute("aria-expanded")).toBe("false");
  });

  it("does not replay a consumed Regenerate when the window crosses 64em", async () => {
    await render({ open: null, jobs: [FINISHED] });
    await regenerateFromMenu();
    expect(posted).toHaveLength(1);
    await narrowWindow();
    expect(document.querySelector<HTMLButtonElement>('[data-testid="open-create-drawer"]')?.getAttribute("aria-expanded")).toBe("false");
    expect(posted).toHaveLength(1);
  });

  it("does not reapply consumed Reuse settings into a drawer after the window crosses 64em", async () => {
    await render({ open: true, jobs: [FINISHED] });
    const viewer = await openViewer();
    await act(async () => buttonNamed(viewer, "Reuse settings").click());
    await flush();
    expect(prompt().value).toBe("1girl, silver hair");
    await narrowWindow();
    expect(document.querySelector<HTMLButtonElement>('[data-testid="open-create-drawer"]')?.getAttribute("aria-expanded")).toBe("false");
  });

  it("does not reapply a consumed Use as source image into a drawer after the window crosses 64em", async () => {
    await render({ open: true, jobs: [FINISHED] });
    const viewer = await openViewer();
    await act(async () => buttonNamed(viewer, "Use as source image (image 1)").click());
    await flush();
    await narrowWindow();
    expect(document.querySelector<HTMLButtonElement>('[data-testid="open-create-drawer"]')?.getAttribute("aria-expanded")).toBe("false");
  });

  it("does not replay viewer Retouch into a drawer after the window crosses 64em", async () => {
    await render({ open: true, jobs: [FINISHED], preset: RETOUCH_PRESET });
    const viewer = await openViewer();
    await act(async () => buttonNamed(viewer, "Retouch image 1").click());
    await flush();
    const editor = Array.from(document.body.querySelectorAll<HTMLElement>('[role="dialog"]'))
      .find(dialog => dialog.textContent?.includes("Paint mask"))!;
    await vi.waitFor(() => expect(editor.contains(document.activeElement)).toBe(true));
    await act(async () => buttonNamed(editor, "Close").click());
    await vi.waitFor(() => expect(editor.contains(document.activeElement)).toBe(false));
    await narrowWindow();
    expect(document.querySelector<HTMLButtonElement>('[data-testid="open-create-drawer"]')?.getAttribute("aria-expanded")).toBe("false");
    expect(editor.contains(document.activeElement)).toBe(false);
  });

  it("a Regenerate whose request fails opens the panel, where its error is, and a failed Generate leaves the panel open", async () => {
    postStatus = 503;
    await render({ open: null, jobs: [FINISHED] });
    await regenerateFromMenu();
    expect(posted).toHaveLength(1);
    await vi.waitFor(() => expect(panelIsOpen()).toBe(true));
    expect(panel()!.textContent).toContain("queue is full");
    // Generate pressed in the open panel fails in the same place, and does not close it.
    await act(async () => { prompt().form!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })); });
    await flush();
    expect(posted).toHaveLength(2);
    expect(panelIsOpen()).toBe(true);
  });

  it("a Regenerate that cannot go on opens the panel, where its stop notice is", async () => {
    await render({ open: null, jobs: [{ ...FINISHED, preset: "gone" }] });
    await regenerateFromMenu();
    expect(posted).toHaveLength(0);
    await vi.waitFor(() => expect(panelIsOpen()).toBe(true));
    expect(panel()!.textContent).toContain("Regenerate stopped");
  });

  it("a Regenerate that the form's own validation blocks opens the panel with focus on the invalid field", async () => {
    const invalidPrompt = makeJob({
      ...FINISHED,
      inputs: { ...FINISHED.inputs, prompt: "" },
      settings: { ...FINISHED.settings!, prompt: "" },
    });
    await render({ open: null, jobs: [invalidPrompt] });
    await regenerateFromMenu();
    expect(posted).toHaveLength(0);
    await vi.waitFor(() => expect(panelIsOpen()).toBe(true));
    expect(document.activeElement).toBe(prompt());
  });

  it("keeps the panel open after Generate with its prompt and focus, and submits again", async () => {
    await render({ open: null });
    await openPanel();
    await act(async () => type(prompt(), "a little witch"));
    const generate = buttonNamed(panel()!, "Generate");
    await act(async () => {
      generate.focus();
      generate.click();
      // Chromium drops focus when the submit button becomes disabled for the request.
      generate.blur();
      document.body.focus();
      await flush();
    });
    await flush();
    expect(posted).toHaveLength(1);
    expect(panelIsOpen()).toBe(true);
    expect(prompt().value).toBe("a little witch");
    await vi.waitFor(() => expect(document.activeElement === generate).toBe(true));

    await act(async () => {
      generate.focus();
      generate.click();
      generate.blur();
      document.body.focus();
      await flush();
    });
    await flush();
    expect(posted).toHaveLength(2);
    expect(panelIsOpen()).toBe(true);
    expect(prompt().value).toBe("a little witch");
  });

  it("does not pull focus from a prompt the viewer focused while Generate's POST was pending", async () => {
    await render({ open: true });
    await act(async () => type(prompt(), "a little witch"));
    const generate = buttonNamed(panel()!, "Generate");
    const releasePost = holdPost();
    await act(async () => {
      generate.focus();
      generate.click();
      generate.blur();
      document.body.tabIndex = -1;
      document.body.focus();
      await flush();
    });
    expect(posted).toHaveLength(1);
    await act(async () => prompt().focus());
    expect(document.activeElement).toBe(prompt());
    await act(async () => { releasePost(); await flush(); });
    await vi.waitFor(() => expect(document.activeElement).toBe(prompt()));
  });

  it("does not pull focus from the gallery after a pointerdown while Generate's POST was pending", async () => {
    await render({ open: true, jobs: [FINISHED] });
    await act(async () => type(prompt(), "a little witch"));
    const generate = buttonNamed(panel()!, "Generate");
    const gallery = document.querySelector<HTMLElement>(".gallery-grid")!;
    const releasePost = holdPost();
    await act(async () => {
      generate.focus();
      generate.click();
      generate.blur();
      document.body.tabIndex = -1;
      document.body.focus();
      await flush();
    });
    expect(posted).toHaveLength(1);
    await act(async () => {
      gallery.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, pointerType: "mouse" }));
      document.body.focus();
    });
    expect(document.activeElement).toBe(document.body);
    await act(async () => { releasePost(); await flush(); });
    await vi.waitFor(() => expect(document.activeElement).toBe(document.body));
  });

  it("Generate anyway keeps the panel open with its prompt", async () => {
    await render({ open: true, recordPostedJobs: true });
    await act(async () => {
      type(prompt(), "a little witch");
      const settings = document.querySelector<HTMLButtonElement>('[data-testid="toggle-settings"]')!;
      settings.click();
      const fixed = document.querySelector<HTMLInputElement>('input[type="radio"][value="fixed"]')!;
      fixed.click();
      const seed = document.querySelector<HTMLInputElement>("#seed")!;
      typeInput(seed, "7");
    });
    await act(async () => {
      prompt().form!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
      await flush();
    });
    expect(posted).toHaveLength(1);
    expect(panelIsOpen()).toBe(true);

    const generate = buttonNamed(panel()!, "Generate");
    await act(async () => { generate.click(); await flush(); });
    const confirmation = Array.from(document.body.querySelectorAll<HTMLElement>('[role="dialog"]'))
      .find((dialog) => dialog.textContent?.includes("Generate the same image again?"));
    expect(confirmation).not.toBeUndefined();
    const generateAnyway = buttonNamed(confirmation!, "Generate anyway");
    await act(async () => { generateAnyway.click(); await flush(); });

    expect(posted).toHaveLength(2);
    expect(panelIsOpen()).toBe(true);
    expect(prompt().value).toBe("a little witch");
  });

  it("closes the phone drawer after Generate submits successfully", async () => {
    await render({ open: false, compact: true });
    const drawerButton = document.querySelector<HTMLButtonElement>('[data-testid="open-create-drawer"]')!;
    await act(async () => drawerButton.click());
    await flush();
    expect(drawerButton.getAttribute("aria-expanded")).toBe("true");
    await act(async () => type(prompt(), "a little witch"));
    await act(async () => { prompt().form!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })); });
    await flush();
    expect(posted).toHaveLength(1);
    expect(drawerButton.getAttribute("aria-expanded")).toBe("false");
  });

  it("is the bottom drawer, unchanged, below 48em, whatever was remembered", async () => {
    await render({ open: true, compact: true });
    expect(createButton()).toBeNull();
    expect(document.querySelector('[data-testid="open-create-drawer"]')).not.toBeNull();
    const drawer = document.querySelector<HTMLElement>('[data-testid="create-drawer"]')!;
    expect(drawer.getAttribute("data-tier")).toBe("phone");
    expect(drawer.style.getPropertyValue("--drawer-align")).toBe("flex-end");
    expect(drawer.style.getPropertyValue("--drawer-size")).toBe("92dvh");
    // One layer under the other drawers and dialogs (200) that the form opens, which are in the page before this drawer is.
    expect(drawer.style.getPropertyValue("--mb-z-index")).toBe("199");
    expect(document.querySelector('[data-testid="create-panel-close"]')).toBeNull();
    expect(panel()).toBeNull();
  });

  it("is a drawer from the right between 48em and 64em, 400 px wide, opened by the fixed Create button, whatever was remembered", async () => {
    await render({ open: true, tier: "tablet" });
    expect(createButton()).toBeNull();
    expect(panel()).toBeNull();
    expect(document.querySelector('[data-testid="create-panel-close"]')).toBeNull();
    const drawer = document.querySelector<HTMLElement>('[data-testid="create-drawer"]')!;
    expect(drawer.getAttribute("data-tier")).toBe("tablet");
    // Mantine puts a right drawer at the end of its row, and a bottom one at the end of its column.
    expect(drawer.style.getPropertyValue("--drawer-justify")).toBe("flex-end");
    expect(drawer.style.getPropertyValue("--drawer-align")).toBe("");
    expect(drawer.style.getPropertyValue("--drawer-size")).toContain("25rem");
    const open = document.querySelector<HTMLButtonElement>('[data-testid="open-create-drawer"]')!;
    await act(async () => open.click());
    await flush();
    expect(open.getAttribute("aria-expanded")).toBe("true");
    expect(drawer.querySelector(".mantine-Drawer-body")?.contains(prompt())).toBe(true);
    expect(drawer.querySelector(".mantine-Drawer-title")?.textContent).toBe("Create image");
    // Close and Escape are Mantine's, as on a phone; where focus goes is measured in the browser.
    await act(async () => { drawer.querySelector(".mantine-Drawer-close")!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true })); });
    await flush();
    expect(open.getAttribute("aria-expanded")).toBe("false");
  });

  it("is one mounted form: the typed prompt and the form's element survive the window crossing 64em and 48em, in both directions", async () => {
    await render({ open: true });
    const field = prompt();
    await act(async () => type(field, "a little witch"));
    const form = field.form!;
    expect(panel()!.contains(form)).toBe(true);

    for (const next of ["tablet", "phone", "tablet", "panel", "phone", "panel"] as const) {
      await resizeWindow(next);
      // The same elements, not rebuilt ones, with what was typed.
      expect(prompt()).toBe(field);
      expect(field.form).toBe(form);
      expect(field.value).toBe("a little witch");
      const drawer = document.querySelector('[data-testid="create-drawer"]');
      if (next === "panel") {
        expect(drawer).toBeNull();
        await vi.waitFor(() => expect(panel()!.contains(form)).toBe(true));
      } else {
        expect(panel()).toBeNull();
        await vi.waitFor(() => expect(document.querySelector('[data-testid="create-drawer"] .mantine-Drawer-body')!.contains(form)).toBe(true));
        expect(document.querySelector('[data-testid="create-drawer"]')!.getAttribute("data-tier")).toBe(next);
      }
    }
  });

  it("keeps a Regenerate whose request is pending across a crossing, posting it once", async () => {
    await render({ open: null, jobs: [FINISHED] });
    const field = prompt();
    const release = holdPost();
    await regenerateFromMenu();
    expect(posted).toHaveLength(1);
    await resizeWindow("tablet");
    await resizeWindow("panel");
    expect(prompt()).toBe(field);
    await act(async () => { release(); await flush(); });
    expect(posted).toHaveLength(1);
    expect(panelIsOpen()).toBe(false);
  });

  it("does not carry a drawer across 64em in either direction, but keeps it across 48em", async () => {
    await render({ open: false, tier: "tablet" });
    const open = () => document.querySelector<HTMLButtonElement>('[data-testid="open-create-drawer"]')!;
    await act(async () => open().click());
    await flush();
    expect(open().getAttribute("aria-expanded")).toBe("true");
    // The same drawer, from the bottom now: still open.
    await resizeWindow("phone");
    expect(open().getAttribute("aria-expanded")).toBe("true");
    expect(document.querySelector('[data-testid="create-drawer"]')!.getAttribute("data-tier")).toBe("phone");
    // Across 64em the panel is as remembered, closed here, and the drawer is not carried back.
    await resizeWindow("panel");
    expect(panelIsOpen()).toBe(false);
    expect(document.querySelector('[data-testid="open-create-drawer"]')).toBeNull();
    await resizeWindow("tablet");
    expect(open().getAttribute("aria-expanded")).toBe("false");
  });

  it("keeps the gallery's column and what the viewer set in it when the window crosses 64em, in both directions", async () => {
    await render({ open: true, jobs: [FINISHED] });
    const column = document.querySelector<HTMLElement>('[data-layout-column="gallery"]')!;
    const grid = column.parentElement!;
    const search = document.querySelector<HTMLInputElement>('[role="searchbox"]')!;
    await act(async () => typeInput(search, "witch"));
    let last: HTMLInputElement | null = search;
    for (const next of ["tablet", "panel", "phone", "panel"] as const) {
      await resizeWindow(next);
      // The same elements, not rebuilt ones: a gallery that was mounted again would be back on its first view, with its search empty.
      expect(document.querySelector('[data-layout-column="gallery"]')).toBe(column);
      expect(column.parentElement).toBe(grid);
      // A phone has no search box in its toolbar; the search is kept all the same, and is in the box again when it returns.
      if (next !== "phone") {
        const now = document.querySelector<HTMLInputElement>('[role="searchbox"]')!;
        if (last !== null) expect(now).toBe(last);
        expect(now.value).toBe("witch");
        last = now;
      } else last = null;
      expect(column.querySelector('.gallery-view-tab--all[aria-current="true"]')).not.toBeNull();
      // Only the panel's section is added after it, and only while the panel is docked.
      expect(grid.getAttribute("data-docked")).toBe(String(next === "panel"));
      expect(grid.lastElementChild === column).toBe(next !== "panel");
      expect(grid.getAttribute("data-open")).toBe(String(next === "panel"));
    }
  });

  it("sends focus that was in the form to the same field in an open panel, and to the button that opens the form otherwise, when the window crosses 64em", async () => {
    await render({ open: true });
    await act(async () => prompt().focus());
    await resizeWindow("tablet");
    expect(document.activeElement).toBe(document.querySelector('[data-testid="open-create-drawer"]'));
    const open = document.querySelector<HTMLButtonElement>('[data-testid="open-create-drawer"]')!;
    await act(async () => open.click());
    await flush();
    // The viewer has the focus in the form in the drawer.
    await vi.waitFor(() => { prompt().focus(); expect(document.activeElement).toBe(prompt()); });
    expect(document.querySelector('[data-testid="create-drawer"]')!.contains(prompt())).toBe(true);
    // The drawer is not carried to the panel; the panel is open, so the field it had is shown and keeps focus.
    await resizeWindow("panel");
    expect(panelIsOpen()).toBe(true);
    expect(document.activeElement).toBe(prompt());
    // A panel the viewer closed shows no field: Create in the top bar has the focus.
    await act(async () => closeButton().click());
    await resizeWindow("phone");
    const fab = document.querySelector<HTMLButtonElement>('[data-testid="open-create-drawer"]')!;
    await act(async () => fab.click());
    await flush();
    await vi.waitFor(() => { prompt().focus(); expect(document.activeElement).toBe(prompt()); });
    expect(document.querySelector('[data-testid="create-drawer"]')!.contains(prompt())).toBe(true);
    await resizeWindow("panel");
    expect(panelIsOpen()).toBe(false);
    expect(document.activeElement).toBe(createButton());
  });

  it("leaves focus alone that the viewer had already moved out of the form by a press elsewhere, when the window crosses 64em", async () => {
    await render({ open: true });
    await act(async () => prompt().focus());
    await act(async () => { (document.activeElement as HTMLElement).blur(); main().dispatchEvent(new MouseEvent("pointerdown", { bubbles: true })); });
    await resizeWindow("tablet");
    expect(document.activeElement).toBe(document.body);
  });

  it("sends focus on a Create button to the other tier's Create button when the window crosses 64em, in both directions", async () => {
    await render({ open: true });
    await act(async () => createButton().focus());
    await resizeWindow("tablet");
    const fab = () => document.querySelector<HTMLButtonElement>('[data-testid="open-create-drawer"]')!;
    expect(document.activeElement).toBe(fab());
    await resizeWindow("panel");
    expect(document.activeElement).toBe(createButton());
    await resizeWindow("tablet");
    expect(document.activeElement).toBe(fab());
    await act(async () => prompt().focus());
    await resizeWindow("panel");
    expect(document.activeElement).not.toBe(document.body);
  });

  it("takes no place from the gallery's scrolling while the place of a crossing is being put back, so a window that crosses again uses the place the viewer left", async () => {
    await render({ open: true, jobs: [FINISHED] });
    const column = document.querySelector<HTMLElement>('[data-layout-column="gallery"]')!;
    const writes: number[] = [];
    Object.defineProperty(column, "scrollTop", { configurable: true, get: () => 0, set: (value: number) => { writes.push(value); } });
    vi.spyOn(window, "scrollBy").mockImplementation(() => undefined);
    // jsdom has no layout: the band ends at 100, the column begins at 68, and the tile is where the test says.
    let tileTop = 500;
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
      const top = this.dataset.tileKey !== undefined ? tileTop : this === column ? 68 : 0;
      const bottom = this.classList.contains("gallery-views") ? 100 : top + (this.dataset.tileKey !== undefined ? 280 : 0);
      return { top, bottom, left: 0, right: 0, width: 0, height: bottom - top, x: 0, y: top, toJSON: () => ({}) };
    });
    const frame = () => act(async () => { await new Promise<void>(resolve => requestAnimationFrame(() => resolve())); });
    // The viewer scrolled the column: the tile is 400 below the band.
    await act(async () => column.dispatchEvent(new Event("scroll")));
    await frame();
    // The window narrows and the place is put back in the window, while the tiles still lie as they will not at last: a scroll
    // in the window now is the restore's own, from a layout in flux, and is not the viewer's place.
    tileTop = 900;
    await resizeWindow("tablet");
    tileTop = 1234;
    await act(async () => window.dispatchEvent(new Event("scroll")));
    await frame();
    await frame();
    // Crossing again at once puts back the place the viewer left, 400 below the band: the tile at 700 is 200 from it.
    tileTop = 700;
    await resizeWindow("panel");
    expect(writes.at(-1)).toBe(200);
  });

  it("closes only the overlay it was pressed in when Escape is pressed in a drawer opened from the Create drawer, and the next one closes the Create drawer", async () => {
    await render({ open: false, tier: "tablet" });
    const open = document.querySelector<HTMLButtonElement>('[data-testid="open-create-drawer"]')!;
    await act(async () => open.click());
    await flush();
    await act(async () => document.querySelector<HTMLButtonElement>('[data-testid="btn-open-character-drawer"]')!.click());
    await flush();
    await vi.waitFor(() => expect(Array.from(document.body.querySelectorAll<HTMLElement>('[role="dialog"]')).some(dialog => dialog.textContent?.includes("Character") && !dialog.closest(".studio-create-drawer"))).toBe(true));
    const inner = Array.from(document.body.querySelectorAll<HTMLElement>('[role="dialog"]')).find(dialog => dialog.textContent?.includes("Character") && !dialog.closest(".studio-create-drawer"))!;
    await pressEscape(inner.querySelector("button, input, [tabindex]") ?? inner);
    await flush();
    expect(open.getAttribute("aria-expanded")).toBe("true");
    await vi.waitFor(() => expect(Array.from(document.body.querySelectorAll<HTMLElement>('[role="dialog"]')).some(dialog => dialog.textContent?.includes("Character") && !dialog.closest(".studio-create-drawer") && dialog.getClientRects !== undefined && dialog.closest("[hidden]") === null && getComputedStyle(dialog).display !== "none")).toBe(false));
    await pressEscape(document.querySelector('[data-testid="create-drawer"] .mantine-Drawer-close')!);
    await flush();
    expect(open.getAttribute("aria-expanded")).toBe("false");
  });

  it("closes the Create drawer by an Escape pressed while focus is on the page body, and leaves the panel to an Escape pressed there", async () => {
    await render({ open: false, tier: "tablet" });
    const open = document.querySelector<HTMLButtonElement>('[data-testid="open-create-drawer"]')!;
    await act(async () => open.click());
    await flush();
    expect(open.getAttribute("aria-expanded")).toBe("true");
    await pressEscape(document.body);
    await flush();
    expect(open.getAttribute("aria-expanded")).toBe("false");
    await resizeWindow("panel");
    await openPanel();
    await pressEscape(document.body);
    expect(panelIsOpen()).toBe(true);
  });

  it("is named in Traditional Chinese: the button, the region and Close", async () => {
    window.localStorage.setItem(LOCALE_STORAGE_KEY, "zh-Hant");
    await render({ open: false });
    expect(createButton().textContent).toBe("建立");
    const region = await openPanel();
    expect(region.getAttribute("aria-label")).toBe("建立圖片");
    expect(region.querySelector("h2")?.textContent).toBe("建立圖片");
    expect(region.querySelector('[aria-label="關閉"]')).not.toBeNull();
  });
});
