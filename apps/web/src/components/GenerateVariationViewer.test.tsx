import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getPresets, listCharacters, listJobs, listPromptModules, listTagGroups, type Job, type Preset } from "../api/client";
import App from "../App";
import { makeJob, makeJobImage } from "../test-factories";
import { AppProviders } from "../theme";
import { openCreatePanel } from "./createPanelTestKit";

vi.mock("../api/client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../api/client")>()),
  getPresets: vi.fn(),
  listJobs: vi.fn(),
  listCharacters: vi.fn(),
  listPromptModules: vi.fn(),
  listTagGroups: vi.fn(),
}));
vi.mock("../seed", () => ({ randomSeed: vi.fn(() => 9001) }));

Object.defineProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT", { configurable: true, value: true });

type FetchMock = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;

const VARIED: Preset = {
  name: "varied-preset", model: "m.safetensors", workflow: "anime", license: "L", source_url: "https://example.test/m",
  style_tags: [], negative_tags: [], rating: {}, params: { steps: 28, cfg: 5, width: 832, height: 1216 },
  size: { width: { default: 832, min: 64, max: 2048 }, height: { default: 1216, min: 64, max: 2048 } },
  img2img: null, inpaint: null, loras: [], default: true,
  variation: { seed: { default: 0, min: 0, max: 18446744073709551615 }, strength: { default: 0, min: 0, max: 1 } },
};
const PLAIN: Preset = { ...VARIED, name: "plain-preset", variation: null, default: false };

function made(id: string, overrides: Partial<Job> = {}): Job {
  return makeJob({
    id, state: "succeeded", workflow: "anime", preset: "varied-preset",
    images: [makeJobImage(0, { url: `/jobs/${id}/images/0` })],
    created_at: "2026-11-01T10:00:00Z", updated_at: "2026-11-01T10:00:00Z",
    inputs: { steps: 30, cfg: 6, width: 896, height: 1152, prompt: "1girl", negative_prompt: "", seed: 4242, variation_seed: 0, variation_strength: 0 },
    settings: {
      version: 2, prompt: "1girl", negative_prompt: "", style_tags: [], negative_tags: [], tag_groups: [], rating: null, characters: [],
    },
    ...overrides,
  });
}

let root: Root | undefined;
let container: HTMLDivElement | undefined;
let fetchMock: ReturnType<typeof vi.fn<FetchMock>>;
let galleryJobs: Job[];

function jsonResponse(body: unknown, status = 200): Response {
  return { ok: status >= 200 && status < 300, status, json: async () => body } as Response;
}

beforeEach(() => {
  galleryJobs = [
    made("varied-done"),
    made("varied-with", { inputs: { ...made("x").inputs, variation_seed: 12, variation_strength: 0.4 } }),
    made("varied-failed", { state: "failed", images: [] }),
    made("plain-done", { preset: "plain-preset" }),
    made("retouched", { workflow: "retouch-flow" }),
  ];
  vi.mocked(getPresets).mockResolvedValue([VARIED, PLAIN]);
  vi.mocked(listCharacters).mockResolvedValue([]);
  vi.mocked(listTagGroups).mockResolvedValue([]);
  vi.mocked(listPromptModules).mockResolvedValue({ modules: [], errors: [], error_count: 0 });
  vi.mocked(listJobs).mockImplementation(async (options = {}) => options.trashed ? []
    : options.active ? galleryJobs.filter((job) => job.state === "queued" || job.state === "running") : galleryJobs);
  fetchMock = vi.fn<FetchMock>(async (input) => {
    const url = String(input).split("?")[0]!;
    if (url.endsWith("/albums")) return jsonResponse([]);
    if (url.endsWith("/jobs/trash/summary")) return jsonResponse({ count: 0, retention_days: 30 });
    const id = decodeURIComponent(url.split("/jobs/")[1] ?? "");
    return jsonResponse(galleryJobs.find((candidate) => candidate.id === id) ?? makeJob({ id, state: "queued" }));
  });
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(async () => {
  if (root !== undefined) await act(async () => root?.unmount());
  root = undefined;
  container?.remove();
  container = undefined;
  document.body.replaceChildren();
  window.localStorage.clear();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

async function flush(): Promise<void> {
  for (let index = 0; index < 30; index++) await Promise.resolve();
}

async function renderApp(): Promise<HTMLDivElement> {
  openCreatePanel();
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  await act(async () => {
    root?.render(<AppProviders><App initialView="all" /></AppProviders>);
    await flush();
  });
  return container;
}

async function click(element: Element | null | undefined): Promise<void> {
  if (!(element instanceof HTMLElement)) throw new Error("Expected an element to click");
  await act(async () => { element.click(); await flush(); });
  await vi.waitFor(() => expect(document.querySelector("[data-lazy-surface-pending]")).toBeNull());
}

const posts = () => fetchMock.mock.calls.filter(([input, init]) => String(input).endsWith("/jobs") && init?.method === "POST");
const buttonNamed = (scope: ParentNode | null, name: string) => [...(scope?.querySelectorAll<HTMLButtonElement>("button") ?? [])]
  .find((button) => button.textContent?.trim() === name) ?? null;
const input = (target: ParentNode, selector: string) => target.querySelector<HTMLInputElement>(selector)!;

function viewerDialog(): HTMLElement | null {
  return [...document.body.querySelectorAll<HTMLElement>('[role="dialog"]')].find((dialog) => {
    const labelledBy = dialog.getAttribute("aria-labelledby");
    return labelledBy !== null && document.getElementById(labelledBy)?.textContent === "Image viewer";
  }) ?? null;
}

async function openViewer(target: HTMLElement, id: string): Promise<HTMLElement> {
  await click(target.querySelector(`[data-tile-key="job:${id}"] .gallery-tile-action`));
  const viewer = viewerDialog();
  if (viewer === null) throw new Error("The viewer did not open");
  await vi.waitFor(() => expect(viewer.textContent).not.toContain("Loading job details"));
  return viewer;
}

describe("Generate variations in the viewer", () => {
  it("is offered beside Reuse settings for a finished generation by a preset that offers variation, and for no other job", async () => {
    const target = await renderApp();
    for (const [id, offered] of [["varied-done", true], ["varied-with", true], ["varied-failed", false], ["plain-done", false], ["retouched", false]] as const) {
      const viewer = await openViewer(target, id);
      expect(buttonNamed(viewer, "Generate variations") !== null, id).toBe(offered);
      if (offered) {
        const names = [...viewer.querySelectorAll("button")].map((button) => button.textContent?.trim());
        expect(names.indexOf("Generate variations")).toBe(names.indexOf("Reuse settings") + 2);
        expect(names[names.indexOf("Reuse settings") + 1]).toBe("Regenerate");
      }
      await click(buttonNamed(viewer, "Close") ?? viewer.querySelector('button[aria-label="Close"]'));
      await vi.waitFor(() => expect(viewerDialog()).toBeNull());
    }
  });

  it("fills the form like Reuse settings with the seed Fixed, strength 0.25, a Random variation seed and four images, closes the viewer and posts nothing", async () => {
    const target = await renderApp();
    const viewer = await openViewer(target, "varied-done");
    await click(buttonNamed(viewer, "Generate variations"));
    await vi.waitFor(() => expect(viewerDialog()).toBeNull());
    await vi.waitFor(() => expect(input(target, "#variation-strength").value).toBe("0.25"));
    expect(input(target, "#seed").value).toBe("4242");
    expect(target.querySelector<HTMLInputElement>('input[type="radio"][value="fixed"]')?.checked).toBe(true);
    expect(input(target, "#variation-seed").value).toBe("");
    expect([...target.querySelectorAll<HTMLInputElement>('[data-testid="variation-group"] input[type="radio"]')].find((radio) => radio.checked)?.value).toBe("random");
    expect(input(target, "#batch-count").value).toBe("4");
    expect(input(target, "#steps").value).toBe("30");
    expect(target.querySelector('[data-testid="toggle-settings"]')?.getAttribute("aria-expanded")).toBe("true");
    expect(posts()).toHaveLength(0);
  });

  it("keeps the strength of a job that had one", async () => {
    const target = await renderApp();
    const viewer = await openViewer(target, "varied-with");
    await click(buttonNamed(viewer, "Generate variations"));
    await vi.waitFor(() => expect(input(target, "#variation-strength").value).toBe("0.4"));
    expect(input(target, "#batch-count").value).toBe("4");
    expect(posts()).toHaveLength(0);
  });
});
