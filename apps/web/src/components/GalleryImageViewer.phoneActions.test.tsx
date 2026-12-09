import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Job, Preset } from "../api/client";
import { makeJob, makeJobImage } from "../test-factories";
import App from "../App";
import { AppProviders } from "../theme";

vi.mock("../seed", () => ({ randomSeed: vi.fn(() => 0) }));
Object.defineProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT", { configurable: true, value: true });

const preset: Preset = {
  default: true,
  img2img: null,
  inpaint: { workflow: "inpaint", denoise: { default: 0.7, min: 0.05, max: 1 }, params: { steps: 28 } },
  license: "MIT",
  loras: [],
  model: "fixture.safetensors",
  name: "test-preset",
  negative_tags: [],
  params: { cfg: 7, height: 512, steps: 25, width: 512 },
  size: { width: { default: 512, min: 64, max: 2048 }, height: { default: 512, min: 64, max: 2048 } },
  rating: {},
  source_url: "https://example.test/fixture",
  style_tags: [],
  workflow: "txt2img",
};

// The jobs the page was asked to move to the trash.
let trashed: string[] = [];
let root: Root | undefined;
let container: HTMLDivElement | undefined;

function jsonResponse(body: unknown, status = 200): Response {
  return { ok: status >= 200 && status < 300, status, json: async () => body, blob: async () => new Blob(["image"], { type: "image/png" }) } as Response;
}

/** A phone: below 48em and below 64em, so the viewer's details are a sheet and the form is in the Create drawer. */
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

async function flush(): Promise<void> {
  await act(async () => {
    for (let index = 0; index < 30; index += 1) await Promise.resolve();
  });
  await vi.waitFor(() => expect(document.querySelector("[data-lazy-surface-pending]")).toBeNull());
}

async function renderApp(jobs: Job[]): Promise<HTMLDivElement> {
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input), "https://api.example.test");
    const trash = /^\/jobs\/([^/]+)\/trash$/.exec(url.pathname);
    if ((init?.method ?? "GET") === "POST" && trash !== null) {
      trashed.push(trash[1]!);
      return jsonResponse({ ...jobs.find(value => value.id === trash[1])!, trashed_at: "2026-12-09T00:00:00Z" });
    }
    if ((init?.method ?? "GET") !== "GET") return jsonResponse({ detail: "unexpected" }, 404);
    if (url.pathname === "/presets") return jsonResponse([preset]);
    if (url.pathname === "/jobs/trash/summary") return jsonResponse({ count: 0, retention_days: 30 });
    if (url.pathname === "/jobs") return jsonResponse(url.searchParams.get("active") === "true" ? [] : jobs);
    const one = jobs.find(value => url.pathname === `/jobs/${value.id}`);
    if (one) return jsonResponse(one);
    if (/^\/jobs\/[^/]+\/images\/\d+$/.test(url.pathname)) return jsonResponse({});
    if (url.pathname === "/prompt-modules") return jsonResponse({ modules: [], errors: [], error_count: 0 });
    return jsonResponse([]);
  }));
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  await act(async () => {
    root?.render(<AppProviders><App initialView="all" /></AppProviders>);
  });
  await flush();
  return container;
}

afterEach(async () => {
  if (root) await act(async () => root?.unmount());
  container?.remove();
  root = undefined;
  container = undefined;
  document.body.innerHTML = "";
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  trashed = [];
});

const names = (scope: Element) => Array.from(scope.querySelectorAll("button, a[href]"), element => element.getAttribute("aria-label") ?? element.textContent);

async function openPhoneViewer(id: string): Promise<HTMLElement> {
  stubPhoneWidth();
  const target = await renderApp([makeJob({ id, images: [makeJobImage(0, { url: `/jobs/${id}/images/0` })] })]);
  await act(async () => { target.querySelector<HTMLButtonElement>(`[aria-label^="${id} succeeded, "]`)!.click(); });
  await flush();
  return document.body.querySelector<HTMLElement>(".gallery-viewer")!;
}

describe("the phone viewer's handle row", () => {
  it("holds Reuse settings, Move to trash and Download as named icon buttons with titles, beside Retouch, while the details are collapsed", async () => {
    const viewer = await openPhoneViewer("strip-job");
    expect(viewer.querySelector(".gallery-viewer__handle")!.getAttribute("aria-expanded")).toBe("false");
    const strip = viewer.querySelector<HTMLElement>(".gallery-viewer__strip")!;
    const actions = strip.querySelector<HTMLElement>('[data-testid="viewer-strip-actions"]')!;
    expect(names(actions)).toEqual(["Reuse settings", "Move to trash", "Download"]);
    for (const control of Array.from(actions.querySelectorAll<HTMLElement>("button, a"))) {
      expect(control.getAttribute("title"), control.outerHTML).toBe(control.getAttribute("aria-label"));
      expect(control.textContent, "an icon only").toBe("");
    }
    const download = actions.querySelector<HTMLAnchorElement>("a")!;
    expect(download.getAttribute("href")).toContain("/jobs/strip-job/images/0");
    expect(download.getAttribute("download")).toBe("job-strip-job-image-1");
    // The handle, Retouch and the icons are the strip's, in that order.
    expect(Array.from(strip.children).map(child => child.className.split(" ")[0])).toEqual([
      "gallery-viewer__handle", "mantine-focus-auto", "gallery-viewer__strip-actions",
    ]);
  });

  it("Reuse settings from the strip closes the viewer, as the details' button does", async () => {
    const viewer = await openPhoneViewer("reuse-job");
    await act(async () => { viewer.querySelector<HTMLButtonElement>('[data-testid="viewer-strip-actions"] [aria-label="Reuse settings"]')!.click(); });
    await flush();
    expect(document.body.querySelector(".gallery-viewer")).toBeNull();
  });

  it("Move to trash from the strip trashes the job", async () => {
    const viewer = await openPhoneViewer("trash-job");
    await act(async () => { viewer.querySelector<HTMLButtonElement>('[data-testid="viewer-strip-actions"] [aria-label="Move to trash"]')!.click(); });
    await flush();
    expect(trashed).toEqual(["trash-job"]);
  });

  it("leaves the icons out once the details are expanded, where each action keeps its words, so each is one control at a time", async () => {
    const viewer = await openPhoneViewer("sheet-job");
    const count = (name: string) => names(viewer).filter(label => label === name || label === `${name}…`).length;
    expect(count("Reuse settings")).toBe(1);
    expect(count("Move to trash")).toBe(1);
    expect(count("Download")).toBe(1);
    await act(async () => { viewer.querySelector<HTMLButtonElement>(".gallery-viewer__handle")!.click(); });
    await flush();
    expect(viewer.querySelector('[data-testid="viewer-strip-actions"]')).toBeNull();
    const body = viewer.querySelector<HTMLElement>(".gallery-viewer__sheet-body")!;
    expect(Array.from(body.querySelectorAll("button"), button => button.textContent)).toEqual(expect.arrayContaining(["Reuse settings", "Move to trash"]));
    expect(body.querySelector("a[href][download]")?.textContent).toBe("Download");
    expect(count("Reuse settings")).toBe(1);
    expect(count("Move to trash")).toBe(1);
    expect(count("Download")).toBe(1);
    // Collapsed again, the strip has them back.
    await act(async () => { viewer.querySelector<HTMLButtonElement>(".gallery-viewer__handle")!.click(); });
    await flush();
    expect(viewer.querySelector('[data-testid="viewer-strip-actions"]')).not.toBeNull();
  });
  it("keeps focus on the handle when the i key toggles the sheet with focus on a strip icon, and again when it collapses with focus in the details", async () => {
    const viewer = await openPhoneViewer("focus-job");
    const handle = viewer.querySelector<HTMLButtonElement>(".gallery-viewer__handle")!;
    const press = async (from: HTMLElement) => { await act(async () => { from.dispatchEvent(new KeyboardEvent("keydown", { key: "i", bubbles: true, cancelable: true })); }); await flush(); };

    // Expanding takes the strip's icons away; focus on one of them goes to the handle, not to the page.
    const icon = viewer.querySelector<HTMLButtonElement>('[data-testid="viewer-strip-actions"] [aria-label="Reuse settings"]')!;
    await act(async () => { icon.focus(); });
    expect(document.activeElement).toBe(icon);
    await press(icon);
    expect(handle.getAttribute("aria-expanded")).toBe("true");
    expect(viewer.querySelector('[data-testid="viewer-strip-actions"]')).toBeNull();
    expect(document.activeElement).toBe(handle);

    // Another i from there still reaches the viewer's keys: it collapses, and the icons return.
    await press(handle);
    expect(handle.getAttribute("aria-expanded")).toBe("false");
    expect(document.activeElement).toBe(handle);

    // Collapsing hides the details; focus inside them goes to the handle too.
    await press(handle);
    const inDetails = viewer.querySelector<HTMLButtonElement>(".gallery-viewer__sheet-body button")!;
    await act(async () => { inDetails.focus(); });
    expect(document.activeElement).toBe(inDetails);
    await press(inDetails);
    expect(handle.getAttribute("aria-expanded")).toBe("false");
    expect(document.activeElement).toBe(handle);
  });
});
