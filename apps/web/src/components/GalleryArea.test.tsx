import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Job } from "../api/client";
import { makeJob, makeJobImage } from "../test-factories";
import { sourceUrl } from "../api/client";
import type { ImageSourceReference } from "./generate/SourceImageField";
import GalleryArea, { UNDO_TOAST_MS } from "./gallery/GalleryArea";
import { AppProviders } from "../theme";
import { GALLERY_COLUMNS_KEY, GALLERY_TILE_SIZE_KEY } from "./gallery/galleryThumbnails";
import { SHEET_SNAP_DISTANCE, sheetExpandedAfterDrag } from "./viewer/GalleryImageViewer";
import { loadViewerImages, stubViewerGeometry } from "./viewerTestKit";
import { withJobBatches } from "./jobBatchTestKit";
import { openView, openAlbum } from "./galleryNavTestKit";

type FetchMock = (
  input: RequestInfo | URL,
  init?: RequestInit,
) => Promise<Response>;

type GalleryProps = {
  onReuse?: (job: Job) => void;
  onUseSource?: (source: ImageSourceReference) => void;
  onJobsDeleted?: (jobIds: string[]) => void;
  initialView?: "favorites" | "all";
  failureJobToView?: Job | null;
  onFailureJobViewed?: () => void;
};

let root: Root | undefined;
let container: HTMLDivElement | undefined;
const originalClipboardDescriptor = Object.getOwnPropertyDescriptor(navigator, "clipboard");

Object.defineProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT", {
  configurable: true,
  value: true,
});

function job(
  state: Job["state"],
  overrides: Partial<Job> = {},
): Job {
  return makeJob({ state, ...overrides });
}

function jsonResponse(body: unknown, status = 200): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  } as Response;
}

async function flushRequests(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
}

async function renderGallery(
  props: GalleryProps = {},
  customFetch?: FetchMock,
  // Renders the gallery inside a scrolling gallery column, as the layout does from 64em.
  { inScrollingColumn = false }: { inScrollingColumn?: boolean } = {},
): Promise<HTMLDivElement> {
  const originalFetch = globalThis.fetch;
  vi.stubGlobal("fetch", customFetch ?? ((input: RequestInfo | URL, init?: RequestInit) => {
    const path = String(input).split("?")[0];
    if (path.endsWith("/albums")) return Promise.resolve(jsonResponse([]));
    if (path.endsWith("/jobs/trash/summary")) return Promise.resolve(jsonResponse({ count: 0, retention_days: 30 }));
    return originalFetch(input, init);
  }));
  container = document.createElement("div");
  if (inScrollingColumn) {
    container.className = "studio-gallery-column";
    container.style.overflowY = "auto";
  }
  document.body.append(container);
  root = createRoot(container);
  await act(async () => {
    root?.render(
      <AppProviders>
        <GalleryArea initialView="all" {...props} />
      </AppProviders>,
    );
    await flushRequests();
  });
  return container;
}

async function rerenderGallery(props: GalleryProps): Promise<void> {
  await act(async () => {
    root?.render(
      <AppProviders>
        <GalleryArea initialView="all" {...props} />
      </AppProviders>,
    );
    await flushRequests();
  });
}

function dialogContaining(text: string): HTMLElement | null {
  return (
    Array.from(document.body.querySelectorAll<HTMLElement>('[role="dialog"]')).find(
      (dialog) => dialog.textContent?.includes(text),
    ) ?? null
  );
}

function expectWrappedWithoutClamp(element: Element | null): void {
  expect(element).not.toBeNull();
  expect(element?.hasAttribute("data-line-clamp")).toBe(false);
  expect((element as HTMLElement | null)?.style.getPropertyValue("-webkit-line-clamp")).toBe("");
  expect((element as HTMLElement | null)?.style.getPropertyValue("overflow-wrap")).toBe("anywhere");
}

/** The lines of the viewer's Settings: each row's text, in order. */
function settingLines(scope: ParentNode | null): string[] {
  const rows = scope?.querySelector('[aria-label="Generation parameters"]')?.children ?? [];
  return Array.from(rows, (row) => row.textContent?.replace(/\s+/g, " ").trim() ?? "");
}

function buttonWithText(
  parent: ParentNode | null,
  text: string,
): HTMLButtonElement {
  const button = Array.from(
    parent?.querySelectorAll<HTMLButtonElement>("button") ?? [],
  ).find((candidate) => candidate.textContent?.trim() === text);
  if (button === undefined) {
    throw new Error(`Expected a ${text} button`);
  }
  return button;
}

async function openTrashDetails(
  target: HTMLDivElement,
  jobId: string,
): Promise<HTMLElement> {
  const card = target.querySelector<HTMLButtonElement>(
    `button.gallery-tile-action[aria-label^="${jobId} "]`,
  );
  if (card === null) {
    throw new Error(`Expected gallery card for ${jobId}`);
  }
  await act(async () => {
    card.click();
    await flushRequests();
  });
  return dialogContaining("Image viewer")!;
}

/** Makes the phone media query, below 48em, match, along with the gallery-first one below 64em. */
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

/** A media query stub whose phone width can change, notifying listeners as a rotation would. */
function stubSwitchableWidth(phone: boolean): (next: boolean) => void {
  let current = phone;
  const listeners = new Set<{ media: string; listener: (event: MediaQueryListEvent) => void }>();
  const matches = (media: string) => media.includes("max-width: 63.999em") || (current && media.includes("max-width: 47.999em"));
  vi.stubGlobal("matchMedia", ((media: string) => ({
    get matches() { return matches(media); },
    media,
    onchange: null,
    addListener: () => undefined,
    removeListener: () => undefined,
    addEventListener: (_type: string, listener: (event: MediaQueryListEvent) => void) => { listeners.add({ media, listener }); },
    removeEventListener: (_type: string, listener: (event: MediaQueryListEvent) => void) => {
      for (const entry of listeners) if (entry.listener === listener) listeners.delete(entry);
    },
    dispatchEvent: () => false,
  })) as typeof window.matchMedia);
  return (next: boolean) => {
    current = next;
    for (const { media, listener } of listeners) listener({ matches: matches(media), media } as MediaQueryListEvent);
  };
}

function gridColumns(target: ParentNode): string {
  return target.querySelector<HTMLElement>('[aria-label="All jobs grid"]')!.style.gridTemplateColumns;
}

/** A click as a pointer makes it; `click()` makes one with detail 0, as a keyboard does. */
function pointerClick(target: Element): void {
  target.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, detail: 1 }));
}

function pointer(target: Element, type: string, clientY: number): void {
  const Constructor = window.PointerEvent ?? MouseEvent;
  target.dispatchEvent(new Constructor(type, { bubbles: true, cancelable: true, clientY, pointerId: 1, pointerType: "touch", button: 0 } as PointerEventInit));
}

afterEach(async () => {
  if (root !== undefined) {
    await act(async () => {
      root?.unmount();
    });
  }
  root = undefined;
  container?.remove();
  container = undefined;
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  if (originalClipboardDescriptor) Object.defineProperty(navigator, "clipboard", originalClipboardDescriptor);
  else Reflect.deleteProperty(navigator, "clipboard");
  vi.restoreAllMocks();
  window.localStorage.clear();
});

describe("GalleryArea", () => {
  it("renders jobs newest first with images from the configured api base", async () => {
    const apiBase = "https://images.example.test/prefix";
    vi.stubEnv("VITE_API_BASE", apiBase);
    const older = job("failed", {
      id: "older-job",
      created_at: "2026-01-01T00:00:00Z",
    });
    const newerImage = makeJobImage(0, { url: "/jobs/newer-job/images/0" });
    const newer = job("succeeded", {
      id: "newer-job",
      created_at: "2026-01-02T00:00:00Z",
      images: [newerImage],
    });
    const fetchMock = vi
      .fn<FetchMock>()
      .mockResolvedValueOnce(jsonResponse([older, newer]));
    vi.stubGlobal("fetch", fetchMock);

    const target = await renderGallery();
    const jobButtons = Array.from(
      target.querySelectorAll<HTMLButtonElement>(
        'button.gallery-tile-action[aria-label$="view details"]',
      ),
    );

    expect(
      jobButtons.map((button) => button.getAttribute("aria-label")),
    ).toEqual([
      "newer-job succeeded, view details",
      "older-job failed, view details",
    ]);
    expect(target.querySelector("img")?.getAttribute("src")).toBe(
      apiBase + "/jobs/newer-job/images/0/thumbnail?size=256",
    );
    expect(target.textContent).toContain("failed");
    expect(fetchMock).toHaveBeenCalledWith(apiBase + "/jobs?limit=24", { method: "GET" });
  });

  it("reloads when Refresh is clicked", async () => {
    const fetchMock = vi
      .fn<FetchMock>()
      .mockResolvedValue(jsonResponse([]));
    vi.stubGlobal("fetch", fetchMock);

    const target = await renderGallery();
    expect(fetchMock).toHaveBeenCalledTimes(1);

    await act(async () => {
      target.querySelector<HTMLButtonElement>("button")?.click();
      await flushRequests();
    });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("shows the left and right prompts of a side by side job beside the scene prompt", async () => {
    const detailJob = job("succeeded", {
      id: "regions-job",
      images: [makeJobImage(0, { url: "/jobs/regions-job/images/0" })],
      inputs: {
        seed: 1,
        prompt: "2girls, park",
        negative_prompt: "blurry",
        steps: 20,
        regions: { layout: "side_by_side", parts: ["silver hair", ""] },
      },
    });
    vi.stubGlobal("fetch", vi.fn<FetchMock>().mockResolvedValueOnce(jsonResponse([detailJob])));

    const target = await renderGallery();
    await act(async () => {
      target.querySelector<HTMLButtonElement>('button[aria-label^="regions-job succeeded, "]')?.click();
      await flushRequests();
    });

    const text = document.body.querySelector<HTMLElement>('[role="dialog"]')?.textContent ?? "";
    expect(text).toContain("Prompt: 2girls, park");
    expect(text).toContain("Left prompt (A): silver hair");
    expect(text).toContain("Right prompt (B): empty");
    expect(text.indexOf("Left prompt (A)")).toBeLessThan(text.indexOf("Negative prompt:"));
  });

  it("shows the selected image and the seed, prompt, negative prompt, and steps from inputs", async () => {
    const detailJob = job("succeeded", {
      id: "details-job",
      images: [
        makeJobImage(0, { url: "/jobs/details-job/images/0" }),
        makeJobImage(1, { url: "/jobs/details-job/images/1" }),
      ],
      inputs: {
        seed: 42,
        prompt: "moonlit fox",
        negative_prompt: "blurry",
        steps: 33,
        denoise: 0.4,
        source_image: { kind: "image", job_id: "origin-job", index: 1, sha256: "abc", size: 3, media_type: "image/png" },
      },
    });
    vi.stubGlobal(
      "fetch",
      vi.fn<FetchMock>().mockResolvedValueOnce(jsonResponse([detailJob])),
    );

    const target = await renderGallery();
    await act(async () => {
      target
        .querySelector<HTMLButtonElement>(
          'button[aria-label^="details-job succeeded, "]',
        )
        ?.click();
      await flushRequests();
    });

    const dialog = document.body.querySelector<HTMLElement>('[role="dialog"]');
    expect(dialog?.textContent).toContain("Image viewer");
    expect(dialog?.textContent).toContain("Seed: 42");
    expect(dialog?.textContent).toContain("Prompt: moonlit fox");
    expect(dialog?.textContent).toContain("Negative prompt: blurry");
    expect(dialog?.textContent).not.toContain("Tag groups:");
    expect(dialog?.textContent).not.toContain("Content level:");
    expect(dialog?.textContent).toContain("Steps: 33");
    expect(dialog?.textContent).toContain("Denoise: 0.4");
    expect(dialog?.querySelectorAll('img[alt^="Generated image"]')).toHaveLength(1);
    expect(dialog?.querySelector('img[alt="Source image"]')?.getAttribute("src")).toBe(sourceUrl(detailJob.id));
    expect(dialog?.querySelectorAll('[aria-label^="Use as source image (image "]')).toHaveLength(1);
    expect(dialog?.querySelectorAll('[aria-label="Image filmstrip"] button')).toHaveLength(2);
    expect(buttonWithText(dialog, "Reuse settings")).toBeDefined();
  });

  it("shows structured tag group and content settings beside the submitted prompt strings", async () => {
    const detailJob = job("succeeded", {
      id: "structured-details",
      images: [makeJobImage(0, { url: "/jobs/structured-details/images/0" })],
      inputs: {
        prompt: "typed, style, group, sensitive",
        negative_prompt: "typed negative, quality, explicit",
      },
      settings: {
        version: 1,
        prompt: "typed field only",
        negative_prompt: "typed negative field only",
        style_tags: ["style"],
        negative_tags: ["quality"],
        tag_groups: [
          { id: "group-1", name: "Lighting", kind: "style", tags: ["group"] },
        ],
        rating: "sensitive",
        character: null,
      },
    });
    vi.stubGlobal(
      "fetch",
      vi.fn<FetchMock>().mockResolvedValueOnce(jsonResponse([detailJob])),
    );

    const target = await renderGallery();
    await act(async () => {
      target.querySelector<HTMLButtonElement>(
        'button[aria-label^="structured-details succeeded, "]',
      )?.click();
      await flushRequests();
    });

    const dialog = document.body.querySelector<HTMLElement>('[role="dialog"]');
    expect(dialog?.textContent).toContain("Prompt: typed, style, group, sensitive");
    expect(dialog?.textContent).toContain("Negative prompt: typed negative, quality, explicit");
    // Each tag group is a line of its own under the label, its name followed by its tags.
    expect(settingLines(dialog)).toEqual(expect.arrayContaining(["Tag groups:", "Lighting (Style): group", "Content level: sensitive"]));
    expect(dialog?.textContent).not.toContain("Prompt: typed field only");
    expect(dialog?.textContent).not.toContain("Negative prompt: typed negative field only");
    expect(dialog?.textContent).not.toContain("Tag groups for");
  });

  it("lists each character's own tag groups next to the shared groups", async () => {
    const group = (id: string, name: string) => ({ id, name, kind: "style" as const, tags: [name.toLowerCase()] });
    const detailJob = job("succeeded", {
      id: "slot-group-details",
      images: [makeJobImage(0, { url: "/jobs/slot-group-details/images/0" })],
      inputs: { prompt: "scene", negative_prompt: "" },
      settings: {
        version: 2,
        prompt: "scene",
        negative_prompt: "",
        style_tags: [],
        negative_tags: [],
        tag_groups: [group("g-0", "Lighting")],
        rating: null,
        characters: [
          { id: "c-1", name: "Silver", tags: "silver hair", weight: 1, tag_groups: [group("g-1", "White shirt"), group("g-2", "Sitting")] },
          { id: "c-2", name: "Plain", tags: "maid", weight: 1 },
        ],
      },
    });
    vi.stubGlobal("fetch", vi.fn<FetchMock>().mockResolvedValueOnce(jsonResponse([detailJob])));

    const target = await renderGallery();
    await act(async () => {
      target.querySelector<HTMLButtonElement>(
        'button[aria-label^="slot-group-details succeeded, "]',
      )?.click();
      await flushRequests();
    });

    const dialog = document.body.querySelector<HTMLElement>('[role="dialog"]');
    const lines = settingLines(dialog);
    expect(lines.slice(lines.indexOf("Tag groups (shared):"), lines.indexOf("Content level: none"))).toEqual([
      "Tag groups (shared):", "Lighting (Style): lighting",
      "Character: Silver", "Weight for Silver: 1", "Tag groups for Silver:", "White shirt (Style): white shirt", "Sitting (Style): sitting",
      "Character: Plain", "Weight for Plain: 1",
    ]);
    expect(dialog?.textContent).not.toContain("Tag groups for Plain");
  });

  it("keeps the plain Tag groups label when no character has groups of its own", async () => {
    const detailJob = job("succeeded", {
      id: "no-slot-groups",
      images: [makeJobImage(0, { url: "/jobs/no-slot-groups/images/0" })],
      inputs: { prompt: "scene", negative_prompt: "" },
      settings: {
        version: 2,
        prompt: "scene",
        negative_prompt: "",
        style_tags: [],
        negative_tags: [],
        tag_groups: [{ id: "g-0", name: "Lighting", kind: "style" as const, tags: ["lighting"] }],
        rating: null,
        characters: [
          { id: "c-1", name: "Silver", tags: "silver hair", weight: 1 },
          { id: "c-2", name: "Plain", tags: "maid", weight: 1 },
        ],
      },
    });
    vi.stubGlobal("fetch", vi.fn<FetchMock>().mockResolvedValueOnce(jsonResponse([detailJob])));

    const target = await renderGallery();
    await act(async () => {
      target.querySelector<HTMLButtonElement>('button[aria-label^="no-slot-groups succeeded, "]')?.click();
      await flushRequests();
    });

    const text = document.body.querySelector<HTMLElement>('[role="dialog"]')?.textContent;
    expect(settingLines(document.body)).toEqual(expect.arrayContaining(["Tag groups:", "Lighting (Style): lighting"]));
    expect(text).not.toContain("(shared)");
    expect(text).not.toContain("Tag groups for");
  });

  it("opens a flattened snapshot from All jobs with bounded arrow navigation and a filmstrip", async () => {
    const first = job("succeeded", { id: "first", images: [makeJobImage(0), makeJobImage(1)] });
    const second = job("succeeded", { id: "second", images: [makeJobImage(0)] });
    vi.stubGlobal("fetch", vi.fn<FetchMock>().mockResolvedValueOnce(jsonResponse([first, second])));
    const target = await renderGallery();
    await act(async () => { target.querySelector<HTMLButtonElement>('[aria-label^="first succeeded, "]')!.click(); await flushRequests(); });
    let dialog = document.body.querySelector<HTMLElement>('[role="dialog"]')!;
    expect(dialog.textContent).toContain("1 / 3");
    expect(dialog.textContent).toContain("Job first");
    expect(dialog.querySelector<HTMLButtonElement>('[aria-label="Previous image"]')?.disabled).toBe(true);
    expect(dialog.querySelectorAll('[aria-label="Image filmstrip"] button')).toHaveLength(2);
    const content = dialog.querySelector<HTMLElement>('[aria-label="Image viewer content"]')!;
    await act(async () => { content.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true })); await flushRequests(); });
    dialog = document.body.querySelector<HTMLElement>('[role="dialog"]')!;
    expect(dialog.textContent).toContain("2 / 3");
    expect(dialog.querySelector<HTMLImageElement>('img[alt="Generated image 2 for job first"]')).not.toBeNull();
    await act(async () => { dialog.querySelector<HTMLButtonElement>('[aria-label="Image 1 of job first"]')!.click(); });
    expect(document.body.querySelector('[role="dialog"] img[alt="Generated image 1 for job first"]')).not.toBeNull();
    await act(async () => { window.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight" })); await flushRequests(); });
    expect(document.body.querySelector('[role="dialog"]')?.textContent).toContain("2 / 3");
    await act(async () => { content.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true })); await flushRequests(); });
    dialog = document.body.querySelector<HTMLElement>('[role="dialog"]')!;
    expect(dialog.textContent).toContain("3 / 3");
    expect(dialog.querySelector<HTMLButtonElement>('[aria-label="Next image"]')?.disabled).toBe(true);
    await act(async () => { dialog.querySelector<HTMLElement>('[aria-label="Image viewer content"]')!.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowLeft", bubbles: true })); await flushRequests(); });
    expect(document.body.querySelector('[role="dialog"]')?.textContent).toContain("2 / 3");
  });

  it("opens album snapshots in album order and fetches a job only once while navigating its items", async () => {
    const albumJob = job("succeeded", { id: "album-job", images: [makeJobImage(0), makeJobImage(1)] });
    const item0 = { job_id: albumJob.id, image_index: 0, url: albumJob.images[0]!.url, thumbnail_url: albumJob.images[0]!.thumbnail_url, added_at: "today" };
    const item1 = { ...item0, image_index: 1, url: albumJob.images[1]!.url, thumbnail_url: albumJob.images[1]!.thumbnail_url };
    const fetchMock = vi.fn<FetchMock>((input) => {
      const path = String(input);
      if (path === "/albums") return Promise.resolve(jsonResponse([{ id: "a", name: "Favorites", item_count: 2, created_at: "today" }]));
      if (path === "/albums/a/items") return Promise.resolve(jsonResponse([item1, item0]));
      if (path === "/jobs/album-job/albums") return Promise.resolve(jsonResponse([]));
      if (path === "/jobs?limit=24") return Promise.resolve(jsonResponse([]));
      if (path === "/jobs/album-job") return Promise.resolve(jsonResponse(albumJob));
      if (path === "/jobs/trash/summary") return Promise.resolve(jsonResponse({ count: 0, retention_days: 30 }));
      throw new Error("Unexpected request " + path);
    });
    vi.stubGlobal("fetch", fetchMock);
    const target = await renderGallery({}, fetchMock);
    await openAlbum("Favorites", target); await act(async () => { await flushRequests(); });
    await act(async () => { target.querySelector<HTMLButtonElement>('[aria-label="View image 2 for job album-job"]')!.click(); await flushRequests(); });
    let dialog = document.body.querySelector<HTMLElement>('[role="dialog"]')!;
    expect(dialog.textContent).toContain("1 / 2");
    expect(dialog.querySelector<HTMLImageElement>('img[alt="Generated image 2 for job album-job"]')).not.toBeNull();
    const content = dialog.querySelector<HTMLElement>('[aria-label="Image viewer content"]')!;
    await act(async () => { content.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true })); await flushRequests(); });
    dialog = document.body.querySelector<HTMLElement>('[role="dialog"]')!;
    expect(dialog.textContent).toContain("2 / 2");
    expect(fetchMock.mock.calls.filter(([input]) => String(input) === "/jobs/album-job")).toHaveLength(1);
  });

  it("prefetches neighbouring album jobs and preloads the next full image", async () => {
    const first = job("succeeded", { id: "prefetch-first", images: [makeJobImage(0)] });
    const next = job("succeeded", { id: "prefetch-next", images: [makeJobImage(0, { url: "/jobs/prefetch-next/images/0" })] });
    const item0 = { job_id: first.id, image_index: 0, url: first.images[0]!.url, thumbnail_url: first.images[0]!.thumbnail_url, added_at: "today" };
    const item1 = { job_id: next.id, image_index: 0, url: next.images[0]!.url, thumbnail_url: next.images[0]!.thumbnail_url, added_at: "today" };
    const requestedImages: string[] = [];
    class PreloadImage { set src(value: string) { requestedImages.push(value); } }
    vi.stubGlobal("Image", PreloadImage);
    const fetchMock = vi.fn<FetchMock>((input) => {
      const path = String(input);
      if (path === "/albums") return Promise.resolve(jsonResponse([{ id: "a", name: "Favorites", item_count: 2, created_at: "today" }]));
      if (path === "/albums/a/items") return Promise.resolve(jsonResponse([item0, item1]));
      if (path === "/jobs/prefetch-first/albums" || path === "/jobs/prefetch-next/albums") return Promise.resolve(jsonResponse([]));
      if (path === "/jobs?limit=24") return Promise.resolve(jsonResponse([]));
      if (path === "/jobs/prefetch-first") return Promise.resolve(jsonResponse(first));
      if (path === "/jobs/prefetch-next") return Promise.resolve(jsonResponse(next));
      if (path === "/jobs/trash/summary") return Promise.resolve(jsonResponse({ count: 0, retention_days: 30 }));
      throw new Error("Unexpected request " + path);
    });
    vi.stubGlobal("fetch", fetchMock);
    const target = await renderGallery({}, fetchMock);
    await openAlbum("Favorites", target); await act(async () => { await flushRequests(); });
    await act(async () => { target.querySelector<HTMLButtonElement>('[aria-label="View image 1 for job prefetch-first"]')!.click(); await flushRequests(); });
    expect(fetchMock.mock.calls.filter(([input]) => String(input) === "/jobs/prefetch-first")).toHaveLength(1);
    expect(fetchMock.mock.calls.filter(([input]) => String(input) === "/jobs/prefetch-next")).toHaveLength(1);
    expect(requestedImages).toContain("/jobs/prefetch-next/images/0");
    await act(async () => { document.body.querySelector<HTMLElement>('[aria-label="Image viewer content"]')!.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true })); await flushRequests(); });
    expect(fetchMock.mock.calls.filter(([input]) => String(input) === "/jobs/prefetch-next")).toHaveLength(1);
  });

  it("uses a full-screen modal dialog with modal semantics and Escape closes it", async () => {
    const selectedJob = job("succeeded", { id: "modal-job", images: [makeJobImage()] });
    vi.stubGlobal("fetch", vi.fn<FetchMock>().mockResolvedValueOnce(jsonResponse([selectedJob])));
    const target = await renderGallery();
    await act(async () => { target.querySelector<HTMLButtonElement>('[aria-label^="modal-job succeeded, "]')!.click(); await flushRequests(); });
    const dialog = document.body.querySelector<HTMLElement>('[role="dialog"]')!;
    expect(dialog.getAttribute("aria-modal")).toBe("true");
    expect(dialog.hasAttribute("data-full-screen")).toBe(true);
    await act(async () => { dialog.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })); await flushRequests(); });
    expect(document.body.querySelector('[role="dialog"]')).toBeNull();
  });

  it("opens a Trash snapshot and shows settings and the job error for image-less jobs", async () => {
    const trashed = [
      { ...job("failed", { id: "failed-job", error: "The renderer stopped.", inputs: { prompt: "saved prompt" } }), trashed_at: "2026-01-02T00:00:00Z" },
      { ...job("lost", { id: "lost-job", error: "The worker was lost.", inputs: { prompt: "lost prompt" } }), trashed_at: "2026-01-02T00:00:00Z" },
    ];
    const fetchMock = vi.fn<FetchMock>((input) => {
      const path = String(input);
      if (path === "/jobs?limit=24") return Promise.resolve(jsonResponse([]));
      if (path === "/jobs?limit=24&trashed=true") return Promise.resolve(jsonResponse(trashed));
      if (path === "/albums") return Promise.resolve(jsonResponse([]));
      if (path === "/jobs/trash/summary") return Promise.resolve(jsonResponse({ count: 2, retention_days: 30 }));
      throw new Error("Unexpected request " + path);
    });
    vi.stubGlobal("fetch", fetchMock);
    const target = await renderGallery({}, fetchMock);
    await openView("Trash", target); await act(async () => { await flushRequests(); });
    await act(async () => { target.querySelector<HTMLButtonElement>('[aria-label^="failed-job failed, "]')!.click(); await flushRequests(); });
    let dialog = document.body.querySelector<HTMLElement>('[role="dialog"]')!;
    expect(dialog.textContent).toContain("1 / 2");
    expect(dialog.textContent).toContain("The renderer stopped.");
    expect(dialog.textContent).toContain("Prompt: saved prompt");
    expect(dialog.textContent).toContain("Restore");
    expect(dialog.textContent).toContain("Delete permanently…");
    expect(dialog.querySelector('img[alt^="Generated image"]')).toBeNull();
    await act(async () => { dialog.querySelector<HTMLButtonElement>('[aria-label="Next image"]')!.click(); await flushRequests(); });
    dialog = document.body.querySelector<HTMLElement>('[role="dialog"]')!;
    expect(dialog.textContent).toContain("2 / 2");
    expect(dialog.textContent).toContain("The worker was lost.");
    expect(dialog.textContent).toContain("Prompt: lost prompt");
    expect(dialog.querySelector('img[alt^="Generated image"]')).toBeNull();
  });

  it.each(["Trash", "Unfiled"] as const)("View from %s switches to an All jobs viewer before using old-view entries", async origin => {
    const failed = job("failed", {
      id: "notice-failure",
      error: "The viewer shows this reason.",
      inputs: { prompt: "failed prompt" },
      created_at: "2026-01-03T00:00:00Z",
    });
    const allJobs = [
      failed,
      job("succeeded", { id: "all-second", inputs: { prompt: "all-second" }, created_at: "2026-01-02T00:00:00Z", images: [makeJobImage()] }),
      job("succeeded", { id: "all-third", inputs: { prompt: "all-third" }, created_at: "2026-01-01T00:00:00Z", images: [makeJobImage()] }),
    ];
    const trashed = [
      { ...job("succeeded", { id: "trash-first", inputs: { prompt: "trash-first" }, created_at: "2026-01-02T00:00:00Z", images: [makeJobImage()] }), trashed_at: "2026-01-02T00:00:00Z" },
      { ...job("succeeded", { id: "trash-second", inputs: { prompt: "trash-second" }, created_at: "2026-01-01T00:00:00Z", images: [makeJobImage()] }), trashed_at: "2026-01-01T00:00:00Z" },
    ];
    const unfiled = [
      job("succeeded", { id: "unfiled-first", inputs: { prompt: "unfiled-first" }, unfiled_indexes: [0], images: [makeJobImage()] }),
      job("succeeded", { id: "unfiled-second", inputs: { prompt: "unfiled-second" }, unfiled_indexes: [0], images: [makeJobImage()] }),
    ];
    const fetchMock = vi.fn<FetchMock>((input) => {
      const path = String(input);
      if (path === "/albums") return Promise.resolve(jsonResponse([]));
      if (path === "/jobs/trash/summary") return Promise.resolve(jsonResponse({ count: 2, retention_days: 30 }));
      if (path === "/jobs?limit=24&trashed=true") return Promise.resolve(jsonResponse(trashed));
      if (path === "/jobs?limit=24&unfiled=true") return Promise.resolve(jsonResponse(unfiled));
      if (path === "/jobs?limit=24") return Promise.resolve(jsonResponse(allJobs));
      throw new Error(`Unexpected request ${path}`);
    });
    vi.stubGlobal("fetch", fetchMock);
    const target = await renderGallery({}, fetchMock);
    await openView(origin, target);
    await act(async () => { await flushRequests(); });
    expect(fetchMock.mock.calls.some(([input]) => String(input).includes(origin === "Trash" ? "trashed=true" : "unfiled=true"))).toBe(true);

    await rerenderGallery({ failureJobToView: failed });
    await vi.waitFor(() => expect(dialogContaining("The viewer shows this reason.")).not.toBeNull());
    const viewer = dialogContaining("The viewer shows this reason.")!;
    expect(viewer.textContent).toContain("1 / 3");
    expect(viewer.textContent).not.toContain("trash-first");
    expect(viewer.textContent).not.toContain("unfiled-first");
    expect(target.querySelector('.gallery-view-tab--all[aria-current="true"]')).not.toBeNull();
    await act(async () => { viewer.querySelector<HTMLButtonElement>('[aria-label="Next image"]')!.click(); await flushRequests(); });
    expect(dialogContaining("Image viewer")?.textContent).toContain("2 / 3");
    expect(dialogContaining("Image viewer")?.textContent).toContain("Prompt: all-second");
  });

  it("replaces an already open viewer when the failure notice requests a reason", async () => {
    const selected = job("succeeded", { id: "existing-viewer", images: [makeJobImage()] });
    const failed = job("failed", { id: "notice-failure", error: "Replacement reason." });
    const fetchMock = vi.fn<FetchMock>((input) => {
      const path = String(input);
      if (path === "/albums") return Promise.resolve(jsonResponse([]));
      if (path === "/jobs/trash/summary") return Promise.resolve(jsonResponse({ count: 0, retention_days: 30 }));
      if (path === "/jobs?limit=24") return Promise.resolve(jsonResponse([selected, failed]));
      throw new Error(`Unexpected request ${path}`);
    });
    vi.stubGlobal("fetch", fetchMock);
    const target = await renderGallery({}, fetchMock);
    await act(async () => { target.querySelector<HTMLButtonElement>('[aria-label^="existing-viewer succeeded, "]')!.click(); await flushRequests(); });
    expect(document.body.querySelectorAll('[role="dialog"]')).toHaveLength(1);

    await rerenderGallery({ failureJobToView: failed });
    await vi.waitFor(() => expect(dialogContaining("Replacement reason.")).not.toBeNull());
    expect(document.body.querySelectorAll('[role="dialog"]')).toHaveLength(1);
  });

  /** Searches for "kw", then has the failure notice ask to view a failed job that the search does not list. */
  async function viewFailureUnderSearch(reason: string, searchLabel: string) {
    const match = job("succeeded", { id: "kw-match", inputs: { prompt: "kw" }, images: [makeJobImage()] });
    const failed = job("failed", { id: "notice-failure", error: reason, inputs: { prompt: "other" } });
    const jobPaths: string[] = [];
    const fetchMock = vi.fn<FetchMock>((input) => {
      const path = String(input);
      if (path === "/albums") return Promise.resolve(jsonResponse([]));
      if (path === "/jobs/trash/summary") return Promise.resolve(jsonResponse({ count: 0, retention_days: 30 }));
      if (path.startsWith("/jobs?")) {
        jobPaths.push(path);
        return Promise.resolve(jsonResponse(path.includes("q=kw") ? [match] : [failed, match]));
      }
      throw new Error(`Unexpected request ${path}`);
    });
    vi.stubGlobal("fetch", fetchMock);
    const target = await renderGallery({}, fetchMock);
    const searchBox = () => target.querySelector<HTMLInputElement>(`input[aria-label="${searchLabel}"]`)!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(searchBox(), "kw");
      searchBox().dispatchEvent(new Event("input", { bubbles: true }));
      searchBox().dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
      await flushRequests();
    });
    await vi.waitFor(() => expect(jobPaths.at(-1)).toContain("q=kw"));
    jobPaths.length = 0;
    await rerenderGallery({ failureJobToView: failed });
    await vi.waitFor(() => expect(dialogContaining(reason)).not.toBeNull());
    await act(async () => { await flushRequests(); });
    return { target, jobPaths, searchBox };
  }

  it("View keeps the search that is applied: the failed job shows in the viewer after the matches, and the grid still lists only the matches", async () => {
    const { target, jobPaths, searchBox } = await viewFailureUnderSearch("Kept search reason.", "Search prompts and tags");
    // The list read for the viewer is the searched one, never the unfiltered All jobs.
    expect(jobPaths.length).toBeGreaterThan(0);
    expect(jobPaths.every(path => path.includes("q=kw"))).toBe(true);
    expect(searchBox().value).toBe("kw");
    // The failed job is added after the match the filtered list holds, and is the one shown.
    await vi.waitFor(() => expect(dialogContaining("Kept search reason.")?.textContent).toContain("2 / 2"));
    expect(target.querySelector('[aria-label^="notice-failure "]')).toBeNull();
    expect(target.querySelector('[aria-label^="kw-match "]')).not.toBeNull();
  });

  it("the viewer says a failed job is not in the current search or filters, and Clear filters drops them and the note", async () => {
    const { jobPaths, searchBox } = await viewFailureUnderSearch("Noted reason.", "Search prompts and tags");
    const viewer = () => dialogContaining("Noted reason.")!;
    await vi.waitFor(() => expect(viewer().textContent).toContain("Not in the current search or filters"));
    // The note belongs to that job: the match before it has none.
    await act(async () => { viewer().querySelector<HTMLButtonElement>('[aria-label="Previous image"]')!.click(); await flushRequests(); });
    expect(dialogContaining("Image viewer")?.textContent).not.toContain("Not in the current search or filters");
    await act(async () => { dialogContaining("Image viewer")!.querySelector<HTMLButtonElement>('[aria-label="Next image"]')!.click(); await flushRequests(); });
    jobPaths.length = 0;
    // A polite status says the note, and the button is not inside any status.
    expect(Array.from(viewer().querySelectorAll('[role="status"]'), status => status.textContent)).toContain("Not in the current search or filters");
    expect(buttonWithText(viewer(), "Clear filters").closest('[role="status"]')).toBeNull();
    // The keyboard user is on the button, which goes with the note.
    const clear = buttonWithText(viewer(), "Clear filters");
    clear.focus();
    expect(document.activeElement).toBe(clear);
    await act(async () => { clear.click(); await flushRequests(); });
    expect(searchBox().value).toBe("");
    expect(viewer().textContent).not.toContain("Not in the current search or filters");
    // The button went with the note, so focus is on the viewer's content, where the arrow keys and i work, not on the page body.
    expect(document.activeElement).toBe(viewer().querySelector('[aria-label="Image viewer content"]'));
    await vi.waitFor(() => expect(jobPaths.some(path => !path.includes("q=kw"))).toBe(true));
  });

  it("with no search or filter applied the viewer gives no note for a failed job the loaded list does not hold", async () => {
    const other = job("succeeded", { id: "listed", images: [makeJobImage()] });
    const failed = job("failed", { id: "notice-failure", error: "Plain reason." });
    const fetchMock = vi.fn<FetchMock>((input) => {
      const path = String(input);
      if (path === "/albums") return Promise.resolve(jsonResponse([]));
      if (path === "/jobs/trash/summary") return Promise.resolve(jsonResponse({ count: 0, retention_days: 30 }));
      if (path.startsWith("/jobs?")) return Promise.resolve(jsonResponse([other]));
      throw new Error(`Unexpected request ${path}`);
    });
    vi.stubGlobal("fetch", fetchMock);
    await renderGallery({}, fetchMock);
    await rerenderGallery({ failureJobToView: failed });
    await vi.waitFor(() => expect(dialogContaining("Plain reason.")?.textContent).toContain("2 / 2"));
    expect(dialogContaining("Plain reason.")!.textContent).not.toContain("Not in the current search or filters");
  });

  it("the viewer's note that a job is outside the search reads in Traditional Chinese", async () => {
    window.localStorage.setItem("waifu.locale", "zh-Hant");
    try {
      await viewFailureUnderSearch("中文原因。", "搜尋提示詞與標籤");
      await vi.waitFor(() => expect(dialogContaining("中文原因。")?.textContent).toContain("不在目前的搜尋或篩選結果內"));
      expect(buttonWithText(dialogContaining("中文原因。")!, "清除篩選")).toBeDefined();
    } finally {
      window.localStorage.removeItem("waifu.locale");
    }
  });

  it("toggles the info panel with the button and the i key", async () => {
    const selectedJob = job("succeeded", { id: "info-job", images: [makeJobImage()] });
    vi.stubGlobal("fetch", vi.fn<FetchMock>().mockResolvedValueOnce(jsonResponse([selectedJob])));
    const target = await renderGallery();
    await act(async () => { target.querySelector<HTMLButtonElement>('[aria-label^="info-job succeeded, "]')!.click(); await flushRequests(); });
    let dialog = document.body.querySelector<HTMLElement>('[role="dialog"]')!;
    const info = buttonWithText(dialog, "Info");
    await act(async () => { info.click(); });
    expect(document.body.querySelector('[aria-label="Details"]')).toBeNull();
    dialog = document.body.querySelector<HTMLElement>('[role="dialog"]')!;
    await act(async () => { dialog.querySelector<HTMLElement>('[aria-label="Image viewer content"]')!.dispatchEvent(new KeyboardEvent("keydown", { key: "i", bubbles: true })); });
    expect(document.body.querySelector('[aria-label="Details"]')).not.toBeNull();
  });

  it("copies viewer settings and shows the blocked-copy fallback", async () => {
    const selectedJob = job("succeeded", { id: "copy-job", images: [makeJobImage()], inputs: { seed: 7, prompt: "copy prompt", negative_prompt: "copy negative" } });
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
    vi.stubGlobal("fetch", vi.fn<FetchMock>().mockResolvedValueOnce(jsonResponse([selectedJob])));
    const target = await renderGallery();
    await act(async () => { target.querySelector<HTMLButtonElement>('[aria-label^="copy-job succeeded, "]')!.click(); await flushRequests(); });
    const dialog = document.body.querySelector<HTMLElement>('[role="dialog"]')!;
    const copyButtons = Array.from(dialog.querySelectorAll<HTMLButtonElement>("button")).filter(button => button.textContent?.trim() === "Copy");
    expect(copyButtons).toHaveLength(3);
    await act(async () => { copyButtons[1]!.click(); await flushRequests(); });
    expect(writeText).toHaveBeenCalledWith("copy prompt");
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: vi.fn().mockRejectedValue(new Error("blocked")) } });
    await act(async () => { copyButtons[0]!.click(); await flushRequests(); });
    expect(document.body.textContent).toContain("Copy is blocked here; select the text instead");
  });

  it("a Copy button reads Copied for two seconds after it copies, and a polite status says so", async () => {
    const selectedJob = job("succeeded", { id: "copied-job", images: [makeJobImage()], inputs: { seed: 7, prompt: "copied prompt", negative_prompt: "copied negative" } });
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: vi.fn().mockResolvedValue(undefined) } });
    vi.stubGlobal("fetch", vi.fn<FetchMock>().mockResolvedValueOnce(jsonResponse([selectedJob])));
    const target = await renderGallery();
    await act(async () => { target.querySelector<HTMLButtonElement>('[aria-label^="copied-job succeeded, "]')!.click(); await flushRequests(); });
    const dialog = document.body.querySelector<HTMLElement>('[role="dialog"]')!;
    const statusText = () => Array.from(dialog.querySelectorAll<HTMLElement>('[role="status"]'), status => status.textContent).join("|");
    expect(statusText()).not.toContain("Copied");
    await act(async () => { buttonWithText(dialog, "Copy settings").click(); await flushRequests(); });
    expect(buttonWithText(dialog, "Copied")).toBeDefined();
    expect(statusText()).toContain("Copied");
    // Only the button that copied changes; the others stay Copy.
    expect(Array.from(dialog.querySelectorAll("button")).filter(button => button.textContent?.trim() === "Copy")).toHaveLength(3);
    await vi.waitFor(() => expect(buttonWithText(dialog, "Copy settings")).toBeDefined(), { timeout: 3500 });
    expect(statusText()).not.toContain("Copied");
    // A prompt's own Copy button changes alone.
    await act(async () => { Array.from(dialog.querySelectorAll("button")).filter(button => button.textContent?.trim() === "Copy")[1]!.click(); await flushRequests(); });
    expect(Array.from(dialog.querySelectorAll("button"), button => button.textContent?.trim()).filter(text => text === "Copied")).toHaveLength(1);
    expect(buttonWithText(dialog, "Copy settings")).toBeDefined();
  });

  it("keeps the viewer copy buttons at full size next to long text", async () => {
    const longPrompt = Array.from({ length: 80 }, (_, index) => `long_tag_${index}`).join(", ");
    const selectedJob = job("succeeded", { id: "wide-job", images: [makeJobImage()], inputs: { seed: 7, prompt: longPrompt, negative_prompt: longPrompt } });
    vi.stubGlobal("fetch", vi.fn<FetchMock>().mockResolvedValueOnce(jsonResponse([selectedJob])));
    const target = await renderGallery();
    await act(async () => { target.querySelector<HTMLButtonElement>('[aria-label^="wide-job succeeded, "]')!.click(); await flushRequests(); });
    const dialog = document.body.querySelector<HTMLElement>('[role="dialog"]')!;
    const copyButtons = Array.from(dialog.querySelectorAll<HTMLButtonElement>("button")).filter(button => button.textContent?.trim() === "Copy");

    expect(copyButtons).toHaveLength(3);
    for (const button of copyButtons) {
      expect(button.style.flexShrink).toBe("0");
      const text = button.previousElementSibling as HTMLElement;
      expect(text.style.minWidth).toBe("0px");
      expect(text.style.flexGrow).toBe("1");
    }
  });

  it("shows album chips only for the selected image and adds and removes its membership", async () => {
    const selectedJob = job("succeeded", { id: "chip-job", images: [makeJobImage(0), makeJobImage(1)] });
    const fetchMock = vi.fn<FetchMock>((input, init) => {
      const path = String(input);
      if (path === "/jobs?limit=24") return Promise.resolve(jsonResponse([selectedJob]));
      if (path === "/albums") return Promise.resolve(jsonResponse([{ id: "a", name: "Favorites", item_count: 0, created_at: "today" }]));
      if (path === "/jobs/chip-job/albums") return Promise.resolve(jsonResponse([]));
      if (path === "/albums/a/items/chip-job/1" && init?.method === "PUT") return Promise.resolve(jsonResponse(undefined, 204));
      if (path === "/albums/a/items/chip-job/1" && init?.method === "DELETE") return Promise.resolve(jsonResponse(undefined, 204));
      if (path === "/jobs/trash/summary") return Promise.resolve(jsonResponse({ count: 0, retention_days: 30 }));
      throw new Error("Unexpected request " + path + " " + init?.method);
    });
    vi.stubGlobal("fetch", fetchMock);
    const target = await renderGallery({}, fetchMock);
    await act(async () => { target.querySelector<HTMLButtonElement>('[aria-label^="chip-job succeeded, "]')!.click(); await flushRequests(); });
    let dialog = document.body.querySelector<HTMLElement>('[role="dialog"]')!;
    await act(async () => { dialog.querySelector<HTMLButtonElement>('[aria-label="Image 2 of job chip-job"]')!.click(); await flushRequests(); });
    dialog = document.body.querySelector<HTMLElement>('[role="dialog"]')!;
    expect(dialog.textContent).toContain("Albums for image 2");
    expect(dialog.textContent).not.toContain("Albums for image 1");
    const imageTwo = dialog.querySelector<HTMLInputElement>('input[aria-label="Favorites for image 2"]')!;
    await act(async () => { imageTwo.click(); await flushRequests(); });
    expect(fetchMock.mock.calls.some(([input, init]) => String(input).endsWith("/albums/a/items/chip-job/1") && init?.method === "PUT")).toBe(true);
    dialog = document.body.querySelector<HTMLElement>('[role="dialog"]')!;
    await act(async () => { dialog.querySelector<HTMLInputElement>('input[aria-label="Favorites for image 2"]')!.click(); await flushRequests(); });
    expect(fetchMock.mock.calls.some(([input, init]) => String(input).endsWith("/albums/a/items/chip-job/1") && init?.method === "DELETE")).toBe(true);
  });

  it("keeps Download on the full image URL with the download attribute", async () => {
    const selectedJob = job("succeeded", { id: "download-job", images: [makeJobImage(3, { url: "/jobs/download-job/images/3" })] });
    vi.stubGlobal("fetch", vi.fn<FetchMock>().mockResolvedValueOnce(jsonResponse([selectedJob])));
    const target = await renderGallery();
    await act(async () => { target.querySelector<HTMLButtonElement>('[aria-label^="download-job succeeded, "]')!.click(); await flushRequests(); });
    const link = document.body.querySelector<HTMLAnchorElement>('[role="dialog"] a[download]')!;
    expect(link.getAttribute("href")).toBe("/jobs/download-job/images/3");
    expect(link.getAttribute("download")).toBe("job-download-job-image-4");
  });

  it("uses the slider default and range without writing storage until its value changes", async () => {
    window.localStorage.clear();
    const setItem = vi.spyOn(Storage.prototype, "setItem");
    vi.stubGlobal("fetch", vi.fn<FetchMock>().mockResolvedValueOnce(jsonResponse([])));
    const target = await renderGallery();
    const slider = target.querySelector<HTMLElement>('[role="slider"][aria-label="Thumbnail size"]')!;
    expect(slider.getAttribute("aria-valuemin")).toBe("120");
    expect(slider.getAttribute("aria-valuemax")).toBe("320");
    expect(slider.getAttribute("aria-valuenow")).toBe("190");
    expect(setItem).not.toHaveBeenCalled();
    await act(async () => { slider.focus(); slider.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true })); await flushRequests(); });
    expect(setItem).toHaveBeenCalledWith(GALLERY_TILE_SIZE_KEY, expect.any(String));
  });

  it("on a phone shows a 2, 3 or 4 column control instead of the slider, the grid follows it, and only a change is stored", async () => {
    stubPhoneWidth();
    const setItem = vi.spyOn(Storage.prototype, "setItem");
    vi.stubGlobal("fetch", vi.fn<FetchMock>().mockResolvedValueOnce(jsonResponse([job("succeeded", { id: "phone-job", images: [makeJobImage()] })])));
    const target = await renderGallery();
    const toolbar = target.querySelector<HTMLElement>(".gallery-toolbar")!;
    expect(toolbar.querySelector('[role="slider"]')).toBeNull();
    const control = toolbar.querySelector<HTMLElement>('[role="radiogroup"][aria-label="Columns"]')!;
    expect(control).not.toBeNull();
    const radios = Array.from(control.querySelectorAll<HTMLInputElement>('input[type="radio"]'));
    expect(radios.map(radio => radio.value)).toEqual(["2", "3", "4"]);
    expect(radios.find(radio => radio.checked)?.value).toBe("3");
    expect(gridColumns(target)).toBe("repeat(3, minmax(0, 1fr))");
    expect(target.querySelector<HTMLElement>('[aria-label^="phone-job succeeded, "]')!.style.width).toBe("100%");
    expect(setItem).not.toHaveBeenCalled();

    await act(async () => { radios[0]!.click(); await flushRequests(); });
    expect(gridColumns(target)).toBe("repeat(2, minmax(0, 1fr))");
    expect(setItem).toHaveBeenCalledWith(GALLERY_COLUMNS_KEY, "2");
    await act(async () => { radios[2]!.click(); await flushRequests(); });
    expect(gridColumns(target)).toBe("repeat(4, minmax(0, 1fr))");
    expect(window.localStorage.getItem(GALLERY_COLUMNS_KEY)).toBe("4");
    // The slider's preference is untouched.
    expect(window.localStorage.getItem(GALLERY_TILE_SIZE_KEY)).toBeNull();
  });

  it("on a phone requests the thumbnail that covers the viewport's width divided by the column count", async () => {
    stubPhoneWidth();
    vi.stubGlobal("devicePixelRatio", 2);
    vi.stubGlobal("innerWidth", 390);
    vi.stubGlobal("fetch", vi.fn<FetchMock>().mockResolvedValueOnce(jsonResponse([job("succeeded", { id: "size-job", images: [makeJobImage()] })])));
    const target = await renderGallery();
    const size = () => new URL(target.querySelector<HTMLImageElement>('img[alt="First image for job size-job"]')!.src, "http://test").searchParams.get("size");
    const choose = async (count: string) => {
      const radio = target.querySelector<HTMLInputElement>(`[aria-label="Columns"] input[value="${count}"]`)!;
      await act(async () => { radio.click(); await flushRequests(); });
    };
    // 390 / 3 = 130 CSS px, 260 device px.
    expect(size()).toBe("512");
    // 390 / 4 = 98 CSS px, 196 device px.
    await choose("4");
    expect(size()).toBe("256");
    // 390 / 2 = 195 CSS px, 390 device px.
    await choose("2");
    expect(size()).toBe("512");
    // A wider viewport, 600 / 2 = 300 CSS px, 600 device px.
    await act(async () => { vi.stubGlobal("innerWidth", 600); window.dispatchEvent(new Event("resize")); await flushRequests(); });
    expect(size()).toBe("1024");
  });

  it("on a phone starts from a stored column count and keeps the slider's grid on wider screens", async () => {
    stubPhoneWidth();
    window.localStorage.setItem(GALLERY_COLUMNS_KEY, "2");
    vi.stubGlobal("fetch", vi.fn<FetchMock>().mockResolvedValueOnce(jsonResponse([job("succeeded", { id: "stored-job", images: [makeJobImage()] })])));
    let target = await renderGallery();
    expect(gridColumns(target)).toBe("repeat(2, minmax(0, 1fr))");
    await act(async () => { root?.unmount(); });
    container?.remove();
    vi.unstubAllGlobals();

    vi.stubGlobal("fetch", vi.fn<FetchMock>().mockResolvedValueOnce(jsonResponse([job("succeeded", { id: "wide-job", images: [makeJobImage()] })])));
    target = await renderGallery();
    expect(target.querySelector('[role="radiogroup"][aria-label="Columns"]')).toBeNull();
    expect(target.querySelector('[role="slider"][aria-label="Thumbnail size"]')).not.toBeNull();
    expect(gridColumns(target)).toBe("repeat(auto-fill, minmax(min(100%, 190px), 1fr))");
  });

  it("on a phone the viewer's details are a bottom sheet that starts collapsed and the handle, Info, i and a drag expand and collapse it", async () => {
    stubPhoneWidth();
    const selectedJob = job("succeeded", { id: "sheet-job", images: [makeJobImage()], inputs: { prompt: "sheet prompt" } });
    vi.stubGlobal("fetch", vi.fn<FetchMock>().mockResolvedValueOnce(jsonResponse([selectedJob])));
    const target = await renderGallery();
    await act(async () => { target.querySelector<HTMLButtonElement>('[aria-label^="sheet-job succeeded, "]')!.click(); await flushRequests(); });
    const dialog = document.body.querySelector<HTMLElement>('[role="dialog"]')!;
    const handle = dialog.querySelector<HTMLButtonElement>(".gallery-viewer__handle")!;
    const body = () => dialog.querySelector<HTMLElement>('[aria-label="Details"]')!;
    const sheet = () => dialog.querySelector<HTMLElement>(".gallery-viewer__sheet")!;
    const expanded = () => handle.getAttribute("aria-expanded");
    // Collapsed: the strip shows, the details are hidden and not rendered, the image is there.
    expect(handle.textContent).toContain("Details");
    expect(expanded()).toBe("false");
    expect(sheet().dataset.expanded).toBe("false");
    expect(handle.getAttribute("aria-controls")).toBe(body().id);
    expect(body().hidden).toBe(true);
    expect(body().textContent).toBe("");
    expect(dialog.querySelector('img[alt^="Generated image"]')).not.toBeNull();
    expect(dialog.querySelector(".gallery-viewer__image")?.compareDocumentPosition(sheet())).toBe(Node.DOCUMENT_POSITION_FOLLOWING);

    await act(async () => { handle.click(); });
    expect(expanded()).toBe("true");
    expect(sheet().dataset.expanded).toBe("true");
    expect(body().hidden).toBe(false);
    expect(body().textContent).toContain("Prompt: sheet prompt");
    expect(body().textContent).toContain("Reuse settings");
    await act(async () => { handle.click(); });
    expect(expanded()).toBe("false");

    const content = dialog.querySelector<HTMLElement>('[aria-label="Image viewer content"]')!;
    await act(async () => { content.dispatchEvent(new KeyboardEvent("keydown", { key: "i", bubbles: true })); });
    expect(expanded()).toBe("true");
    await act(async () => { buttonWithText(dialog, "Info").click(); });
    expect(expanded()).toBe("false");

    // A drag up past the snap distance expands; the click that ends it does not toggle it back.
    await act(async () => { pointer(handle, "pointerdown", 600); pointer(handle, "pointermove", 560); });
    // While a drag pulls the sheet up, the details show in it.
    expect(body().hidden).toBe(false);
    expect(body().textContent).toContain("Prompt: sheet prompt");
    await act(async () => { pointer(handle, "pointermove", 540); pointer(handle, "pointerup", 540); pointerClick(handle); });
    expect(expanded()).toBe("true");
    // A short drag down leaves it expanded; a long one collapses it.
    await act(async () => { pointer(handle, "pointerdown", 300); pointer(handle, "pointermove", 320); pointer(handle, "pointerup", 320); pointerClick(handle); });
    expect(expanded()).toBe("true");
    await act(async () => { pointer(handle, "pointerdown", 300); pointer(handle, "pointermove", 400); pointer(handle, "pointerup", 400); pointerClick(handle); });
    expect(expanded()).toBe("false");
    expect(body().hidden).toBe(true);
    // A short drag up leaves it collapsed.
    await act(async () => { pointer(handle, "pointerdown", 600); pointer(handle, "pointermove", 580); pointer(handle, "pointerup", 580); pointerClick(handle); });
    expect(expanded()).toBe("false");
    // The handle cancels a finger's moves, so the browser makes no scroll or fling of a drag.
    // jsdom has no Touch, so the point is a plain object; the modal's scroll lock reads it.
    const touchMove = new TouchEvent("touchmove", { cancelable: true });
    const point = [{ identifier: 1, target: handle, clientX: 195, clientY: 500 }];
    Object.defineProperties(touchMove, { touches: { value: point }, changedTouches: { value: point }, targetTouches: { value: point } });
    handle.dispatchEvent(touchMove);
    expect(touchMove.defaultPrevented).toBe(true);
    // A movement under 8 px is a tap: its click toggles the sheet. At 8 px it is a drag that springs back.
    await act(async () => { pointer(handle, "pointerdown", 600); pointer(handle, "pointermove", 593); pointer(handle, "pointerup", 593); pointerClick(handle); });
    expect(expanded()).toBe("true");
    await act(async () => { handle.click(); });
    expect(expanded()).toBe("false");
    await act(async () => { pointer(handle, "pointerdown", 600); pointer(handle, "pointermove", 592); pointer(handle, "pointerup", 592); pointerClick(handle); });
    expect(expanded()).toBe("false");
    // A touch drag ends without a click, so the next keyboard activation still toggles the sheet.
    await act(async () => { pointer(handle, "pointerdown", 600); pointer(handle, "pointermove", 580); pointer(handle, "pointerup", 580); });
    await act(async () => { handle.click(); });
    expect(expanded()).toBe("true");
  });

  it("while the viewer is open, turning to the side layout shows the details and turning back to a phone collapses the sheet", async () => {
    const setPhone = stubSwitchableWidth(true);
    const selectedJob = job("succeeded", { id: "rotate-job", images: [makeJobImage()] });
    vi.stubGlobal("fetch", vi.fn<FetchMock>().mockResolvedValueOnce(jsonResponse([selectedJob])));
    const target = await renderGallery();
    await act(async () => { target.querySelector<HTMLButtonElement>('[aria-label^="rotate-job succeeded, "]')!.click(); await flushRequests(); });
    const dialog = () => document.body.querySelector<HTMLElement>('[role="dialog"]')!;
    const handle = () => dialog().querySelector<HTMLButtonElement>(".gallery-viewer__handle");
    expect(handle()?.getAttribute("aria-expanded")).toBe("false");

    await act(async () => { setPhone(false); });
    expect(handle()).toBeNull();
    expect(dialog().querySelector('[aria-label="Details"]')?.textContent).toContain("Reuse settings");
    expect(buttonWithText(dialog(), "Info").getAttribute("aria-pressed")).toBe("true");

    await act(async () => { setPhone(true); });
    expect(handle()?.getAttribute("aria-expanded")).toBe("false");
    // A sheet expanded by hand on a phone also comes back collapsed after a round trip.
    await act(async () => { handle()!.click(); });
    expect(handle()?.getAttribute("aria-expanded")).toBe("true");
    await act(async () => { setPhone(false); });
    await act(async () => { setPhone(true); });
    expect(handle()?.getAttribute("aria-expanded")).toBe("false");
  });

  it("snaps a released sheet drag to the state it was dragged towards once it passes the snap distance", () => {
    expect(SHEET_SNAP_DISTANCE).toBe(48);
    expect(sheetExpandedAfterDrag(false, 48)).toBe(true);
    expect(sheetExpandedAfterDrag(false, 47)).toBe(false);
    expect(sheetExpandedAfterDrag(false, -200)).toBe(false);
    expect(sheetExpandedAfterDrag(true, -48)).toBe(false);
    expect(sheetExpandedAfterDrag(true, -47)).toBe(true);
    expect(sheetExpandedAfterDrag(true, 200)).toBe(true);
  });

  it("on wider screens the viewer opens with the details beside the image and no sheet", async () => {
    const selectedJob = job("succeeded", { id: "wide-viewer-job", images: [makeJobImage()] });
    vi.stubGlobal("fetch", vi.fn<FetchMock>().mockResolvedValueOnce(jsonResponse([selectedJob])));
    const target = await renderGallery();
    await act(async () => { target.querySelector<HTMLButtonElement>('[aria-label^="wide-viewer-job succeeded, "]')!.click(); await flushRequests(); });
    const dialog = document.body.querySelector<HTMLElement>('[role="dialog"]')!;
    expect(dialog.querySelector(".gallery-viewer__sheet")).toBeNull();
    expect(dialog.querySelector('[aria-label="Details"]')?.textContent).toContain("Reuse settings");
  });

  describe("the viewer's Delete permanently confirmation", () => {
    const trashedAt = "2026-01-02T00:00:00Z";
    const trashed = ["trashed-3", "trashed-2", "trashed-1"].map(id => job("succeeded", { id, images: [makeJobImage(0, { url: `/jobs/${id}/images/0` })], trashed_at: trashedAt }));
    let deleted: string[] = [];
    let restoreGeometry: (() => void) | undefined;

    async function openConfirmation(): Promise<{ content: HTMLElement; confirmation: HTMLElement }> {
      deleted = [];
      restoreGeometry = stubViewerGeometry({ width: 800, height: 608 }, { width: 1600, height: 1216 });
      const fetchMock = vi.fn<FetchMock>((input, init) => {
        const path = String(input);
        if (init?.method === "DELETE") {
          deleted.push(path);
          return Promise.resolve(jsonResponse(null, 204));
        }
        if (path === "/jobs?limit=24") return Promise.resolve(jsonResponse([]));
        if (path === "/jobs?limit=24&trashed=true") return Promise.resolve(jsonResponse(trashed));
        if (path === "/albums") return Promise.resolve(jsonResponse([]));
        if (path === "/jobs/trash/summary") return Promise.resolve(jsonResponse({ count: trashed.length, retention_days: 30 }));
        throw new Error("Unexpected request " + path);
      });
      const target = await renderGallery({}, fetchMock);
      await openView("Trash", target); await act(async () => { await flushRequests(); });
      await act(async () => { target.querySelector<HTMLButtonElement>('button.gallery-tile-action[aria-label^="trashed-2 "]')!.click(); await flushRequests(); });
      const content = document.body.querySelector<HTMLElement>('[aria-label="Image viewer content"]')!;
      await act(async () => { loadViewerImages(document.body); });
      expect(content.textContent).toContain("2 / 3");
      expect(content.textContent).toContain("Job trashed-2");
      // Focused first, as a click or the keyboard leaves it, so the confirmation can give focus back to it.
      await act(async () => { const opener = buttonWithText(content, "Delete permanently…"); opener.focus(); opener.click(); await flushRequests(); });
      const confirmation = dialogContaining("cannot be undone")!;
      expect(confirmation).not.toBeNull();
      return { content, confirmation };
    }

    afterEach(() => {
      restoreGeometry?.();
      restoreGeometry = undefined;
    });

    it("ignores the viewer's keys pressed inside it, so the image, its zoom and the job it deletes stay as they were", async () => {
      const { content, confirmation } = await openConfirmation();
      const zoomText = () => document.getElementById(content.querySelector(".gallery-viewer__canvas")!.getAttribute("aria-describedby") ?? "")?.textContent;
      expect(zoomText()).toBe("Zoom 50%");
      const confirm = buttonWithText(confirmation, "Delete 1 permanently");
      for (const key of ["ArrowRight", "ArrowLeft", "+", "-", "0", "i"]) {
        const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true });
        await act(async () => { confirm.dispatchEvent(event); await flushRequests(); });
        expect(event.defaultPrevented, key).toBe(false);
      }
      expect(content.textContent).toContain("2 / 3");
      expect(content.textContent).toContain("Job trashed-2");
      expect(zoomText()).toBe("Zoom 50%");
      await act(async () => { confirm.click(); await flushRequests(); });
      expect(deleted).toEqual(["/jobs/trashed-2?only_if_trashed=true"]);
    });

    it("closes on Escape alone, leaving the viewer open with focus back on Delete permanently…", async () => {
      const { content, confirmation } = await openConfirmation();
      const escape = (target: Element) => act(async () => {
        target.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
        await flushRequests();
        // The confirmation gives focus back after a short delay.
        await new Promise(resolve => setTimeout(resolve, 30));
      });
      await escape(buttonWithText(confirmation, "Cancel"));
      expect(dialogContaining("cannot be undone")).toBeNull();
      expect(content.isConnected).toBe(true);
      expect(content.textContent).toContain("2 / 3");
      expect(document.activeElement).toBe(buttonWithText(content, "Delete permanently…"));
      expect(deleted).toEqual([]);
      // With the confirmation gone, Escape closes the viewer again.
      await escape(content);
      expect(content.isConnected).toBe(false);
    });

    it("deletes the job it was opened for, even after the viewer has moved to another image", async () => {
      const { content, confirmation } = await openConfirmation();
      // The viewer's Next image button, reached past the confirmation, moves the viewer on.
      await act(async () => { content.querySelector<HTMLButtonElement>('[aria-label="Next image"]')!.click(); await flushRequests(); });
      expect(content.textContent).toContain("3 / 3");
      expect(content.textContent).toContain("Job trashed-1");
      await act(async () => { buttonWithText(confirmation, "Delete 1 permanently").click(); await flushRequests(); });
      expect(deleted).toEqual(["/jobs/trashed-2?only_if_trashed=true"]);
    });
  });

  it("gives focus back to the open button of the tile that opened the viewer when it closes, else to the grid, else to the gallery", async () => {
    const first = job("succeeded", { id: "focus-first", images: [makeJobImage(0)] });
    const second = job("succeeded", { id: "focus-second", images: [makeJobImage(0)] });
    const trashed = new Set<string>();
    const fetchMock = vi.fn<FetchMock>((input) => {
      const path = String(input).split("?")[0]!;
      if (String(input) === "/jobs?limit=24") return Promise.resolve(jsonResponse([first, second].filter(value => !trashed.has(value.id))));
      const trash = /^\/jobs\/([^/]+)\/trash$/.exec(path);
      if (trash) {
        trashed.add(trash[1]!);
        return Promise.resolve(jsonResponse({ ...(trash[1] === first.id ? first : second), trashed_at: "2026-01-02T00:00:00Z" }));
      }
      if (path.endsWith("/albums")) return Promise.resolve(jsonResponse([]));
      if (path === "/jobs/trash/summary") return Promise.resolve(jsonResponse({ count: trashed.size, retention_days: 30 }));
      throw new Error("Unexpected request " + String(input));
    });
    const target = await renderGallery({}, fetchMock);
    const openButton = (id: string) => target.querySelector<HTMLButtonElement>(`button.gallery-tile-action[aria-label^="${id} succeeded, "]`);
    const dialog = () => document.body.querySelector<HTMLElement>('[role="dialog"]');
    const open = async (id: string) => {
      await act(async () => { openButton(id)!.focus(); openButton(id)!.click(); await flushRequests(); });
      expect(dialog()).not.toBeNull();
      // The viewer's content takes focus as it opens, so its keys work at once.
      expect(document.activeElement).toBe(dialog()!.querySelector('[aria-label="Image viewer content"]'));
    };

    // Opened from the second tile and moved on to the first image, the viewer gives focus to the second
    // tile, whether Close or Escape closes it.
    await open(second.id);
    await act(async () => { dialog()!.querySelector<HTMLElement>('[aria-label="Image viewer content"]')!.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowLeft", bubbles: true })); await flushRequests(); });
    expect(dialog()!.textContent).toContain("1 / 2");
    await act(async () => { buttonWithText(dialog(), "Close").click(); await flushRequests(); });
    expect(dialog()).toBeNull();
    expect(document.activeElement).toBe(openButton(second.id));
    await open(first.id);
    await act(async () => { dialog()!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })); await flushRequests(); });
    expect(dialog()).toBeNull();
    expect(document.activeElement).toBe(openButton(first.id));

    // The opener moved to the trash from the viewer is no longer shown, so focus goes to the grid.
    await open(first.id);
    await act(async () => { buttonWithText(dialog(), "Move to trash").click(); await flushRequests(); });
    expect(dialog()!.textContent).toContain("Job focus-second");
    await act(async () => { buttonWithText(dialog(), "Close").click(); await flushRequests(); });
    expect(openButton(first.id)).toBeNull();
    expect(document.activeElement).toBe(target.querySelector(".gallery-grid"));

    // The last job moved to the trash closes the viewer and leaves no grid, so focus goes to the gallery.
    await open(second.id);
    await act(async () => { buttonWithText(dialog(), "Move to trash").click(); await flushRequests(); });
    expect(dialog()).toBeNull();
    expect(target.querySelector(".gallery-grid")).toBeNull();
    expect(document.activeElement).toBe(target.querySelector(".gallery-main"));
  });

  it("leaves focus where an action that closes the viewer has put it, as in a drawer Reuse settings opens", async () => {
    const selectedJob = job("succeeded", { id: "focus-reuse", images: [makeJobImage(0)] });
    vi.stubGlobal("fetch", vi.fn<FetchMock>().mockResolvedValueOnce(jsonResponse([selectedJob])));
    // Stands in for the create drawer, which takes focus as Reuse settings fills the form.
    const drawerField = document.createElement("input");
    drawerField.setAttribute("aria-label", "Prompt");
    const target = await renderGallery({ onReuse: () => { document.body.append(drawerField); drawerField.focus(); } });
    const openButton = target.querySelector<HTMLButtonElement>('button.gallery-tile-action[aria-label^="focus-reuse succeeded, "]')!;
    await act(async () => { openButton.focus(); openButton.click(); await flushRequests(); });
    const dialog = document.body.querySelector<HTMLElement>('[role="dialog"]')!;
    await act(async () => { buttonWithText(dialog, "Reuse settings").click(); await flushRequests(); });
    expect(document.body.querySelector('[role="dialog"]')).toBeNull();
    expect(document.activeElement).toBe(drawerField);
    drawerField.remove();
  });

  it("has no outer frame and a toolbar of only the title, the search box, Filters, thumbnail size, Refresh and Select", async () => {
    vi.stubGlobal("fetch", vi.fn<FetchMock>().mockResolvedValueOnce(jsonResponse([job("succeeded", { id: "toolbar-job" })])));
    const target = await renderGallery();
    const gallery = target.querySelector<HTMLElement>(".gallery-area")!;
    expect(gallery).not.toBeNull();
    const toolbar = gallery.querySelector<HTMLElement>(".gallery-toolbar")!;
    expect(toolbar.closest(".mantine-Paper-root")).toBeNull();
    expect(toolbar.querySelector("h2")?.textContent).toBe("Gallery");
    expect(Array.from(toolbar.querySelectorAll("button"), value => value.textContent?.trim())).toEqual(["Filters", "Refresh", "Select"]);
    expect(Array.from(toolbar.querySelectorAll('[role="slider"]'), value => value.getAttribute("aria-label"))).toEqual(["Thumbnail size"]);
    // The search box is the toolbar's only field; the other conditions are in the Filters panel.
    expect(Array.from(toolbar.querySelectorAll("input:not([type='hidden']), select, textarea, [role='combobox']"), value => value.getAttribute("aria-label")))
      .toEqual(["Search prompts and tags"]);
    expect(toolbar.querySelector('[role="searchbox"]')?.getAttribute("placeholder")).toBe("Search prompts and tags");
    expect(gallery.textContent).not.toContain("Recent generations");
  });

  it("uses the default slider size when localStorage contains an out-of-range value", async () => {
    window.localStorage.setItem(GALLERY_TILE_SIZE_KEY, "999");
    vi.stubGlobal("fetch", vi.fn<FetchMock>().mockResolvedValueOnce(jsonResponse([])));
    const target = await renderGallery();
    expect(target.querySelector('[role="slider"][aria-label="Thumbnail size"]')?.getAttribute("aria-valuenow")).toBe("190");
  });

  it("shows recorded LoRAs in the viewer and hides an all-nameless list", async () => {
    const withLoras = job("succeeded", {
      id: "loras-job",
      inputs: {
        prompt: "fox",
        loras: [
          { name: "fox detail", sha256: "private-hash", strength_model: 0.75, strength_clip: 1.25 },
          { name: "soft light", strength_model: 0.5, strength_clip: 0.6 },
          { sha256: "ignored-hash", strength_model: 0.2, strength_clip: 0.3 },
        ],
      },
    });
    const withoutLoras = job("succeeded", { id: "old-job", inputs: { prompt: "old result", loras: [] } });
    const namelessLoras = job("succeeded", {
      id: "nameless-job",
      inputs: { prompt: "malformed result", loras: [{ sha256: "ignored", strength_model: 0.2 }, { name: null }, "malformed"] },
    });
    vi.stubGlobal("fetch", vi.fn<FetchMock>().mockResolvedValue(jsonResponse([withLoras, withoutLoras, namelessLoras])));
    const target = await renderGallery();

    await act(async () => {
      target.querySelector<HTMLButtonElement>('button[aria-label^="loras-job succeeded, no image available, "]')!.click();
      await flushRequests();
    });
    let dialog = document.body.querySelector<HTMLElement>('[role="dialog"]');
    expect(dialog?.textContent).toContain("LoRAs: fox detail (model 0.75, CLIP 1.25), soft light (model 0.5, CLIP 0.6)");
    expect(dialog?.textContent).not.toContain("private-hash");
    expect(dialog?.textContent).not.toContain("ignored-hash");
    expectWrappedWithoutClamp([...dialog!.querySelectorAll("p")].find((line) => line.textContent?.startsWith("LoRAs:")) ?? null);

    await act(async () => { dialog?.querySelector<HTMLButtonElement>(".mantine-Modal-close")?.click(); });
    await act(async () => {
      target.querySelector<HTMLButtonElement>('button[aria-label^="old-job succeeded, no image available, "]')!.click();
      await flushRequests();
    });
    dialog = document.body.querySelector<HTMLElement>('[role="dialog"]');
    expect(dialog?.textContent).not.toContain("LoRAs:");

    await act(async () => { dialog?.querySelector<HTMLButtonElement>(".mantine-Modal-close")?.click(); });
    await act(async () => {
      target.querySelector<HTMLButtonElement>('button[aria-label^="nameless-job succeeded, no image available, "]')!.click();
      await flushRequests();
    });
    dialog = document.body.querySelector<HTMLElement>('[role="dialog"]');
    expect(dialog?.textContent).not.toContain("LoRAs:");
  });

  it("uses the selected succeeded gallery image as the source and closes the viewer", async () => {
    const selectedJob = job("succeeded", {
      id: "source-job",
      images: [makeJobImage(3, { url: "/jobs/source-job/images/3" })],
    });
    const onUseSource = vi.fn<(source: ImageSourceReference) => void>();
    vi.stubGlobal("fetch", vi.fn<FetchMock>().mockResolvedValueOnce(jsonResponse([selectedJob])));
    const target = await renderGallery({ onUseSource });
    await act(async () => {
      target.querySelector<HTMLButtonElement>('button[aria-label^="source-job succeeded, "]')?.click();
      await flushRequests();
    });
    const dialog = document.body.querySelector<HTMLElement>('[role="dialog"]');
    await act(async () => {
      dialog?.querySelector<HTMLButtonElement>('[aria-label="Use as source image (image 4)"]')?.click();
      await flushRequests();
    });
    expect(onUseSource).toHaveBeenCalledWith({ kind: "image", job_id: "source-job", index: 3 });
    expect(document.body.querySelector('[role="dialog"]')).toBeNull();
  });

  it("does not offer source actions for a failed job", async () => {
    const failedJob = job("failed", { id: "failed-source-job", images: [makeJobImage(0, { url: "/jobs/failed-source-job/images/0" })] });
    vi.stubGlobal("fetch", vi.fn<FetchMock>().mockResolvedValueOnce(jsonResponse([failedJob])));
    const target = await renderGallery();
    await act(async () => {
      target.querySelector<HTMLButtonElement>('button[aria-label^="failed-source-job succeeded, "]')?.click();
      await flushRequests();
    });
    expect(document.body.querySelector('[role="dialog"] [aria-label="Use as source image (image 1)"]')).toBeNull();
  });

  it("passes the selected job to onReuse and closes the viewer", async () => {
    const selectedJob = job("succeeded", {
      id: "reuse-job",
      inputs: { seed: 9, prompt: "silver hair", negative_prompt: "", steps: 20 },
    });
    const onReuse = vi.fn<(receivedJob: Job) => void>();
    vi.stubGlobal(
      "fetch",
      vi.fn<FetchMock>().mockResolvedValueOnce(jsonResponse([selectedJob])),
    );

    const target = await renderGallery({ onReuse });
    await act(async () => {
      target
        .querySelector<HTMLButtonElement>(
          'button[aria-label^="reuse-job succeeded, no image available, "]',
        )
        ?.click();
      await flushRequests();
    });

    const dialog = document.body.querySelector<HTMLElement>('[role="dialog"]');
    const reuseButton = Array.from(
      dialog?.querySelectorAll<HTMLButtonElement>("button") ?? [],
    ).find((button) => button.textContent?.trim() === "Reuse settings");
    await act(async () => {
      reuseButton?.click();
      await flushRequests();
    });

    expect(onReuse).toHaveBeenCalledWith(selectedJob);
    expect(document.body.querySelector('[role="dialog"]')).toBeNull();
  });

  it("moves a job to Trash, advances, and Undo reinserts its image entries at the same index", async () => {
    const beforeJob = job("succeeded", { id: "before-job", images: [makeJobImage(0)] });
    const selectedJob = job("succeeded", { id: "delete-me", images: [makeJobImage(0), makeJobImage(1)] });
    const remainingJob = job("succeeded", { id: "keep-me", images: [makeJobImage(0)] });
    const fetchMock = vi.fn<FetchMock>((input, init) => {
      if (String(input) === "/jobs?limit=24") return Promise.resolve(jsonResponse([beforeJob, selectedJob, remainingJob]));
      if (String(input) === "/jobs/delete-me/trash") return Promise.resolve(jsonResponse({ ...selectedJob, trashed_at: "2026-01-02T00:00:00Z" }));
      if (String(input) === "/jobs/delete-me/restore") return Promise.resolve(jsonResponse(selectedJob));
      if (String(input) === "/jobs/keep-me/trash") return Promise.resolve(jsonResponse({ ...remainingJob, trashed_at: "2026-01-02T00:00:00Z" }));
      throw new Error("Unexpected request " + String(input) + " " + init?.method);
    });
    const onJobsDeleted = vi.fn<(jobIds: string[]) => void>();
    vi.stubGlobal("fetch", withJobBatches(fetchMock));

    const target = await renderGallery({ onJobsDeleted });
    const details = await openTrashDetails(target, selectedJob.id);
    expect(details.textContent).not.toContain("Delete permanently");
    await act(async () => { buttonWithText(details, "Move to trash").click(); await flushRequests(); });
    expect(fetchMock.mock.calls.map(([input, init]) => [String(input), init?.method])).toContainEqual(["/jobs/delete-me/trash", "POST"]);
    expect(target.querySelector('button[aria-label^="delete-me succeeded, "]')).toBeNull();
    expect(target.querySelector('button[aria-label^="keep-me succeeded, "]')).not.toBeNull();
    expect(document.body.querySelector('[role="dialog"]')?.textContent).toContain("2 / 2");
    expect(document.body.querySelector('[role="dialog"]')?.textContent).toContain("Job keep-me");
    expect(document.body.querySelector('.gallery-viewer__content .undo-toast')?.textContent).toContain("1 job moved to the trash");
    await act(async () => { buttonWithText(document.body.querySelector('.gallery-viewer__content .undo-toast'), "Undo").click(); await flushRequests(); });
    expect(fetchMock.mock.calls.at(-1)?.[0]).toBe("/jobs/delete-me/restore");
    expect(target.querySelector('button[aria-label^="delete-me succeeded, "]')).not.toBeNull();
    expect(document.body.querySelector('[role="dialog"]')?.textContent).toContain("4 / 4");
    expect(document.body.querySelector('[role="dialog"]')?.textContent).toContain("Job keep-me");
    expect(onJobsDeleted).toHaveBeenCalledTimes(1);
    expect(onJobsDeleted).toHaveBeenCalledWith(["delete-me"]);

    await act(async () => { target.querySelector<HTMLButtonElement>('[aria-label^="delete-me succeeded, "]')!.click(); await flushRequests(); });
    await act(async () => { document.body.querySelector<HTMLButtonElement>('[aria-label="Image 2 of job delete-me"]')!.click(); });
    await act(async () => { buttonWithText(document.body.querySelector('[role="dialog"]'), "Move to trash").click(); await flushRequests(); });
    expect(document.body.querySelector('[role="dialog"]')?.textContent).toContain("2 / 2");
    expect(document.body.querySelector('[role="dialog"]')?.textContent).toContain("Job keep-me");
  });

  it("a trash API failure keeps the card and supports retry", async () => {
    const selectedJob = job("succeeded", { id: "retry-job" });
    let attempt = 0;
    const fetchMock = vi.fn<FetchMock>((input) => {
      if (String(input) === "/jobs?limit=24") return Promise.resolve(jsonResponse([selectedJob]));
      return ++attempt === 1 ? Promise.resolve(jsonResponse({ detail: "Backend unavailable." }, 503))
        : Promise.resolve(jsonResponse({ ...selectedJob, trashed_at: "2026-01-02T00:00:00Z" }));
    });
    vi.stubGlobal("fetch", fetchMock);
    const target = await renderGallery();
    const details = await openTrashDetails(target, selectedJob.id);
    await act(async () => { buttonWithText(details, "Move to trash").click(); await flushRequests(); });
    expect(details.querySelector('[role="alert"]')?.textContent).toBe("Backend unavailable.");
    expect(target.querySelector('button[aria-label^="retry-job succeeded, no image available, "]')).not.toBeNull();
    await act(async () => { buttonWithText(details, "Move to trash").click(); await flushRequests(); });
    expect(target.querySelector('button[aria-label^="retry-job succeeded, no image available, "]')).toBeNull();
  });

  it("Move to trash is disabled while the request is in flight", async () => {
    const selectedJob = job("succeeded", { id: "slow-job" });
    let resolveTrash!: (response: Response) => void;
    const trashResponse = new Promise<Response>((resolve) => {
      resolveTrash = resolve;
    });
    const fetchMock = vi.fn<FetchMock>().mockImplementation(input => String(input) === "/jobs?limit=24"
      ? Promise.resolve(jsonResponse([selectedJob])) : trashResponse);
    vi.stubGlobal("fetch", fetchMock);
    const target = await renderGallery();
    const details = await openTrashDetails(target, selectedJob.id);
    const moveButton = buttonWithText(details, "Move to trash");
    await act(async () => {
      moveButton.click();
      await Promise.resolve();
    });
    expect(moveButton.getAttribute("aria-disabled")).toBe("true");
    await act(async () => {
      moveButton.click();
      await Promise.resolve();
    });
    expect(fetchMock.mock.calls.filter(([, init]) => init?.method === "POST")).toHaveLength(1);
    await act(async () => {
      resolveTrash(jsonResponse({ ...selectedJob, trashed_at: "2026-01-02T00:00:00Z" }));
      await flushRequests();
    });
    expect(target.querySelector('button[aria-label^="slow-job succeeded, "]')).toBeNull();
  });

  it("Undo toast announces politely and pauses its remaining time on hover and focus", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-01-01T00:00:00Z"));
    const selectedJob = job("succeeded", { id: "toast-job" });
    const fetchMock = vi.fn<FetchMock>((input) => String(input) === "/jobs?limit=24"
      ? Promise.resolve(jsonResponse([selectedJob]))
      : Promise.resolve(jsonResponse({ ...selectedJob, trashed_at: "2026-01-02T00:00:00Z" })));
    vi.stubGlobal("fetch", fetchMock);
    const target = await renderGallery();
    const details = await openTrashDetails(target, selectedJob.id);
    // The status that announces the toast is on the page, empty, before there is a toast, and says it from the same element.
    const status = target.querySelector<HTMLElement>(".gallery-toast-status")!;
    expect(status.textContent).toBe("");
    await act(async () => { buttonWithText(details, "Move to trash").click(); await flushRequests(); });
    const shown = () => target.querySelector<HTMLElement>(".undo-toast");
    const toast = shown()!;
    expect(target.querySelector(".gallery-toast-status")).toBe(status);
    expect(status.getAttribute("role")).toBe("status");
    expect(status.getAttribute("aria-live")).toBe("polite");
    expect(status.textContent).toBe("1 job moved to the trash");
    // The toast itself is no live region of its own, which would be announced as it came with its text.
    expect(toast.getAttribute("role")).toBeNull();
    expect(toast.textContent).toContain("1 job moved to the trash");
    await act(async () => { vi.advanceTimersByTime(3000); });
    await act(async () => { toast.dispatchEvent(new MouseEvent("mouseover", { bubbles: true })); });
    await act(async () => { vi.advanceTimersByTime(UNDO_TOAST_MS * 2); });
    expect(shown()).not.toBeNull();
    await act(async () => { toast.dispatchEvent(new MouseEvent("mouseout", { bubbles: true })); buttonWithText(toast, "Undo").focus(); });
    await act(async () => { vi.advanceTimersByTime(UNDO_TOAST_MS * 2); });
    expect(shown()).not.toBeNull();
    await act(async () => { buttonWithText(toast, "Undo").blur(); });
    await act(async () => { vi.advanceTimersByTime(UNDO_TOAST_MS - 3000 - 1); });
    expect(shown()).not.toBeNull();
    await act(async () => { vi.advanceTimersByTime(1); });
    expect(shown()).toBeNull();
  });

  it("shows an error when loading the jobs list fails", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn<FetchMock>().mockRejectedValueOnce(new Error("Network unavailable.")),
    );

    const target = await renderGallery();
    expect(target.querySelector('[role="alert"]')?.textContent).toBe(
      "Network unavailable.",
    );
  });

  it("shows an empty state when there are no jobs", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn<FetchMock>().mockResolvedValueOnce(jsonResponse([])),
    );

    const target = await renderGallery();
    expect(target.textContent).toContain("No jobs yet");
  });
});


describe("GalleryArea presets", () => {
  it("shows the recorded preset name or none beside the recorded prompt", async () => {
    vi.stubGlobal("fetch", vi.fn<FetchMock>().mockResolvedValue(jsonResponse([
      job("succeeded", { id: "named", preset: "style-preset", inputs: { prompt: "recorded prompt" } }),
      job("succeeded", { id: "unnamed", preset: null, inputs: { prompt: "legacy prompt" } }),
    ])));
    const target = await renderGallery();
    for (const [id, preset, prompt] of [["named", "style-preset", "recorded prompt"], ["unnamed", "none", "legacy prompt"]]) {
      await act(async () => { target.querySelector<HTMLButtonElement>(`button[aria-label^="${id} succeeded, no image available, "]`)!.click(); });
      const parameters = document.body.querySelector('[aria-label="Generation parameters"]');
      expect(parameters?.textContent).toContain(`Preset: ${preset}`);
      expect(parameters?.textContent).toContain(`Prompt: ${prompt}`);
      await act(async () => { document.body.querySelector<HTMLButtonElement>('.mantine-Modal-close')!.click(); });
    }
  });
});

describe("GalleryArea complete settings", () => {
  const recipeJob = (id: string, layout: "side_by_side" | "blend") => job("succeeded", {
    id, preset: "anime", images: [makeJobImage(0, { url: `/jobs/${id}/images/0` })],
    inputs: {
      model: "anime.safetensors", seed: 42, steps: 28, cfg: 5.5, width: 832, height: 1216,
      prompt: "2girls, park, blue sky", negative_prompt: "lowres, blurry",
      ...(layout === "side_by_side" ? { regions: { layout, parts: ["silver hair, smile", "black hair"] } } : {}),
      loras: [{ name: "detail", sha256: "f00d", strength_model: 0.8, strength_clip: 1 }],
      // Inputs Copy settings has no label of its own for: a preset's sampler and scheduler, and a record.
      sampler: "euler", scheduler: "karras", hires: { scale: 1.5 },
    },
    settings: {
      version: 2, layout, prompt: "2girls, park", negative_prompt: "lowres", style_tags: ["blue sky"], negative_tags: ["blurry"],
      tag_groups: [
        { id: "g-1", name: "Sky", kind: "style", tags: ["blue sky", "clouds"] },
        { id: "g-2", name: "Empty", kind: "style", tags: [] },
        { id: "g-4", name: "Bad", kind: "negative", tags: ["lowres", "bad hands"] },
      ],
      rating: "safe",
      characters: [
        { id: "c-1", name: "Silver", tags: "1girl, silver hair", weight: 1.2, extra: "smile", tag_groups: [{ id: "g-3", name: "Uniform", kind: "style", tags: ["white shirt", "red ribbon"] }] },
        // A character recorded without a weight was submitted at the default of 1.
        { id: "c-2", name: "Kuro", tags: "1girl, black hair" },
      ],
    },
  });
  const legacyJob = job("succeeded", {
    id: "legacy-job", workflow: "img2img", images: [makeJobImage(0, { url: "/jobs/legacy-job/images/0" })],
    inputs: {
      seed: 7, steps: 20, width: 512, prompt: "old prompt", negative_prompt: "", denoise: 0.5,
      source_image: { kind: "upload", sha256: "abc", size: 3, media_type: "image/png" },
    },
  });
  const retouchSettings = (extend: boolean): NonNullable<Job["settings"]> => ({
    version: 2, mode: "retouch", ...(extend ? { source_origin: "extend" as const } : {}), prompt: "red dress", negative_prompt: "lowres",
    style_tags: [], negative_tags: [], tag_groups: [], rating: "sensitive", characters: [],
  });
  const retouchJob = job("succeeded", {
    id: "retouch-job", preset: "anime", workflow: "inpaint", images: [makeJobImage(0, { url: "/jobs/retouch-job/images/0" })],
    inputs: {
      seed: 9, steps: 30, cfg: 6, denoise: 0.6, prompt: "red dress", negative_prompt: "lowres",
      source_image: { kind: "image", job_id: "origin-job", index: 1, sha256: "abc", size: 3, media_type: "image/png" },
      mask: { sha256: "def", width: 832, height: 1216, coverage: 23.5 },
    },
    settings: retouchSettings(false),
  });
  const extendJob = job("succeeded", {
    id: "extend-job", preset: "anime", workflow: "inpaint", images: [makeJobImage(0, { url: "/jobs/extend-job/images/0" })],
    inputs: {
      seed: 9, prompt: "red dress", negative_prompt: "lowres",
      source_image: { kind: "source", job_id: "origin-job", sha256: "abc", size: 3, media_type: "image/png" },
    },
    settings: retouchSettings(true),
  });
  const versionOneJob = job("succeeded", {
    id: "v1-job", images: [makeJobImage(0, { url: "/jobs/v1-job/images/0" })],
    inputs: { seed: 3, prompt: "rin", negative_prompt: "bad" },
    settings: {
      version: 1, prompt: "rin", negative_prompt: "bad", style_tags: [], negative_tags: [],
      tag_groups: [{ id: "g-5", name: "Bad", kind: "negative", tags: ["bad"] }], rating: null, character: { id: "c-3", name: "Rin" },
    },
  });

  async function openJob(listed: Job[], id: string): Promise<HTMLElement> {
    vi.stubGlobal("fetch", vi.fn<FetchMock>().mockResolvedValueOnce(jsonResponse(listed)));
    const target = await renderGallery();
    await act(async () => { target.querySelector<HTMLButtonElement>(`[aria-label^="${id} succeeded, "]`)!.click(); await flushRequests(); });
    return dialogContaining("Image viewer")!;
  }

  async function unmount(): Promise<void> {
    await act(async () => { root?.unmount(); });
    root = undefined;
    container?.remove();
  }

  /** The text Copy settings copies for a job. */
  async function copied(listed: Job): Promise<string> {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
    const dialog = await openJob([listed], listed.id);
    await act(async () => { buttonWithText(dialog, "Copy settings").click(); await flushRequests(); });
    await unmount();
    return writeText.mock.calls.at(-1)![0] as string;
  }

  it("shows CFG, the size, each character's weight and extra tags, and each tag group's kind and tags, side by side and blended", async () => {
    for (const layout of ["side_by_side", "blend"] as const) {
      const dialog = await openJob([recipeJob(layout, layout)], layout);
      expect(settingLines(dialog), layout).toEqual([
        "Preset: anime",
        "Model: anime.safetensors",
        "Seed: 42Copy",
        "Steps: 28",
        "CFG: 5.5",
        "Size: 832 × 1216",
        "Prompt: 2girls, park, blue skyCopy",
        ...layout === "side_by_side" ? ["Left prompt (A): silver hair, smileCopy", "Right prompt (B): black hairCopy"] : [],
        "Negative prompt: lowres, blurryCopy",
        "Tag groups (shared):",
        "Sky (Style): blue sky, clouds",
        "Empty (Style)",
        "Bad (Negative): lowres, bad hands",
        "Character: Silver",
        "Weight for Silver: 1.2",
        "Extra tags for Silver: smile",
        "Tag groups for Silver:",
        "Uniform (Style): white shirt, red ribbon",
        "Character: Kuro",
        "Weight for Kuro: 1",
        "Content level: safe",
        "LoRAs: detail (model 0.8, CLIP 1)",
      ]);
      // Long values wrap rather than overflow the panel or the phone sheet.
      const row = (text: string) => Array.from(dialog.querySelectorAll<HTMLElement>('[aria-label="Generation parameters"] > p'))
        .find(element => element.textContent?.startsWith(text)) ?? null;
      for (const text of ["Preset:", "Sky (Style):", "Extra tags for Silver:", "Uniform (Style):", "Weight for Silver:"]) expectWrappedWithoutClamp(row(text));
      await unmount();
    }
  });

  it("shows CFG and the size from a job's inputs without settings, and leaves out a size it did not record", async () => {
    const dialog = await openJob([legacyJob], "legacy-job");
    expect(settingLines(dialog)).toEqual([
      "Preset: none",
      "Model: Not provided",
      "Seed: 7Copy",
      "Steps: 20",
      "CFG: Not provided",
      "Prompt: old promptCopy",
      "Negative prompt: Copy",
      "Denoise: 0.5",
      "Source image",
    ]);
  });

  it("Copy settings copies every recorded input, the content level, the groups by kind and the characters as plain text with English labels", async () => {
    expect(await copied(recipeJob("recipe-job", "side_by_side"))).toBe([
      "Preset: anime",
      "Model: anime.safetensors",
      "Workflow: txt2img",
      "Seed: 42",
      "Steps: 28",
      "CFG: 5.5",
      "Size: 832 × 1216",
      "Prompt: 2girls, park, blue sky",
      "Left prompt (A): silver hair, smile",
      "Right prompt (B): black hair",
      "Negative prompt: lowres, blurry",
      "LoRAs: detail (model 0.8, CLIP 1)",
      'hires: {"scale":1.5}',
      "sampler: euler",
      "scheduler: karras",
      "Content level: safe",
      "Tag groups (style):",
      "- Sky: blue sky, clouds",
      "- Empty",
      "Tag groups (negative):",
      "- Bad: lowres, bad hands",
      "Characters:",
      "- Silver: weight 1.2; extra tags: smile",
      "  - Uniform (style): white shirt, red ribbon",
      "- Kuro: weight 1",
    ].join("\n"));
    expect(await copied(retouchJob)).toBe([
      "Preset: anime",
      "Workflow: inpaint",
      "Kind: Retouch",
      "Seed: 9",
      "Steps: 30",
      "CFG: 6",
      "Denoise: 0.6",
      "Source image: image 2 of job origin-job",
      "Mask: 832 × 1216, 23.5% covered",
      "Prompt: red dress",
      "Negative prompt: lowres",
      "Content level: sensitive",
    ].join("\n"));
    expect(await copied(extendJob)).toBe([
      "Preset: anime",
      "Workflow: inpaint",
      "Kind: Extend",
      "Seed: 9",
      "Source image: the source image of job origin-job",
      "Prompt: red dress",
      "Negative prompt: lowres",
      "Content level: sensitive",
    ].join("\n"));
    expect(await copied(versionOneJob)).toBe([
      "Preset: none",
      "Workflow: txt2img",
      "Seed: 3",
      "Prompt: rin",
      "Negative prompt: bad",
      "Content level: none",
      "Tag groups (negative):",
      "- Bad: bad",
      "Characters:",
      "- Rin",
    ].join("\n"));
  });

  it("Copy settings copies the same English text in Traditional Chinese, with a width recorded alone as an input of its own", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
    window.localStorage.setItem("waifu.locale", "zh-Hant");
    try {
      vi.stubGlobal("fetch", vi.fn<FetchMock>().mockResolvedValueOnce(jsonResponse([legacyJob])));
      const target = await renderGallery();
      await act(async () => { target.querySelector<HTMLButtonElement>('[aria-label^="legacy-job 已完成，"]')!.click(); await flushRequests(); });
      const dialog = dialogContaining("圖片檢視器")!;
      await act(async () => { buttonWithText(dialog, "複製設定").click(); await flushRequests(); });
      expect(writeText).toHaveBeenLastCalledWith([
        "Preset: none",
        "Workflow: img2img",
        "Seed: 7",
        "Steps: 20",
        "Denoise: 0.5",
        "Source image: uploaded image",
        "Prompt: old prompt",
        "Negative prompt:",
        "width: 512",
      ].join("\n"));
      Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: vi.fn().mockRejectedValue(new Error("blocked")) } });
      expect(buttonWithText(dialog, "已複製")).toBeDefined();
      await act(async () => { buttonWithText(dialog, "已複製").click(); await flushRequests(); });
      expect(dialog.querySelector('[role="alert"]')?.textContent).toBe("這裡無法複製，請改為選取文字");
      expect(buttonWithText(dialog, "複製設定")).toBeDefined();
    } finally {
      window.localStorage.removeItem("waifu.locale");
    }
  });
});
