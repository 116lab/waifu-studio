import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Job, Preset } from "../api/client";
import { makeJob, makeJobImage } from "../test-factories";
import App from "../App";
import { AppProviders } from "../theme";

vi.mock("../seed", () => ({ randomSeed: vi.fn(() => 0) }));
// jsdom draws no canvas, so the editor is a stand-in that says it opened and for which source.
vi.mock("./retouch/MaskEditor", () => ({
  MaskEditor: ({ opened, sourceUrl }: { opened: boolean; sourceUrl: string }) => opened
    ? <div role="dialog" aria-label="Fake mask editor" data-testid="fake-mask-editor">{sourceUrl}</div> : null,
}));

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
});

describe("the phone viewer's Retouch", () => {
  it("stands beside the collapsed sheet's handle and asks what to do with the image shown, then Paint mask opens the mask editor for it", async () => {
    stubPhoneWidth();
    const shown = makeJob({ id: "phone-job", images: [makeJobImage(0), makeJobImage(1, { url: "/jobs/phone-job/images/1" })] });
    const target = await renderApp([shown]);
    await act(async () => { target.querySelector<HTMLButtonElement>('[aria-label^="phone-job succeeded, "]')!.click(); });
    await flush();
    const viewer = document.body.querySelector<HTMLElement>(".gallery-viewer")!;
    await act(async () => { viewer.querySelector<HTMLButtonElement>('[aria-label="Image 2 of job phone-job"]')!.click(); });
    await flush();
    const handle = viewer.querySelector<HTMLButtonElement>(".gallery-viewer__handle")!;
    expect(handle.getAttribute("aria-expanded")).toBe("false");
    const strip = viewer.querySelector<HTMLElement>(".gallery-viewer__strip")!;
    const retouch = strip.querySelector<HTMLButtonElement>('[aria-label="Retouch image 2"]')!;
    expect(retouch.textContent).toBe("Retouch");
    expect(retouch.previousElementSibling).toBe(handle);
    expect(document.body.querySelector('[data-testid="fake-mask-editor"]')).toBeNull();

    await act(async () => { retouch.click(); });
    await flush();
    // Retouch asks first: paint a mask or extend. Nothing opens until it is answered.
    await vi.waitFor(() => expect(document.body.querySelector('[data-testid="retouch-entry"]')).not.toBeNull());
    expect(document.body.querySelector('[data-testid="retouch-entry"]')?.textContent).toContain("How do you want to retouch this image?");
    expect(document.body.querySelector('[data-testid="fake-mask-editor"]')).toBeNull();
    await act(async () => { document.body.querySelector<HTMLButtonElement>('[data-testid="retouch-entry-paint"]')!.click(); });
    await flush();
    await vi.waitFor(() => expect(document.body.querySelector('[data-testid="fake-mask-editor"]')).not.toBeNull());
    expect(document.body.querySelector('[data-testid="fake-mask-editor"]')?.textContent).toContain("/jobs/phone-job/images/1");
    expect(document.body.querySelector(".gallery-viewer")).toBeNull();
    expect(document.body.querySelector('[data-testid="retouch-block"]')?.textContent).toContain("Paint mask");
  });
});
