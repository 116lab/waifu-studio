import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import GalleryImageViewer, { type GalleryViewerEntry, type GalleryViewerSource } from "./viewer/GalleryImageViewer";
import GalleryArea, { UNDO_TOAST_MS } from "./gallery/GalleryArea";
import { AppProviders } from "../theme";
import { LOCALE_STORAGE_KEY } from "../i18n";
import type { Album, Job } from "../api/client";
import { makeJob, makeJobImage } from "../test-factories";
import { englishWords, namesNotStartingWithVisibleText } from "./localeTestKit";
import { loadViewerImages, shownView, stubViewerGeometry } from "./viewerTestKit";
import { withJobBatches } from "./jobBatchTestKit";
import { expectConfirmLayout } from "./confirmDialogTestKit";

let root: Root | undefined;
let container: HTMLDivElement | undefined;
let restoreGeometry: (() => void) | undefined;
Object.defineProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT", { configurable: true, value: true });

const TRASHED_AT = "2026-01-02T00:00:00Z";
const FAVORITES = { id: "fav", name: "Favorites", item_count: 0, created_at: "2026-01-01T00:00:00Z", cover: null, updated_at: "2026-01-01T00:00:00Z" } as Album;

function jobWithImages(id: string, count: number, overrides: Partial<Job> = {}): Job {
  return makeJob({ id, images: Array.from({ length: count }, (_, index) => makeJobImage(index, { url: `/jobs/${id}/images/${index}` })), ...overrides });
}

function entriesOf(...jobs: Job[]): GalleryViewerEntry[] {
  return jobs.flatMap((value): GalleryViewerEntry[] => value.images.length === 0
    ? [{ jobId: value.id, imageIndex: null, job: value }]
    : value.images.map(image => ({ jobId: value.id, imageIndex: image.index, job: value })));
}

function jsonResponse(body: unknown, status = 200): Response {
  return { ok: status >= 200 && status < 300, status, json: async () => body } as Response;
}

async function flushRequests(): Promise<void> {
  for (let step = 0; step < 4; step += 1) await Promise.resolve();
}

type Spies = {
  onClose: ReturnType<typeof vi.fn<() => void>>;
  onReuse: ReturnType<typeof vi.fn<(job: Job) => void>>;
  onRegenerate: ReturnType<typeof vi.fn<(job: Job) => void>>;
  onUseSource: ReturnType<typeof vi.fn<(source: { kind: "image"; job_id: string; index: number }) => void>>;
  onRetouch: ReturnType<typeof vi.fn<(source: { kind: "image"; job_id: string; index: number }) => void>>;
  onTrash: ReturnType<typeof vi.fn<(job: Job) => Promise<void>>>;
  onRestore: ReturnType<typeof vi.fn<(job: Job) => Promise<void>>>;
  onDelete: ReturnType<typeof vi.fn<(job: Job) => Promise<void>>>;
};

function makeSpies(): Spies {
  return {
    onClose: vi.fn<() => void>(),
    onReuse: vi.fn<(job: Job) => void>(),
    onRegenerate: vi.fn<(job: Job) => void>(),
    onUseSource: vi.fn(),
    onRetouch: vi.fn(),
    onTrash: vi.fn<(job: Job) => Promise<void>>(async () => undefined),
    onRestore: vi.fn<(job: Job) => Promise<void>>(async () => undefined),
    onDelete: vi.fn<(job: Job) => Promise<void>>(async () => undefined),
  };
}

function Harness({ entries, start, sourceView, albums, spies }: {
  entries: GalleryViewerEntry[]; start: number; sourceView: GalleryViewerSource; albums: Album[]; spies: Spies;
}) {
  const [index, setIndex] = useState(start);
  return <GalleryImageViewer sessionId={1} entries={entries} index={index} sourceView={sourceView} albums={albums}
    onIndexChange={setIndex} onChanged={vi.fn()} {...spies} />;
}

/** Renders the viewer alone, with each action a spy; the album memberships come back empty at once. */
async function renderViewer({ entries, start = 0, sourceView = "all", albums = [], spies = makeSpies() }: {
  entries: GalleryViewerEntry[]; start?: number; sourceView?: GalleryViewerSource; albums?: Album[]; spies?: Spies;
}): Promise<Spies> {
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  await act(async () => {
    root?.render(<AppProviders><Harness entries={entries} start={start} sourceView={sourceView} albums={albums} spies={spies} /></AppProviders>);
    await flushRequests();
  });
  await act(async () => { loadViewerImages(document.body); });
  return spies;
}

const content = () => document.body.querySelector<HTMLElement>(".gallery-viewer__content");
const viewer = () => content()!.closest<HTMLElement>('[role="dialog"]')!;
/** The Undo toast inside the viewer's content, or null. */
const viewerToast = () => document.body.querySelector<HTMLElement>(".gallery-viewer__content .undo-toast");
const counter = () => /\d+ \/ \d+/.exec(content()?.textContent ?? "")?.[0];

function dialogTitled(title: string): HTMLElement | null {
  return Array.from(document.body.querySelectorAll<HTMLElement>('[role="dialog"]')).find(dialog => {
    const label = document.getElementById(dialog.getAttribute("aria-labelledby") ?? "");
    return label?.textContent === title;
  }) ?? null;
}

function buttonWithText(parent: ParentNode | null, text: string): HTMLButtonElement {
  const button = Array.from(parent?.querySelectorAll<HTMLButtonElement>("button") ?? []).find(candidate => candidate.textContent?.trim() === text);
  if (button === undefined) throw new Error(`Expected a ${text} button`);
  return button;
}

/** Sends a key to `target`, the viewer's content unless given, and returns the event. */
async function press(key: string, init: KeyboardEventInit = {}, target: Element | null = content()): Promise<KeyboardEvent> {
  if (target === null) throw new Error("No target for the key");
  const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...init });
  await act(async () => {
    target.dispatchEvent(event);
    await flushRequests();
  });
  return event;
}

/** Lets a closing Mantine modal give focus back, which it does after a short delay. */
async function settleFocus(): Promise<void> {
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 30)); });
}

/** The shortcuts panel's rows, as the keys and the action each lists. */
function shortcutRows(panel: HTMLElement): string[] {
  return Array.from(panel.querySelectorAll(".gallery-viewer__shortcut")).map(row =>
    `${row.querySelector("dt")!.textContent} = ${row.querySelector("dd")!.textContent}`);
}

function expectNoAction(spies: Spies): void {
  for (const [name, spy] of Object.entries(spies)) expect(spy, name).not.toHaveBeenCalled();
}

beforeEach(() => {
  restoreGeometry = stubViewerGeometry({ width: 800, height: 608 }, { width: 1600, height: 1216 });
  vi.stubGlobal("fetch", vi.fn((input: RequestInfo | URL) => {
    if (/^\/jobs\/[^/]+\/albums$/.test(String(input))) return Promise.resolve(jsonResponse([]));
    throw new Error("Unexpected request " + String(input));
  }));
});

afterEach(async () => {
  if (root) await act(async () => root?.unmount());
  root = undefined;
  container?.remove();
  container = undefined;
  restoreGeometry?.();
  restoreGeometry = undefined;
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  window.localStorage.clear();
});

const multi = jobWithImages("keys-multi", 2);
const single = jobWithImages("keys-single", 1);
const failed = jobWithImages("keys-failed", 1, { state: "failed", error: "The renderer stopped." });
const trash = (value: Job): Job => ({ ...value, trashed_at: TRASHED_AT });
const VIEWS: GalleryViewerSource[] = ["all", "album", "unfiled", "trash"];
const jobsFor = (view: GalleryViewerSource) => view === "trash" ? [trash(multi), trash(single)] : [multi, single];

describe("GalleryImageViewer shortcuts", () => {
  it("R and r reuse the settings and close the viewer, as Reuse settings does, in every view", async () => {
    for (const view of VIEWS) {
      for (const key of ["r", "R"]) {
        const jobs = jobsFor(view);
        const spies = await renderViewer({ entries: entriesOf(...jobs), sourceView: view });
        const event = await press(key);
        expect(event.defaultPrevented, `${view} ${key}`).toBe(true);
        expect(spies.onReuse, `${view} ${key}`).toHaveBeenCalledExactlyOnceWith(jobs[0]);
        expect(spies.onClose).toHaveBeenCalledTimes(1);
        expect(spies.onTrash).not.toHaveBeenCalled();
        expect(spies.onDelete).not.toHaveBeenCalled();
        await act(async () => root?.unmount());
        root = undefined;
      }
    }
  });

  it("S and s use the image shown as the source and close the viewer, and do nothing where Use as source image is not offered", async () => {
    for (const view of VIEWS) {
      for (const key of ["s", "S"]) {
        const jobs = jobsFor(view);
        // The second image of the first job.
        const spies = await renderViewer({ entries: entriesOf(...jobs), start: 1, sourceView: view });
        await press(key);
        expect(spies.onUseSource, `${view} ${key}`).toHaveBeenCalledExactlyOnceWith({ kind: "image", job_id: "keys-multi", index: 1 });
        expect(spies.onClose).toHaveBeenCalledTimes(1);
        await act(async () => root?.unmount());
        root = undefined;
      }
    }
    // A failed job offers no Use as source image, so S does nothing and leaves the key to the browser.
    const spies = await renderViewer({ entries: entriesOf(failed) });
    expect(viewer().querySelector('[aria-label^="Use as source image"]')).toBeNull();
    const event = await press("s");
    expect(event.defaultPrevented).toBe(false);
    expectNoAction(spies);
  });

  it("Delete and Backspace move the job to the trash outside Trash, as the button does, and not again while it is under way", async () => {
    for (const view of ["all", "album", "unfiled"] as const) {
      for (const key of ["Delete", "Backspace"]) {
        const spies = makeSpies();
        let finish!: () => void;
        spies.onTrash.mockImplementation(() => new Promise<void>(resolve => { finish = resolve; }));
        await renderViewer({ entries: entriesOf(multi, single), sourceView: view, spies });
        const button = buttonWithText(viewer(), view === "all" ? "Move to trash" : "Move job to trash");
        const event = await press(key);
        expect(event.defaultPrevented, `${view} ${key}`).toBe(true);
        expect(spies.onTrash, `${view} ${key}`).toHaveBeenCalledExactlyOnceWith(multi);
        // While the move is under way the button is disabled, and so is its key.
        expect(button.getAttribute("aria-disabled")).toBe("true");
        expect((await press(key)).defaultPrevented).toBe(false);
        expect((await press(key === "Delete" ? "Backspace" : "Delete")).defaultPrevented).toBe(false);
        expect(spies.onTrash).toHaveBeenCalledTimes(1);
        await act(async () => { finish(); await flushRequests(); });
        expect(button.hasAttribute("aria-disabled")).toBe(false);
        expect(spies.onDelete).not.toHaveBeenCalled();
        expect(spies.onClose).not.toHaveBeenCalled();
        await act(async () => root?.unmount());
        root = undefined;
      }
    }
  });

  it("offers no Move to trash in the viewer for a queued or running job, by its button, Delete, Backspace or the shortcuts panel", async () => {
    for (const state of ["queued", "running"] as const) {
      const active = makeJob({ id: `keys-${state}`, state });
      const spies = await renderViewer({ entries: entriesOf(active) });
      expect(Array.from(viewer().querySelectorAll("button"), button => button.textContent).includes("Move to trash"), state).toBe(false);
      expect(buttonWithText(viewer(), "Reuse settings")).toBeDefined();
      await press("?");
      const rows = shortcutRows(dialogTitled("Keyboard shortcuts")!);
      expect(rows.some(row => row.endsWith("= Move to trash")), state).toBe(false);
      expect(rows).toContain("R = Reuse settings");
      await act(async () => { dialogTitled("Keyboard shortcuts")!.querySelector<HTMLButtonElement>('button[aria-label="Close"]')!.click(); await flushRequests(); });
      for (const key of ["Delete", "Backspace"]) expect((await press(key)).defaultPrevented, `${state} ${key}`).toBe(false);
      expect(spies.onTrash, state).not.toHaveBeenCalled();
      expect(viewer().querySelector('[role="alert"]'), state).toBeNull();
      await act(async () => root?.unmount());
      root = undefined;
    }
  });

  it("in Trash, Delete and Backspace open the Delete permanently confirmation for the job shown and never delete or restore", async () => {
    for (const key of ["Delete", "Backspace"]) {
      const spies = await renderViewer({ entries: entriesOf(trash(multi), trash(single)), start: 2, sourceView: "trash" });
      expect(counter()).toBe("3 / 3");
      const event = await press(key);
      expect(event.defaultPrevented, key).toBe(true);
      const confirmation = dialogTitled("Delete 1 job permanently?");
      expect(confirmation, key).not.toBeNull();
      expect(confirmation!.textContent).toContain("1 job and all its images will be deleted for good.");
      expectConfirmLayout(confirmation, { safe: "Cancel", confirm: "Delete 1 permanently", destructive: true });
      expect(spies.onDelete).not.toHaveBeenCalled();
      expect(spies.onRestore).not.toHaveBeenCalled();
      expect(spies.onTrash).not.toHaveBeenCalled();
      // The confirmation took the job shown as it opened.
      await act(async () => { buttonWithText(confirmation, "Delete 1 permanently").click(); await flushRequests(); });
      expect(spies.onDelete).toHaveBeenCalledExactlyOnceWith(trash(single));
      await act(async () => root?.unmount());
      root = undefined;
    }
  });

  it("A shows the details and focuses the first album chip of the image shown, once its albums have loaded", async () => {
    let answer!: () => void;
    vi.stubGlobal("fetch", vi.fn((input: RequestInfo | URL) => {
      if (String(input) === "/jobs/keys-multi/albums") return new Promise<Response>(resolve => { answer = () => resolve(jsonResponse([])); });
      throw new Error("Unexpected request " + String(input));
    }));
    await renderViewer({ entries: entriesOf(multi, single), start: 1, albums: [FAVORITES] });
    // With the details hidden there are no chips; A shows them.
    await press("i");
    expect(viewer().querySelector('[aria-label="Image albums"]')).toBeNull();
    const event = await press("A");
    expect(event.defaultPrevented).toBe(true);
    const chip = viewer().querySelector<HTMLInputElement>('input[aria-label="Favorites for image 2"]')!;
    expect(chip.getAttribute("aria-disabled")).toBe("true");
    expect(document.activeElement).toBe(content());
    await act(async () => { answer(); await flushRequests(); });
    expect(chip.hasAttribute("aria-disabled")).toBe(false);
    expect(document.activeElement).toBe(chip);
  });

  it("A does nothing where no album chips are offered", async () => {
    const spies = await renderViewer({ entries: entriesOf(multi), albums: [] });
    const event = await press("a");
    expect(event.defaultPrevented).toBe(false);
    expect(document.activeElement).toBe(content());
    expectNoAction(spies);
  });

  it("A does nothing while an action is under way, as the other action keys", async () => {
    const spies = makeSpies();
    let finish!: () => void;
    spies.onTrash.mockImplementation(() => new Promise<void>(resolve => { finish = resolve; }));
    await renderViewer({ entries: entriesOf(multi, single), albums: [FAVORITES], spies });
    await press("Delete");
    expect(buttonWithText(viewer(), "Move to trash").getAttribute("aria-disabled")).toBe("true");
    expect((await press("a")).defaultPrevented).toBe(false);
    expect(document.activeElement).toBe(content());
    await act(async () => { finish(); await flushRequests(); });
    expect(document.activeElement).toBe(content());
    // Once the move is done, A acts again.
    expect((await press("a")).defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(viewer().querySelector('input[aria-label="Favorites for image 1"]'));
  });

  it("filing from the chip A focused keeps focus on the chip through the request, marked unavailable, and ignores another press meanwhile", async () => {
    // Every request to file or unfile the image, by method.
    const requests: string[] = [];
    let answer!: () => void;
    vi.stubGlobal("fetch", vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const path = String(input);
      if (path === "/jobs/keys-multi/albums") return Promise.resolve(jsonResponse([]));
      if (path === "/albums/fav/items/keys-multi/0") {
        requests.push(`${init?.method} ${path}`);
        return new Promise<Response>(resolve => { answer = () => resolve(jsonResponse(undefined, 204)); });
      }
      throw new Error("Unexpected request " + path);
    }));
    const spies = await renderViewer({ entries: entriesOf(multi), albums: [FAVORITES] });
    await press("a");
    const chip = viewer().querySelector<HTMLInputElement>('input[aria-label="Favorites for image 1"]')!;
    expect(document.activeElement).toBe(chip);
    // Space on a checkbox is a click, as a browser makes it.
    await act(async () => { chip.click(); await flushRequests(); });
    expect(requests).toHaveLength(1);
    // Unavailable by aria-disabled, never the disabled attribute, which would drop focus from it.
    expect(chip.disabled).toBe(false);
    expect(chip.getAttribute("aria-disabled")).toBe("true");
    expect(document.activeElement).toBe(chip);
    await act(async () => { chip.click(); await flushRequests(); });
    expect(requests).toHaveLength(1);
    expect(chip.checked).toBe(true);
    await act(async () => { answer(); await flushRequests(); });
    expect(chip.hasAttribute("aria-disabled")).toBe(false);
    expect(chip.checked).toBe(true);
    expect(document.activeElement).toBe(chip);
    // Tab moves on to Download, where the viewer's keys act again.
    const download = Array.from(viewer().querySelectorAll<HTMLAnchorElement>("a")).find(link => link.textContent === "Download")!;
    await act(async () => { download.focus(); });
    expect((await press("r", {}, download)).defaultPrevented).toBe(true);
    expect(spies.onReuse).toHaveBeenCalledExactlyOnceWith(multi);
  });

  it("Move to trash, Restore and Delete permanently… keep focus while an action runs, unavailable by aria-disabled, and ignore a press meanwhile", async () => {
    let spies = makeSpies();
    let finish!: () => void;
    spies.onTrash.mockImplementation(() => new Promise<void>(resolve => { finish = resolve; }));
    await renderViewer({ entries: entriesOf(multi, single), spies });
    const move = buttonWithText(viewer(), "Move to trash");
    await act(async () => { move.focus(); move.click(); await flushRequests(); });
    expect(spies.onTrash).toHaveBeenCalledTimes(1);
    // Never the disabled attribute, which would drop focus to the page body.
    expect(move.disabled).toBe(false);
    expect(move.getAttribute("aria-disabled")).toBe("true");
    expect(document.activeElement).toBe(move);
    await act(async () => { move.click(); await flushRequests(); });
    expect(spies.onTrash).toHaveBeenCalledTimes(1);
    await act(async () => { finish(); await flushRequests(); });
    expect(move.hasAttribute("aria-disabled")).toBe(false);
    expect(document.activeElement).toBe(move);
    await act(async () => root?.unmount());

    spies = makeSpies();
    spies.onRestore.mockImplementation(() => new Promise<void>(resolve => { finish = resolve; }));
    await renderViewer({ entries: entriesOf(trash(multi), trash(single)), sourceView: "trash", spies });
    const restore = buttonWithText(viewer(), "Restore");
    const deleteOpener = buttonWithText(viewer(), "Delete permanently…");
    await act(async () => { restore.focus(); restore.click(); await flushRequests(); });
    expect(restore.disabled).toBe(false);
    expect(restore.getAttribute("aria-disabled")).toBe("true");
    expect(deleteOpener.getAttribute("aria-disabled")).toBe("true");
    expect(document.activeElement).toBe(restore);
    await act(async () => { restore.click(); deleteOpener.click(); await flushRequests(); });
    expect(spies.onRestore).toHaveBeenCalledTimes(1);
    expect(dialogTitled("Delete 1 job permanently?")).toBeNull();
    await act(async () => { finish(); await flushRequests(); });
    expect(document.activeElement).toBe(restore);
  });

  it("Reuse settings, Use as source image and Retouch keep focus through a move to the trash by key, unavailable by aria-disabled, and ignore a press meanwhile", async () => {
    for (const name of ["Reuse settings", "Use as source image", "Retouch"]) {
      const spies = makeSpies();
      let finish!: () => void;
      spies.onTrash.mockImplementation(() => new Promise<void>(resolve => { finish = resolve; }));
      await renderViewer({ entries: entriesOf(multi, single), spies });
      const button = buttonWithText(viewer(), name);
      await act(async () => { button.focus(); });
      // Delete pressed on the button is the viewer's: the job goes to the trash and the viewer stays open.
      expect((await press("Delete", {}, button)).defaultPrevented, name).toBe(true);
      expect(spies.onTrash).toHaveBeenCalledTimes(1);
      expect(button.disabled, name).toBe(false);
      expect(button.getAttribute("aria-disabled"), name).toBe("true");
      expect(document.activeElement, name).toBe(button);
      await act(async () => { button.click(); await flushRequests(); });
      expect(spies.onReuse, name).not.toHaveBeenCalled();
      expect(spies.onUseSource, name).not.toHaveBeenCalled();
      expect(spies.onRetouch, name).not.toHaveBeenCalled();
      expect(spies.onClose, name).not.toHaveBeenCalled();
      await act(async () => { finish(); await flushRequests(); });
      expect(button.hasAttribute("aria-disabled"), name).toBe(false);
      expect(document.activeElement, name).toBe(button);
      await act(async () => root?.unmount());
      root = undefined;
    }
  });

  it("Regenerate keeps focus through a move to the trash by key, unavailable by aria-disabled, ignores a press meanwhile, and then regenerates and closes the viewer", async () => {
    const settings: Job["settings"] = { version: 2, prompt: "1girl", negative_prompt: "", style_tags: [], negative_tags: [], tag_groups: [], rating: null, characters: [] };
    const first = jobWithImages("keys-first", 1, { settings });
    const second = jobWithImages("keys-second", 1, { settings });
    const spies = makeSpies();
    let finish!: () => void;
    spies.onTrash.mockImplementation(() => new Promise<void>(resolve => { finish = resolve; }));
    await renderViewer({ entries: entriesOf(first, second), spies });
    const button = buttonWithText(viewer(), "Regenerate");
    await act(async () => { button.focus(); });
    expect((await press("Delete", {}, button)).defaultPrevented).toBe(true);
    expect(spies.onTrash).toHaveBeenCalledTimes(1);
    expect(button.disabled).toBe(false);
    expect(button.getAttribute("aria-disabled")).toBe("true");
    expect(document.activeElement).toBe(button);
    await act(async () => { button.click(); await flushRequests(); });
    expect(spies.onRegenerate).not.toHaveBeenCalled();
    expect(spies.onClose).not.toHaveBeenCalled();
    await act(async () => { finish(); await flushRequests(); });
    expect(button.hasAttribute("aria-disabled")).toBe(false);
    expect(document.activeElement).toBe(button);
    await act(async () => { button.click(); await flushRequests(); });
    expect(spies.onRegenerate).toHaveBeenCalledTimes(1);
    expect(spies.onClose).toHaveBeenCalledTimes(1);
  });

  it("R, S and Delete act with the details hidden, as their buttons would", async () => {
    for (const key of ["r", "s", "Delete"]) {
      const spies = await renderViewer({ entries: entriesOf(multi, single), start: 1 });
      await press("i");
      expect(viewer().querySelector('[aria-label="Details"]'), key).toBeNull();
      expect(viewer().textContent).not.toContain("Reuse settings");
      expect((await press(key)).defaultPrevented, key).toBe(true);
      if (key === "r") expect(spies.onReuse).toHaveBeenCalledExactlyOnceWith(multi);
      if (key === "s") expect(spies.onUseSource).toHaveBeenCalledExactlyOnceWith({ kind: "image", job_id: "keys-multi", index: 1 });
      if (key === "Delete") expect(spies.onTrash).toHaveBeenCalledExactlyOnceWith(multi);
      await act(async () => root?.unmount());
      root = undefined;
    }
  });

  it("S takes the image picked in the filmstrip", async () => {
    const spies = await renderViewer({ entries: entriesOf(multi, single), start: 0 });
    await act(async () => { viewer().querySelector<HTMLButtonElement>('[aria-label="Image 2 of job keys-multi"]')!.click(); });
    await press("s");
    expect(spies.onUseSource).toHaveBeenCalledExactlyOnceWith({ kind: "image", job_id: "keys-multi", index: 1 });
  });

  it("a chip focus that A asked for while the albums load is dropped when the image changes, and never arrives late", async () => {
    const answers: (() => void)[] = [];
    vi.stubGlobal("fetch", vi.fn((input: RequestInfo | URL) => {
      if (/^\/jobs\/[^/]+\/albums$/.test(String(input))) return new Promise<Response>(resolve => { answers.push(() => resolve(jsonResponse([]))); });
      throw new Error("Unexpected request " + String(input));
    }));
    const answerAll = () => act(async () => { for (const answer of answers.splice(0)) answer(); await flushRequests(); });
    await renderViewer({ entries: entriesOf(multi, single), start: 0, albums: [FAVORITES] });
    // By the arrows: A on the first image, then away to the second and back.
    expect((await press("a")).defaultPrevented).toBe(true);
    await press("ArrowRight");
    expect(counter()).toBe("2 / 3");
    await press("ArrowLeft");
    expect(counter()).toBe("1 / 3");
    await answerAll();
    expect(viewer().querySelector('input[aria-label="Favorites for image 1"]')).not.toBeNull();
    expect(document.activeElement).toBe(content());
    // By the filmstrip, within the job.
    await act(async () => { root?.unmount(); });
    await renderViewer({ entries: entriesOf(multi, single), start: 0, albums: [FAVORITES] });
    expect((await press("a")).defaultPrevented).toBe(true);
    const strip = (image: number) => viewer().querySelector<HTMLButtonElement>(`[aria-label="Image ${image} of job keys-multi"]`)!;
    await act(async () => { strip(2).click(); });
    await act(async () => { strip(1).click(); });
    await act(async () => { content()!.focus(); });
    await answerAll();
    expect(document.activeElement).toBe(content());
  });

  it("R, S and Delete do nothing while the job shown is loading, when their buttons are not shown", async () => {
    vi.stubGlobal("fetch", vi.fn(() => new Promise<Response>(() => undefined)));
    const spies = await renderViewer({ entries: [{ jobId: "keys-loading", imageIndex: 0 }] });
    expect(viewer().textContent).toContain("Loading job…");
    for (const key of ["r", "s", "a", "Delete", "Backspace"]) expect((await press(key)).defaultPrevented, key).toBe(false);
    expectNoAction(spies);
  });

  it("keys do nothing on a focused album chip or in a text field, and Backspace on a chip is left to the chip", async () => {
    const spies = await renderViewer({ entries: entriesOf(multi), albums: [FAVORITES] });
    const chip = viewer().querySelector<HTMLInputElement>('input[aria-label="Favorites for image 1"]')!;
    await act(async () => { chip.focus(); });
    const field = document.createElement("textarea");
    content()!.append(field);
    for (const target of [chip, field]) {
      for (const key of ["r", "s", "a", "Delete", "Backspace", "?"]) {
        const event = await press(key, {}, target);
        expect(event.defaultPrevented, `${target.tagName} ${key}`).toBe(false);
      }
    }
    expect(dialogTitled("Keyboard shortcuts")).toBeNull();
    expect(dialogTitled("Delete 1 job permanently?")).toBeNull();
    expectNoAction(spies);
    field.remove();
  });

  it("keys do nothing with Ctrl, ⌘ or Alt held, letters and Delete do nothing with Shift, and a held key does not act again", async () => {
    const spies = await renderViewer({ entries: entriesOf(multi, single), albums: [FAVORITES] });
    for (const modifier of ["ctrlKey", "metaKey", "altKey"] as const) {
      for (const key of ["r", "s", "a", "Delete", "Backspace", "?"]) {
        expect((await press(key, { [modifier]: true })).defaultPrevented, `${modifier} ${key}`).toBe(false);
      }
    }
    for (const key of ["R", "S", "A", "Delete", "Backspace"]) expect((await press(key, { shiftKey: true })).defaultPrevented, `Shift ${key}`).toBe(false);
    for (const key of ["r", "s", "a", "Delete", "Backspace", "?"]) expect((await press(key, { repeat: true })).defaultPrevented, `held ${key}`).toBe(false);
    expect(dialogTitled("Keyboard shortcuts")).toBeNull();
    expect(document.activeElement).toBe(content());
    expectNoAction(spies);
    // ? is Shift and / on most keyboards, so Shift is allowed there.
    expect((await press("?", { shiftKey: true })).defaultPrevented).toBe(true);
    expect(dialogTitled("Keyboard shortcuts")).not.toBeNull();
  });

  it("? typed with AltGr, reported as Ctrl and Alt together, opens the panel, but not with Ctrl or Alt alone or with ⌘", async () => {
    await renderViewer({ entries: entriesOf(multi) });
    for (const init of [{ ctrlKey: true }, { altKey: true }, { ctrlKey: true, altKey: true, metaKey: true }]) {
      expect((await press("?", init)).defaultPrevented, JSON.stringify(init)).toBe(false);
    }
    expect(dialogTitled("Keyboard shortcuts")).toBeNull();
    expect((await press("?", { ctrlKey: true, altKey: true })).defaultPrevented).toBe(true);
    expect(dialogTitled("Keyboard shortcuts")).not.toBeNull();
  });

  it("? and the Shortcuts button open the shortcuts panel, and Escape closes the panel alone with focus back where it was", async () => {
    const spies = await renderViewer({ entries: entriesOf(multi, single) });
    await press("?");
    let panel = dialogTitled("Keyboard shortcuts");
    expect(panel).not.toBeNull();
    await press("Escape", {}, panel!.querySelector('[aria-label="Close"]'));
    await settleFocus();
    expect(dialogTitled("Keyboard shortcuts")).toBeNull();
    expect(content()?.isConnected).toBe(true);
    expect(spies.onClose).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(content());

    const button = buttonWithText(viewer().querySelector(".gallery-viewer__actions"), "Shortcuts");
    expect(button.getAttribute("aria-haspopup")).toBe("dialog");
    await act(async () => { button.focus(); button.click(); });
    panel = dialogTitled("Keyboard shortcuts");
    expect(panel).not.toBeNull();
    await press("Escape", {}, panel);
    await settleFocus();
    expect(dialogTitled("Keyboard shortcuts")).toBeNull();
    expect(spies.onClose).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(button);
    // With the panel gone, Escape closes the viewer again.
    await press("Escape");
    expect(spies.onClose).toHaveBeenCalledTimes(1);
  });

  it("keys pressed in the shortcuts panel or the delete confirmation do nothing to the viewer", async () => {
    const keys = ["r", "R", "s", "a", "Delete", "Backspace", "?", "ArrowRight", "ArrowLeft", "+", "-", "0", "i"];
    let spies = await renderViewer({ entries: entriesOf(multi, single), start: 1, albums: [FAVORITES] });
    await press("?");
    const panel = dialogTitled("Keyboard shortcuts")!;
    const close = panel.querySelector<HTMLButtonElement>('[aria-label="Close"]')!;
    const details = () => viewer().querySelector('[aria-label="Details"]');
    expect(details()).not.toBeNull();
    for (const key of keys) expect((await press(key, {}, close)).defaultPrevented, `panel ${key}`).toBe(false);
    expect(counter()).toBe("2 / 3");
    expect(details()).not.toBeNull();
    expect(dialogTitled("Delete 1 job permanently?")).toBeNull();
    expectNoAction(spies);
    await act(async () => root?.unmount());
    root = undefined;

    spies = await renderViewer({ entries: entriesOf(trash(multi), trash(single)), start: 1, sourceView: "trash" });
    await press("Delete");
    const confirmation = dialogTitled("Delete 1 job permanently?")!;
    const confirm = buttonWithText(confirmation, "Delete 1 permanently");
    for (const key of keys) expect((await press(key, {}, confirm)).defaultPrevented, `confirmation ${key}`).toBe(false);
    expect(counter()).toBe("2 / 3");
    expect(dialogTitled("Keyboard shortcuts")).toBeNull();
    expectNoAction(spies);
  });

  it("the panel lists the keys that act in the view, named as their buttons are", async () => {
    await renderViewer({ entries: entriesOf(multi, single), albums: [FAVORITES] });
    await press("?");
    expect(shortcutRows(dialogTitled("Keyboard shortcuts")!)).toEqual([
      "? = Keyboard shortcuts",
      "Esc = Close",
      "← = Previous image",
      "→ = Next image",
      "+ or = = Zoom in",
      "- = Zoom out",
      "0 = Fit",
      "← ↑ → ↓ = Pan the zoomed image",
      "I = Info",
      "R = Reuse settings",
      "S = Use as source image",
      "Delete or Backspace = Move to trash",
      "A = Image albums",
    ]);
    await act(async () => root?.unmount());

    await renderViewer({ entries: entriesOf(single), sourceView: "album" });
    await press("?");
    let rows = shortcutRows(dialogTitled("Keyboard shortcuts")!);
    expect(rows).toContain("Delete or Backspace = Move job to trash");
    // One image, so no image to go to, and no albums to file it in.
    expect(rows.filter(row => row.startsWith("← =") || row.startsWith("→ =") || row.startsWith("A ="))).toEqual([]);
    await act(async () => root?.unmount());

    await renderViewer({ entries: entriesOf(trash(multi)), sourceView: "trash" });
    await press("?");
    rows = shortcutRows(dialogTitled("Keyboard shortcuts")!);
    expect(rows).toContain("Delete or Backspace = Delete permanently…");
    expect(rows.some(row => row.includes("Restore"))).toBe(false);
    await act(async () => root?.unmount());

    // A failed job without an image offers neither Use as source image nor zoom.
    await renderViewer({ entries: entriesOf(makeJob({ id: "keys-empty", state: "failed", error: "The renderer stopped." })) });
    await press("?");
    expect(shortcutRows(dialogTitled("Keyboard shortcuts")!)).toEqual([
      "? = Keyboard shortcuts",
      "Esc = Close",
      "I = Info",
      "R = Reuse settings",
      "Delete or Backspace = Move to trash",
    ]);
  });

  it("the Shortcuts button and the panel are in Traditional Chinese, named by their visible text", async () => {
    window.localStorage.setItem(LOCALE_STORAGE_KEY, "zh-Hant");
    await renderViewer({ entries: entriesOf(multi, single), albums: [FAVORITES] });
    const header = viewer().querySelector<HTMLElement>(".gallery-viewer__actions")!;
    const button = buttonWithText(header, "快捷鍵");
    expect(namesNotStartingWithVisibleText(viewer())).toEqual([]);
    await act(async () => { button.click(); });
    const panel = dialogTitled("鍵盤快捷鍵")!;
    expect(shortcutRows(panel)).toEqual([
      "? = 鍵盤快捷鍵",
      "Esc = 關閉",
      "← = 上一張圖片",
      "→ = 下一張圖片",
      "+ 或 = = 放大",
      "- = 縮小",
      "0 = 符合視窗",
      "← ↑ → ↓ = 平移放大後的圖片",
      "I = 資訊",
      "R = 沿用設定",
      "S = 用作來源圖片",
      "Delete 或 Backspace = 移到垃圾桶",
      "A = 圖片所屬相簿",
    ]);
    // Keycaps are printed in Latin letters on Taiwanese keyboards too.
    expect(englishWords(panel, ["Esc", "Delete", "Backspace"])).toEqual([]);
    expect(namesNotStartingWithVisibleText(panel)).toEqual([]);
    await act(async () => root?.unmount());

    await renderViewer({ entries: entriesOf(trash(multi)), sourceView: "trash" });
    await press("?");
    expect(shortcutRows(dialogTitled("鍵盤快捷鍵")!)).toContain("Delete 或 Backspace = 永久刪除…");
    await act(async () => root?.unmount());
    await renderViewer({ entries: entriesOf(multi), sourceView: "unfiled" });
    await press("?");
    expect(shortcutRows(dialogTitled("鍵盤快捷鍵")!)).toContain("Delete 或 Backspace = 將工作移到垃圾桶");
  });

  it("I does nothing with Ctrl, ⌘ or Alt held, and a held I toggles the details once", async () => {
    await renderViewer({ entries: entriesOf(multi) });
    const info = () => buttonWithText(viewer().querySelector<HTMLElement>(".gallery-viewer__actions"), "Info").getAttribute("aria-pressed");
    const start = info();
    for (const modifier of ["ctrlKey", "metaKey", "altKey"] as const) {
      for (const key of ["i", "I"]) expect((await press(key, { [modifier]: true })).defaultPrevented, `${modifier} ${key}`).toBe(false);
    }
    expect(info()).toBe(start);
    expect((await press("i", { repeat: true })).defaultPrevented).toBe(false);
    expect(info()).toBe(start);
    expect((await press("i")).defaultPrevented).toBe(true);
    expect(info()).not.toBe(start);
  });

  it("the panel names the touch gestures on a touch screen only, in both languages", async () => {
    const GESTURES = "Pinch or double-tap: zoom · swipe sideways: next/previous";
    await renderViewer({ entries: entriesOf(multi) });
    await press("?");
    expect(dialogTitled("Keyboard shortcuts")!.textContent).not.toContain(GESTURES);
    await act(async () => root?.unmount());

    vi.stubGlobal("matchMedia", ((media: string) => ({
      matches: media.includes("pointer: coarse"), media, onchange: null,
      addListener: () => undefined, removeListener: () => undefined,
      addEventListener: () => undefined, removeEventListener: () => undefined, dispatchEvent: () => false,
    })) as typeof window.matchMedia);
    await renderViewer({ entries: entriesOf(multi) });
    await press("?");
    expect(dialogTitled("Keyboard shortcuts")!.textContent).toContain(GESTURES);
    // The gestures have no key, so they are no row of the list.
    expect(shortcutRows(dialogTitled("Keyboard shortcuts")!).some(row => row.includes("Pinch"))).toBe(false);
    await act(async () => root?.unmount());

    window.localStorage.setItem(LOCALE_STORAGE_KEY, "zh-Hant");
    await renderViewer({ entries: entriesOf(multi) });
    await press("?");
    expect(dialogTitled("鍵盤快捷鍵")!.textContent).toContain("雙指開合或點兩下：縮放 · 左右滑動：上一張／下一張");
  });

  it("the viewer's buttons, the Shortcuts button among them, are named by their visible text", async () => {
    await renderViewer({ entries: entriesOf(multi, single), albums: [FAVORITES] });
    expect(namesNotStartingWithVisibleText(viewer())).toEqual([]);
    await press("?");
    expect(namesNotStartingWithVisibleText(dialogTitled("Keyboard shortcuts")!)).toEqual([]);
  });
});

describe("GalleryImageViewer shortcuts in the gallery", () => {
  type FetchMock = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;

  async function renderGallery(fetchMock: FetchMock, props: { onReuse?: (job: Job) => void; onUseSource?: (source: unknown) => void } = {}): Promise<HTMLDivElement> {
    vi.stubGlobal("fetch", withJobBatches(fetchMock));
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
    await act(async () => {
      root?.render(<AppProviders><GalleryArea initialView="all" {...props} /></AppProviders>);
      await flushRequests();
    });
    return container;
  }

  /** The gallery's jobs, taken out of the list as they move to the trash. */
  function galleryFetch(jobs: Job[]): ReturnType<typeof vi.fn<FetchMock>> {
    const trashed = new Set<string>();
    return vi.fn<FetchMock>((input) => {
      const path = String(input);
      if (path === "/jobs?limit=24") return Promise.resolve(jsonResponse(jobs.filter(value => !trashed.has(value.id))));
      const move = /^\/jobs\/([^/]+)\/trash$/.exec(path);
      if (move) {
        trashed.add(move[1]!);
        return Promise.resolve(jsonResponse({ ...jobs.find(value => value.id === move[1])!, trashed_at: TRASHED_AT }));
      }
      const restore = /^\/jobs\/([^/]+)\/restore$/.exec(path);
      if (restore) {
        trashed.delete(restore[1]!);
        return Promise.resolve(jsonResponse(jobs.find(value => value.id === restore[1])!));
      }
      if (/^\/jobs\/[^/]+\/albums$/.test(path) || path === "/albums") return Promise.resolve(jsonResponse([]));
      if (path === "/jobs/trash/summary") return Promise.resolve(jsonResponse({ count: trashed.size, retention_days: 30 }));
      throw new Error("Unexpected request " + path);
    });
  }

  async function openFromTile(target: HTMLElement, id: string): Promise<HTMLButtonElement> {
    const tile = target.querySelector<HTMLButtonElement>(`button.gallery-tile-action[aria-label^="${id} "]`)!;
    await act(async () => { tile.focus(); tile.click(); await flushRequests(); });
    await act(async () => { loadViewerImages(document.body); });
    expect(document.activeElement).toBe(content());
    return tile;
  }

  it("Delete moves the job to the trash with Undo, shows the next image with the viewer's keys still working, and closes on the last", async () => {
    const first = jobWithImages("gallery-first", 1);
    const second = jobWithImages("gallery-second", 1);
    const target = await renderGallery(galleryFetch([first, second]));
    await openFromTile(target, first.id);
    await press("Delete");
    expect(content()?.textContent).toContain("Job gallery-second");
    const toast = viewerToast();
    expect(toast?.textContent).toContain("1 job moved to the trash");
    expect(buttonWithText(toast, "Undo")).toBeDefined();
    // Focus stays on the viewer's content, so the next key acts on the next image.
    expect(document.activeElement).toBe(content());
    await press("Backspace");
    expect(content()).toBeNull();
    expect(document.activeElement).toBe(target.querySelector(".gallery-main"));
  });

  it("with the viewer open, its Undo shows inside the viewer, works by keyboard and by click, and brings the job back into the viewer", async () => {
    const first = jobWithImages("undo-first", 1);
    const second = jobWithImages("undo-second", 1);
    const third = jobWithImages("undo-third", 1);
    const fetchMock = galleryFetch([first, second, third]);
    const target = await renderGallery(fetchMock);
    await openFromTile(target, second.id);
    expect(counter()).toBe("2 / 3");
    for (const activate of ["keyboard", "click"] as const) {
      // By key, then by the button.
      if (activate === "keyboard") await press("Delete");
      else await act(async () => { buttonWithText(viewer(), "Move to trash").click(); await flushRequests(); });
      expect(content()?.textContent).toContain("Job undo-third");
      expect(counter()).toBe("2 / 2");
      // The toast is inside the viewer's content, within its focus trap, and not under the viewer.
      const undo = buttonWithText(viewerToast(), "Undo");
      const trashToasts = () => Array.from(document.body.querySelectorAll(".undo-toast"));
      expect(trashToasts()).toEqual([viewerToast()]);
      await act(async () => {
        if (activate === "keyboard") {
          // Enter or Space on a focused button is a click with detail 0.
          undo.focus();
          undo.click();
        } else {
          undo.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, detail: 1 }));
        }
        await flushRequests();
      });
      expect(fetchMock).toHaveBeenCalledWith("/jobs/undo-second/restore", expect.anything());
      // Back in the viewer's session at its place, with the image shown kept and focus back on the content.
      expect(counter()).toBe("3 / 3");
      expect(content()?.textContent).toContain("Job undo-third");
      expect(viewerToast()).toBeNull();
      expect(document.activeElement).toBe(content());
      await press("ArrowLeft");
      expect(content()?.textContent).toContain("Job undo-second");
    }
    // Closing the viewer with a toast shown hands the toast back to the gallery.
    await press("Delete");
    expect(viewerToast()).not.toBeNull();
    await act(async () => { buttonWithText(viewer().querySelector(".gallery-viewer__actions"), "Close").click(); await flushRequests(); });
    expect(content()).toBeNull();
    expect(target.querySelector(".undo-toast")?.textContent).toContain("1 job moved to the trash");
    // The viewer announced it, so the gallery's status does not say it again as the viewer closes.
    expect(target.querySelector(".gallery-toast-status")!.textContent).toBe("");
  });

  it("keys pressed on the toast inside the viewer do nothing to the viewer, and the toast's Undo still works", async () => {
    const jobs = ["toast-first", "toast-second", "toast-third"].map(id => jobWithImages(id, 1));
    const onReuse = vi.fn();
    const onUseSource = vi.fn();
    const fetchMock = galleryFetch(jobs);
    const target = await renderGallery(fetchMock, { onReuse, onUseSource });
    await openFromTile(target, "toast-second");
    await press("Delete");
    await act(async () => { loadViewerImages(document.body); });
    expect(content()?.textContent).toContain("Job toast-third");
    const posts = () => fetchMock.mock.calls.filter(([, init]) => init?.method === "POST").map(([input]) => String(input));
    expect(posts()).toEqual(["/jobs/toast-second/trash"]);
    const canvasEl = viewer().querySelector<HTMLElement>(".gallery-viewer__canvas")!;
    const zoomText = () => document.getElementById(canvasEl.getAttribute("aria-describedby") ?? "")?.textContent;
    expect(zoomText()).toBe("Zoom 50%");
    // The toast lies beside the controls, outside the canvas.
    expect(viewer().querySelector(".gallery-viewer__nav .gallery-viewer__undo .undo-toast")).toBe(viewerToast());
    expect(canvasEl.contains(viewerToast())).toBe(false);
    const undo = buttonWithText(viewerToast(), "Undo");
    const close = viewerToast()!.querySelector<HTMLButtonElement>('[aria-label="Close"]')!;
    for (const button of [undo, close]) {
      await act(async () => { button.focus(); });
      for (const key of ["Delete", "Backspace", "r", "s", "a", "?", "ArrowLeft", "ArrowRight", "+", "-", "0", "i"]) {
        expect((await press(key, {}, button)).defaultPrevented, `${button.textContent} ${key}`).toBe(false);
      }
    }
    // Nor does the wheel over the toast zoom the image.
    await act(async () => { undo.dispatchEvent(new WheelEvent("wheel", { deltaY: -100, bubbles: true, cancelable: true })); });
    expect(zoomText()).toBe("Zoom 50%");
    expect(posts()).toEqual(["/jobs/toast-second/trash"]);
    expect(onReuse).not.toHaveBeenCalled();
    expect(onUseSource).not.toHaveBeenCalled();
    expect(dialogTitled("Keyboard shortcuts")).toBeNull();
    expect(counter()).toBe("2 / 2");
    expect(content()?.textContent).toContain("Job toast-third");
    expect(viewer().querySelector('[aria-label="Details"]')).not.toBeNull();
    expect(viewerToast()).not.toBeNull();
    await act(async () => { undo.focus(); undo.click(); await flushRequests(); });
    expect(posts()).toEqual(["/jobs/toast-second/trash", "/jobs/toast-second/restore"]);
    expect(counter()).toBe("3 / 3");
    expect(document.activeElement).toBe(content());
  });

  it("Escape pressed in the toast neither closes the viewer nor dismisses the toast; from the content it closes the viewer", async () => {
    const jobs = ["escape-first", "escape-second"].map(id => jobWithImages(id, 1));
    const target = await renderGallery(galleryFetch(jobs));
    await openFromTile(target, "escape-first");
    await press("Delete");
    const undo = buttonWithText(viewerToast(), "Undo");
    const close = viewerToast()!.querySelector<HTMLButtonElement>('[aria-label="Close"]')!;
    for (const button of [undo, close]) {
      await act(async () => { button.focus(); });
      await press("Escape", {}, button);
      await settleFocus();
      expect(content(), button.textContent ?? "").not.toBeNull();
      expect(viewerToast()).not.toBeNull();
      expect(document.activeElement).toBe(button);
    }
    // Undo by keyboard gives focus back to the content, out of the toast, where Escape is the viewer's again.
    await act(async () => { undo.focus(); undo.click(); await flushRequests(); });
    expect(viewerToast()).toBeNull();
    expect(document.activeElement).toBe(content());
    await press("Escape");
    expect(content()).toBeNull();
    // Focus moved out of the toast, as Tab or Shift+Tab does, makes Escape the viewer's again too.
    await openFromTile(target, "escape-first");
    await press("Delete");
    await act(async () => { buttonWithText(viewerToast(), "Undo").focus(); });
    await act(async () => { content()!.focus(); });
    expect(viewerToast()).not.toBeNull();
    await press("Escape");
    expect(content()).toBeNull();
  });

  it("the toast lies between Previous and Next, in a slot that stays while empty, outside the canvas", async () => {
    const jobs = ["slot-first", "slot-second"].map(id => jobWithImages(id, 1));
    const target = await renderGallery(galleryFetch(jobs));
    await openFromTile(target, "slot-first");
    const nav = viewer().querySelector<HTMLElement>(".gallery-viewer__nav")!;
    const slot = nav.querySelector<HTMLElement>(".gallery-viewer__undo")!;
    const canvasEl = viewer().querySelector<HTMLElement>(".gallery-viewer__canvas")!;
    // Before any move the slot is there, empty, between Previous and Next.
    expect(Array.from(nav.children).map(child => child.getAttribute("aria-label") ?? child.className)).toEqual(["Previous image", "gallery-viewer__undo", "Next image"]);
    expect(slot.childElementCount).toBe(0);
    await press("Delete");
    expect(slot.querySelector(".undo-toast")).toBe(viewerToast());
    expect(canvasEl.contains(viewerToast())).toBe(false);
    // The row comes before the canvas, so the toast is above the image, not over it.
    expect(nav.compareDocumentPosition(canvasEl) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(nav.contains(canvasEl)).toBe(false);
  });

  it("three moves to the trash in a row share one toast that counts three, whose Undo brings each job back to its place", async () => {
    const jobs = ["row-a", "row-b", "row-c", "row-d", "row-e"].map(id => jobWithImages(id, 1));
    const fetchMock = galleryFetch(jobs);
    const target = await renderGallery(fetchMock);
    await openFromTile(target, "row-b");
    expect(counter()).toBe("2 / 5");
    await press("Delete");
    expect(viewerToast()?.textContent).toContain("1 job moved to the trash");
    await press("Delete");
    // By the button too, while the toast shows.
    await act(async () => { buttonWithText(viewer(), "Move to trash").click(); await flushRequests(); });
    expect(content()?.textContent).toContain("Job row-e");
    expect(counter()).toBe("2 / 2");
    // One toast, in the viewer and nowhere else, counting all three.
    expect(document.body.querySelectorAll(".undo-toast")).toHaveLength(1);
    expect(viewerToast()?.textContent).toContain("3 jobs moved to the trash");
    await act(async () => { buttonWithText(viewerToast(), "Undo").click(); await flushRequests(); });
    const posts = fetchMock.mock.calls.filter(([, init]) => init?.method === "POST").map(([input]) => String(input));
    expect(posts.filter(path => path.endsWith("/restore")).sort()).toEqual(["/jobs/row-b/restore", "/jobs/row-c/restore", "/jobs/row-d/restore"]);
    expect(viewerToast()).toBeNull();
    // Every job is back at its place, and the image shown is kept.
    expect(counter()).toBe("5 / 5");
    expect(content()?.textContent).toContain("Job row-e");
    const order: string[] = [];
    for (let step = 0; step < 4; step += 1) {
      await press("ArrowLeft");
      order.push(/Job (row-\w)/.exec(content()?.textContent ?? "")?.[1] ?? "");
    }
    expect(order).toEqual(["row-d", "row-c", "row-b", "row-a"]);
  });

  it("each move added to the toast starts its time again, which still pauses while focus is in the toast", async () => {
    const jobs = ["again-a", "again-b", "again-c"].map(id => jobWithImages(id, 1));
    const target = await renderGallery(galleryFetch(jobs));
    await openFromTile(target, "again-a");
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    try {
      await press("Delete");
      await act(async () => { vi.advanceTimersByTime(UNDO_TOAST_MS - 1000); });
      await press("Delete");
      expect(viewerToast()?.textContent).toContain("2 jobs moved to the trash");
      // The full time from the second move, not the second left from the first.
      await act(async () => { vi.advanceTimersByTime(UNDO_TOAST_MS - 1); });
      expect(viewerToast()).not.toBeNull();
      await act(async () => { buttonWithText(viewerToast(), "Undo").focus(); });
      await act(async () => { vi.advanceTimersByTime(UNDO_TOAST_MS * 2); });
      expect(viewerToast()).not.toBeNull();
      await act(async () => { content()!.focus(); });
      await act(async () => { vi.advanceTimersByTime(1); });
      expect(viewerToast()).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it("Ctrl+Z and ⌘Z are the toast's Undo from the viewer's content, a held key's repeat or Shift or Alt do nothing, and the panel lists them while Undo is offered", async () => {
    const jobs = ["keyz-a", "keyz-b", "keyz-c", "keyz-d"].map(id => jobWithImages(id, 1));
    const fetchMock = galleryFetch(jobs);
    const target = await renderGallery(fetchMock);
    await openFromTile(target, "keyz-a");
    const restores = () => fetchMock.mock.calls.map(([input]) => String(input)).filter(path => path.endsWith("/restore"));
    const panelRows = async () => {
      await press("?");
      const rows = shortcutRows(dialogTitled("Keyboard shortcuts")!);
      await act(async () => { dialogTitled("Keyboard shortcuts")!.querySelector<HTMLButtonElement>('button[aria-label="Close"]')!.click(); });
      return rows;
    };
    // Without a toast the keys do nothing and the panel leaves them out.
    expect((await press("z", { ctrlKey: true })).defaultPrevented).toBe(false);
    expect((await panelRows()).filter(row => row.includes("Ctrl+Z"))).toEqual([]);
    await act(async () => { content()!.focus(); });
    await press("Delete");
    await press("Delete");
    expect((await panelRows()).filter(row => row.includes("Ctrl+Z"))).toEqual(["Ctrl+Z or ⌘Z = Undo"]);
    await act(async () => { content()!.focus(); });
    for (const init of [{ ctrlKey: true, repeat: true }, { ctrlKey: true, shiftKey: true }, { ctrlKey: true, altKey: true }, { metaKey: true, shiftKey: true }]) {
      await press("z", init);
      expect(restores(), JSON.stringify(init)).toEqual([]);
    }
    expect(viewerToast()?.textContent).toContain("2 jobs moved to the trash");
    expect((await press("z", { ctrlKey: true })).defaultPrevented).toBe(true);
    expect(restores().sort()).toEqual(["/jobs/keyz-a/restore", "/jobs/keyz-b/restore"]);
    expect(viewerToast()).toBeNull();
    expect(counter()).toBe("3 / 4");
    expect(document.activeElement).toBe(content());
    // ⌘Z, and Z with Caps Lock, do the same.
    await press("Delete");
    expect((await press("Z", { metaKey: true })).defaultPrevented).toBe(true);
    expect(restores()).toHaveLength(3);
    expect(viewerToast()).toBeNull();
  });

  it("while the viewer is open its own statuses, mounted empty, say the toast and what Ctrl+Z restored, and the gallery's behind it say nothing", async () => {
    const jobs = ["live-a", "live-b", "live-c"].map(id => jobWithImages(id, 1));
    const target = await renderGallery(galleryFetch(jobs));
    await openFromTile(target, "live-a");
    const toastStatus = viewer().querySelector<HTMLElement>(".gallery-viewer__toast-status")!;
    const resultStatus = viewer().querySelector<HTMLElement>(".gallery-viewer__result-status")!;
    // On the page before there is anything to say, so what is put into them is announced.
    for (const status of [toastStatus, resultStatus]) {
      expect(status.getAttribute("role")).toBe("status");
      expect(status.getAttribute("aria-live")).toBe("polite");
      expect(status.textContent).toBe("");
    }
    await press("Delete");
    await press("Delete");
    expect(viewer().querySelector(".gallery-viewer__toast-status")).toBe(toastStatus);
    expect(toastStatus.textContent).toBe("2 jobs moved to the trash");
    // The toast is not a live region of its own, which would have come with its text.
    expect(viewerToast()!.getAttribute("role")).toBeNull();
    expect(target.querySelector(".gallery-toast-status")!.textContent).toBe("");
    await press("z", { ctrlKey: true });
    expect(viewer().querySelector(".gallery-viewer__result-status")).toBe(resultStatus);
    expect(resultStatus.textContent).toBe("Restored 2 jobs, with their albums.");
    expect(toastStatus.textContent).toBe("");
    // What Ctrl+Z restored is announced inside the viewer, not from the gallery behind its modal.
    expect(target.querySelector(".gallery-result-status")!.textContent).toBe("");
  });

  it("closing the viewer does not give the gallery's statuses text the viewer has already announced, however often it is opened and closed", async () => {
    const jobs = ["again-a", "again-b", "again-c"].map(id => jobWithImages(id, 1));
    const target = await renderGallery(galleryFetch(jobs));
    await openFromTile(target, "again-a");
    await press("Delete");
    await press("z", { ctrlKey: true });
    await press("Delete");
    const toastStatus = target.querySelector<HTMLElement>(".gallery-toast-status")!;
    const resultStatus = target.querySelector<HTMLElement>(".gallery-result-status")!;
    expect(viewer().querySelector(".gallery-viewer__result-status")!.textContent).toBe("Restored 1 job, with their albums.");
    const changes: MutationRecord[] = [];
    const watch = new MutationObserver(records => changes.push(...records));
    for (const status of [toastStatus, resultStatus]) watch.observe(status, { childList: true, characterData: true, subtree: true });
    try {
      for (let round = 0; round < 2; round += 1) {
        await act(async () => { buttonWithText(viewer().querySelector(".gallery-viewer__actions"), "Close").click(); await flushRequests(); });
        expect(content()).toBeNull();
        // The toast and the last result are still there, the viewer said both, and the gallery says nothing of either.
        expect(target.querySelector(".undo-toast")).not.toBeNull();
        await act(async () => { await Promise.resolve(); });
        changes.push(...watch.takeRecords());
        expect(changes).toEqual([]);
        expect(toastStatus.textContent).toBe("");
        expect(resultStatus.textContent).toBe("");
        const reopened = target.querySelector<HTMLButtonElement>('button.gallery-tile-action[aria-label^="again-c "]')!;
        await act(async () => { reopened.focus(); reopened.click(); await flushRequests(); });
        await act(async () => { loadViewerImages(document.body); });
        expect(content()).not.toBeNull();
        // A viewer opened later does not mount with what an earlier one announced already in its statuses.
        expect(viewer().querySelector(".gallery-viewer__toast-status")!.textContent).toBe("");
        expect(viewer().querySelector(".gallery-viewer__result-status")!.textContent).toBe("");
      }
    } finally {
      watch.disconnect();
    }
  });

  it("Ctrl+Z is the toast's Undo by its physical key on a layout of other letters, but not where that key types another Latin letter", async () => {
    const jobs = ["code-a", "code-b", "code-c"].map(id => jobWithImages(id, 1));
    const fetchMock = galleryFetch(jobs);
    const target = await renderGallery(fetchMock);
    await openFromTile(target, "code-a");
    const restores = () => fetchMock.mock.calls.map(([input]) => String(input)).filter(path => path.endsWith("/restore"));
    await press("Delete");
    // The AZERTY key in Z's place types W, which is Ctrl+W's, so it does nothing.
    expect((await press("w", { ctrlKey: true, code: "KeyZ" })).defaultPrevented).toBe(false);
    expect(restores()).toEqual([]);
    // A Cyrillic layout types я there.
    expect((await press("я", { ctrlKey: true, code: "KeyZ" })).defaultPrevented).toBe(true);
    expect(restores()).toEqual(["/jobs/code-a/restore"]);
    // The guards hold for it: not with Shift, not as a held key's repeat.
    await press("Delete");
    for (const init of [{ shiftKey: true }, { repeat: true }]) await press("я", { ctrlKey: true, code: "KeyZ", ...init });
    expect(restores()).toHaveLength(1);
  });

  it("a toast that goes while it holds focus gives it back to the viewer's content without scrolling", async () => {
    const jobs = ["scroll-a", "scroll-b", "scroll-c"].map(id => jobWithImages(id, 1));
    const target = await renderGallery(galleryFetch(jobs));
    await openFromTile(target, "scroll-a");
    await press("Delete");
    const focus = vi.spyOn(content()!, "focus");
    const undo = buttonWithText(viewerToast(), "Undo");
    await act(async () => { undo.focus(); });
    await act(async () => { viewerToast()!.querySelector<HTMLButtonElement>('[aria-label="Close"]')!.click(); await flushRequests(); });
    expect(viewerToast()).toBeNull();
    expect(focus).toHaveBeenCalledWith({ preventScroll: true });
    expect(document.activeElement).toBe(content());
  });

  it("in Traditional Chinese the toast counts the moves and the panel lists Ctrl+Z and ⌘Z as 復原", async () => {
    window.localStorage.setItem(LOCALE_STORAGE_KEY, "zh-Hant");
    const jobs = ["zh-a", "zh-b", "zh-c"].map(id => jobWithImages(id, 1));
    const target = await renderGallery(galleryFetch(jobs));
    const tile = target.querySelector<HTMLButtonElement>('button.gallery-tile-action[aria-label*="zh-a"]')!;
    await act(async () => { tile.focus(); tile.click(); await flushRequests(); });
    await act(async () => { loadViewerImages(document.body); });
    await press("Delete");
    await press("Delete");
    expect(viewerToast()?.textContent).toContain("已將 2 個工作移到垃圾桶");
    expect(buttonWithText(viewerToast(), "復原")).toBeDefined();
    expect(viewerToast()!.querySelector('[aria-label="關閉"]')).not.toBeNull();
    expect(englishWords(viewerToast()!, [])).toEqual([]);
    await press("?");
    const panel = dialogTitled("鍵盤快捷鍵")!;
    expect(shortcutRows(panel)).toContain("Ctrl+Z 或 ⌘Z = 復原");
    expect(englishWords(panel, ["Esc", "Delete", "Backspace", "Ctrl"])).toEqual([]);
  });

  it("the toast keeps the time it has left when the viewer closes and it moves back to the gallery", async () => {
    const first = jobWithImages("clock-first", 1);
    const second = jobWithImages("clock-second", 1);
    const target = await renderGallery(galleryFetch([first, second]));
    await openFromTile(target, first.id);
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    try {
      await press("Delete");
      expect(viewerToast()).not.toBeNull();
      await act(async () => { vi.advanceTimersByTime(3000); });
      await act(async () => { buttonWithText(viewer().querySelector(".gallery-viewer__actions"), "Close").click(); await flushRequests(); });
      const galleryToast = () => target.querySelector(".undo-toast") ?? undefined;
      expect(galleryToast()).toBeDefined();
      // Its whole time in all: 3 s in the viewer and the rest in the gallery, not its whole time again.
      await act(async () => { vi.advanceTimersByTime(UNDO_TOAST_MS - 3000 - 100); });
      expect(galleryToast()).toBeDefined();
      await act(async () => { vi.advanceTimersByTime(200); });
      expect(galleryToast()).toBeUndefined();
    } finally {
      vi.useRealTimers();
    }
  });

  it("R and S close the viewer and give focus back to the tile that opened it, as their buttons do", async () => {
    const value = jobWithImages("gallery-keys", 1);
    const onReuse = vi.fn();
    const onUseSource = vi.fn();
    const target = await renderGallery(galleryFetch([value]), { onReuse, onUseSource });
    let tile = await openFromTile(target, value.id);
    await press("r");
    await settleFocus();
    expect(onReuse).toHaveBeenCalledExactlyOnceWith(value);
    expect(content()).toBeNull();
    expect(document.activeElement).toBe(tile);

    tile = await openFromTile(target, value.id);
    await press("s");
    await settleFocus();
    expect(onUseSource).toHaveBeenCalledExactlyOnceWith({ kind: "image", job_id: "gallery-keys", index: 0 });
    expect(content()).toBeNull();
    expect(document.activeElement).toBe(tile);
  });
});
