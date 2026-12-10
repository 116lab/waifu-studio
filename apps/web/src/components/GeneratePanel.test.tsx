import { act, type ComponentProps } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { components } from "../api/schema";
import { getPresets, imageUrl, sourceUrl, addAlbumItem, listCharacters, listJobs, listPromptModules, listTagGroups, type Preset, type CharacterCard, type CreateJobRequest } from "../api/client";
import GeneratePanel, { fallbackRequestInputs, sourceForPreset } from "./GeneratePanel";
import { withQueue } from "./generatePanelTestKit";
import type { ImageSourceReference, SourceImageReference, SourceImageValue } from "./generate/SourceImageField";
import { AppProviders } from "../theme";
import { randomSeed } from "../seed";
import { makeJob, makeJobImage } from "../test-factories";

const PanelWithQueue = withQueue(GeneratePanel);
type PanelWithQueueProps = ComponentProps<typeof PanelWithQueue>;

vi.mock("../api/client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../api/client")>()),
  getPresets: vi.fn(async () => []),
  listJobs: vi.fn(async () => []),
  addAlbumItem: vi.fn(async () => ({})),
  listCharacters: vi.fn(async () => []),
  listPromptModules: vi.fn(async () => ({ modules: [], errors: [], error_count: 0 })),
  listTagGroups: vi.fn(async () => []),
}));

vi.mock("../seed", () => ({ randomSeed: vi.fn() }));

type Job = components["schemas"]["Job"];
type FetchMock = (
  input: RequestInfo | URL,
  init?: RequestInit,
) => Promise<Response>;

let root: Root | undefined;
let container: HTMLDivElement | undefined;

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

async function renderPanel(
  props: PanelWithQueueProps = {},
): Promise<HTMLDivElement> {
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  await act(async () => {
    root?.render(
      <AppProviders>
        <PanelWithQueue {...props} />
      </AppProviders>,
    );
  });
  return container;
}

async function rerenderPanel(
  props: PanelWithQueueProps,
): Promise<void> {
  await act(async () => {
    root?.render(
      <AppProviders>
        <PanelWithQueue {...props} />
      </AppProviders>,
    );
  });
}

function enterValue(element: HTMLInputElement | HTMLTextAreaElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(
    Object.getPrototypeOf(element),
    "value",
  )?.set;
  setter?.call(element, value);
  element.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText", data: value }));
}

function pressPromptShortcut(
  field: HTMLTextAreaElement,
  modifier: "ctrl" | "meta",
  options: { repeat?: boolean; isComposing?: boolean } = {},
): KeyboardEvent {
  const event = new KeyboardEvent("keydown", {
    key: "Enter",
    code: "Enter",
    bubbles: true,
    cancelable: true,
    ctrlKey: modifier === "ctrl",
    metaKey: modifier === "meta",
    ...options,
  });
  field.dispatchEvent(event);
  return event;
}

function seedModeInput(target: HTMLDivElement, mode: "random" | "fixed"): HTMLInputElement {
  const input = target.querySelector<HTMLInputElement>(`input[type="radio"][value="${mode}"]`);
  if (input === null) throw new Error(`Expected ${mode} seed mode control`);
  return input;
}

async function chooseLayout(target: HTMLDivElement, layout: "blend" | "side_by_side"): Promise<void> {
  const input = target.querySelector<HTMLInputElement>(
    `[data-testid="character-layout"] input[type="radio"][value="${layout}"]`,
  );
  if (input === null) throw new Error(`Expected the ${layout} layout option`);
  await act(async () => input.click());
}

async function chooseSeedMode(target: HTMLDivElement, mode: "random" | "fixed"): Promise<void> {
  await act(async () => seedModeInput(target, mode).click());
}

async function submitForm(
  target: HTMLDivElement,
  prompts?: { prompt: string; negativePrompt: string },
): Promise<void> {
  const form = target.querySelector<HTMLFormElement>("form");
  if (form === null) {
    throw new Error("Expected the job form to render");
  }

  await act(async () => {
    if (prompts !== undefined) {
      enterValue(target.querySelector<HTMLTextAreaElement>("#prompt")!, prompts.prompt);
      enterValue(
        target.querySelector<HTMLTextAreaElement>("#negative-prompt")!,
        prompts.negativePrompt,
      );
    }
    form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    for (let index = 0; index < 10; index += 1) {
      await Promise.resolve();
    }
  });
}

async function chooseSourceFile(target: HTMLDivElement, file: File): Promise<void> {
  const input = target.querySelector<HTMLInputElement>("#source-image");
  if (input === null) throw new Error("Expected the source image picker to render");
  Object.defineProperty(input, "files", {
    configurable: true,
    value: [file],
  });
  await act(async () => {
    input.dispatchEvent(new Event("change", { bubbles: true }));
  });
}

async function chooseSourceReference(
  reference: ImageSourceReference,
): Promise<void> {
  await rerenderPanel({ useSource: reference });
}

async function removeSource(target: HTMLDivElement): Promise<void> {
  const remove = [...target.querySelectorAll<HTMLButtonElement>("button")]
    .find((button) => button.textContent === "Remove");
  if (remove === undefined) throw new Error("Expected a Remove button");
  await act(async () => { remove.click(); });
}

function installCrypto(): void {
  vi.stubGlobal("crypto", { randomUUID: () => "random-key" });
}

function expectWrappedWithoutClamp(element: Element | null): void {
  expect(element).not.toBeNull();
  expect(element?.hasAttribute("data-line-clamp")).toBe(false);
  expect((element as HTMLElement | null)?.style.getPropertyValue("-webkit-line-clamp")).toBe("");
  expect((element as HTMLElement | null)?.style.getPropertyValue("overflow-wrap")).toBe("anywhere");
}

function expectNoResultPreview(target: HTMLDivElement): void {
  expect(target.querySelector('[aria-label="Job settings"]')).toBeNull();
  expect(target.querySelector('[aria-label="Generated images"]')).toBeNull();
  expect(target.querySelector('img[alt^="Generated image "]')).toBeNull();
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
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
  vi.mocked(getPresets).mockReset().mockResolvedValue([]);
  vi.mocked(randomSeed).mockReset();
  // clearAllMocks keeps the answers a test queued with mockResolvedValueOnce, so one that fails before using them would
  // hand them to the next test; a reset drops them and restores each mock's own answer.
  for (const mock of [listCharacters, listTagGroups, listJobs, listPromptModules, addAlbumItem]) vi.mocked(mock).mockReset();
});

describe("GeneratePanel", () => {
  it("Random submissions draw a fresh seed each time and show it before sending", async () => {
    setupPresets([defaultPreset]);
    vi.mocked(randomSeed).mockReturnValueOnce(41).mockReturnValueOnce(82);
    const fetchMock = vi.fn<FetchMock>();
    const visibleSeedsAtRequest: string[] = [];
    let requestIndex = 0;
    fetchMock.mockImplementation(async (_input, init) => {
      const request = JSON.parse(String(init?.body)) as CreateJobRequest;
      visibleSeedsAtRequest.push(
        container?.querySelector<HTMLInputElement>("#seed")?.value ?? "",
      );
      requestIndex += 1;
      return jsonResponse(
        job("succeeded", {
          id: `job-${requestIndex}`,
          inputs: request.inputs ?? {},
        }),
      );
    });
    vi.stubGlobal("fetch", fetchMock);
    installCrypto();

    const target = await renderPanel();
    await submitForm(target);
    await submitForm(target);

    const sentSeeds = fetchMock.mock.calls.map(([, init]) => {
      const request = JSON.parse(String(init?.body)) as CreateJobRequest;
      return request.inputs?.["seed"];
    });
    expect(sentSeeds).toEqual([41, 82]);
    expect(visibleSeedsAtRequest).toEqual(["41", "82"]);
    expect(randomSeed).toHaveBeenCalledTimes(2);
  });

  it("Fixed mode reuses the typed seed across submissions", async () => {
    setupPresets([defaultPreset]);
    const fetchMock = vi
      .fn<FetchMock>()
      .mockResolvedValue(jsonResponse(job("succeeded")));
    vi.stubGlobal("fetch", fetchMock);
    installCrypto();

    const target = await renderPanel();
    await act(async () => {
      enterValue(target.querySelector<HTMLInputElement>("#seed")!, "77");
    });
    expect(seedModeInput(target, "fixed").checked).toBe(true);

    await submitForm(target);
    await submitForm(target);

    const sentSeeds = fetchMock.mock.calls.map(([, init]) => {
      const request = JSON.parse(String(init?.body)) as CreateJobRequest;
      return request.inputs?.["seed"];
    });
    expect(sentSeeds).toEqual([77, 77]);
    expect(randomSeed).not.toHaveBeenCalled();
    expect(seedModeInput(target, "fixed").checked).toBe(true);
  });

  it("rejects an invalid Fixed seed with the existing validation text", async () => {
    const fetchMock = setupPresets([defaultPreset]);
    const target = await renderPanel();
    await act(async () => { enterValue(target.querySelector<HTMLInputElement>("#seed")!, "1.5"); });
    expect(seedModeInput(target, "fixed").checked).toBe(true);
    await submitForm(target);
    expect(target.querySelector('[role="alert"]')?.textContent).toContain(
      "Seed must be an integer between 0 and " + Number.MAX_SAFE_INTEGER + ".",
    );
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("orders Mode, Model, Characters, Prompt, output essentials, negative fields, and the pinned footer", async () => {
    setupPresets([img2imgPreset]);
    const target = await renderPanel();
    const form = target.querySelector<HTMLFormElement>("form")!;
    const ordered = [
      form.querySelector('[data-testid="mode-switch"]'),
      form.querySelector('[data-testid="output-model"]'),
      form.querySelector('[data-testid="character-selection-row"]'),
      form.querySelector("#prompt"),
      form.querySelector('[data-testid="tag-toolbar"]'),
      form.querySelector("#style-tags"),
      form.querySelector('[data-testid="output-block"]'),
      form.querySelector("#negative-prompt"),
      form.querySelector("#negative-tags"),
      form.querySelector('[data-testid="toggle-image-input"]'),
      form.querySelector('[data-testid="toggle-settings"]'),
      form.querySelector('[data-testid="generate-footer"]'),
      form.querySelector<HTMLButtonElement>('button[type="submit"]'),
    ];
    expect(ordered.every((element) => element !== null)).toBe(true);
    for (let index = 0; index < ordered.length - 1; index += 1) {
      expect(ordered[index]!.compareDocumentPosition(ordered[index + 1]!) & Node.DOCUMENT_POSITION_FOLLOWING).not.toBe(0);
    }
    // The heading is the title of the drawer and the one open panel, not part of the form.
    expect(form.querySelector("h2")).toBeNull();
    const styleToggle = form.querySelector<HTMLButtonElement>('[data-testid="toggle-style-tags"]')!;
    expect(styleToggle.getAttribute("aria-expanded")).toBe("false");
    expect(form.querySelector('[data-testid="style-tags-summary"]')?.textContent?.trim()).toBe("masterpiece, best quality");
    expect(form.querySelector("#style-tags")?.isConnected).toBe(true);
    expect(form.querySelector<HTMLButtonElement>('[data-testid="toggle-negative-block"]')?.getAttribute("aria-expanded")).toBe("false");
    expect(form.querySelector("#negative-prompt")?.isConnected).toBe(true);
    expect(form.querySelector("#negative-tags")?.isConnected).toBe(true);
    const settingsToggle = form.querySelector<HTMLButtonElement>('[data-testid="toggle-settings"]')!;
    expect(settingsToggle.textContent).toContain("seed random · 28 steps");
    expect(form.querySelector("#seed")).not.toBeNull();
    expect(form.querySelector("#steps")).not.toBeNull();
    const footer = form.querySelector<HTMLElement>('[data-testid="generate-footer"]')!;
    const generate = footer.querySelector<HTMLButtonElement>('button[type="submit"]')!;
    expect(generate.closest('[data-testid="generate-footer"]')).toBe(footer);
    expect(footer.lastElementChild).toBe(generate);
    expect(form.lastElementChild).toBe(footer);
  });

  it("keeps Style tags collapsed and submits tags added while its row was open", async () => {
    const fetchMock = setupPresets([defaultPreset]);
    const target = await renderPanel();
    const toggle = target.querySelector<HTMLButtonElement>('[data-testid="toggle-style-tags"]')!;
    const input = target.querySelector<HTMLInputElement>("#style-tags")!;
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(input.isConnected).toBe(true);

    await act(async () => { toggle.click(); });
    const collapse = input.closest<HTMLElement>('[style*="display"]')!;
    await act(async () => {
      await vi.waitFor(() => expect(collapse.style.display).not.toBe("none"));
    });
    await act(async () => { input.focus(); });
    expect(document.activeElement).toBe(input);
    await act(async () => { enterValue(input, "warm light"); });
    await act(async () => { input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", code: "Enter", bubbles: true })); });
    expect(tags(target, "style-tags")).toContain("warm light");
    await act(async () => { toggle.click(); });
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(target.querySelector('[data-testid="style-tags-summary"]')?.textContent?.trim()).toBe("masterpiece, best quality, warm light");
    expect(target.querySelector("#style-tags")?.isConnected).toBe(true);

    await submitForm(target);
    const request = JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body)) as CreateJobRequest;
    expect(request.settings?.style_tags).toEqual(["masterpiece", "best quality", "warm light"]);
    expect(request.inputs?.prompt).toContain("warm light");
  });

  it("keeps Model under Mode, groups Size and Content in Output, and puts Retouch's Source & mask first, before Characters", async () => {
    setupPresets([{
      ...ratedPreset,
      inpaint: { workflow: "inpaint-flow", denoise: { default: 0.65, min: 0.2, max: 0.8 }, params: { cfg: 5, steps: 28 } },
    }]);
    const target = await renderPanel();
    const mode = target.querySelector('[data-testid="mode-switch"]');
    const model = target.querySelector<HTMLElement>('[data-testid="output-model"]');
    const output = target.querySelector<HTMLElement>('[data-testid="output-block"]');
    expect(mode).not.toBeNull();
    expect(model).not.toBeNull();
    expect(output).not.toBeNull();
    expect(mode!.compareDocumentPosition(model!) & Node.DOCUMENT_POSITION_FOLLOWING).not.toBe(0);
    expect(model!.compareDocumentPosition(target.querySelector("#prompt")!) & Node.DOCUMENT_POSITION_FOLLOWING).not.toBe(0);
    expect(output?.contains(model!)).toBe(false);
    expect(output?.getAttribute("aria-label")).toBe("Output");
    expect(model?.querySelector("#preset")).not.toBeNull();
    expect(output?.querySelector('[data-testid="size-control"]')).not.toBeNull();
    expect(output?.querySelector('[aria-label="Content"]')).not.toBeNull();
    const sections = [
      output?.querySelector('[data-testid="size-control"]'),
      output?.querySelector('[aria-label="Content"]'),
    ];
    expect(sections.every((section) => section !== null)).toBe(true);
    for (let index = 0; index < sections.length - 1; index += 1) {
      expect(sections[index]!.compareDocumentPosition(sections[index + 1]!) & Node.DOCUMENT_POSITION_FOLLOWING).not.toBe(0);
    }
    expect(output?.querySelector(".generate-panel__output-stack")).not.toBeNull();

    await act(async () => { target.querySelector<HTMLInputElement>('[data-testid="mode-switch"] input[value="retouch"]')!.click(); });
    const source = target.querySelector<HTMLElement>('[data-testid="retouch-source-section"]');
    const retouchOrder = [
      target.querySelector('[data-testid="mode-switch"]'),
      target.querySelector('[data-testid="output-model"]'),
      source,
      target.querySelector('[data-testid="character-selection-row"]'),
      target.querySelector("#prompt"),
      target.querySelector('[data-testid="tag-toolbar"]'),
      target.querySelector("#style-tags"),
      target.querySelector('[data-testid="output-block"]'),
      target.querySelector("#negative-prompt"),
    ];
    expect(retouchOrder.every((element) => element !== null)).toBe(true);
    for (let index = 0; index < retouchOrder.length - 1; index += 1) {
      expect(retouchOrder[index]!.compareDocumentPosition(retouchOrder[index + 1]!) & Node.DOCUMENT_POSITION_FOLLOWING).not.toBe(0);
    }
    // The source block, its picker, Paint mask and Strength are the section, a sibling of the form's other sections,
    // under a section heading, and Output holds what is left: Content, with no Retouch heading of its own.
    expect(source!.parentElement).toBe(target.querySelector(".generate-panel__fields"));
    expect(source!.getAttribute("aria-label")).toBe("Source & mask");
    expect(source!.firstElementChild?.classList.contains("generate-panel__heading")).toBe(true);
    expect(source!.firstElementChild?.textContent).toBe("Source & mask");
    for (const id of ["retouch-block", "retouch-source-file", "extend-image", "retouch-source-name", "paint-mask", "mask-status", "retouch-strength"]) {
      expect(source!.querySelector(`[data-testid="${id}"]`), id).not.toBeNull();
    }
    const retouchOutput = target.querySelector<HTMLElement>('[data-testid="output-block"]')!;
    expect(retouchOutput.querySelector('[data-testid="retouch-block"]')).toBeNull();
    expect(retouchOutput.querySelector('[data-testid="content-level-control"]')).not.toBeNull();
    expect(Array.from(retouchOutput.querySelectorAll(".generate-panel__heading"), (heading) => heading.textContent)).toEqual(["Output"]);
    expect(target.querySelector('[data-testid="retouch-block"]')?.textContent).not.toMatch(/^Retouch/);

    // Back in Create the section is gone and the order is Create's.
    await act(async () => { target.querySelector<HTMLInputElement>('[data-testid="mode-switch"] input[value="create"]')!.click(); });
    expect(target.querySelector('[data-testid="retouch-source-section"]')).toBeNull();
  });

  it("puts each field's hint behind a (?) named About and the label, which the hint describes, out of sight until it is opened", async () => {
    setupPresets([ratedPreset]);
    const target = await renderPanel();
    const about = (label: string) => target.querySelector<HTMLButtonElement>(`button[aria-label="About ${label}"]`);
    const popover = () => document.body.querySelector<HTMLElement>(".generate-panel__hint-popover");
    const fields: Array<[label: string, id: string, hint: string]> = [
      ["Seed", "seed", "Random draws a new seed each time. Type a seed to switch to Fixed."],
      ["Images", "batch-count", "How many images one press of Generate queues, 1 to 8. Each is its own job with its own seed; a fixed seed counts up from the one typed."],
      ["Steps", "steps", "More steps can add detail, but take longer to generate."],
    ];
    for (const [label, id, text] of fields) {
      const button = about(label);
      expect(button, label).not.toBeNull();
      expect(button!.type).toBe("button");
      const hint = document.getElementById(button!.getAttribute("aria-describedby") ?? "")!;
      expect(hint.textContent).toBe(text);
      expect(hint.classList.contains("generate-panel__hint-text")).toBe(true);
      // The field keeps the hint as its own description, and its label, which the (?) stands beside, names it alone.
      expect(target.querySelector(`#${id}`)?.getAttribute("aria-describedby")?.split(" ")).toContain(hint.id);
      const fieldLabel = target.querySelector(`label[for="${id}"]`)!;
      expect(fieldLabel.contains(button)).toBe(false);
      expect(fieldLabel.textContent).not.toContain("About");
      // It comes before the input in the page, so Tab reaches it after the label it stands beside and before the input.
      expect(button!.compareDocumentPosition(target.querySelector(`#${id}`)!) & Node.DOCUMENT_POSITION_FOLLOWING).not.toBe(0);
    }
    const content = about("Content")!;
    expect(document.getElementById(content.getAttribute("aria-describedby") ?? "")?.textContent)
      .toBe("Positive: safe; Negative: nsfw, explicit; adds tags; not a filter");
    expect(target.querySelector('[data-testid="rating-caption"]')?.classList.contains("generate-panel__hint-text")).toBe(true);
    // The {characters} line stays in sight under Prompt.
    expect(target.querySelector('[data-testid="prompt-marker-hint"]')?.classList.contains("generate-panel__hint-text")).toBe(false);

    // Keyboard focus shows the hint, Escape hides it and leaves the focus on the (?). Closed, Settings is inert.
    await act(async () => target.querySelector<HTMLButtonElement>('[data-testid="toggle-settings"]')!.click());
    expect(popover()).toBeNull();
    const seed = about("Seed")!;
    await act(async () => {
      await vi.waitFor(() => expect(seed.closest<HTMLElement>('[style*="display: none"]')).toBeNull());
    });
    await act(async () => seed.focus());
    await vi.waitFor(() => expect(popover()?.textContent).toBe(fields[0]![2]));
    expect(seed.getAttribute("aria-expanded")).toBe("true");
    await act(async () => { seed.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })); });
    await vi.waitFor(() => expect(popover()).toBeNull());
    expect(document.activeElement).toBe(seed);
    await act(async () => seed.blur());

    // A tap, with no hover, shows it and a second tap hides it.
    const steps = about("Steps")!;
    await act(async () => {
      steps.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, pointerType: "touch" }));
      steps.focus();
      steps.click();
    });
    await vi.waitFor(() => expect(popover()?.textContent).toBe(fields[2]![2]));
    await act(async () => {
      steps.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, pointerType: "touch" }));
      steps.click();
    });
    await vi.waitFor(() => expect(popover()).toBeNull());
  });

  async function expectSettingsScroll(reduced: boolean): Promise<void> {
    setupPresets([defaultPreset]);
    vi.stubGlobal("matchMedia", ((media: string) => ({
      matches: reduced && media.includes("prefers-reduced-motion: reduce"),
      media, onchange: null, addListener: () => undefined, removeListener: () => undefined,
      addEventListener: () => undefined, removeEventListener: () => undefined, dispatchEvent: () => false,
    })) as typeof window.matchMedia);
    const scrolled: Array<{ element: Element; options: unknown }> = [];
    // The test setup gives jsdom a scrollIntoView that does nothing; this one records the calls, and the setup's comes back after.
    const original = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "scrollIntoView");
    Object.defineProperty(HTMLElement.prototype, "scrollIntoView", {
      configurable: true,
      value(this: HTMLElement, options: unknown) { scrolled.push({ element: this, options }); },
    });
    try {
      const target = await renderPanel();
      await act(async () => target.querySelector<HTMLButtonElement>('[data-testid="toggle-style-tags"]')!.click());
      await act(async () => target.querySelector<HTMLButtonElement>('[data-testid="toggle-negative-block"]')!.click());
      expect(scrolled).toEqual([]);
      await act(async () => target.querySelector<HTMLButtonElement>('[data-testid="toggle-settings"]')!.click());
      await vi.waitFor(() => expect(scrolled).toHaveLength(1));
      expect(scrolled[0]!.element).toBe(target.querySelector('[data-testid="settings-fields"]'));
      expect(scrolled[0]!.options).toEqual({ block: "nearest", behavior: reduced ? "auto" : "smooth" });
      // Closing scrolls nothing, and opening again scrolls again.
      await act(async () => target.querySelector<HTMLButtonElement>('[data-testid="toggle-settings"]')!.click());
      expect(scrolled).toHaveLength(1);
      await act(async () => target.querySelector<HTMLButtonElement>('[data-testid="toggle-settings"]')!.click());
      await vi.waitFor(() => expect(scrolled).toHaveLength(2));
    } finally {
      if (original === undefined) Reflect.deleteProperty(HTMLElement.prototype, "scrollIntoView");
      else Object.defineProperty(HTMLElement.prototype, "scrollIntoView", original);
    }
  }

  it("scrolls the Settings fields into view once its row opens them, smoothly, and no other row scrolls", () => expectSettingsScroll(false));

  it("scrolls the Settings fields into view once its row opens them, at once under reduced motion, and no other row scrolls", () => expectSettingsScroll(true));

  async function expectStyleTagsUnderTagGroups(mode: "create" | "retouch"): Promise<void> {
    setupPresets([{
      ...ratedPreset,
      inpaint: { workflow: "inpaint-flow", denoise: { default: 0.65, min: 0.2, max: 0.8 }, params: { cfg: 5, steps: 28 } },
    }]);
    const target = await renderPanel();
    if (mode === "retouch") {
      await act(async () => { target.querySelector<HTMLInputElement>('[data-testid="mode-switch"] input[value="retouch"]')!.click(); });
    }
    const fields = target.querySelector<HTMLElement>(".generate-panel__fields")!;
    const toolbar = target.querySelector<HTMLElement>('[data-testid="tag-toolbar"]')!;
    const styleRow = target.querySelector<HTMLElement>('[data-testid="toggle-style-tags"]')!.closest<HTMLElement>(".generate-panel__style-tags")!;
    // The very next field after Tag groups, so Prompt, Tag groups and Style tags stand together.
    expect(toolbar.parentElement).toBe(fields);
    expect(toolbar.nextElementSibling).toBe(styleRow);
    expect(styleRow.nextElementSibling).toBe(target.querySelector('[data-testid="output-block"]'));
    for (const negative of [target.querySelector("#negative-prompt")!, target.querySelector("#negative-tags")!]) {
      expect(styleRow.compareDocumentPosition(negative) & Node.DOCUMENT_POSITION_FOLLOWING).not.toBe(0);
    }
    // It keeps its collapsible row and summary.
    expect(target.querySelector('[data-testid="toggle-style-tags"]')?.getAttribute("aria-expanded")).toBe("false");
    expect(target.querySelector('[data-testid="style-tags-summary"]')?.textContent).not.toBe("");
  }

  it("puts Style tags directly below Tag groups, above Output and every negative field, in Create", () => expectStyleTagsUnderTagGroups("create"));

  it("puts Style tags directly below Tag groups, above Output and every negative field, in Retouch", () => expectStyleTagsUnderTagGroups("retouch"));

  it("keeps the tag group count visible in the toolbar segment while the drawer is closed", async () => {
    vi.mocked(listTagGroups).mockResolvedValueOnce(tagGroupFixtures);
    setupPresets();
    const target = await renderPanel();
    await openTagGroups(target);
    await toggleTagGroup(target, "tg-style-1");
    await act(async () => { document.body.querySelector<HTMLButtonElement>('[aria-label="Close"]')?.click(); });

    const toolbar = target.querySelector<HTMLElement>('[data-testid="tag-toolbar"]')!;
    expect(toolbar.querySelectorAll(".generate-panel__tag-segment")).toHaveLength(1);
    expect(target.querySelector('[data-testid="active-tags-count"]')).toBeNull();
    expect(target.querySelector('[data-testid="tag-group-selected-count"]')?.textContent).toBe("1 selected");
    expect(target.querySelector('[data-testid="btn-clear-tag-groups"]')?.textContent).toBe("Clear selection");
    expect(target.querySelector<HTMLButtonElement>('[data-testid="btn-toggle-tag-groups"]')?.getAttribute("aria-expanded")).toBe("false");
  });

  it("submits once from either prompt with Ctrl+Enter or Meta+Enter", async () => {
    const fetchMock = setupPresets([defaultPreset]);
    const target = await renderPanel();
    const prompt = target.querySelector<HTMLTextAreaElement>("#prompt")!;
    await act(async () => { enterValue(prompt, ""); });
    expect(pressPromptShortcut(prompt, "ctrl").defaultPrevented).toBe(true);
    expect(fetchMock).not.toHaveBeenCalled();

    await act(async () => { enterValue(prompt, "lantern light"); });
    await act(async () => { pressPromptShortcut(prompt, "ctrl"); });
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    await act(async () => { pressPromptShortcut(prompt, "meta"); });
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));

    await act(async () => { target.querySelector<HTMLButtonElement>('[data-testid="toggle-negative-block"]')?.click(); });
    const negativePrompt = target.querySelector<HTMLTextAreaElement>("#negative-prompt")!;
    await act(async () => { pressPromptShortcut(negativePrompt, "ctrl"); });
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(3));
    await act(async () => { pressPromptShortcut(negativePrompt, "meta"); });
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(4));
  });

  it("names the Ctrl+Enter and Meta+Enter shortcut in the Generate button's title", async () => {
    setupPresets([defaultPreset]);
    const target = await renderPanel();
    const generate = () => target.querySelector<HTMLButtonElement>('button[type="submit"]')!;
    expect(generate().title).toBe("Ctrl+Enter or ⌘+Enter in a prompt field");
    // The title describes the button; its name stays the visible text.
    expect(generate().textContent).toBe("Generate");
  });

  it("ignores held-down and input-method Enter shortcuts and submits on the next real press", async () => {
    const fetchMock = setupPresets([defaultPreset]);
    const target = await renderPanel();
    const prompt = target.querySelector<HTMLTextAreaElement>("#prompt")!;
    await act(async () => { enterValue(prompt, "paper lanterns"); });

    let held!: KeyboardEvent;
    await act(async () => { held = pressPromptShortcut(prompt, "ctrl", { repeat: true }); });
    expect(held.defaultPrevented).toBe(false);
    let composing!: KeyboardEvent;
    await act(async () => { composing = pressPromptShortcut(prompt, "meta", { isComposing: true }); });
    expect(composing.defaultPrevented).toBe(false);
    expect(fetchMock).not.toHaveBeenCalled();

    await act(async () => { pressPromptShortcut(prompt, "ctrl"); });
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
  });

  it("does not submit from a prompt shortcut while a request is pending", async () => {
    const fetchMock = setupPresets([defaultPreset]);
    let releaseRequest!: (response: Response) => void;
    fetchMock.mockImplementation(() => new Promise((resolve) => { releaseRequest = resolve; }));
    const target = await renderPanel();
    const prompt = target.querySelector<HTMLTextAreaElement>("#prompt")!;
    await act(async () => { enterValue(prompt, "moonlit garden"); });
    await act(async () => { pressPromptShortcut(prompt, "ctrl"); });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(target.querySelector<HTMLButtonElement>('button[type="submit"]')?.disabled).toBe(true);

    const repeatedShortcut = pressPromptShortcut(prompt, "meta");
    expect(repeatedShortcut.defaultPrevented).toBe(false);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    await act(async () => { releaseRequest(jsonResponse(job("succeeded"))); });
  });

  it("ignores prompt shortcuts when Generate is disabled", async () => {
    const fetchMock = setupPresets([]);
    const target = await renderPanel();
    const prompt = target.querySelector<HTMLTextAreaElement>("#prompt")!;
    await vi.waitFor(() => expect(target.querySelector<HTMLButtonElement>('button[type="submit"]')?.disabled).toBe(true));
    await act(async () => { enterValue(prompt, "moonlit garden"); });
    const shortcut = pressPromptShortcut(prompt, "ctrl");
    expect(shortcut.defaultPrevented).toBe(false);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("exposes phone target and Size wrap hooks for the form and pickers", async () => {
    setupPresets([img2imgPreset]);
    const target = await renderPanel();
    const fields = target.querySelector<HTMLElement>(".generate-panel__fields")!;
    const sizeChip = target.querySelector<HTMLButtonElement>('[data-testid="size-chip"]')!;
    expect(fields.classList.contains("ws-touch-targets")).toBe(true);
    expect(sizeChip.closest(".ws-touch-targets")).toBe(fields);
    expect(sizeChip.closest(".generate-panel__size-chips")).not.toBeNull();

    await openCharacterDrawer(target);
    const characterDrawer = document.body.querySelector<HTMLElement>('[data-testid="character-drawer"]')!;
    expect(characterDrawer.closest(".ws-touch-targets")).not.toBeNull();
    await act(async () => { characterDrawer.querySelector<HTMLButtonElement>('[aria-label="Close"]')?.click(); });

    await openTagGroups(target);
    const tagDrawer = document.body.querySelector<HTMLElement>('[data-testid="tags-drawer"]')!;
    expect(tagDrawer.closest(".ws-touch-targets")).not.toBeNull();
  });

  it("shows a chevron on each collapsible row that follows its expanded state", async () => {
    setupPresets([img2imgPreset]);
    const target = await renderPanel();
    // The name comes from the visible text, since the chevron is hidden from assistive technology.
    const accessibleName = (element: HTMLElement) => {
      const copy = element.cloneNode(true) as HTMLElement;
      copy.querySelectorAll('[aria-hidden="true"]').forEach((hidden) => hidden.remove());
      return copy.textContent;
    };
    const names: Record<string, string> = {
      "toggle-style-tags": "Style tagsmasterpiece, best quality",
      "toggle-negative-block": "Negativelow quality",
      "toggle-custom-size": "Custom size",
      "toggle-image-input": "Image input (optional)",
      "toggle-settings": "Settingsseed random · 28 steps",
    };
    for (const [testId, name] of Object.entries(names)) {
      const toggle = target.querySelector<HTMLButtonElement>(`[data-testid="${testId}"]`)!;
      expect(toggle, testId).not.toBeNull();
      expect(toggle.classList.contains("generate-panel__toggle"), testId).toBe(true);
      expect(toggle.getAttribute("aria-label"), testId).toBeNull();
      expect(toggle.getAttribute("aria-labelledby"), testId).toBeNull();
      expect(accessibleName(toggle), testId).toBe(name);
      const section = toggle.querySelector<HTMLElement>('[aria-hidden="true"]')!;
      expect(section.textContent, testId).toBe("");
      expect(section.querySelector("svg.tabler-icon-chevron-right"), testId).not.toBeNull();
      await act(async () => toggle.click());
      expect(toggle.getAttribute("aria-expanded"), testId).toBe("true");
      expect(accessibleName(toggle), testId).toBe(name);
      const expandedSection = toggle.querySelector<HTMLElement>('[aria-hidden="true"]')!;
      expect(expandedSection.textContent, testId).toBe("");
      expect(expandedSection.querySelector("svg.tabler-icon-chevron-down"), testId).not.toBeNull();
    }
  });

  it("submits the negative prompt while its block remains collapsed", async () => {
    const fetchMock = setupPresets([defaultPreset]);
    const target = await renderPanel();
    expect(target.querySelector<HTMLButtonElement>('[data-testid="toggle-negative-block"]')?.getAttribute("aria-expanded")).toBe("false");
    await submitForm(target, { prompt: "fox", negativePrompt: "blur" });
    const request = JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body)) as CreateJobRequest;
    expect(request.settings?.negative_prompt).toBe("blur");
    expect(request.inputs?.negative_prompt).toBe("blur, low quality");
  });

  it("shows one empty state that says what to do, names the guide once and disables Generate only after presets load successfully", async () => {
    vi.mocked(getPresets).mockResolvedValue([]);
    const target = await renderPanel();
    const notice = target.querySelector('[data-testid="no-model-notice"]');
    expect(notice?.getAttribute("role")).toBe("status");
    expect(Array.from(notice?.children ?? [], (line) => line.textContent)).toEqual([
      "No model is set up yet",
      "To make images, add a model by following https://github.com/116lab/waifu-studio/blob/main/docs/adding-models.md, then restart the api.",
    ]);
    expect(target.querySelector('[data-testid="generate-disabled-reason"]')?.textContent).toBe("Generate is off until a model is set up.");
    expect(target.querySelector<HTMLButtonElement>('button[type="submit"]')?.disabled).toBe(true);
    // Without a model there is no retouch workflow to miss, and the guide is named once in the whole form.
    expect(target.querySelector('[data-testid="mode-switch-reason"]')).toBeNull();
    expect(target.textContent).not.toContain("retouch workflow");
    expect(target.textContent?.split("adding-models.md")).toHaveLength(2);
  });

  it("keeps pending and failed preset loads distinct from the empty deployment state", async () => {
    let reject!: (reason: Error) => void;
    vi.mocked(getPresets).mockReturnValue(new Promise((_resolve, fail) => { reject = fail; }));
    const target = await renderPanel();
    expect(target.textContent).toContain("Loading presets…");
    expect(target.querySelector('[data-testid="no-model-notice"]')).toBeNull();
    expect(target.querySelector<HTMLButtonElement>('button[type="submit"]')?.disabled).toBe(false);
    await act(async () => { reject(new Error("offline")); });
    expect(target.textContent).toContain("Presets unavailable: offline");
    expect(target.querySelector('[data-testid="no-model-notice"]')).toBeNull();
    expect(target.querySelector<HTMLButtonElement>('button[type="submit"]')?.disabled).toBe(false);
  });

  it("leaves the palette out of the Tags drawer, which holds only tag groups and prompt-pack modules", async () => {
    vi.mocked(listTagGroups).mockResolvedValueOnce(tagGroupFixtures);
    setupPresets();
    const target = await renderPanel();
    expect(target.querySelector('[data-testid="moe-palette-toggle"]')).toBeNull();
    expect(target.querySelector('[data-testid="tag-group-selected-count"]')?.textContent).toBe("0 selected");

    await openTagGroups(target);
    const drawer = document.body.querySelector<HTMLElement>('[data-testid="tags-drawer"]')!;
    expect(drawer.querySelector('[data-testid="tag-group-selector"]')).not.toBeNull();
    expect(document.body.querySelector('[data-testid="moe-palette"]')).toBeNull();
    expect([...drawer.querySelectorAll('[role="tab"]')].map((tab) => tab.textContent)).not.toContain("Attributes");
    expect(document.body.textContent).toContain("Tag groups");
    await toggleTagGroup(target, "tg-style-1");
    expect(target.querySelector('[data-testid="tag-group-selected-count"]')?.textContent).toBe("1 selected");

    await act(async () => document.body.querySelector<HTMLButtonElement>('[aria-label="Close"]')?.click());
    expect(target.querySelector('[data-testid="tag-group-selected-count"]')?.textContent).toBe("1 selected");
    expect(target.querySelector('[data-testid="btn-toggle-tag-groups"]')?.getAttribute("aria-expanded")).toBe("false");
  });

  it("selected tag groups are merged into the submitted prompts without editing the fields", async () => {
    vi.mocked(listTagGroups).mockResolvedValueOnce(tagGroupFixtures);
    const fetchMock = setupPresets();
    const target = await renderPanel();
    await openTagGroups(target);

    await toggleTagGroup(target, "tg-style-1");
    await toggleTagGroup(target, "tg-style-2");
    await toggleTagGroup(target, "tg-neg-1");

    expect(document.body.querySelector('[data-testid="tag-group-tg-style-1"]')?.getAttribute("aria-pressed")).toBe("true");
    expect(document.body.querySelector('[data-testid="tag-group-tg-style-2"]')?.getAttribute("aria-pressed")).toBe("true");
    expect(document.body.querySelector('[data-testid="tag-group-tg-neg-1"]')?.getAttribute("aria-pressed")).toBe("true");
    expect(target.querySelector<HTMLTextAreaElement>("#prompt")?.value).toBe("1girl, {characters}");
    expect(target.querySelector<HTMLTextAreaElement>("#negative-prompt")?.value).toBe("");

    await submitForm(target, { prompt: "1girl, retro", negativePrompt: "blurry" });

    const request = JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body)) as CreateJobRequest;
    expect(request.inputs?.["prompt"]).toBe("1girl, retro, masterpiece, best quality, sepia, grain, crisp");
    expect(request.inputs?.["negative_prompt"]).toBe("blurry, low quality, lowres, artifacts");
    expect(target.querySelector<HTMLTextAreaElement>("#prompt")?.value).toBe("1girl, retro");
    expect(document.body.querySelector('[data-testid="tag-group-tg-style-1"]')?.getAttribute("aria-pressed")).toBe("true");
  });

  it("merges a selected group's tags after a typed bracketed group that holds them, which stays whole", async () => {
    vi.mocked(listTagGroups).mockResolvedValueOnce(tagGroupFixtures);
    const fetchMock = setupPresets();
    const target = await renderPanel();
    await openTagGroups(target);
    await toggleTagGroup(target, "tg-style-1");
    await submitForm(target, { prompt: "1girl, (retro, sepia, grain:1.2)", negativePrompt: "" });

    const request = JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body)) as CreateJobRequest;
    expect(request.inputs?.["prompt"]).toBe("1girl, (retro, sepia, grain:1.2), masterpiece, best quality, retro, sepia, grain");
  });

  it("deselected tag groups add nothing to the submitted prompts", async () => {
    vi.mocked(listTagGroups).mockResolvedValueOnce(tagGroupFixtures);
    const fetchMock = setupPresets();
    const target = await renderPanel();
    await openTagGroups(target);

    await toggleTagGroup(target, "tg-style-1");
    await toggleTagGroup(target, "tg-neg-1");
    await toggleTagGroup(target, "tg-style-1");
    await toggleTagGroup(target, "tg-neg-1");
    await submitForm(target, { prompt: "1girl", negativePrompt: "" });

    const request = JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body)) as CreateJobRequest;
    expect(request.inputs?.["prompt"]).toBe("1girl, masterpiece, best quality");
    expect(request.inputs?.["negative_prompt"]).toBe("low quality");
  });

  it("reusing a job's settings clears the tag group selection", async () => {
    vi.mocked(listTagGroups).mockResolvedValueOnce(tagGroupFixtures);
    const fetchMock = setupPresets();
    const target = await renderPanel();
    await openTagGroups(target);
    await toggleTagGroup(target, "tg-style-1");
    await toggleTagGroup(target, "tg-neg-1");
    expect(target.querySelector('[data-testid="tag-group-selected-count"]')?.textContent).toContain("2 selected");

    await rerenderPanel({
      reuse: job("succeeded", {
        id: "reuse-groups",
        inputs: { prompt: "reused prompt", negative_prompt: "reused negative", seed: 5, steps: 20 },
      }),
    });

    expect(target.querySelector('[data-testid="tag-group-selected-count"]')?.textContent).toContain("0 selected");
    expect(document.body.querySelector('[data-testid="tag-group-tg-style-1"]')?.getAttribute("aria-pressed")).toBe("false");
    await submitForm(target);
    const request = JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body)) as CreateJobRequest;
    expect(request.inputs?.["prompt"]).toBe("reused prompt");
    expect(request.inputs?.["negative_prompt"]).toBe("reused negative");
  });

  it("renders the Characters row and its empty state", async () => {
    setupPresets();
    const target = await renderPanel();
    const charBtn = target.querySelector<HTMLButtonElement>(
      '[data-testid="btn-open-character-drawer"]',
    );
    expect(charBtn).not.toBeNull();
    expect(charBtn?.textContent).toBe("Add");
    expect(target.querySelector('[data-testid="character-selection-row"]')?.textContent).toContain("Characters");
    expect(target.querySelector('[data-testid="character-selection-row"]')?.textContent).toContain("Characters (optional)");
    expect(target.querySelector('[data-testid="character-count"]')?.textContent).toBe("0/2");
    expect(charBtn?.hasAttribute("aria-description")).toBe(false);
    expect(describedText(charBtn)).toContain("two characters");
    // Both places are on the form before a character is chosen, each an empty row; nothing is filled, nothing can be removed or offered.
    expect(target.querySelector('[data-testid="character-slots"]')).not.toBeNull();
    expect(target.querySelector('[data-testid="character-slot-A"]')?.textContent).toBe("A · empty");
    expect(target.querySelector('[data-testid="character-slot-B"]')?.textContent).toBe("B · empty");
    expect(target.querySelectorAll('[data-testid="character-chip-remove"]')).toHaveLength(0);
    expect(target.querySelector('[data-testid="character-weight-A"]')).toBeNull();
    expect(target.querySelector('[data-testid="character-add-draft-A"]')).toBeNull();
    expect(target.querySelector('[data-testid="character-second-hint"]')).toBeNull();
  });

  it("keeps Add in the Characters header and lists the two slots in their own row below it", async () => {
    const cards = [
      characterCard("char-a", "Alpha", "alpha traits"),
      characterCard("char-b", "A character with a rather long display name", "beta traits"),
    ];
    vi.mocked(listCharacters).mockResolvedValueOnce(cards);
    setupPresets();
    const target = await renderPanel();
    const row = target.querySelector<HTMLElement>('[data-testid="character-selection-row"]')!;
    const add = row.querySelector<HTMLButtonElement>('[data-testid="btn-open-character-drawer"]')!;
    expect(row.querySelectorAll('[data-testid="character-chip-remove"]')).toHaveLength(0);
    const header = add.parentElement!;
    expect(header.textContent).toContain("Characters");

    await openCharacterDrawer(target);
    await toggleCharacterCard("char-a");
    await toggleCharacterCard("char-b");
    await act(async () => { document.body.querySelector<HTMLElement>('[data-testid="character-drawer"]')?.closest('[role="dialog"]')?.querySelector<HTMLButtonElement>('[aria-label="Close"]')?.click(); });

    expect(add.parentElement).toBe(header);
    const chips = row.querySelector<HTMLElement>('[data-testid="character-slots"]')!;
    expect(chips).not.toBeNull();
    expect(header.compareDocumentPosition(chips) & Node.DOCUMENT_POSITION_FOLLOWING).not.toBe(0);
    expect(header.contains(chips)).toBe(false);
    expect(chips.querySelectorAll('[data-testid="character-chip-remove"]')).toHaveLength(2);
    expect(row.textContent).not.toContain("empty");
  });

  it("fills a slot after selecting a card and empties it again when the last is removed", async () => {
    vi.mocked(listCharacters).mockResolvedValueOnce([characterCard("char-a", "Alpha", "alpha traits")]);
    setupPresets();
    const target = await renderPanel();
    const row = target.querySelector<HTMLElement>('[data-testid="character-selection-row"]')!;
    expect(row.querySelector('[data-testid="character-count"]')?.textContent).toBe("0/2");
    expect(row.querySelector('[data-testid="character-slot-A"]')?.textContent).toBe("A · empty");
    expect(row.querySelector('[data-testid="character-slot-B"]')?.textContent).toBe("B · empty");

    await openCharacterDrawer(target);
    await toggleCharacterCard("char-a");
    await act(async () => {
      document.body.querySelector<HTMLElement>('[data-testid="character-drawer"]')?.closest('[role="dialog"]')?.querySelector<HTMLButtonElement>('[aria-label="Close"]')?.click();
    });

    expect(row.querySelector('[data-testid="character-count"]')?.textContent).toBe("1/2");
    expect(row.querySelector('[data-testid="character-slot-A"]')?.textContent).toContain("Alpha");
    expect(row.querySelector('[data-testid="character-slot-B"]')?.textContent).toBe("B · empty");
    expect(row.querySelector('[data-testid="character-weight-A"]')).not.toBeNull();
    expect(row.querySelector('[data-testid="character-second-hint"]')?.textContent).toContain("two characters");

    await act(async () => { row.querySelector<HTMLButtonElement>('[data-testid="character-chip-remove"]')?.click(); });
    expect(row.querySelector('[data-testid="character-count"]')?.textContent).toBe("0/2");
    expect(row.querySelector('[data-testid="character-slot-A"]')?.textContent).toBe("A · empty");
    expect(row.querySelector('[data-testid="character-weight-A"]')).toBeNull();
    expect(row.querySelector('[data-testid="character-add-draft-A"]')).toBeNull();
    expect(row.querySelector('[data-testid="character-second-hint"]')).toBeNull();
    expect(row.querySelector('[data-testid="btn-open-character-drawer"]')).not.toBeNull();
    expect(row.children).toHaveLength(2);
  });

  it("names the Style tags field with its row title and keeps the field label for assistive technology", async () => {
    setupPresets([defaultPreset]);
    const target = await renderPanel();
    const section = target.querySelector<HTMLElement>(".generate-panel__style-tags")!;
    expect(section).not.toBeNull();
    const label = section.querySelector<HTMLLabelElement>('label[for="style-tags"]');
    expect(label?.textContent).toBe("Style tags");
    expect(section.querySelector<HTMLButtonElement>('[data-testid="toggle-style-tags"]')?.textContent).toContain("Style tags");
    expect(section.contains(target.querySelector("#style-tags"))).toBe(true);
  });

  it("character toggles leave prompt, seed, and preset untouched and stay selected after submit", async () => {
    const card = characterCard("char-silv", "Silver", "1girl, silver hair, red eyes", {
      seed: 77777,
      preset: "base-preset",
      album_id: "alb-silv",
    });
    vi.mocked(listCharacters).mockResolvedValueOnce([card]);
    const fetchMock = setupPresets();
    const target = await renderPanel();
    await act(async () => {
      enterValue(target.querySelector<HTMLTextAreaElement>("#prompt")!, "typed prompt");
      enterValue(target.querySelector<HTMLInputElement>("#seed")!, "414");
    });
    await chooseSeedMode(target, "fixed");
    const presetBefore = target.querySelector<HTMLInputElement>("#preset")?.value;

    await openCharacterDrawer(target);
    await toggleCharacterCard(card.id);
    expect(document.body.querySelector('[data-testid="character-drawer"]')).not.toBeNull();
    expect(document.body.querySelector('[data-testid="character-selection-count"]')?.textContent).toBe("1 selected");
    expect(target.querySelector<HTMLTextAreaElement>("#prompt")?.value).toBe("typed prompt");
    expect(target.querySelector<HTMLInputElement>("#seed")?.value).toBe("414");
    expect(seedModeInput(target, "fixed").checked).toBe(true);
    expect(target.querySelector<HTMLInputElement>("#preset")?.value).toBe(presetBefore);

    await submitForm(target);
    const request = rawSentRequest(fetchMock);
    expect(request.settings).toMatchObject({
      version: 2,
      characters: [{ id: card.id, name: card.name, tags: card.prompt_tags }],
    });
    expect(request.settings).not.toHaveProperty("character");
    expect(request.inputs?.["prompt"]).toBe("1girl, silver hair, red eyes, typed prompt, masterpiece, best quality");
    expect(request.inputs?.["seed"]).toBe(414);
    expect(target.querySelector<HTMLTextAreaElement>("#prompt")?.value).toBe("typed prompt");
    expect(target.querySelector('[aria-label="Remove Silver"]')).not.toBeNull();
  });

  it("sends a saved card's tags that the palette no longer offers in the prompt as they are stored", async () => {
    const stored = "1girl, silver hair, messy hair, (witch hat:1.2), collar, empty eyes, surgical mask, very long braid";
    const card = characterCard("char-old", "Old", stored);
    vi.mocked(listCharacters).mockResolvedValueOnce([card]);
    const fetchMock = setupPresets();
    const target = await renderPanel();
    await openCharacterDrawer(target);
    await toggleCharacterCard(card.id);
    await submitForm(target, { prompt: "smile", negativePrompt: "" });

    const request = rawSentRequest(fetchMock);
    expect(request.inputs?.["prompt"]).toBe(`${stored}, smile, masterpiece, best quality`);
    expect(request.settings).toMatchObject({ characters: [{ id: card.id, tags: stored }] });
  });

  it("merges character tags first in selection order and deduplicates the outer typed, preset, group, and rating tags only among themselves", async () => {
    const first = characterCard("char-first", "First", "1girl, silver hair, blue eyes");
    const second = characterCard("char-second", "Second", "BLUE eyes, maid");
    vi.mocked(listCharacters).mockResolvedValueOnce([first, second]);
    vi.mocked(listTagGroups).mockResolvedValueOnce(tagGroupFixtures);
    const fetchMock = setupPresets([ratedPreset]);
    const target = await renderPanel();
    await openCharacterDrawer(target);
    await toggleCharacterCard(first.id);
    await toggleCharacterCard(second.id);
    expect(target.textContent).toContain("Both characters share one prompt, so their traits can still mix; Side by side keeps them apart.");
    await openTagGroups(target);
    await toggleTagGroup(target, "tg-style-1");
    await chooseLevel(target, "sensitive");
    await submitForm(target, { prompt: "Silver hair, hand painted, retro", negativePrompt: "blur" });

    const request = rawSentRequest(fetchMock);
    expect(request.inputs?.["prompt"]).toBe(
      "1girl, silver hair, blue eyes, BLUE eyes, maid, Silver hair, hand painted, retro, masterpiece, best quality, sepia, grain, sensitive",
    );
    expect(charactersFromSettings(request)?.map((card) => card.id)).toEqual([first.id, second.id]);
  });

  it("starts with 1girl and the character marker as the default prompt, explains the marker, and lets the user replace it", async () => {
    const card = characterCard("char-only", "Only", "silver hair");
    vi.mocked(listCharacters).mockResolvedValueOnce([card]);
    const fetchMock = setupPresets([defaultPreset]);
    const target = await renderPanel();
    const prompt = target.querySelector<HTMLTextAreaElement>("#prompt")!;
    expect(prompt.value).toBe("1girl, {characters}");
    expect(target.querySelector('[data-testid="prompt-marker-hint"]')?.textContent).toBe("Character tags go at {characters}, or first without it.");

    await submitForm(target);
    expect(rawSentRequest(fetchMock).inputs?.["prompt"]).toBe("1girl, masterpiece, best quality");

    await openCharacterDrawer(target);
    await toggleCharacterCard(card.id);
    await submitForm(target);
    expect(rawSentRequest(fetchMock).inputs?.["prompt"]).toBe("1girl, silver hair, masterpiece, best quality");

    await submitForm(target, { prompt: "1boy, lantern", negativePrompt: "" });
    expect(rawSentRequest(fetchMock).inputs?.["prompt"]).toBe("silver hair, 1boy, lantern, masterpiece, best quality");
  });

  it("lets two cards without a count tag be combined under a count tag the user types", async () => {
    const first = characterCard("char-first", "First", "silver hair, blue eyes");
    const second = characterCard("char-second", "Second", "black hair, red eyes");
    vi.mocked(listCharacters).mockResolvedValueOnce([first, second]);
    const fetchMock = setupPresets([defaultPreset]);
    const target = await renderPanel();
    await openCharacterDrawer(target);
    await toggleCharacterCard(first.id);
    await toggleCharacterCard(second.id);
    await submitForm(target, { prompt: "2girls", negativePrompt: "" });

    expect(rawSentRequest(fetchMock).inputs?.["prompt"]).toBe(
      "silver hair, blue eyes, black hair, red eyes, 2girls, masterpiece, best quality",
    );
  });

  it("weights each slot as one group, records the weights, and resets a weight when the card is added again", async () => {
    const first = characterCard("char-first", "First", "silver hair, blue eyes");
    const second = characterCard("char-second", "Second", "black hair, masterpiece, red eyes");
    vi.mocked(listCharacters).mockResolvedValueOnce([first, second]);
    const fetchMock = setupPresets([defaultPreset]);
    const target = await renderPanel();
    await openCharacterDrawer(target);
    await toggleCharacterCard(first.id);
    await toggleCharacterCard(second.id);
    const weightA = target.querySelector<HTMLInputElement>('[data-testid="character-weight-A"]')!;
    const weightB = target.querySelector<HTMLInputElement>('[data-testid="character-weight-B"]')!;
    expect(weightA.value).toBe("1");
    await act(async () => { enterValue(weightA, "1.2"); });
    await act(async () => { enterValue(weightB, "0.8"); });
    await submitForm(target, { prompt: "2girls", negativePrompt: "" });

    const request = rawSentRequest(fetchMock);
    expect(request.inputs?.["prompt"]).toBe(
      "(silver hair, blue eyes:1.2), (black hair, masterpiece, red eyes:0.8), 2girls, masterpiece, best quality",
    );
    expect(charactersFromSettings(request)).toEqual([
      { id: first.id, name: "First", tags: first.prompt_tags, weight: 1.2 },
      { id: second.id, name: "Second", tags: second.prompt_tags, weight: 0.8 },
    ]);
    expect(request.inputs?.["negative_prompt"]).not.toContain(":");

    await act(async () => { target.querySelector<HTMLButtonElement>('[aria-label="Remove First"]')?.click(); });
    await toggleCharacterCard(first.id);
    expect(target.querySelector('[data-testid="character-slot-A"]')?.textContent).toContain("Second");
    expect(target.querySelector<HTMLInputElement>('[data-testid="character-weight-B"]')?.value).toBe("1");
  });

  it("takes a weight typed in full-width digits and point as its ASCII digits and point", async () => {
    const first = characterCard("char-first", "First", "silver hair");
    vi.mocked(listCharacters).mockResolvedValueOnce([first]);
    const fetchMock = setupPresets([defaultPreset]);
    const target = await renderPanel();
    await openCharacterDrawer(target);
    await toggleCharacterCard(first.id);
    const weight = target.querySelector<HTMLInputElement>('[data-testid="character-weight-A"]')!;
    for (const [typed, read] of [["１。４", "1.4"], ["１｡２", "1.2"], ["１．３", "1.3"]]) {
      await act(async () => { enterValue(weight, typed!); });
      expect(weight.value, typed).toBe(read);
    }
    await submitForm(target, { prompt: "1girl", negativePrompt: "" });
    expect(charactersFromSettings(rawSentRequest(fetchMock))).toEqual([{ id: first.id, name: "First", tags: "silver hair", weight: 1.3 }]);
  });

  it("keeps a tag a slot shares with the other slot or the typed prompt inside that slot's own weighted group", async () => {
    const first = characterCard("char-first", "First", "silver hair, blue eyes");
    const second = characterCard("char-second", "Second", "Blue Eyes, black hair, smile");
    vi.mocked(listCharacters).mockResolvedValueOnce([first, second]);
    const fetchMock = setupPresets([defaultPreset]);
    const target = await renderPanel();
    await openCharacterDrawer(target);
    await toggleCharacterCard(first.id);
    await toggleCharacterCard(second.id);
    await act(async () => { enterValue(target.querySelector<HTMLInputElement>('[data-testid="character-weight-B"]')!, "1.3"); });
    await submitForm(target, { prompt: "2girls, smile", negativePrompt: "" });

    expect(rawSentRequest(fetchMock).inputs?.["prompt"]).toBe(
      "silver hair, blue eyes, (Blue Eyes, black hair, smile:1.3), 2girls, smile, masterpiece, best quality",
    );
  });

  it("marks a reused card whose tags changed under the same name as edited", async () => {
    const card = characterCard("char-retag", "Retag", "new traits");
    vi.mocked(listCharacters).mockResolvedValueOnce([card]);
    setupPresets([defaultPreset]);
    const target = await renderPanel({ reuse: job("succeeded", {
      id: "retag-reuse",
      preset: "style-preset",
      workflow: "anime",
      inputs: { prompt: "p", negative_prompt: "", seed: 9, steps: 28 },
      settings: {
        version: 2 as const,
        prompt: "p",
        negative_prompt: "",
        style_tags: [],
        negative_tags: [],
        tag_groups: [],
        rating: null,
        characters: [{ id: card.id, name: card.name, tags: "old traits" }],
      },
    }) });
    await vi.waitFor(() => expect(target.querySelector('[data-testid="reuse-cast-notice"]')).not.toBeNull());

    expect(target.querySelector('[data-testid="reuse-cast-notice"]')?.textContent)
      .toContain("Retag (edited; recorded tags: old traits; current tags: new traits)");
  });

  it("restores recorded slot weights on reuse and lists cards that no longer fit in two slots", async () => {
    const first = characterCard("char-first", "First", "silver hair");
    const second = characterCard("char-second", "Second", "black hair");
    const third = characterCard("char-third", "Third", "pink hair");
    vi.mocked(listCharacters).mockResolvedValueOnce([first, second, third]);
    setupPresets([defaultPreset]);
    const target = await renderPanel({ reuse: job("succeeded", {
      id: "weighted-reuse",
      preset: "style-preset",
      workflow: "anime",
      inputs: { prompt: "2girls", negative_prompt: "", seed: 9, steps: 28 },
      settings: {
        version: 2 as const,
        prompt: "2girls",
        negative_prompt: "",
        style_tags: [],
        negative_tags: [],
        tag_groups: [],
        rating: null,
        characters: [
          { id: first.id, name: first.name, tags: first.prompt_tags, weight: 1.15 },
          { id: second.id, name: second.name, tags: second.prompt_tags },
          { id: third.id, name: third.name, tags: third.prompt_tags, weight: 0.7, extra: "red scarf" },
          { id: "char-gone", name: "Gone", tags: "old hair", weight: 1.3, extra: "blue scarf" },
          { id: "char-gone-plain", name: "Gone plain", tags: "bare", weight: 1, extra: "   " },
        ],
      },
    }) });
    await vi.waitFor(() => expect(target.querySelector('[data-testid="reuse-cast-notice"]')).not.toBeNull());

    expect(target.querySelector<HTMLInputElement>('[data-testid="character-weight-A"]')?.value).toBe("1.15");
    expect(target.querySelector<HTMLInputElement>('[data-testid="character-weight-B"]')?.value).toBe("1");
    expect(target.querySelector('[aria-label="Remove Third"]')).toBeNull();
    expect(target.querySelector('[data-testid="reuse-cast-notice"]')?.textContent)
      .toContain("Third (not selected: only 2 characters fit; recorded tags: pink hair; weight 0.7; recorded extra tags: red scarf)");
    expect(target.querySelector('[data-testid="reuse-cast-notice"]')?.textContent)
      .toContain("Gone (deleted; recorded tags: old hair; weight 1.3; recorded extra tags: blue scarf)");
    expect(target.querySelector('[data-testid="reuse-cast-notice"]')?.textContent)
      .toContain("Gone plain (deleted; recorded tags: bare)");
  });

  it("sends each slot's tags as its own region under a scene-only prompt in Side by side", async () => {
    const first = characterCard("char-first", "First", "silver hair, blue eyes, smile");
    const second = characterCard("char-second", "Second", "black hair, Blue Eyes, red ribbon");
    vi.mocked(listCharacters).mockResolvedValueOnce([first, second]);
    const fetchMock = setupPresets([defaultPreset]);
    const target = await renderPanel();
    await openCharacterDrawer(target);
    await toggleCharacterCard(first.id);
    await toggleCharacterCard(second.id);
    await act(async () => { enterValue(target.querySelector<HTMLInputElement>('[data-testid="character-weight-B"]')!, "1.2"); });
    await chooseLayout(target, "side_by_side");
    expect(target.querySelector('[data-testid="character-layout-hint"]')?.textContent)
      .toContain("Side by side puts A on the left and B on the right");
    await submitForm(target, { prompt: "2girls, smile, park", negativePrompt: "" });

    const request = rawSentRequest(fetchMock);
    expect(request.regions).toEqual({
      layout: "side_by_side",
      parts: ["silver hair, blue eyes, smile", "(black hair, Blue Eyes, red ribbon:1.2)"],
    });
    expect(request.inputs?.["prompt"]).toBe("2girls, smile, park, masterpiece, best quality");
    expect(request.settings).toMatchObject({ version: 2, layout: "side_by_side" });
    expect(charactersFromSettings(request)).toEqual([
      { id: first.id, name: "First", tags: first.prompt_tags, weight: 1 },
      { id: second.id, name: "Second", tags: second.prompt_tags, weight: 1.2 },
    ]);

    await act(async () => { target.querySelector<HTMLButtonElement>('[data-testid="character-swap"]')?.click(); });
    expect(target.querySelector('[data-testid="character-slot-A"]')?.textContent).toContain("Second");
    await submitForm(target);
    expect(rawSentRequest(fetchMock).regions?.parts[0]).toBe("(black hair, Blue Eyes, red ribbon:1.2)");
  });

  it("blends and sends no regions by default, and when an image input rules Side by side out", async () => {
    const first = characterCard("char-first", "First", "silver hair");
    const second = characterCard("char-second", "Second", "black hair");
    vi.mocked(listCharacters).mockResolvedValueOnce([first, second]);
    const fetchMock = setupPresets([img2imgPreset]);
    const target = await renderPanel();
    await openCharacterDrawer(target);
    await toggleCharacterCard(first.id);
    await toggleCharacterCard(second.id);
    await submitForm(target, { prompt: "2girls", negativePrompt: "" });
    expect(rawSentRequest(fetchMock)).not.toHaveProperty("regions");
    expect(rawSentRequest(fetchMock).settings).not.toHaveProperty("layout");

    await chooseLayout(target, "side_by_side");
    await chooseSourceReference({ kind: "image", job_id: "origin-job", index: 0 });
    expect(target.querySelector<HTMLInputElement>('[data-testid="character-layout"] input[value="side_by_side"]')?.disabled).toBe(true);
    // Why Side by side cannot be used stays in sight, not behind the (?).
    expect(target.querySelector('[data-testid="character-layout-blocked"]')?.textContent)
      .toContain("Side by side needs text-to-image");
    expect(target.querySelector('[data-testid="character-layout-blocked"]')?.classList.contains("generate-panel__hint-text")).toBe(false);
    await submitForm(target);
    const request = rawSentRequest(fetchMock);
    expect(request).not.toHaveProperty("regions");
    expect(request.inputs?.["prompt"]).toContain("silver hair, black hair");
    expect(request.settings).not.toHaveProperty("layout");
  });

  it("puts the characters' tags where {characters} stands in Prompt, records the typed text with the marker, and leaves a Prompt without it as before", async () => {
    const first = characterCard("char-first", "First", "silver hair, blue eyes");
    const second = characterCard("char-second", "Second", "black hair, red eyes");
    vi.mocked(listCharacters).mockResolvedValueOnce([first, second]);
    const fetchMock = setupPresets([defaultPreset]);
    const target = await renderPanel();
    await openCharacterDrawer(target);
    await toggleCharacterCard(first.id);
    await toggleCharacterCard(second.id);
    await act(async () => { enterValue(target.querySelector<HTMLInputElement>('[data-testid="character-weight-A"]')!, "1.2"); });
    expect(target.querySelector('[data-testid="character-layout-hint"]')?.textContent).toContain("{characters}");
    await submitForm(target, { prompt: "2girls, {characters}, standing", negativePrompt: "" });

    const request = rawSentRequest(fetchMock);
    expect(request.inputs?.["prompt"]).toBe(
      "2girls, (silver hair, blue eyes:1.2), black hair, red eyes, standing, masterpiece, best quality",
    );
    expect(request.settings).toMatchObject({ version: 2, prompt: "2girls, {characters}, standing" });

    await submitForm(target, { prompt: "2girls, standing", negativePrompt: "" });
    expect(rawSentRequest(fetchMock).inputs?.["prompt"]).toBe(
      "(silver hair, blue eyes:1.2), black hair, red eyes, 2girls, standing, masterpiece, best quality",
    );
  });

  it("keeps typed tags first-come around {characters} and leaves a card tag that the typed prompt repeats in its slot", async () => {
    const first = characterCard("char-first", "First", "silver hair, smile");
    const second = characterCard("char-second", "Second", "black hair");
    vi.mocked(listCharacters).mockResolvedValueOnce([first, second]);
    const fetchMock = setupPresets([defaultPreset]);
    const target = await renderPanel();
    await openCharacterDrawer(target);
    await toggleCharacterCard(first.id);
    await toggleCharacterCard(second.id);
    await submitForm(target, { prompt: "{characters}, 1girl, smile, {Characters}, standing", negativePrompt: "" });
    expect(rawSentRequest(fetchMock).inputs?.["prompt"]).toBe(
      "silver hair, smile, black hair, 1girl, smile, standing, masterpiece, best quality",
    );

    await submitForm(target, { prompt: "1girl, smile, {characters}, smile, standing", negativePrompt: "" });
    expect(rawSentRequest(fetchMock).inputs?.["prompt"]).toBe(
      "1girl, smile, silver hair, smile, black hair, standing, masterpiece, best quality",
    );

    await submitForm(target, { prompt: "1girl, {characters}", negativePrompt: "" });
    expect(rawSentRequest(fetchMock).inputs?.["prompt"]).toBe(
      "1girl, silver hair, smile, black hair, masterpiece, best quality",
    );
  });

  it("never sends {characters} that arrives through a preset tag chip or a shared tag group", async () => {
    const marked = { ...defaultPreset, style_tags: ["masterpiece", "{characters}"], negative_tags: ["lowres", "{characters}"] };
    vi.mocked(listTagGroups).mockResolvedValueOnce([
      {
        id: "tg-marker-style", name: "Marked style", kind: "style", category: "outfit", group: "", description: "",
        tags: ["{characters}", "hat"], created_at: "2026-01-01T00:00:00Z", updated_at: "2026-01-01T00:00:00Z",
      },
      {
        id: "tg-marker-neg", name: "Marked negative", kind: "negative", category: "", group: "", description: "",
        tags: ["{Characters}", "blurry"], created_at: "2026-01-01T00:00:00Z", updated_at: "2026-01-01T00:00:00Z",
      },
    ]);
    const fetchMock = setupPresets([marked]);
    const target = await renderPanel();
    await openTagGroups(target);
    await toggleTagGroup(target, "tg-marker-style");
    await toggleTagGroup(target, "tg-marker-neg");
    await submitForm(target, { prompt: "1girl", negativePrompt: "" });

    const inputs = rawSentRequest(fetchMock).inputs;
    expect(inputs?.["prompt"]).toContain("hat");
    expect(inputs?.["prompt"]).toContain("masterpiece");
    expect(inputs?.["prompt"]).not.toMatch(/characters/i);
    expect(inputs?.["negative_prompt"]).toContain("blurry");
    expect(inputs?.["negative_prompt"]).toContain("lowres");
    expect(inputs?.["negative_prompt"]).not.toMatch(/characters/i);
  });

  it("drops {characters} when no card is selected and from the negative prompt", async () => {
    const fetchMock = setupPresets([defaultPreset]);
    const target = await renderPanel();
    await submitForm(target, { prompt: "1girl, {characters}, standing", negativePrompt: "lowres, {characters}" });

    const request = rawSentRequest(fetchMock);
    expect(request.inputs?.["prompt"]).toBe("1girl, standing, masterpiece, best quality");
    expect(request.inputs?.["negative_prompt"]).toMatch(/^lowres, /);
    expect(request.inputs?.["negative_prompt"]).not.toContain("{characters}");
    expect(request.settings).toMatchObject({ prompt: "1girl, {characters}, standing", negative_prompt: "lowres, {characters}" });
  });

  it("sends a near-miss marker as plain text and never lets a card or extra tags carry the marker into the prompt", async () => {
    const first = characterCard("char-first", "First", "silver hair, {characters}");
    const second = characterCard("char-second", "Second", "black hair");
    vi.mocked(listCharacters).mockResolvedValueOnce([first, second]);
    const fetchMock = setupPresets([defaultPreset]);
    const target = await renderPanel();
    await openCharacterDrawer(target);
    await toggleCharacterCard(first.id);
    await toggleCharacterCard(second.id);
    await act(async () => { enterValue(target.querySelector<HTMLTextAreaElement>('[data-testid="character-extra-A"]')!, "{characters}, smile"); });
    await submitForm(target, { prompt: "1girl {characters}, standing", negativePrompt: "" });

    expect(rawSentRequest(fetchMock).inputs?.["prompt"]).toBe(
      "silver hair, smile, black hair, 1girl {characters}, standing, masterpiece, best quality",
    );
    expect(charactersFromSettings(rawSentRequest(fetchMock))?.[0]).toMatchObject({ tags: "silver hair, {characters}", extra: "{characters}, smile" });

    await chooseLayout(target, "side_by_side");
    await submitForm(target, { prompt: "2girls, park", negativePrompt: "" });
    expect(rawSentRequest(fetchMock).regions?.parts).toEqual(["silver hair, smile", "black hair"]);
  });

  it("keeps {characters} out of the scene prompt and the regions in Side by side, and treats it as Blend once only one card is left", async () => {
    const first = characterCard("char-first", "First", "silver hair");
    const second = characterCard("char-second", "Second", "black hair");
    vi.mocked(listCharacters).mockResolvedValueOnce([first, second]);
    const fetchMock = setupPresets([defaultPreset]);
    const target = await renderPanel();
    await openCharacterDrawer(target);
    await toggleCharacterCard(first.id);
    await toggleCharacterCard(second.id);
    await chooseLayout(target, "side_by_side");
    expect(target.querySelector('[data-testid="character-layout-hint"]')?.textContent).not.toContain("{characters}");
    await submitForm(target, { prompt: "2girls, {characters}, park", negativePrompt: "" });

    const request = rawSentRequest(fetchMock);
    expect(request.regions).toEqual({ layout: "side_by_side", parts: ["silver hair", "black hair"] });
    expect(request.inputs?.["prompt"]).toBe("2girls, park, masterpiece, best quality");

    await act(async () => { target.querySelector<HTMLButtonElement>('[aria-label="Remove Second"]')?.click(); });
    await submitForm(target, { prompt: "2girls, {characters}, park", negativePrompt: "" });
    expect(rawSentRequest(fetchMock)).not.toHaveProperty("regions");
    expect(rawSentRequest(fetchMock).inputs?.["prompt"]).toBe("2girls, silver hair, park, masterpiece, best quality");
  });

  it("places {characters} as in Blend when an image input rules Side by side out", async () => {
    const first = characterCard("char-first", "First", "silver hair");
    const second = characterCard("char-second", "Second", "black hair");
    vi.mocked(listCharacters).mockResolvedValueOnce([first, second]);
    const fetchMock = setupPresets([img2imgPreset]);
    const target = await renderPanel();
    await openCharacterDrawer(target);
    await toggleCharacterCard(first.id);
    await toggleCharacterCard(second.id);
    await chooseLayout(target, "side_by_side");
    await chooseSourceReference({ kind: "image", job_id: "origin-job", index: 0 });
    await submitForm(target, { prompt: "2girls, {characters}, park", negativePrompt: "" });

    const request = rawSentRequest(fetchMock);
    expect(request).not.toHaveProperty("regions");
    expect(request.inputs?.["prompt"]).toContain("2girls, silver hair, black hair, park");
    expect(request.inputs?.["prompt"]).not.toContain("{characters}");
  });

  it("restores the typed Prompt with its marker on reuse", async () => {
    const first = characterCard("char-first", "First", "silver hair");
    vi.mocked(listCharacters).mockResolvedValueOnce([first]);
    setupPresets([defaultPreset]);
    const target = await renderPanel({ reuse: job("succeeded", {
      id: "marker-reuse",
      preset: "style-preset",
      workflow: "anime",
      inputs: { prompt: "1girl, silver hair, standing", negative_prompt: "", seed: 9, steps: 28 },
      settings: {
        version: 2 as const,
        prompt: "1girl, {characters}, standing",
        negative_prompt: "",
        style_tags: [],
        negative_tags: [],
        tag_groups: [],
        rating: null,
        characters: [{ id: first.id, name: first.name, tags: first.prompt_tags, weight: 1 }],
      },
    }) });

    await vi.waitFor(() => expect(target.querySelector<HTMLTextAreaElement>("#prompt")?.value).toBe("1girl, {characters}, standing"));
  });

  it("tells in the Tags drawer where the chosen Apply to target sends groups and where a character's traits are chosen", async () => {
    const { target } = await startWithTwoCharacters();
    await openTagGroups(target);
    const hint = () => document.body.querySelector('[data-testid="tag-target-hint"]')?.textContent;
    expect(document.body.querySelector('[data-testid="tag-target"]')?.getAttribute("aria-label")).toBe("Apply to");
    expect(hint()).toBe("Style groups and prompt-pack modules go to the chosen target; negative groups always apply to the whole image. A character's traits, such as hair and eyes, are chosen in its character editor.");
  });

  it("restores a recorded Side by side layout only while both cards still exist", async () => {
    const first = characterCard("char-first", "First", "silver hair");
    const second = characterCard("char-second", "Second", "black hair");
    vi.mocked(listCharacters).mockResolvedValue([first, second]);
    const fetchMock = setupPresets([defaultPreset]);
    const settings = {
      version: 2 as const,
      prompt: "2girls",
      negative_prompt: "",
      style_tags: [],
      negative_tags: [],
      tag_groups: [],
      rating: null,
      layout: "side_by_side" as const,
      characters: [
        { id: first.id, name: first.name, tags: first.prompt_tags, weight: 1.1 },
        { id: second.id, name: second.name, tags: second.prompt_tags },
      ],
    };
    const recorded = job("succeeded", {
      id: "layout-reuse",
      preset: "style-preset",
      workflow: "anime",
      inputs: { prompt: "2girls", negative_prompt: "", seed: 9, steps: 28 },
      settings,
    });
    const target = await renderPanel({ reuse: recorded });
    await vi.waitFor(() => expect(target.querySelector('[data-testid="character-layout"]')).not.toBeNull());
    expect(target.querySelector<HTMLInputElement>('[data-testid="character-layout"] input[value="side_by_side"]')?.checked).toBe(true);
    await submitForm(target);
    expect(rawSentRequest(fetchMock).regions).toEqual({
      layout: "side_by_side",
      parts: ["(silver hair:1.1)", "black hair"],
    });

    await rerenderPanel({ reuse: { ...recorded, id: "layout-reuse-one", settings: {
      ...settings,
      characters: [
        { id: first.id, name: first.name, tags: first.prompt_tags, weight: 1.1 },
        { id: "char-gone", name: "Gone", tags: "x" },
      ],
    } } });
    await vi.waitFor(() => expect(target.querySelector('[data-testid="reuse-cast-notice"]')).not.toBeNull());
    expect(target.querySelector('[data-testid="character-layout"]')).toBeNull();
    expect(target.querySelector('[data-testid="reuse-cast-notice"]')?.textContent).toContain("Side by side layout (not restored: it needs both characters)");
    await submitForm(target);
    expect(rawSentRequest(fetchMock)).not.toHaveProperty("regions");
  });

  it("says what a second character unlocks until two are selected, and in Create only mentions Side by side", async () => {
    const first = characterCard("char-first", "First", "silver hair");
    const second = characterCard("char-second", "Second", "black hair");
    vi.mocked(listCharacters).mockResolvedValueOnce([first, second]);
    setupPresets([defaultPreset]);
    const target = await renderPanel();
    const hint = () => target.querySelector('[data-testid="character-second-hint"]')?.textContent ?? null;
    const add = () => target.querySelector<HTMLButtonElement>('[data-testid="btn-open-character-drawer"]');
    // The text is read once: as Add's description until the visible hint shows, and then Add points at the hint.
    expect(hint()).toBeNull();
    expect(add()?.hasAttribute("aria-description")).toBe(false);
    expect(describedText(add())).toBe("With two characters you can blend them or keep them apart side by side.");
    await openCharacterDrawer(target);
    await toggleCharacterCard(first.id);
    expect(hint()).toBe("Weight raises or lowers a slot's tags as a group, and the box under a card holds tags for that character only. With two characters you can blend them or keep them apart side by side.");
    expect(target.querySelector('[data-testid="character-add-description"]')).toBeNull();
    expect(add()?.getAttribute("aria-describedby")).toBe(target.querySelector('[data-testid="character-second-hint"]')?.id);
    expect(describedText(add())).toBe(hint());
    await toggleCharacterCard(second.id);
    expect(hint()).toBeNull();
    expect(add()?.hasAttribute("aria-describedby")).toBe(false);
  });

  it("makes the Prompt help follow the layout: Side by side ignores the marker, Blend explains it", async () => {
    const { target } = await startWithTwoCards();
    const help = () => target.querySelector('[data-testid="prompt-marker-hint"]')?.textContent;
    expect(help()).toBe("Character tags go at {characters}, or first without it.");
    await chooseLayout(target, "side_by_side");
    expect(help()).toBe("In Side by side, {characters} has no effect.");
    await chooseLayout(target, "blend");
    expect(help()).toBe("Character tags go at {characters}, or first without it.");
  });

  it("words the count tag advice as a change of the tag already there, and says why Side by side is unavailable with an image input", async () => {
    const first = characterCard("char-first", "First", "silver hair");
    const second = characterCard("char-second", "Second", "black hair");
    vi.mocked(listCharacters).mockResolvedValueOnce([first, second]);
    setupPresets([img2imgPreset]);
    const target = await renderPanel();
    await openCharacterDrawer(target);
    await toggleCharacterCard(first.id);
    await toggleCharacterCard(second.id);
    const hint = () => target.querySelector('[data-testid="character-layout-hint"]')?.textContent ?? "";
    expect(hint()).toContain("In Prompt, change the count tag (for example 1girl to 2girls) and keep {characters} where these tags should go.");
    const blocked = () => target.querySelector('[data-testid="character-layout-blocked"]');
    expect(blocked()).toBeNull();
    await chooseLayout(target, "side_by_side");
    expect(hint()).toContain("change the count tag, for example 1girl to 2girls");

    await chooseLayout(target, "blend");
    await chooseSourceReference({ kind: "image", job_id: "origin-job", index: 0 });
    // The layout hint is behind its (?); why Side by side is unavailable stays in sight under it.
    expect(hint()).not.toContain("remove the image input");
    expect(blocked()?.textContent).toBe("Side by side needs text-to-image; remove the image input to use it.");
  });

  it("shows both the typed negative prompt and the negative tags in the closed Negative summary", async () => {
    setupPresets([defaultPreset]);
    const target = await renderPanel();
    await vi.waitFor(() => expect(target.querySelector<HTMLInputElement>("#preset")?.value).toBe("style-preset"));
    await act(async () => { enterValue(target.querySelector<HTMLTextAreaElement>("#negative-prompt")!, "extra fingers"); });
    const summary = target.querySelector('[data-testid="toggle-negative-block"]')?.textContent ?? "";
    expect(summary).toContain("extra fingers, low quality");
  });

  it("names each slot's extra tags box and keeps accepting typed tags there and in Prompt", async () => {
    const first = characterCard("char-first", "First", "silver hair");
    vi.mocked(listCharacters).mockResolvedValueOnce([first]);
    const fetchMock = setupPresets([defaultPreset]);
    const target = await renderPanel();
    await openCharacterDrawer(target);
    await toggleCharacterCard(first.id);
    const extra = target.querySelector<HTMLTextAreaElement>('[data-testid="character-extra-A"]')!;
    expect(extra.placeholder).toBe("Extra tags for A: outfit, expression, pose");
    expect(extra.getAttribute("aria-label")).toBe("Extra tags for First");
    await act(async () => { enterValue(extra, "white hair, smile"); });
    await submitForm(target, { prompt: "1girl, {characters}, red eyes", negativePrompt: "" });

    const request = rawSentRequest(fetchMock);
    expect(request.inputs?.["prompt"]).toBe("1girl, silver hair, white hair, smile, red eyes, masterpiece, best quality");
    expect(charactersFromSettings(request)?.[0]).toMatchObject({ extra: "white hair, smile" });
  });

  it("says that the marker only works in Prompt when it is typed in the negative prompt", async () => {
    const target = await renderPanel();
    const note = () => target.querySelector('[data-testid="negative-marker-note"]')?.textContent ?? null;
    expect(note()).toBeNull();
    await act(async () => { enterValue(target.querySelector<HTMLTextAreaElement>("#negative-prompt")!, "lowres, {characters}"); });
    expect(note()).toBe("{characters} only works in Prompt; it is removed here.");
    await act(async () => { enterValue(target.querySelector<HTMLTextAreaElement>("#negative-prompt")!, "lowres"); });
    expect(note()).toBeNull();
  });

  it("does not move the Tags target back to a slot by itself when a card refills it", async () => {
    const first = characterCard("char-first", "First", "silver hair");
    const second = characterCard("char-second", "Second", "black hair");
    const third = characterCard("char-third", "Third", "pink hair");
    vi.mocked(listCharacters).mockResolvedValueOnce([first, second, third]);
    setupPresets([defaultPreset]);
    const target = await renderPanel();
    await openCharacterDrawer(target);
    await toggleCharacterCard(first.id);
    await toggleCharacterCard(second.id);
    await openTagGroups(target);
    await chooseTagTarget("B");
    const checked = (value: string) => document.body.querySelector<HTMLInputElement>(`[data-testid="tag-target"] input[value="${value}"]`)?.checked;
    expect(checked("B")).toBe(true);

    await act(async () => { target.querySelector<HTMLButtonElement>('[aria-label="Remove Second"]')?.click(); });
    expect(checked("shared")).toBe(true);
    await toggleCharacterCard(third.id);
    expect(checked("shared")).toBe(true);
    expect(checked("B")).toBe(false);
  });

  it("says when a removed card's weight, extra tags and tag groups will not be kept, and only then", async () => {
    const { target, first, second } = await startWithTwoCards();
    const note = () => target.querySelector('[data-testid="character-removed-note"]')?.textContent ?? null;
    await act(async () => { target.querySelector<HTMLButtonElement>('[aria-label="Remove Second"]')?.click(); });
    expect(note()).toBeNull();
    await toggleCharacterCard(second.id);
    await act(async () => { enterValue(target.querySelector<HTMLTextAreaElement>('[data-testid="character-extra-A"]')!, "smile"); });
    await act(async () => { target.querySelector<HTMLButtonElement>('[aria-label="Remove First"]')?.click(); });
    expect(note()).toBe("First was removed; its weight, extra tags and tag groups are not kept if you add it again.");
    expect(target.querySelectorAll('[data-testid="character-removed-note"]')).toHaveLength(1);
    await toggleCharacterCard(first.id);
    expect(note()).toBeNull();
  });

  it("holds the submit while the characters of a reused job are loading", async () => {
    const fetchMock = setupPresets([basePreset, defaultPreset]);
    const first = characterCard("char-first", "First", "silver hair");
    let finishLoading: (cards: CharacterCard[]) => void = () => {};
    vi.mocked(listCharacters).mockReturnValueOnce(new Promise((resolve) => { finishLoading = resolve; }));
    const recorded = job("succeeded", {
      id: "cast-slow-load",
      preset: "style-preset",
      workflow: "anime",
      inputs: { prompt: "1girl", negative_prompt: "", steps: 28, seed: 9 },
      settings: {
        version: 2 as const,
        prompt: "1girl",
        negative_prompt: "",
        style_tags: [],
        negative_tags: [],
        tag_groups: [],
        rating: null,
        characters: [{ id: first.id, name: "First", tags: "silver hair", weight: 1 }],
      },
    });

    const target = await renderPanel({ reuse: recorded });
    const submitButton = () => target.querySelector<HTMLButtonElement>('button[type="submit"]')!;
    await vi.waitFor(() => expect(submitButton().disabled).toBe(true));
    expect(target.querySelector('[data-testid="generate-disabled-reason"]')?.textContent).toContain("Checking the character cards");
    await act(async () => {
      target.querySelector<HTMLFormElement>("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    });
    expect(fetchMock).not.toHaveBeenCalled();

    await act(async () => { finishLoading([first]); });
    await vi.waitFor(() => expect(submitButton().disabled).toBe(false));
    await submitForm(target);
    expect(charactersFromSettings(rawSentRequest(fetchMock))?.map((card) => card.id)).toEqual([first.id]);
  });

  it("lists the card of a reused version 1 job as deleted when it no longer exists", async () => {
    vi.mocked(listCharacters).mockResolvedValueOnce([]);
    setupPresets([defaultPreset]);
    const target = await renderPanel({ reuse: job("succeeded", {
      id: "v1-gone",
      preset: "style-preset",
      workflow: "anime",
      inputs: { prompt: "p", negative_prompt: "", seed: 9, steps: 28 },
      settings: {
        version: 1 as const,
        prompt: "p",
        negative_prompt: "",
        style_tags: [],
        negative_tags: [],
        tag_groups: [],
        rating: null,
        character: { id: "char-gone", name: "Gone" },
      },
    }) });
    await vi.waitFor(() => expect(target.querySelector('[data-testid="reuse-cast-notice"]')).not.toBeNull());

    expect(target.querySelector('[data-testid="reuse-cast-notice"]')?.textContent).toContain("Gone (deleted)");
  });

  it("tells in the Tags drawer, while no character is selected, that groups go to the shared prompt and a character can take them", async () => {
    const first = characterCard("char-first", "First", "silver hair");
    vi.mocked(listCharacters).mockResolvedValueOnce([first]);
    setupPresets([defaultPreset]);
    const target = await renderPanel();
    await openTagGroups(target);
    const none = () => document.body.querySelector('[data-testid="tag-target-none"]')?.textContent ?? null;
    expect(none()).toBe("Groups go to the shared prompt. Select a character to give it its own groups instead. A character's traits, such as hair and eyes, are chosen in its character editor.");
    expect(document.body.querySelector('[data-testid="tag-target"]')).toBeNull();
  });

  it("adds a slot's own extra tags to that slot's group, records them, and clears them when the card is added again", async () => {
    const first = characterCard("char-first", "First", "silver hair");
    const second = characterCard("char-second", "Second", "black hair");
    vi.mocked(listCharacters).mockResolvedValueOnce([first, second]);
    const fetchMock = setupPresets([defaultPreset]);
    const target = await renderPanel();
    await openCharacterDrawer(target);
    await toggleCharacterCard(first.id);
    await toggleCharacterCard(second.id);
    await act(async () => { enterValue(target.querySelector<HTMLTextAreaElement>('[data-testid="character-extra-A"]')!, "sitting, smile"); });
    await act(async () => { enterValue(target.querySelector<HTMLTextAreaElement>('[data-testid="character-extra-B"]')!, "standing, Smile"); });
    await act(async () => { enterValue(target.querySelector<HTMLInputElement>('[data-testid="character-weight-A"]')!, "1.2"); });
    await submitForm(target, { prompt: "2girls", negativePrompt: "" });

    const request = rawSentRequest(fetchMock);
    expect(request.inputs?.["prompt"]).toBe(
      "(silver hair, sitting, smile:1.2), black hair, standing, Smile, 2girls, masterpiece, best quality",
    );
    expect(charactersFromSettings(request)).toEqual([
      { id: first.id, name: "First", tags: "silver hair", weight: 1.2, extra: "sitting, smile" },
      { id: second.id, name: "Second", tags: "black hair", weight: 1, extra: "standing, Smile" },
    ]);

    await act(async () => { target.querySelector<HTMLButtonElement>('[aria-label="Remove First"]')?.click(); });
    await toggleCharacterCard(first.id);
    expect(target.querySelector<HTMLTextAreaElement>('[data-testid="character-extra-B"]')?.value).toBe("");
  });

  it("puts each slot's extra tags in its own region and leaves the shared prompt without them", async () => {
    const first = characterCard("char-first", "First", "silver hair");
    const second = characterCard("char-second", "Second", "black hair");
    vi.mocked(listCharacters).mockResolvedValueOnce([first, second]);
    const fetchMock = setupPresets([defaultPreset]);
    const target = await renderPanel();
    await openCharacterDrawer(target);
    await toggleCharacterCard(first.id);
    await toggleCharacterCard(second.id);
    await act(async () => { enterValue(target.querySelector<HTMLTextAreaElement>('[data-testid="character-extra-A"]')!, "sitting, white shirt"); });
    await act(async () => { enterValue(target.querySelector<HTMLTextAreaElement>('[data-testid="character-extra-B"]')!, "standing"); });
    await chooseLayout(target, "side_by_side");
    await submitForm(target, { prompt: "2girls, classroom, uniform", negativePrompt: "" });

    const request = rawSentRequest(fetchMock);
    expect(request.regions?.parts).toEqual(["silver hair, sitting, white shirt", "black hair, standing"]);
    expect(request.inputs?.["prompt"]).toBe("2girls, classroom, uniform, masterpiece, best quality");
  });

  it("keeps a separate Style group selection for Shared and each slot, one outfit per target, and shares negatives", async () => {
    const { target } = await startWithTwoCharacters();
    await openTagGroups(target);
    expect(document.body.querySelector('[data-testid="tag-target"]')).not.toBeNull();

    await toggleTagGroup(target, "tg-light-1");
    await chooseTagTarget("A");
    expect(groupPressed("tg-light-1")).toBe("false");
    await toggleTagGroup(target, "tg-outfit-1");
    await toggleTagGroup(target, "tg-outfit-2");
    expect(groupPressed("tg-outfit-1")).toBe("false");
    expect(groupPressed("tg-outfit-2")).toBe("true");
    await chooseTagTarget("B");
    expect(groupPressed("tg-outfit-2")).toBe("false");
    await toggleTagGroup(target, "tg-outfit-1");
    await toggleTagGroup(target, "tg-neg-1");
    expect(groupPressed("tg-outfit-1")).toBe("true");

    const labels = document.body.querySelector('[data-testid="tag-target"]')!.textContent;
    expect(labels).toContain("Shared prompt · 2");
    expect(labels).toContain("A: First · 1");
    expect(labels).toContain("B: Second · 1");
    expect(target.querySelector('[data-testid="tag-group-selected-count"]')?.textContent).toBe("4 selected");

    await chooseTagTarget("A");
    expect(groupPressed("tg-outfit-2")).toBe("true");
    expect(groupPressed("tg-neg-1")).toBe("true");
    await chooseTagTarget("shared");
    expect(groupPressed("tg-light-1")).toBe("true");
    expect(groupPressed("tg-outfit-1")).toBe("false");

    await act(async () => { target.querySelector<HTMLButtonElement>('[data-testid="btn-clear-tag-groups"]')?.click(); });
    expect(target.querySelector('[data-testid="tag-group-selected-count"]')?.textContent).toBe("0 selected");
    await chooseTagTarget("A");
    expect(groupPressed("tg-outfit-2")).toBe("false");
  });

  it("finds and chooses a group by name into the target shown, keeping Shared and each slot apart", async () => {
    const { target } = await startWithTwoCharacters();
    await openTagGroups(target);
    const search = async (query: string, id: string) => {
      const input = document.body.querySelector<HTMLInputElement>('input[data-testid="tag-group-search"]')!;
      await act(async () => { input.focus(); enterValue(input, query); });
      const option = document.body.querySelector<HTMLElement>(`[data-testid="tag-group-search-option-${id}"]`);
      expect(option, id).not.toBeNull();
      await act(async () => { option!.click(); });
    };

    await search("rim", "tg-light-1");
    await chooseTagTarget("A");
    expect(groupPressed("tg-light-1")).toBe("false");
    await search("white", "tg-outfit-1");
    await search("maid", "tg-outfit-2");
    expect(groupPressed("tg-outfit-1")).toBe("false");
    expect(groupPressed("tg-outfit-2")).toBe("true");
    await chooseTagTarget("B");
    expect(groupPressed("tg-outfit-2")).toBe("false");
    await search("white", "tg-outfit-1");

    const labels = document.body.querySelector('[data-testid="tag-target"]')!.textContent;
    expect(labels).toContain("Shared prompt · 1");
    expect(labels).toContain("A: First · 1");
    expect(labels).toContain("B: Second · 1");
    await chooseTagTarget("shared");
    expect(groupPressed("tg-light-1")).toBe("true");
    expect(groupPressed("tg-outfit-1")).toBe("false");
  });

  it("puts a slot's groups inside that slot's weighted tags and records them on that character only", async () => {
    const { target, first, second, fetchMock } = await startWithTwoCharacters();
    await openTagGroups(target);
    await toggleTagGroup(target, "tg-light-1");
    await chooseTagTarget("A");
    await toggleTagGroup(target, "tg-outfit-1");
    await chooseTagTarget("B");
    await toggleTagGroup(target, "tg-outfit-2");
    await act(async () => { enterValue(target.querySelector<HTMLInputElement>('[data-testid="character-weight-A"]')!, "1.2"); });
    await submitForm(target, { prompt: "2girls", negativePrompt: "" });

    const request = rawSentRequest(fetchMock);
    expect(request.inputs?.["prompt"]).toBe(
      "(silver hair, white shirt, necktie:1.2), black hair, maid, maid headdress, 2girls, masterpiece, best quality, rim light",
    );
    expect(charactersFromSettings(request)).toEqual([
      {
        id: first.id,
        name: "First",
        tags: "silver hair",
        weight: 1.2,
        tag_groups: [{ id: "tg-outfit-1", name: "White shirt", kind: "style", tags: ["white shirt", "necktie"] }],
      },
      {
        id: second.id,
        name: "Second",
        tags: "black hair",
        weight: 1,
        tag_groups: [{ id: "tg-outfit-2", name: "Maid", kind: "style", tags: ["maid", "maid headdress"] }],
      },
    ]);
    expect(request.settings?.tag_groups).toEqual([
      { id: "tg-light-1", name: "Rim light", kind: "style", tags: ["rim light"] },
    ]);

    await act(async () => { target.querySelector<HTMLButtonElement>('[aria-label="Remove First"]')?.click(); });
    await toggleCharacterCard(first.id);
    // First now sits in slot B, after Second moved up to A, and starts with no groups of its own.
    await chooseTagTarget("B");
    expect(groupPressed("tg-outfit-1")).toBe("false");
    await chooseTagTarget("A");
    expect(groupPressed("tg-outfit-2")).toBe("true");
  });

  it("puts each slot's groups in its own region and keeps only shared groups in the scene prompt", async () => {
    const { target, fetchMock } = await startWithTwoCharacters();
    await openTagGroups(target);
    await toggleTagGroup(target, "tg-light-1");
    await chooseTagTarget("A");
    await toggleTagGroup(target, "tg-outfit-1");
    await chooseTagTarget("B");
    await toggleTagGroup(target, "tg-outfit-2");
    await chooseLayout(target, "side_by_side");
    await submitForm(target, { prompt: "2girls, classroom", negativePrompt: "" });

    const request = rawSentRequest(fetchMock);
    expect(request.regions?.parts).toEqual([
      "silver hair, white shirt, necktie",
      "black hair, maid, maid headdress",
    ]);
    expect(request.inputs?.["prompt"]).toBe("2girls, classroom, masterpiece, best quality, rim light");
  });

  it("records no slot groups when every group stays on Shared", async () => {
    const { target, fetchMock } = await startWithTwoCharacters();
    await openTagGroups(target);
    await toggleTagGroup(target, "tg-outfit-1");
    await submitForm(target, { prompt: "2girls", negativePrompt: "" });

    const request = rawSentRequest(fetchMock);
    expect(request.inputs?.["prompt"]).toBe(
      "silver hair, black hair, 2girls, masterpiece, best quality, white shirt, necktie",
    );
    for (const character of charactersFromSettings(request) ?? []) expect(character).not.toHaveProperty("tag_groups");
  });

  it("offers an unsaved character in a selected character's empty slot and in the picker", async () => {
    const first = characterCard("char-first", "First", "silver hair");
    vi.mocked(listCharacters).mockResolvedValueOnce([first]);
    setupPresets([defaultPreset]);
    installCountingCrypto();
    const target = await renderPanel();
    expect(target.querySelector('[data-testid="character-add-draft-A"]')).toBeNull();
    expect(target.querySelector('[data-testid="character-slot-A"]')?.textContent).toBe("A · empty");

    await openCharacterDrawer(target);
    await toggleCharacterCard(first.id);
    await closeCharacterDrawer();
    expect(target.querySelector('[data-testid="character-slot-A"]')?.textContent).toContain("First");
    expect(target.querySelector('[data-testid="character-add-draft-B"]')?.textContent).toBe("Unsaved character");

    await openCharacterModalFrom(target, '[data-testid="character-add-draft-B"]');
    expect(characterModal().textContent).toContain("Unsaved character");
    await vi.waitFor(() => expect(characterModal().querySelector('[data-testid="moe-palette"]')).not.toBeNull());
    expect(characterModal().querySelector('[data-testid="moe-palette"]')).not.toBeNull();
    await clickInModal("tag-btn-white-hair");
    await clickInModal("btn-apply-draft");
    expect(target.querySelector('[data-testid="character-slot-B"]')?.textContent).toContain("Unsaved character");
    expect(target.querySelector('[data-testid="character-draft-edit-B"]')?.getAttribute("aria-label")).toBe("Unsaved character, edit");

    await act(async () => { target.querySelector<HTMLButtonElement>('[aria-label="Remove First"]')?.click(); });
    expect(target.querySelector('[data-testid="character-slot-A"]')?.textContent).toContain("Unsaved character");

    await openCharacterDrawer(target);
    await openCharacterModalFrom(document.body, '[data-testid="btn-add-draft-character"]');
    await act(async () => { enterValue(characterModal().querySelector<HTMLInputElement>('[data-testid="input-character-name"]')!, "Mio"); });
    await clickInModal("btn-apply-draft");
    await closeCharacterDrawer();
    expect(target.querySelector('[data-testid="character-slot-B"]')?.textContent).toContain("Mio");
    expect(target.querySelector('[data-testid="character-slot-B"]')?.textContent).toContain("Unsaved");
    expect(document.body.querySelector('[data-testid="character-selection-count"]')?.textContent).toBe("2 selected");
    expect(document.body.querySelector<HTMLButtonElement>('[data-testid="btn-add-draft-character"]')?.disabled).toBe(true);
    expect(document.body.querySelector<HTMLButtonElement>(`[data-testid="character-toggle-${first.id}"]`)?.disabled).toBe(true);

    await openCharacterModalFrom(target, '[data-testid="character-draft-edit-A"]');
    expect(characterModal().querySelector<HTMLTextAreaElement>('[data-testid="input-character-prompt"]')?.value).toBe("white hair");
    await clickInModal("btn-apply-draft");

    await act(async () => { target.querySelector<HTMLButtonElement>('[aria-label="Remove Mio"]')!.click(); });
    expect(target.querySelector('[data-testid="character-removed-note"]')).toBeNull();
    await act(async () => { target.querySelector<HTMLButtonElement>('[aria-label="Remove Unsaved character"]')!.click(); });
    expect(target.querySelector('[data-testid="character-removed-note"]')?.textContent)
      .toBe("Unsaved character was removed; an unsaved character is not kept once it leaves its slot.");
    expect(target.querySelector('[data-testid="character-slot-A"]')?.textContent).toBe("A · empty");
  });

  it("gives focus back to the control that opened the draft editor, the character drawer and the tag-group drawer when each closes", async () => {
    setupPresets([defaultPreset]);
    installCountingCrypto();
    const target = await renderPanel();
    // A press focuses the control it lands on, as in a browser; jsdom's click does not.
    const press = async (button: HTMLElement) => act(async () => { button.focus(); button.click(); });
    const focusIs = async (element: Element | null, label = "") => { try { await vi.waitFor(() => expect(document.activeElement).toBe(element)); } catch (error) { throw new Error(`focus step ${label}: active is ${(document.activeElement as HTMLElement | null)?.dataset?.testid ?? document.activeElement?.tagName}`); } };
    const closeIn = async (testId: string) => {
      const close = document.body.querySelector<HTMLButtonElement>(`[data-testid="${testId}"] [role="dialog"] button[aria-label="Close"]`);
      await act(async () => { close!.click(); });
    };

    const add = target.querySelector<HTMLButtonElement>('[data-testid="btn-open-character-drawer"]')!;
    await press(add);
    await vi.waitFor(() => expect(document.body.querySelector('[data-testid="character-drawer"]')).not.toBeNull());
    // Done on a draft added from the drawer lands on the drawer's Unsaved character button.
    const addDraftButton = document.body.querySelector<HTMLButtonElement>('[data-testid="btn-add-draft-character"]')!;
    await press(addDraftButton);
    await vi.waitFor(() => expect(document.body.querySelector('[data-testid="character-modal"]')).not.toBeNull());
    await clickInModal("btn-apply-draft");
    await focusIs(addDraftButton, "done-from-drawer");
    await closeIn("character-drawer");
    await focusIs(add, "close-drawer");

    // Done, and Escape, on a draft opened from its slot land on the slot's button.
    const slot = target.querySelector<HTMLButtonElement>('[data-testid="character-draft-edit-A"]')!;
    await press(slot);
    await vi.waitFor(() => expect(document.body.querySelector('[data-testid="character-modal"]')).not.toBeNull());
    await clickInModal("btn-apply-draft");
    await focusIs(slot, "done-from-slot");
    await press(slot);
    await vi.waitFor(() => expect(document.body.querySelector('[data-testid="character-modal"]')).not.toBeNull());
    await act(async () => { document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })); });
    await vi.waitFor(() => expect(document.body.querySelector('[data-testid="btn-apply-draft"]')).toBeNull());
    await focusIs(slot, "escape-from-slot");

    // Closing the tag-group drawer lands on the button that opened it.
    const tags = target.querySelector<HTMLButtonElement>('[data-testid="btn-toggle-tag-groups"]')!;
    await press(tags);
    await vi.waitFor(() => expect(document.body.querySelector('[data-testid="tag-group-selector"]')).not.toBeNull());
    await closeIn("tags-drawer");
    await focusIs(tags, "close-tags");
  });

  it("generates with an unsaved character whose tags reach the composed prompt like a card's and records it as a draft", async () => {
    const first = characterCard("char-first", "First", "silver hair");
    vi.mocked(listCharacters).mockResolvedValueOnce([first]);
    const fetchMock = setupPresets([defaultPreset]);
    const target = await renderPanel();
    await openCharacterDrawer(target);
    await toggleCharacterCard(first.id);
    await openCharacterModalFrom(target, '[data-testid="character-add-draft-B"]');
    await clickInModal("tag-btn-pink-hair");
    await clickInModal("btn-apply-draft");
    await act(async () => { enterValue(target.querySelector<HTMLInputElement>('[data-testid="character-weight-B"]')!, "1.2"); });
    await act(async () => { enterValue(target.querySelector<HTMLTextAreaElement>('[data-testid="character-extra-B"]')!, "smile, silver hair"); });
    await submitForm(target, { prompt: "2girls, {characters}, classroom", negativePrompt: "" });

    const request = rawSentRequest(fetchMock);
    expect(request.inputs?.["prompt"]).toBe("2girls, silver hair, (pink hair, smile, silver hair:1.2), classroom, masterpiece, best quality");
    expect(request.regions).toBeUndefined();
    expect(charactersFromSettings(request)).toEqual([
      { id: first.id, name: "First", tags: "silver hair", weight: 1 },
      { id: "draft-random-key", name: "Unsaved character", tags: "pink hair", weight: 1.2, extra: "smile, silver hair", draft: true },
    ]);
  });

  it("keeps an unsaved character's tags in its own region in Side by side", async () => {
    const first = characterCard("char-first", "First", "silver hair");
    vi.mocked(listCharacters).mockResolvedValueOnce([first]);
    const fetchMock = setupPresets([defaultPreset]);
    const target = await renderPanel();
    await openCharacterDrawer(target);
    await toggleCharacterCard(first.id);
    await openCharacterModalFrom(target, '[data-testid="character-add-draft-B"]');
    await clickInModal("tag-btn-pink-hair");
    await clickInModal("btn-apply-draft");
    await act(async () => { enterValue(target.querySelector<HTMLTextAreaElement>('[data-testid="character-extra-B"]')!, "standing"); });
    await chooseLayout(target, "side_by_side");
    await submitForm(target, { prompt: "2girls, classroom", negativePrompt: "" });

    const request = rawSentRequest(fetchMock);
    expect(request.regions).toEqual({ layout: "side_by_side", parts: ["silver hair", "pink hair, standing"] });
    expect(request.inputs?.["prompt"]).toBe("2girls, classroom, masterpiece, best quality");
    expect(charactersFromSettings(request)?.[1]).toMatchObject({ id: "draft-random-key", draft: true });
  });

  it("saves an unsaved character as a card and keeps its slot weight, extra tags and groups", async () => {
    const first = characterCard("char-first", "First", "silver hair");
    const saved = characterCard("char-mio", "Mio", "pink hair");
    vi.mocked(listCharacters).mockResolvedValueOnce([first]);
    vi.mocked(listTagGroups).mockResolvedValueOnce(slotGroupFixtures);
    const fetchMock = setupPresets([defaultPreset]);
    const target = await renderPanel();
    await openCharacterDrawer(target);
    await toggleCharacterCard(first.id);
    await openCharacterModalFrom(document.body, '[data-testid="btn-add-draft-character"]');
    await clickInModal("tag-btn-pink-hair");
    await clickInModal("btn-apply-draft");
    await act(async () => { enterValue(target.querySelector<HTMLInputElement>('[data-testid="character-weight-B"]')!, "1.2"); });
    await act(async () => { enterValue(target.querySelector<HTMLTextAreaElement>('[data-testid="character-extra-B"]')!, "standing"); });
    await openTagGroups(target);
    await chooseTagTarget("B");
    await toggleTagGroup(target, "tg-outfit-1");

    fetchMock.mockResolvedValueOnce(jsonResponse(saved, 201));
    await openCharacterModalFrom(target, '[data-testid="character-draft-edit-B"]');
    await act(async () => { enterValue(characterModal().querySelector<HTMLInputElement>('[data-testid="input-character-name"]')!, "Mio"); });
    await clickInModal("btn-save-draft-as-card");
    await vi.waitFor(() => expect(target.querySelector('[data-testid="character-draft-edit-B"]')).toBeNull());
    const created = fetchMock.mock.calls.find(([input]) => String(input).endsWith("/characters"));
    expect(JSON.parse(String(created?.[1]?.body))).toEqual({ name: "Mio", prompt_tags: "pink hair", seed: null, preset: null, album_id: null });
    expect(target.querySelector('[data-testid="character-slot-B"]')?.textContent).toContain("Mio");
    expect(target.querySelector<HTMLInputElement>('[data-testid="character-weight-B"]')?.value).toBe("1.2");
    expect(target.querySelector<HTMLTextAreaElement>('[data-testid="character-extra-B"]')?.value).toBe("standing");
    expect(document.body.querySelector<HTMLButtonElement>('[data-testid="character-toggle-char-mio"]')?.getAttribute("aria-pressed")).toBe("true");

    await submitForm(target, { prompt: "2girls", negativePrompt: "" });
    const characters = charactersFromSettings(rawSentRequest(fetchMock))!;
    expect(characters[1]).toMatchObject({ id: "char-mio", name: "Mio", tags: "pink hair", weight: 1.2, extra: "standing" });
    expect(characters[1]?.tag_groups?.map((group) => group.id)).toEqual(["tg-outfit-1"]);
    expect(characters[1]).not.toHaveProperty("draft");
  });

  it("restores a recorded unsaved character as a draft in the same slot on reuse", async () => {
    const first = characterCard("char-first", "First", "silver hair");
    vi.mocked(listCharacters).mockResolvedValue([first]);
    vi.mocked(listTagGroups).mockResolvedValue(slotGroupFixtures);
    const fetchMock = setupPresets([defaultPreset]);
    const outfit = { id: "tg-outfit-1", name: "White shirt", kind: "style" as const, tags: ["white shirt", "necktie"] };
    const draftSnapshot = {
      id: "draft-old", name: "Unsaved character", tags: "pink hair", weight: 1.1, extra: "smile", tag_groups: [outfit], draft: true,
    };
    const target = await renderPanel({ reuse: job("succeeded", {
      id: "draft-reuse",
      preset: "style-preset",
      workflow: "anime",
      inputs: { prompt: "2girls", negative_prompt: "", seed: 9, steps: 28 },
      settings: {
        version: 2 as const,
        prompt: "2girls",
        negative_prompt: "",
        style_tags: [],
        negative_tags: [],
        tag_groups: [],
        rating: null,
        layout: "side_by_side" as const,
        characters: [{ id: first.id, name: first.name, tags: first.prompt_tags }, draftSnapshot],
      },
    }) });
    await vi.waitFor(() => expect(target.querySelector('[data-testid="character-draft-edit-B"]')).not.toBeNull());
    await vi.waitFor(() => expect(target.querySelector('[data-testid="generate-disabled-reason"]')).toBeNull());
    expect(target.querySelector('[data-testid="reuse-cast-notice"]')).toBeNull();
    expect(target.querySelector('[data-testid="character-slot-A"]')?.textContent).toContain("First");
    expect(target.querySelector<HTMLInputElement>('[data-testid="character-weight-B"]')?.value).toBe("1.1");
    expect(target.querySelector<HTMLTextAreaElement>('[data-testid="character-extra-B"]')?.value).toBe("smile");
    expect(target.querySelector<HTMLInputElement>('[data-testid="character-layout"] input[value="side_by_side"]')?.checked).toBe(true);

    await openCharacterModalFrom(target, '[data-testid="character-draft-edit-B"]');
    expect(characterModal().querySelector<HTMLInputElement>('[data-testid="input-character-name"]')?.value).toBe("");
    expect(characterModal().querySelector<HTMLTextAreaElement>('[data-testid="input-character-prompt"]')?.value).toBe("pink hair");
    await clickInModal("btn-apply-draft");

    await submitForm(target);
    const request = rawSentRequest(fetchMock);
    expect(charactersFromSettings(request)?.[1]).toEqual(draftSnapshot);
    expect(request.regions?.parts).toEqual(["silver hair", "(pink hair, smile, white shirt, necktie:1.1)"]);
  });

  it("restores a recorded unsaved character even when the cards of the reused job cannot be loaded", async () => {
    vi.mocked(listCharacters).mockRejectedValue(new Error("offline"));
    const fetchMock = setupPresets([defaultPreset]);
    const target = await renderPanel({ reuse: job("succeeded", {
      id: "draft-offline-reuse",
      preset: "style-preset",
      workflow: "anime",
      inputs: { prompt: "2girls", negative_prompt: "", seed: 9, steps: 28 },
      settings: {
        version: 2 as const,
        prompt: "1girl, {characters}",
        negative_prompt: "",
        style_tags: [],
        negative_tags: [],
        tag_groups: [],
        rating: null,
        characters: [
          { id: "char-first", name: "First", tags: "silver hair" },
          { id: "draft-old", name: "Mio", tags: "pink hair", weight: 1.2, draft: true },
        ],
      },
    }) });
    await vi.waitFor(() => expect(target.querySelector('[data-testid="character-draft-edit-A"]')).not.toBeNull());
    expect(target.querySelector('[data-testid="character-slot-A"]')?.textContent).toContain("Mio");
    expect(target.querySelector('[data-testid="character-slot-B"]')?.textContent).toBe("B · empty");
    const notice = target.querySelector('[data-testid="reuse-cast-notice"]')?.textContent ?? "";
    expect(notice).toContain("First: silver hair");
    expect(notice).not.toContain("Mio");

    await submitForm(target);
    expect(rawSentRequest(fetchMock).inputs?.["prompt"]).toBe("1girl, (pink hair:1.2)");
    expect(charactersFromSettings(rawSentRequest(fetchMock))).toEqual([
      { id: "draft-old", name: "Mio", tags: "pink hair", weight: 1.2, draft: true },
    ]);
  });

  it("shows an unsaved character's tags in its slot and discards it when the selection is cleared", async () => {
    const fetchMock = setupPresets([defaultPreset]);
    const target = await renderPanel();
    await openCharacterDraftFromPicker(target);
    expect(target.querySelector('[data-testid="character-draft-tags-A"]')?.textContent).toBe("No appearance tags");
    await act(async () => { enterValue(characterModal().querySelector<HTMLInputElement>('[data-testid="input-character-name"]')!, "Mio"); });
    await clickInModal("tag-btn-pink-hair");
    await clickInModal("btn-apply-draft");
    await closeCharacterDrawer();
    expect(target.querySelector('[data-testid="character-draft-tags-A"]')?.textContent).toBe("pink hair");
    expect(target.querySelector('[data-testid="character-draft-edit-A"]')?.textContent).toBe("MioUnsaved");
    // The structure that keeps the name on one ellipsized line beside a badge that does not shrink; rendered widths are a browser matter.
    const draftEdit = target.querySelector<HTMLElement>('[data-testid="character-draft-edit-A"]')!;
    expect(draftEdit.classList.contains("generate-panel__character-draft-edit")).toBe(true);
    const draftName = draftEdit.querySelector<HTMLElement>(".mantine-Text-root")!;
    expect(draftName.textContent).toBe("Mio");
    expect(draftName.getAttribute("data-truncate")).toBe("end");
    expect(draftName.style.minWidth).toBe("0px");
    const draftBadge = draftEdit.querySelector<HTMLElement>(".mantine-Badge-root")!;
    expect(draftBadge.textContent).toBe("Unsaved");
    expect(draftBadge.style.flexShrink).toBe("0");
    expect(target.querySelector('[data-testid="character-draft-tags-A"]')?.getAttribute("data-truncate")).toBe("end");

    await openCharacterDrawer(target);
    await act(async () => { document.body.querySelector<HTMLButtonElement>('[data-testid="btn-clear-character-selection"]')!.click(); });
    expect(target.querySelector('[data-testid="character-slot-A"]')?.textContent).toBe("A · empty");
    // The new draft gets the same id as the cleared one in this test, so a draft left behind by Clear selection would show here.
    await openCharacterModalFrom(document.body, '[data-testid="btn-add-draft-character"]');
    expect(target.querySelector('[data-testid="character-slot-A"]')?.textContent).toContain("Unsaved character");
    expect(target.querySelector('[data-testid="character-slot-A"]')?.textContent).not.toContain("Mio");
    expect(target.querySelector('[data-testid="character-draft-tags-A"]')?.textContent).toBe("No appearance tags");
    await clickInModal("btn-apply-draft");
    await closeCharacterDrawer();
    await submitForm(target, { prompt: "1girl, {characters}", negativePrompt: "" });
    expect(charactersFromSettings(rawSentRequest(fetchMock))).toEqual([
      { id: "draft-random-key", name: "Unsaved character", tags: "", weight: 1, draft: true },
    ]);
  });

  it("takes a just-added unsaved character that holds nothing out of its slot when its editor is cancelled", async () => {
    setupPresets([defaultPreset]);
    const target = await renderPanel();
    const cancel = async () => {
      const button = [...characterModal().querySelectorAll<HTMLButtonElement>("button")].find((candidate) => candidate.textContent === "Cancel");
      if (button === undefined) throw new Error("Expected Cancel in the character editor");
      await act(async () => { button.click(); });
    };
    await openCharacterDraftFromPicker(target);
    await clickInModal("tag-btn-pink-hair");
    await cancel();
    await closeCharacterDrawer();
    expect(target.querySelector('[data-testid="character-slot-A"]')?.textContent).toBe("A · empty");
    expect(target.querySelector('[data-testid="character-removed-note"]')).toBeNull();

    await openCharacterDraftFromPicker(target);
    await clickInModal("btn-apply-draft");
    await closeCharacterDrawer();
    await openCharacterModalFrom(target, '[data-testid="character-draft-edit-A"]');
    await cancel();
    expect(target.querySelector('[data-testid="character-draft-edit-A"]')).not.toBeNull();
  });

  it("restores Side by side for two recorded unsaved characters when the cards cannot be loaded, and says so when it cannot", async () => {
    vi.mocked(listCharacters).mockRejectedValue(new Error("offline"));
    const fetchMock = setupPresets([defaultPreset]);
    const settings = {
      version: 2 as const,
      prompt: "2girls",
      negative_prompt: "",
      style_tags: [],
      negative_tags: [],
      tag_groups: [],
      rating: null,
      layout: "side_by_side" as const,
      characters: [
        { id: "draft-a", name: "Unsaved character", tags: "pink hair", draft: true },
        { id: "draft-b", name: "Mio", tags: "black hair", draft: true },
      ],
    };
    const recorded = job("succeeded", {
      id: "offline-side-by-side",
      preset: "style-preset",
      workflow: "anime",
      inputs: { prompt: "2girls", negative_prompt: "", seed: 9, steps: 28 },
      settings,
    });
    const target = await renderPanel({ reuse: recorded });
    await vi.waitFor(() => expect(target.querySelector('[data-testid="character-draft-edit-B"]')).not.toBeNull());
    expect(target.querySelector<HTMLInputElement>('[data-testid="character-layout"] input[value="side_by_side"]')?.checked).toBe(true);
    expect(target.querySelector('[data-testid="reuse-cast-notice"]')).toBeNull();
    await submitForm(target);
    expect(rawSentRequest(fetchMock).regions).toEqual({ layout: "side_by_side", parts: ["pink hair", "black hair"] });

    await rerenderPanel({ reuse: { ...recorded, id: "offline-side-by-side-card", settings: {
      ...settings,
      characters: [{ id: "char-first", name: "First", tags: "silver hair" }, settings.characters[1]!],
    } } });
    await vi.waitFor(() => expect(target.querySelector('[data-testid="reuse-cast-notice-note"]')?.textContent)
      .toBe("Side by side layout was not restored: it needs both characters."));
    const noticeLines = [...target.querySelectorAll('[data-testid="reuse-cast-notice-lines"] > *')].map((line) => line.textContent);
    expect(noticeLines).toEqual(["• First: silver hair"]);
    expect(target.querySelector('[data-testid="character-layout"]')).toBeNull();
  });

  it("does not treat the cards as loaded after saving an unsaved character as a card while they could not be loaded", async () => {
    const saved = characterCard("char-mio", "Mio", "pink hair");
    const other = characterCard("char-other", "Other", "black hair");
    // Every load fails, the drawer's too, until the reuse below.
    vi.mocked(listCharacters).mockRejectedValue(new Error("offline"));
    const fetchMock = setupPresets([defaultPreset]);
    const target = await renderPanel();
    await openCharacterDraftFromPicker(target);
    await act(async () => { enterValue(characterModal().querySelector<HTMLInputElement>('[data-testid="input-character-name"]')!, "Mio"); });
    await clickInModal("tag-btn-pink-hair");
    fetchMock.mockResolvedValueOnce(jsonResponse(saved, 201));
    await clickInModal("btn-save-draft-as-card");
    await vi.waitFor(() => expect(target.querySelector('[data-testid="character-slot-A"]')?.textContent).toContain("Mio"));
    expect(target.querySelector('[data-testid="character-draft-edit-A"]')).toBeNull();

    vi.mocked(listCharacters).mockResolvedValue([saved, other]);
    await rerenderPanel({ reuse: job("succeeded", {
      id: "after-offline-save",
      preset: "style-preset",
      workflow: "anime",
      inputs: { prompt: "1girl", negative_prompt: "", seed: 9, steps: 28 },
      settings: {
        version: 2 as const,
        prompt: "1girl, {characters}",
        negative_prompt: "",
        style_tags: [],
        negative_tags: [],
        tag_groups: [],
        rating: null,
        characters: [{ id: other.id, name: other.name, tags: other.prompt_tags }],
      },
    }) });
    await vi.waitFor(() => expect(target.querySelector('[data-testid="character-slot-A"]')?.textContent).toContain("Other"));
    expect(target.querySelector('[data-testid="reuse-cast-notice"]')).toBeNull();
  });

  it("restores recorded extra tags on reuse", async () => {
    const first = characterCard("char-first", "First", "silver hair");
    vi.mocked(listCharacters).mockResolvedValue([first]);
    setupPresets([defaultPreset]);
    const target = await renderPanel({ reuse: job("succeeded", {
      id: "extra-reuse",
      preset: "style-preset",
      workflow: "anime",
      inputs: { prompt: "1girl", negative_prompt: "", seed: 9, steps: 28 },
      settings: {
        version: 2 as const,
        prompt: "1girl",
        negative_prompt: "",
        style_tags: [],
        negative_tags: [],
        tag_groups: [],
        rating: null,
        characters: [{ id: first.id, name: first.name, tags: first.prompt_tags, extra: "sitting" }],
      },
    }) });
    await vi.waitFor(() => expect(target.querySelector('[data-testid="character-extra-A"]')).not.toBeNull());
    expect(target.querySelector<HTMLTextAreaElement>('[data-testid="character-extra-A"]')?.value).toBe("sitting");
  });

  it("preserves weighted typed tokens and keeps a card's own weighted group whole, whatever the typed prompt repeats", async () => {
    const card = characterCard(
      "char-weighted",
      "Weighted",
      "(BLUE EYES:1.2), smile, card trait",
    );
    vi.mocked(listCharacters).mockResolvedValueOnce([card]);
    const fetchMock = setupPresets([defaultPreset]);
    const target = await renderPanel();
    await openCharacterDrawer(target);
    await toggleCharacterCard(card.id);

    await submitForm(target, {
      prompt: "(blue eyes:1.2), Smile, bright light, BRIGHT LIGHT",
      negativePrompt: "",
    });

    const request = rawSentRequest(fetchMock);
    expect(request.inputs?.["prompt"]).toBe(
      "(BLUE EYES:1.2), smile, card trait, (blue eyes:1.2), Smile, bright light, masterpiece, best quality",
    );
  });

  it("caps selection at two slots, removes one, and submits the remaining card", async () => {
    const cards = Array.from({ length: 3 }, (_, index) =>
      characterCard(`char-${index + 1}`, `Character ${index + 1}`, `trait ${index + 1}`),
    );
    vi.mocked(listCharacters).mockResolvedValueOnce(cards);
    const fetchMock = setupPresets();
    const target = await renderPanel();
    await openCharacterDrawer(target);
    for (const card of cards.slice(0, 2)) await toggleCharacterCard(card.id);

    expect(document.body.querySelector('[data-testid="character-selection-count"]')?.textContent).toBe("2 selected");
    expect(document.body.querySelector('[data-testid="character-toggle-char-3"]')?.hasAttribute("disabled")).toBe(true);
    expect(document.body.textContent).toContain("Up to 2 characters can be selected");
    expect(target.querySelector('[data-testid="character-slot-A"]')?.textContent).toContain("Character 1");
    expect(target.querySelector('[data-testid="character-slot-B"]')?.textContent).toContain("Character 2");
    const removeFirst = target.querySelector<HTMLButtonElement>('[data-testid="character-chip-remove"]');
    expect(removeFirst?.getAttribute("aria-label")).toBe("Remove Character 1");
    await act(async () => { removeFirst?.click(); });
    expect(target.querySelectorAll('[data-testid="character-chip-remove"]')).toHaveLength(1);
    expect(target.querySelector('[data-testid="character-slot-A"]')?.textContent).toContain("Character 2");
    expect(target.querySelector('[data-testid="character-slot-B"]')?.textContent).toBe("B · empty");

    await submitForm(target);
    const request = rawSentRequest(fetchMock);
    expect(charactersFromSettings(request)?.map((card) => card.id)).toEqual([cards[1]!.id]);
    expect(target.querySelectorAll('[data-testid="character-chip-remove"]')).toHaveLength(1);
  });

  it("applies a deployed model and seed only through the explicit row action", async () => {
    const deployed = characterCard("char-deployed", "Deployed", "deployed traits", {
      seed: 77777,
      preset: "base-preset",
    });
    const unavailable = characterCard("char-unavailable", "Unavailable", "other traits", {
      seed: 88888,
      preset: "missing-preset",
    });
    vi.mocked(listCharacters).mockResolvedValueOnce([deployed, unavailable]);
    const fetchMock = setupPresets();
    const restoredRunningJob = job("running", { id: "job-restored" });
    const target = await renderPanel();
    await act(async () => { enterValue(target.querySelector<HTMLTextAreaElement>("#prompt")!, "keep this prompt"); });
    await openCharacterDrawer(target);
    await toggleCharacterCard(deployed.id);
    await act(async () => { document.body.querySelector<HTMLButtonElement>(`[data-testid="btn-use-model-seed-${deployed.id}"]`)?.click(); });
    expect(target.querySelector<HTMLInputElement>("#preset")?.value).toBe("base-preset");
    expect(target.querySelector<HTMLInputElement>("#seed")?.value).toBe("77777");
    expect(seedModeInput(target, "fixed").checked).toBe(true);
    expect(target.querySelector<HTMLTextAreaElement>("#prompt")?.value).toBe("keep this prompt");
    expect(target.querySelector('[aria-label="Remove Deployed"]')).not.toBeNull();

    await act(async () => { document.body.querySelector<HTMLButtonElement>(`[data-testid="btn-use-model-seed-${unavailable.id}"]`)?.click(); });
    expect(target.querySelector<HTMLInputElement>("#preset")?.value).toBe("base-preset");
    expect(target.querySelector<HTMLInputElement>("#seed")?.value).toBe("88888");
    expect(target.querySelector<HTMLTextAreaElement>("#prompt")?.value).toBe("keep this prompt");
    await submitForm(target);
    expect(rawSentRequest(fetchMock).preset).toBe("base-preset");
  });

  it("sends each selected card's bound albums with the job, files nothing itself, and reports each image the api filed, also of a restored job", async () => {
    const cards = [
      characterCard("char-a1", "A one", "one", { album_id: "album-a" }),
      characterCard("char-b", "B", "two", { album_id: "album-b" }),
      characterCard("char-none", "None", "three"),
      characterCard("char-a2", "A two", "four", { album_id: "album-a" }),
    ];
    vi.mocked(listCharacters).mockResolvedValueOnce(cards);
    const restoredRunningJob = job("running", { id: "job-restored" });
    vi.mocked(listJobs).mockResolvedValueOnce([restoredRunningJob]);
    setupPresets();
    vi.useFakeTimers();
    const onImageFiled = vi.fn();
    const target = await renderPanel({ onImageFiled });
    await openCharacterDrawer(target);
    for (const card of cards) await toggleCharacterCard(card.id);

    // The api filed the restored job to the albums it was submitted with, in an earlier page.
    const restoredSucceeded = job("succeeded", { id: "job-restored", images: [makeJobImage(0)], album_ids: ["album-r"] });
    const submittedQueued = job("queued", { id: "job-submitted", album_ids: ["album-a", "album-b"] });
    const submittedSucceeded = job("succeeded", {
      id: "job-submitted",
      images: [makeJobImage(0), makeJobImage(1)],
      album_ids: ["album-a", "album-b"],
    });
    const fetchMock = vi.fn<FetchMock>(async (input, init) => {
      const url = String(input);
      if (url.endsWith("/jobs") && init?.method === "POST") return jsonResponse(submittedQueued);
      if (url.includes("/jobs/job-restored")) return jsonResponse(restoredSucceeded);
      if (url.includes("/jobs/job-submitted")) return jsonResponse(submittedSucceeded);
      return jsonResponse(submittedQueued);
    });
    vi.stubGlobal("fetch", fetchMock);
    installCrypto();

    await submitForm(target);
    const posted = fetchMock.mock.calls.filter(([, init]) => init?.method === "POST");
    expect(posted).toHaveLength(1);
    expect((JSON.parse(String(posted[0]![1]?.body)) as CreateJobRequest).album_ids).toEqual(["album-a", "album-b"]);
    await act(async () => { await vi.advanceTimersByTimeAsync(2000); });

    // The api files the images, so the panel never does; it only tells the gallery what the jobs say.
    expect(addAlbumItem).not.toHaveBeenCalled();
    expect(onImageFiled.mock.calls.map(([image]) => `${image.albumId} ${image.job.id} ${image.index}`).sort())
      .toEqual([
        "album-a job-submitted 0", "album-a job-submitted 1",
        "album-b job-submitted 0", "album-b job-submitted 1",
        "album-r job-restored 0",
      ]);
  });

  it("sends no albums for cards without a bound album and reports nothing for a job that filed nowhere", async () => {
    vi.mocked(listCharacters).mockResolvedValueOnce([characterCard("char-none", "None", "one")]);
    setupPresets();
    const onImageFiled = vi.fn();
    const fetchMock = vi.fn<FetchMock>(async (_input, init) => (
      jsonResponse(job("succeeded", { id: "job-plain", images: [makeJobImage(0)] }), init?.method === "POST" ? 201 : 200)
    ));
    vi.stubGlobal("fetch", fetchMock);
    installCrypto();
    const target = await renderPanel({ onImageFiled });
    await openCharacterDrawer(target);
    await toggleCharacterCard("char-none");

    await submitForm(target);

    const posted = fetchMock.mock.calls.filter(([, init]) => init?.method === "POST");
    expect(posted).toHaveLength(1);
    expect(JSON.parse(String(posted[0]![1]?.body))).not.toHaveProperty("album_ids");
    expect(addAlbumItem).not.toHaveBeenCalled();
    expect(onImageFiled).not.toHaveBeenCalled();
  });

  it("sends the bound album with every job of a batch, each reported once", async () => {
    vi.mocked(listCharacters).mockResolvedValueOnce([characterCard("char-a", "A", "one", { album_id: "album-a" })]);
    setupPresets();
    const onImageFiled = vi.fn();
    let created = 0;
    const fetchMock = vi.fn<FetchMock>(async (_input, init) => {
      if (init?.method !== "POST") return jsonResponse(job("succeeded"));
      created += 1;
      return jsonResponse(job("succeeded", { id: `batch-job-${created}`, images: [makeJobImage(0)], album_ids: ["album-a"] }), 201);
    });
    vi.stubGlobal("fetch", fetchMock);
    installCrypto();
    const target = await renderPanel({ onImageFiled });
    await openCharacterDrawer(target);
    await toggleCharacterCard("char-a");
    await act(async () => { enterValue(target.querySelector<HTMLInputElement>("#batch-count")!, "3"); });

    await submitForm(target);
    await vi.waitFor(() => expect(onImageFiled).toHaveBeenCalledTimes(3));
    const posted = fetchMock.mock.calls.filter(([, init]) => init?.method === "POST");
    expect(posted).toHaveLength(3);
    for (const [, init] of posted) expect((JSON.parse(String(init?.body)) as CreateJobRequest).album_ids).toEqual(["album-a"]);
    expect(onImageFiled.mock.calls.map(([image]) => `${image.albumId} ${image.job.id} ${image.index}`).sort())
      .toEqual(["album-a batch-job-1 0", "album-a batch-job-2 0", "album-a batch-job-3 0"]);
    expect(addAlbumItem).not.toHaveBeenCalled();
  });

  it("updates a selected card's chip and settings copy, then removes a deleted card from selection", async () => {
    const card = characterCard("char-silv", "Silver", "1girl, silver hair", {
      seed: 77777,
      preset: "base-preset",
      album_id: "alb-silv",
    });
    vi.mocked(listCharacters).mockResolvedValue([card]);
    const fetchMock = setupPresets();
    const target = await renderPanel();
    await openCharacterDrawer(target);
    await toggleCharacterCard(card.id);
    await act(async () => {
      document.querySelector<HTMLButtonElement>('[data-testid="btn-edit-character-char-silv"]')?.click();
    });
    const nameInput = document.querySelector<HTMLInputElement>('[data-testid="input-character-name"]')!;
    const tagsInput = document.querySelector<HTMLTextAreaElement>('[data-testid="input-character-prompt"]')!;
    await act(async () => {
      enterValue(nameInput, "Silver Queen");
      enterValue(tagsInput, "new traits");
    });
    fetchMock.mockImplementation(async (_input, init) => {
      if (init?.method === "PATCH") {
        return jsonResponse({ ...card, ...JSON.parse(String(init.body)), updated_at: "2026-01-04T00:00:00Z" });
      }
      if (init?.method === "DELETE") return jsonResponse(undefined, 204);
      return jsonResponse(job("succeeded"));
    });

    await act(async () => {
      document.querySelector<HTMLButtonElement>('[data-testid="btn-save-character"]')?.click();
      await Promise.resolve();
    });
    expect(target.querySelector('[aria-label="Remove Silver Queen"]')).not.toBeNull();
    expect(document.body.querySelector('[data-testid="character-tags-char-silv"]')?.textContent).toBe("new traits");

    await submitForm(target);
    const submittedCall = fetchMock.mock.calls.find(([input, init]) =>
      String(input).endsWith("/jobs") && init?.method === "POST",
    );
    const submitted = JSON.parse(String(submittedCall?.[1]?.body)) as CreateJobRequest;
    expect(charactersFromSettings(submitted)).toEqual([
      { id: card.id, name: "Silver Queen", tags: "new traits", weight: 1 },
    ]);

    await act(async () => {
      document.querySelector<HTMLButtonElement>('[data-testid="btn-delete-character-char-silv"]')?.click();
    });
    await act(async () => {
      document.querySelector<HTMLButtonElement>('[data-testid="btn-confirm-delete-character"]')?.click();
      await Promise.resolve();
    });
    await vi.waitFor(() => expect(target.querySelector('[aria-label="Remove Silver Queen"]')).toBeNull());
    expect(fetchMock.mock.calls.some(([, init]) => init?.method === "DELETE")).toBe(true);
    expect(target.querySelector('[data-testid="character-slot-A"]')?.textContent).toBe("A · empty");

    await submitForm(target);
    expect(charactersFromSettings(rawSentRequest(fetchMock))).toEqual([]);
  });

  it("Generate stays enabled while a job is open and after it settles", async () => {
    setupPresets([defaultPreset]);
    vi.useFakeTimers();
    vi.mocked(randomSeed).mockReturnValueOnce(321);
    const fetchMock = vi
      .fn<FetchMock>()
      .mockResolvedValueOnce(jsonResponse(job("queued")))
      .mockResolvedValueOnce(jsonResponse(job("succeeded")));
    vi.stubGlobal("fetch", fetchMock);
    installCrypto();

    const target = await renderPanel();
    await submitForm(target);
    const generateButton = () =>
      target.querySelector<HTMLButtonElement>('button[type="submit"]');
    expect(generateButton()?.disabled).toBe(false);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(2000);
    });

    expect(generateButton()?.disabled).toBe(false);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("typing a seed switches to Fixed and submits the typed value", async () => {
    setupPresets([defaultPreset]);
    vi.mocked(randomSeed).mockReturnValue(999);
    const fetchMock = vi
      .fn<FetchMock>()
      .mockResolvedValue(jsonResponse(job("succeeded")));
    vi.stubGlobal("fetch", fetchMock);
    installCrypto();

    const target = await renderPanel();
    await act(async () => {
      enterValue(target.querySelector<HTMLInputElement>("#seed")!, "194");
    });
    expect(seedModeInput(target, "fixed").checked).toBe(true);

    await submitForm(target);

    const request = JSON.parse(
      String(fetchMock.mock.calls[0]?.[1]?.body),
    ) as CreateJobRequest;
    expect(request.inputs?.["seed"]).toBe(194);
    expect(randomSeed).not.toHaveBeenCalled();
  });

  it("succeeded jobs settle the gallery once without reporting state in the form", async () => {
    setupPresets([defaultPreset]);
    const succeededJob = job("succeeded", {
      images: [makeJobImage(0, { url: "/jobs/job-1/images/0" })],
      inputs: { prompt: "finished prompt", seed: 31, steps: 25 },
    });
    const fetchMock = vi.fn<FetchMock>().mockResolvedValueOnce(jsonResponse(succeededJob, 201));
    vi.stubGlobal("fetch", fetchMock);
    installCrypto();
    vi.mocked(randomSeed).mockReturnValueOnce(31);
    const onJobSettled = vi.fn();
    const target = await renderPanel({ onJobSettled });
    await submitForm(target);

    await vi.waitFor(() => expect(onJobSettled).toHaveBeenCalledExactlyOnceWith(succeededJob));
    expect(target.querySelector('[role="status"]')).toBeNull();
    expectNoResultPreview(target);
  });

  it("failed and lost jobs settle without form alerts or result previews", async () => {
    setupPresets([defaultPreset]);
    const failedJob = job("failed", { id: "failed-job", error: "Generation failed." });
    const lostJob = job("lost", { id: "lost-job", error: "ComfyUI job was lost." });
    const fetchMock = vi.fn<FetchMock>()
      .mockResolvedValueOnce(jsonResponse(failedJob, 201))
      .mockResolvedValueOnce(jsonResponse(lostJob, 201));
    vi.stubGlobal("fetch", fetchMock);
    installCrypto();
    vi.mocked(randomSeed).mockReturnValue(31);
    const onJobSettled = vi.fn();
    const target = await renderPanel({ onJobSettled });

    await submitForm(target);
    await vi.waitFor(() => {
      expect(onJobSettled).toHaveBeenNthCalledWith(1, failedJob);
    });
    expectNoResultPreview(target);
    expect(target.querySelector('[role="alert"]')).toBeNull();
    expect(target.querySelector('[role="status"]')).toBeNull();

    await submitForm(target);
    await vi.waitFor(() => {
      expect(onJobSettled).toHaveBeenNthCalledWith(2, lostJob);
    });
    expectNoResultPreview(target);
    expect(target.querySelector('[role="alert"]')).toBeNull();
    expect(target.querySelector('[role="status"]')).toBeNull();
  });

  it("running jobs are not reported in the form", async () => {
    setupPresets([defaultPreset]);
    const runningJob = job("running", { inputs: { prompt: "still working" } });
    const fetchMock = vi.fn<FetchMock>().mockResolvedValueOnce(jsonResponse(runningJob, 201));
    vi.stubGlobal("fetch", fetchMock);
    installCrypto();
    vi.mocked(randomSeed).mockReturnValueOnce(31);
    const target = await renderPanel();
    await submitForm(target);

    await vi.waitFor(() => expect(target.textContent).toContain("Queue (1)"));
    expect(target.querySelector('[role="status"]')).toBeNull();
    expectNoResultPreview(target);
  });

  it("a changed reuse prop fills the form and switches seed mode to Fixed", async () => {
    const reusedJob = job("succeeded", {
      id: "reuse-job",
      inputs: {
        prompt: "prop prompt",
        negative_prompt: "prop negative",
        seed: 654321,
        steps: 18,
      },
    });
    const target = await renderPanel();
    await rerenderPanel({ reuse: reusedJob });

    expect(target.querySelector<HTMLTextAreaElement>("#prompt")?.value).toBe(
      "prop prompt",
    );
    expect(
      target.querySelector<HTMLTextAreaElement>("#negative-prompt")?.value,
    ).toBe("prop negative");
    expect(target.querySelector<HTMLInputElement>("#seed")?.value).toBe("654321");
    expect(target.querySelector<HTMLInputElement>("#steps")?.value).toBe("18");
    expect(seedModeInput(target, "fixed").checked).toBe(true);
  });

  it("a new reuse object refills edits; the same reference does not", async () => {
    const reusedJob = job("succeeded", {
      id: "same-job",
      inputs: {
        prompt: "original prompt",
        negative_prompt: "original negative",
        seed: 100,
        steps: 20,
      },
    });
    const target = await renderPanel({ reuse: reusedJob });
    await act(async () => {
      enterValue(target.querySelector<HTMLTextAreaElement>("#prompt")!, "edited prompt");
      enterValue(
        target.querySelector<HTMLTextAreaElement>("#negative-prompt")!,
        "edited negative",
      );
      enterValue(target.querySelector<HTMLInputElement>("#seed")!, "200");
      enterValue(target.querySelector<HTMLInputElement>("#steps")!, "30");
    });

    await rerenderPanel({ reuse: reusedJob });
    expect(target.querySelector<HTMLTextAreaElement>("#prompt")?.value).toBe(
      "edited prompt",
    );
    expect(
      target.querySelector<HTMLTextAreaElement>("#negative-prompt")?.value,
    ).toBe("edited negative");
    expect(target.querySelector<HTMLInputElement>("#seed")?.value).toBe("200");
    expect(target.querySelector<HTMLInputElement>("#steps")?.value).toBe("30");

    const newReuseJob = {
      ...reusedJob,
      inputs: {
        ...reusedJob.inputs,
        prompt: "refreshed prompt",
        negative_prompt: "refreshed negative",
        seed: 300,
        steps: 40,
      },
    };
    await rerenderPanel({ reuse: newReuseJob });

    expect(newReuseJob.id).toBe(reusedJob.id);
    expect(target.querySelector<HTMLTextAreaElement>("#prompt")?.value).toBe(
      "refreshed prompt",
    );
    expect(
      target.querySelector<HTMLTextAreaElement>("#negative-prompt")?.value,
    ).toBe("refreshed negative");
    expect(target.querySelector<HTMLInputElement>("#seed")?.value).toBe("300");
    expect(target.querySelector<HTMLInputElement>("#steps")?.value).toBe("40");
  });

  it("the dice draws a seed, switches to Fixed, and submits the shown value", async () => {
    setupPresets([defaultPreset]);
    vi.mocked(randomSeed).mockReturnValueOnce(43).mockReturnValueOnce(99);
    const fetchMock = vi
      .fn<FetchMock>()
      .mockResolvedValue(jsonResponse(job("succeeded")));
    vi.stubGlobal("fetch", fetchMock);
    installCrypto();

    const target = await renderPanel();
    await act(async () => {
      target.querySelector<HTMLButtonElement>('[aria-label="Randomize seed"]')!.click();
    });

    expect(target.querySelector<HTMLInputElement>("#seed")?.value).toBe("43");
    expect(seedModeInput(target, "fixed").checked).toBe(true);

    await submitForm(target);

    const request = JSON.parse(
      String(fetchMock.mock.calls[0]?.[1]?.body),
    ) as CreateJobRequest;
    expect(request.inputs?.["seed"]).toBe(43);
    expect(randomSeed).toHaveBeenCalledTimes(1);
  });

  it("switching back to Random draws a new value on submit", async () => {
    setupPresets([defaultPreset]);
    vi.mocked(randomSeed).mockReturnValueOnce(971);
    const fetchMock = vi
      .fn<FetchMock>()
      .mockResolvedValue(jsonResponse(job("succeeded")));
    vi.stubGlobal("fetch", fetchMock);
    installCrypto();

    const target = await renderPanel();
    await act(async () => {
      enterValue(target.querySelector<HTMLInputElement>("#seed")!, "123");
    });
    expect(seedModeInput(target, "fixed").checked).toBe(true);
    await chooseSeedMode(target, "random");
    expect(seedModeInput(target, "random").checked).toBe(true);

    await submitForm(target);

    const request = JSON.parse(
      String(fetchMock.mock.calls[0]?.[1]?.body),
    ) as CreateJobRequest;
    expect(target.querySelector<HTMLInputElement>("#seed")?.value).toBe("971");
    expect(request.inputs?.["seed"]).toBe(971);
    expect(randomSeed).toHaveBeenCalledTimes(1);
  });

  it("onJobSettled fires exactly once for succeeded, failed and lost jobs", async () => {
    setupPresets([defaultPreset]);
    vi.useFakeTimers();
    vi.mocked(randomSeed).mockReturnValue(3);
    const terminalJobs = [
      job("succeeded", { id: "settled-success" }),
      job("failed", { id: "settled-failure" }),
      job("lost", { id: "settled-lost" }),
    ];
    const fetchMock = vi.fn<FetchMock>();
    terminalJobs.forEach((terminalJob) => {
      fetchMock
        .mockResolvedValueOnce(
          jsonResponse(job("queued", { id: terminalJob.id })),
        )
        .mockResolvedValueOnce(jsonResponse(terminalJob));
    });
    vi.stubGlobal("fetch", fetchMock);
    installCrypto();
    const onJobSettled = vi.fn();

    const target = await renderPanel({ onJobSettled });
    for (let index = 0; index < terminalJobs.length; index += 1) {
      await submitForm(target);
      expect(onJobSettled).toHaveBeenCalledTimes(index);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(2000);
      });
      expect(onJobSettled).toHaveBeenCalledTimes(index + 1);
      expect(onJobSettled).toHaveBeenLastCalledWith(terminalJobs[index]);
    }

    await act(async () => {
      await vi.advanceTimersByTimeAsync(6000);
    });
    expect(onJobSettled).toHaveBeenCalledTimes(terminalJobs.length);
    expect(fetchMock).toHaveBeenCalledTimes(terminalJobs.length * 2);
  });

  it("onJobSettled fires exactly once when createJob returns an already-failed job", async () => {
    setupPresets([defaultPreset]);
    vi.mocked(randomSeed).mockReturnValueOnce(5);
    const failedJob = job("failed", {
      id: "already-failed",
      error: "Rejected before queueing.",
    });
    const fetchMock = vi
      .fn<FetchMock>()
      .mockResolvedValueOnce(jsonResponse(failedJob));
    vi.stubGlobal("fetch", fetchMock);
    installCrypto();
    const onJobSettled = vi.fn();

    const target = await renderPanel({ onJobSettled });
    await submitForm(target);

    expect(onJobSettled).toHaveBeenCalledTimes(1);
    expect(onJobSettled).toHaveBeenCalledWith(failedJob);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});


const basePreset: Preset = {
  rating: {},
  inpaint: null,
  license: "Test base licence", source_url: "https://example.test/base",
  name: "base-preset", model: "base.safetensors", workflow: "txt2img",
  style_tags: ["base style"], negative_tags: ["base negative"],
  params: { steps: 20, cfg: 7, width: 1024, height: 1024 },
  size: {
    width: { default: 1024, min: 64, max: 2048 },
    height: { default: 1024, min: 64, max: 2048 },
  },
  default: false,
};
const defaultPreset: Preset = {
  rating: {},
  inpaint: null,
  license: "Test anime licence", source_url: "https://example.test/anime",
  name: "style-preset", model: "style-model.safetensors", workflow: "anime",
  style_tags: ["masterpiece", "best quality"], negative_tags: ["low quality"],
  params: { steps: 28, cfg: 5, width: 832, height: 1216, sampler: "euler" },
  size: {
    width: { default: 832, min: 64, max: 2048 },
    height: { default: 1216, min: 64, max: 2048 },
  },
  default: true,
};
const img2imgPreset: Preset = {
  ...defaultPreset,
  img2img: {
    workflow: "anime-img2img",
    denoise: { default: 0.65, min: 0.2, max: 0.9 },
    params: { steps: 28, cfg: 5 },
  },
};
const secondImg2imgPreset: Preset = {
  ...img2imgPreset,
  name: "alternate-style",
  model: "alternate-style.safetensors",
  default: false,
  img2img: {
    workflow: "anime-soft-img2img",
    denoise: { default: 0.4, min: 0.2, max: 0.9 },
    params: { steps: 28, cfg: 5 },
  },
};

function tags(target: HTMLDivElement, id: string): string[] {
  return [...target.querySelector(`#${id}`)!.closest(".mantine-TagsInput-root")!
    .querySelectorAll(".mantine-Pill-label")].map((pill) => pill.textContent ?? "");
}

async function choosePreset(target: HTMLDivElement, name: string): Promise<void> {
  await act(async () => { target.querySelector<HTMLInputElement>("#preset")!.click(); });
  const option = [...document.querySelectorAll<HTMLElement>('[role="option"]')]
    .find((element) => element.textContent?.includes(name));
  expect(option).toBeDefined();
  await act(async () => { option!.click(); });
}

async function openPresetInfo(target: HTMLDivElement): Promise<void> {
  if (document.body.querySelector('[data-testid="preset-info-popover"]') !== null) return;
  const button = target.querySelector<HTMLButtonElement>('[data-testid="preset-info-button"]');
  if (button === null) throw new Error("Expected the preset information button");
  await act(async () => button.click());
  await act(async () => {
    await vi.waitFor(() => expect(document.body.querySelector('[data-testid="preset-info-popover"]')).not.toBeNull());
  });
}

const tagGroupFixtures = [
  {
    id: "tg-style-1",
    name: "Vintage",
    kind: "style",
    category: "art_style",
    group: "", description: "",
    tags: ["retro", "sepia", "grain"],
    created_at: "2026-01-01T00:00:00Z",
    updated_at: "2026-01-01T00:00:00Z",
  },
  {
    id: "tg-style-2",
    name: "Crisp",
    kind: "style",
    category: "quality",
    group: "", description: "",
    tags: ["Sepia", "crisp"],
    created_at: "2026-01-01T00:00:00Z",
    updated_at: "2026-01-01T00:00:00Z",
  },
  {
    id: "tg-neg-1",
    name: "Low Quality",
    kind: "negative",
    category: "quality",
    group: "", description: "",
    tags: ["lowres", "blurry", "artifacts"],
    created_at: "2026-01-01T00:00:00Z",
    updated_at: "2026-01-01T00:00:00Z",
  },
] satisfies Awaited<ReturnType<typeof listTagGroups>>;

const slotGroupFixtures = [
  {
    id: "tg-outfit-1",
    name: "White shirt",
    kind: "style",
    category: "outfit",
    group: "", description: "",
    tags: ["white shirt", "necktie"],
    created_at: "2026-01-01T00:00:00Z",
    updated_at: "2026-01-01T00:00:00Z",
  },
  {
    id: "tg-outfit-2",
    name: "Maid",
    kind: "style",
    category: "outfit",
    group: "", description: "",
    tags: ["maid", "maid headdress"],
    created_at: "2026-01-01T00:00:00Z",
    updated_at: "2026-01-01T00:00:00Z",
  },
  {
    id: "tg-light-1",
    name: "Rim light",
    kind: "style",
    category: "lighting",
    group: "", description: "",
    tags: ["rim light"],
    created_at: "2026-01-01T00:00:00Z",
    updated_at: "2026-01-01T00:00:00Z",
  },
  tagGroupFixtures[2]!,
] satisfies Awaited<ReturnType<typeof listTagGroups>>;

async function chooseTagTarget(value: string): Promise<void> {
  const input = document.body.querySelector<HTMLInputElement>(`[data-testid="tag-target"] input[value="${value}"]`);
  if (input === null) throw new Error(`Expected the ${value} target`);
  await act(async () => { input.click(); });
}

function groupPressed(id: string): string | null | undefined {
  return document.body.querySelector(`[data-testid="tag-group-${id}"]`)?.getAttribute("aria-pressed");
}

/** What a screen reader reads as the control's description: the text of the elements aria-describedby names. */
function describedText(element: Element | null | undefined): string {
  const ids = element?.getAttribute("aria-describedby")?.split(" ") ?? [];
  return ids.map((id) => document.getElementById(id)?.textContent ?? "").join(" ");
}

/** Two selected cards, without queuing any tag group load that the test would never consume. */
async function startWithTwoCards(): Promise<{ target: HTMLDivElement; first: CharacterCard; second: CharacterCard; fetchMock: ReturnType<typeof setupPresets> }> {
  const first = characterCard("char-first", "First", "silver hair");
  const second = characterCard("char-second", "Second", "black hair");
  vi.mocked(listCharacters).mockResolvedValueOnce([first, second]);
  const fetchMock = setupPresets([defaultPreset]);
  const target = await renderPanel();
  await openCharacterDrawer(target);
  await toggleCharacterCard(first.id);
  await toggleCharacterCard(second.id);
  return { target, first, second, fetchMock };
}

async function startWithTwoCharacters(): Promise<{ target: HTMLDivElement; first: CharacterCard; second: CharacterCard; fetchMock: ReturnType<typeof setupPresets> }> {
  const first = characterCard("char-first", "First", "silver hair");
  const second = characterCard("char-second", "Second", "black hair");
  vi.mocked(listCharacters).mockResolvedValueOnce([first, second]);
  vi.mocked(listTagGroups).mockResolvedValueOnce(slotGroupFixtures);
  const fetchMock = setupPresets([defaultPreset]);
  const target = await renderPanel();
  await openCharacterDrawer(target);
  await toggleCharacterCard(first.id);
  await toggleCharacterCard(second.id);
  return { target, first, second, fetchMock };
}

async function openTagGroups(target: HTMLDivElement): Promise<void> {
  const toggle = target.querySelector<HTMLButtonElement>('[data-testid="btn-toggle-tag-groups"]');
  expect(toggle).not.toBeNull();
  await act(async () => {
    toggle?.click();
  });
  await vi.waitFor(() => expect(document.body.querySelector('[data-testid="tag-group-selector"]')).not.toBeNull());
}

async function toggleTagGroup(target: HTMLDivElement, id: string): Promise<void> {
  await vi.waitFor(() => expect(document.body.querySelector(`[data-testid="tag-group-${id}"]`)).not.toBeNull());
  const button = document.body.querySelector<HTMLButtonElement>(`[data-testid="tag-group-${id}"]`);
  await act(async () => {
    button?.click();
  });
}

function characterCard(
  id: string,
  name: string,
  prompt_tags: string,
  overrides: Partial<CharacterCard> = {},
): CharacterCard {
  return {
    id,
    name,
    prompt_tags,
    seed: null,
    preset: null,
    album_id: null,
    created_at: "2026-01-01T00:00:00Z",
    updated_at: "2026-01-01T00:00:00Z",
    ...overrides,
  };
}

async function openCharacterDrawer(target: HTMLDivElement): Promise<void> {
  const add = target.querySelector<HTMLButtonElement>('[data-testid="btn-open-character-drawer"]');
  if (add === null) throw new Error("Expected the Add characters button");
  await act(async () => { add.click(); });
  await vi.waitFor(() => expect(document.body.querySelector('[data-testid="character-drawer"]')).not.toBeNull());
}

async function openCharacterDraftFromPicker(target: HTMLDivElement): Promise<void> {
  // No slot holds a character yet, in either language.
  expect(target.querySelector('[data-testid="character-weight-A"]')).toBeNull();
  expect(target.querySelector('[data-testid="character-chip-remove"]')).toBeNull();
  await openCharacterDrawer(target);
  await openCharacterModalFrom(document.body, '[data-testid="btn-add-draft-character"]');
}

async function closeCharacterDrawer(): Promise<void> {
  const drawer = document.body.querySelector<HTMLElement>('[data-testid="character-drawer"]');
  const close = drawer?.closest('[role="dialog"]')?.querySelector<HTMLButtonElement>('[aria-label="Close"]');
  if (close === null || close === undefined) return;
  await act(async () => { close.click(); });
}

async function openCharacterModalFrom(scope: ParentNode, selector: string): Promise<void> {
  const button = scope.querySelector<HTMLButtonElement>(selector);
  if (button === null) throw new Error(`Expected character modal opener ${selector}`);
  await act(async () => { button.click(); });
  await vi.waitFor(() => expect(document.body.querySelector('[data-testid="character-modal"]')).not.toBeNull());
}

async function toggleCharacterCard(id: string): Promise<void> {
  const toggle = document.body.querySelector<HTMLButtonElement>(`[data-testid="character-toggle-${id}"]`);
  if (toggle === null) throw new Error(`Expected character toggle ${id}`);
  await act(async () => { toggle.click(); });
}

function setupPresets(loaded: Preset[] = [basePreset, defaultPreset]) {
  vi.mocked(getPresets).mockResolvedValue(loaded);
  vi.mocked(randomSeed).mockReturnValue(17);
  installCrypto();
  const fetchMock = vi.fn<FetchMock>().mockResolvedValue(jsonResponse(job("succeeded")));
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

async function expectMissingReferenceToBeMapped(reference: SourceImageReference): Promise<void> {
  const fetchMock = setupPresets([img2imgPreset]);
  fetchMock.mockResolvedValueOnce(jsonResponse({ detail: { errors: ["source image not found"] }, code: "invalid_inputs" }, 422));
  let target: HTMLDivElement;
  if (reference.kind === "image") {
    target = await renderPanel();
    await chooseSourceReference(reference);
  } else {
    target = await renderPanel({ reuse: job("succeeded", {
      id: reference.job_id,
      preset: img2imgPreset.name,
      workflow: img2imgPreset.img2img!.workflow,
      inputs: {
        prompt: "saved", negative_prompt: "", steps: 28, seed: 17, denoise: 0.65,
        source_image: { kind: "upload", sha256: "abc", size: 3, media_type: "image/png" },
      },
    }) });
  }
  await submitForm(target);
  await vi.waitFor(() => {
    expect(target.querySelector('[role="alert"]')?.textContent)
      .toBe("That image is no longer available. Remove it or choose another source image.");
  }, { timeout: 2000 });
  expect(target.querySelector('[alt="Source image preview"]')).not.toBeNull();
  expect(target.querySelector('[role="slider"]')).not.toBeNull();
  await removeSource(target);
  expect(target.querySelector('[alt="Source image preview"]')).toBeNull();
}

async function waitForJobPost(
  fetchMock: ReturnType<typeof setupPresets>,
  count = 1,
): Promise<void> {
  await act(async () => {
    await vi.waitFor(() => {
      const posts = fetchMock.mock.calls.filter(([input, init]) =>
        String(input).endsWith("/jobs") && init?.method === "POST");
      expect(posts).toHaveLength(count);
    }, { timeout: 5000 });
  });
}

async function waitForAlert(target: HTMLDivElement, message: string): Promise<void> {
  await vi.waitFor(() => {
    expect(target.querySelector('[role="alert"]')?.textContent).toBe(message);
  }, { timeout: 5000 });
}

function sentRequest(fetchMock: ReturnType<typeof setupPresets>): CreateJobRequest {
  const request = JSON.parse(String(fetchMock.mock.calls.at(-1)?.[1]?.body)) as CreateJobRequest;
  const { settings: _settings, ...generationRequest } = request;
  return generationRequest;
}

function rawSentRequest(fetchMock: ReturnType<typeof setupPresets>): CreateJobRequest {
  return JSON.parse(String(fetchMock.mock.calls.at(-1)?.[1]?.body)) as CreateJobRequest;
}

function charactersFromSettings(request: CreateJobRequest) {
  return request.settings?.version === 2 ? request.settings.characters : undefined;
}

function installCountingCrypto(): void {
  let count = 0;
  vi.stubGlobal("crypto", { randomUUID: () => `key-${++count}` });
}

function characterModal(): HTMLElement {
  const modal = document.body.querySelector<HTMLElement>('[data-testid="character-modal"]');
  if (modal === null) throw new Error("Expected the character editor");
  return modal;
}

async function clickInModal(testId: string): Promise<void> {
  await vi.waitFor(() => expect(document.body.querySelector(`[data-testid="character-modal"] [data-testid="${testId}"]`)).not.toBeNull());
  const button = characterModal().querySelector<HTMLButtonElement>(`[data-testid="${testId}"]`);
  if (button === null) throw new Error(`Expected ${testId} in the character editor`);
  await act(async () => {
    button.click();
    for (let index = 0; index < 10; index += 1) await Promise.resolve();
  });
}

function uploadData(request: CreateJobRequest): string | undefined {
  return request.source?.kind === "upload" ? request.source.data : undefined;
}

describe("GeneratePanel presets", () => {
  it("preselects the default preset and shows searchable options with model filenames", async () => {
    setupPresets();
    const target = await renderPanel();
    expect(target.querySelector<HTMLInputElement>("#preset")?.value).toBe("style-preset");
    expect(tags(target, "style-tags")).toEqual(defaultPreset.style_tags);
    expect(tags(target, "negative-tags")).toEqual(defaultPreset.negative_tags);
    expect(target.querySelector<HTMLInputElement>("#steps")?.value).toBe("28");
    await act(async () => {
      target.querySelector<HTMLInputElement>("#preset")!.focus();
      target.querySelector<HTMLInputElement>("#preset")!.click();
    });
    expect(document.body.textContent).toContain(defaultPreset.model);
    expect(document.body.textContent).toContain(basePreset.model);
    await act(async () => { enterValue(target.querySelector<HTMLInputElement>("#preset")!, "style-p"); });
    const options = [...document.getElementById(target.querySelector<HTMLInputElement>("#preset")!.getAttribute("aria-controls")!)!.querySelectorAll('[role="option"]')];
    expect(options).toHaveLength(1);
    expect(options[0]?.textContent).toContain(defaultPreset.model);
  });

  it("joins free text before tags and skips empty parts for both prompts", async () => {
    const fetchMock = setupPresets([{ ...defaultPreset, style_tags: ["", "style", ""], negative_tags: ["", "negative", ""] }]);
    const target = await renderPanel();
    await submitForm(target, { prompt: "free prompt", negativePrompt: "free negative" });
    expect(sentRequest(fetchMock).inputs).toMatchObject({ prompt: "free prompt, style", negative_prompt: "free negative, negative" });
    await submitForm(target, { prompt: "", negativePrompt: "" });
    expect(sentRequest(fetchMock).inputs).toMatchObject({ prompt: "style", negative_prompt: "negative" });
  });

  it("changing presets replaces tags and steps while keeping free text and seed", async () => {
    setupPresets();
    const target = await renderPanel();
    await act(async () => {
      enterValue(target.querySelector<HTMLTextAreaElement>("#prompt")!, "my prompt");
      enterValue(target.querySelector<HTMLTextAreaElement>("#negative-prompt")!, "my negative");
      enterValue(target.querySelector<HTMLInputElement>("#seed")!, "91");
      enterValue(target.querySelector<HTMLInputElement>("#steps")!, "42");
    });
    await choosePreset(target, "base-preset");
    expect(tags(target, "style-tags")).toEqual(basePreset.style_tags);
    expect(tags(target, "negative-tags")).toEqual(basePreset.negative_tags);
    expect(target.querySelector<HTMLInputElement>("#steps")?.value).toBe("20");
    expect(target.querySelector<HTMLTextAreaElement>("#prompt")?.value).toBe("my prompt");
    expect(target.querySelector<HTMLTextAreaElement>("#negative-prompt")?.value).toBe("my negative");
    expect(target.querySelector<HTMLInputElement>("#seed")?.value).toBe("91");
  });

  it("submits the selected preset workflow and every param explicitly with edited steps", async () => {
    const fetchMock = setupPresets();
    const target = await renderPanel();
    await act(async () => { enterValue(target.querySelector<HTMLInputElement>("#steps")!, "31"); });
    await submitForm(target, { prompt: "fox", negativePrompt: "blur" });
    expect(sentRequest(fetchMock)).toEqual({
      preset: "style-preset", workflow: "anime",
      inputs: { ...defaultPreset.params, steps: 31, seed: 17, prompt: "fox, masterpiece, best quality", negative_prompt: "blur, low quality" },
    });
  });

  it("presets failing to load leaves an alert and a usable txt2img form", async () => {
    const fetchMock = setupPresets();
    vi.mocked(getPresets).mockRejectedValue(new Error("offline"));
    const target = await renderPanel();
    expect(target.querySelector('[role="alert"]')?.textContent).toContain("Presets unavailable: offline");
    expect(tags(target, "style-tags")).toEqual([]);
    expect(tags(target, "negative-tags")).toEqual([]);
    expect(target.querySelector<HTMLButtonElement>('button[type="submit"]')?.disabled).toBe(false);
    await submitForm(target, { prompt: "fox", negativePrompt: "blur" });
    expect(sentRequest(fetchMock)).toEqual({ workflow: "txt2img", inputs: { prompt: "fox", negative_prompt: "blur", seed: 17, steps: 25 } });
    expect(getPresets).toHaveBeenCalledTimes(1);
  });

  it("gallery reuse selects the recorded preset and clears tags", async () => {
    const fetchMock = setupPresets();
    const recorded = job("succeeded", { preset: "base-preset", workflow: "txt2img", inputs: { prompt: "recorded, base style", negative_prompt: "recorded, base negative", steps: 37, seed: 91, cfg: 9, width: 512, height: 768 } });
    const target = await renderPanel({ reuse: recorded });
    const assertReuse = () => {
      expect(target.querySelector<HTMLInputElement>("#preset")?.value).toBe("base-preset");
      expect(tags(target, "style-tags")).toEqual([]);
      expect(tags(target, "negative-tags")).toEqual([]);
      expect(target.querySelector<HTMLTextAreaElement>("#prompt")?.value).toBe(recorded.inputs.prompt);
      expect(target.querySelector<HTMLTextAreaElement>("#negative-prompt")?.value).toBe(recorded.inputs.negative_prompt);
      expect(target.querySelector<HTMLInputElement>("#steps")?.value).toBe("37");
      expect(target.querySelector<HTMLInputElement>("#seed")?.value).toBe("91");
    };
    await vi.waitFor(assertReuse);
    assertReuse();
    await submitForm(target);
    expect(sentRequest(fetchMock).inputs).toEqual(recorded.inputs);
    await choosePreset(target, "style-preset");
    await rerenderPanel({ reuse: { ...recorded } });
    assertReuse();
    await submitForm(target);
    expect(sentRequest(fetchMock).preset).toBe("base-preset");
    expect(sentRequest(fetchMock).inputs).toEqual(recorded.inputs);
  });

  it("reuse before presets load keeps recorded text and selects only an enabled preset", async () => {
    const fetchMock = setupPresets();
    let resolve!: (value: Preset[]) => void;
    vi.mocked(getPresets).mockReturnValue(new Promise((done) => { resolve = done; }));
    const recorded = job("succeeded", { preset: "base-preset", inputs: { prompt: "saved", negative_prompt: "saved negative", steps: 39, seed: 88, cfg: 4, width: 640, height: 960 } });
    const target = await renderPanel({ reuse: recorded });
    await act(async () => { resolve([basePreset, defaultPreset]); });
    expect(target.querySelector<HTMLInputElement>("#preset")?.value).toBe("base-preset");
    expect(tags(target, "style-tags")).toEqual([]);
    expect(tags(target, "negative-tags")).toEqual([]);
    expect(target.querySelector<HTMLInputElement>("#steps")?.value).toBe("39");
    expect(target.querySelector<HTMLTextAreaElement>("#prompt")?.value).toBe("saved");
    expect(target.querySelector<HTMLTextAreaElement>("#negative-prompt")?.value).toBe("saved negative");
    expect(target.querySelector<HTMLInputElement>("#seed")?.value).toBe("88");
    await submitForm(target);
    expect(sentRequest(fetchMock).inputs).toEqual(recorded.inputs);
    await rerenderPanel({ reuse: { ...recorded, preset: "disabled", workflow: "archived-workflow", inputs: { ...recorded.inputs, cfg: 9 } } });
    expect(target.querySelector<HTMLInputElement>("#preset")?.value).toBe("");
    await submitForm(target);
    expect(sentRequest(fetchMock)).toEqual({ workflow: "archived-workflow", inputs: { ...recorded.inputs, cfg: 9 } });
  });

  it("never resends recorded LoRAs from reuse with the same or a changed preset", async () => {
    const fetchMock = setupPresets();
    const recorded = job("succeeded", {
      preset: "style-preset",
      workflow: "anime",
      inputs: {
        prompt: "saved",
        negative_prompt: "",
        steps: 32,
        seed: 99,
        cfg: 6,
        loras: [{ name: "recorded lora", sha256: "private-hash", strength_model: 0.75, strength_clip: 1.25 }],
      },
    });
    const target = await renderPanel({ reuse: recorded });

    await submitForm(target);
    expect(sentRequest(fetchMock).inputs).not.toHaveProperty("loras");

    await rerenderPanel({ reuse: { ...recorded } });
    await choosePreset(target, "base-preset");
    await submitForm(target);
    expect(sentRequest(fetchMock).inputs).not.toHaveProperty("loras");
  });

  it("disabled img2img reuse refuses submission until a preset is chosen", async () => {
    const fetchMock = setupPresets([img2imgPreset]);
    const recorded = job("succeeded", {
      preset: "disabled-img2img",
      workflow: "anime-img2img",
      inputs: {
        prompt: "saved subject",
        negative_prompt: "saved negative",
        seed: 82,
        steps: 31,
        denoise: 0.4,
        loras: [{ name: "saved lora", strength_model: 0.7, strength_clip: 0.8 }],
        source_image: { kind: "upload", sha256: "abc", size: 3, media_type: "image/png" },
      },
    });
    const target = await renderPanel({ reuse: recorded });

    expect(target.querySelector<HTMLTextAreaElement>("#prompt")?.value).toBe("saved subject");
    expect(target.querySelector<HTMLTextAreaElement>("#negative-prompt")?.value).toBe("saved negative");
    expect(target.querySelector<HTMLInputElement>("#seed")?.value).toBe("82");
    expect(target.querySelector<HTMLInputElement>("#steps")?.value).toBe("31");
    await submitForm(target);
    expect(target.querySelector('[role="alert"]')?.textContent).toBe(
      "This job used an image-to-image preset that is not enabled. Choose a preset to continue.",
    );
    expect(fetchMock).not.toHaveBeenCalled();

    await choosePreset(target, "style-preset");
    await submitForm(target);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(sentRequest(fetchMock)).toMatchObject({
      preset: "style-preset",
      workflow: "anime",
      inputs: {
        prompt: "saved subject, masterpiece, best quality",
        negative_prompt: "saved negative, low quality",
        seed: 82,
      },
    });
    expect(sentRequest(fetchMock).inputs).not.toHaveProperty("loras");
  });

  it("disabled LoRA reuse refuses until an enabled preset is selected", async () => {
    const fetchMock = setupPresets([basePreset]);
    const recorded = job("succeeded", {
      preset: "disabled-lora",
      workflow: "legacy-anime",
      inputs: { prompt: "saved", negative_prompt: "", seed: 82, steps: 31, loras: [{ name: "saved lora", strength_model: 0.7, strength_clip: 0.8 }] },
    });
    const target = await renderPanel({ reuse: recorded });

    await submitForm(target);
    expect(target.querySelector('[role="alert"]')?.textContent).toBe(
      "This job used a preset with LoRAs that is not enabled. Choose a preset to continue.",
    );
    expect(fetchMock).not.toHaveBeenCalled();

    await choosePreset(target, "base-preset");
    expect(target.querySelector('[role="alert"]')).toBeNull();
    await submitForm(target);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(target.querySelector('[role="alert"]')).toBeNull();
    expect(sentRequest(fetchMock).inputs).not.toHaveProperty("loras");
  });

  it("does not refuse disabled reuse when recorded LoRAs are empty or not an array", async () => {
    const fetchMock = setupPresets([basePreset]);
    const recorded = job("succeeded", {
      preset: "disabled-lora",
      workflow: "legacy-anime",
      inputs: { prompt: "saved", negative_prompt: "", seed: 82, steps: 31, loras: [] },
    });
    const target = await renderPanel({ reuse: recorded });

    await submitForm(target);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(target.querySelector('[role="alert"]')).toBeNull();
    expect(sentRequest(fetchMock).inputs).not.toHaveProperty("loras");

    await rerenderPanel({ reuse: { ...recorded, id: "malformed", inputs: { ...recorded.inputs, loras: "not-an-array" } } });
    await submitForm(target);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(target.querySelector('[role="alert"]')).toBeNull();
    expect(sentRequest(fetchMock).inputs).not.toHaveProperty("loras");
  });

  it("disabled txt2img reuse keeps its workflow and omits denoise", async () => {
    const fetchMock = setupPresets([img2imgPreset]);
    const recorded = job("succeeded", {
      preset: "disabled-txt2img",
      workflow: "legacy-anime",
      inputs: {
        prompt: "saved subject",
        negative_prompt: "saved negative",
        seed: 82,
        steps: 31,
        cfg: 6,
        width: 640,
        denoise: 0.4,
      },
    });
    const target = await renderPanel({ reuse: recorded });
    await submitForm(target);

    const request = sentRequest(fetchMock);
    expect(request).toEqual({
      workflow: "legacy-anime",
      inputs: {
        prompt: "saved subject",
        negative_prompt: "saved negative",
        seed: 82,
        steps: 31,
        cfg: 6,
        width: 640,
      },
    });
    expect(request.inputs).not.toHaveProperty("denoise");
    expect(request.inputs).not.toHaveProperty("source_image");
    expect(request).not.toHaveProperty("source");
  });

  it("fallback request filters the recorded source_image, denoise, loras and regions fields", () => {
    expect(fallbackRequestInputs({
      cfg: 6,
      source_image: { kind: "upload", sha256: "abc", size: 3, media_type: "image/png" },
      denoise: 0.4,
      loras: [{ name: "recorded", strength_model: 0.5, strength_clip: 0.6 }],
      regions: { layout: "side_by_side", parts: ["a", "b"] },
    })).toEqual({ cfg: 6 });
  });

  it("reuse restores denoise with presets already loaded", async () => {
    setupPresets([img2imgPreset]);
    const target = await renderPanel();
    const img2imgReuse = job("succeeded", {
      preset: "style-preset",
      workflow: "anime-img2img",
      inputs: { prompt: "source subject", seed: 18, steps: 26, denoise: 0.35 },
    });
    await rerenderPanel({ reuse: img2imgReuse });
    await chooseSourceFile(target, new File(["x"], "source.png", { type: "image/png" }));
    expect(target.querySelector('[role="slider"]')?.getAttribute("aria-valuenow")).toBe("0.35");

    const txt2imgReuse = job("succeeded", {
      preset: "style-preset",
      workflow: "anime",
      inputs: { prompt: "text subject", seed: 19, steps: 27 },
    });
    await rerenderPanel({ reuse: txt2imgReuse });
    expect(target.querySelector('[role="slider"]')).toBeNull();
    await chooseSourceFile(target, new File(["y"], "replacement.png", { type: "image/png" }));
    expect(target.querySelector('[role="slider"]')?.getAttribute("aria-valuenow")).toBe("0.65");
  });

  it("selecting and clearing a preset drops the disabled reuse workflow and params", async () => {
    const fetchMock = setupPresets();
    const recorded = job("succeeded", {
      preset: "disabled",
      workflow: "archived-workflow",
      inputs: {
        prompt: "saved subject",
        negative_prompt: "saved negative",
        seed: 88,
        steps: 39,
        cfg: 9,
        width: 512,
        height: 768,
        sampler: "archived-sampler",
      },
    });
    const target = await renderPanel({ reuse: recorded });
    await submitForm(target);
    expect(sentRequest(fetchMock)).toEqual({
      workflow: recorded.workflow,
      inputs: recorded.inputs,
    });

    await choosePreset(target, "style-preset");
    await submitForm(target);
    expect(sentRequest(fetchMock)).toEqual({
      preset: defaultPreset.name,
      workflow: defaultPreset.workflow,
      inputs: {
        ...defaultPreset.params,
        prompt: "saved subject, masterpiece, best quality",
        negative_prompt: "saved negative, low quality",
        seed: 88,
      },
    });

    // Selecting the current option again clears Mantine Select's value.
    await choosePreset(target, "style-preset");
    expect(target.querySelector<HTMLInputElement>("#preset")?.value).toBe("");
    expect(tags(target, "style-tags")).toEqual([]);
    expect(tags(target, "negative-tags")).toEqual([]);
    await submitForm(target);
    expect(sentRequest(fetchMock)).toEqual({
      workflow: "txt2img",
      inputs: {
        prompt: "saved subject",
        negative_prompt: "saved negative",
        seed: 88,
        steps: 28,
      },
    });
  });

  it("names sampler_name sampler in the reuse caption and lists Denoise once when the img2img params hold it", async () => {
    setupPresets([{
      ...img2imgPreset,
      img2img: { ...img2imgPreset.img2img!, params: { steps: 28, cfg: 5, denoise: 0.5, sampler_name: "dpmpp_2m" } },
    }]);
    const recorded = job("succeeded", {
      id: "caption-img2img",
      preset: "style-preset",
      workflow: "anime-img2img",
      inputs: {
        prompt: "saved", negative_prompt: "", steps: 31, seed: 82, cfg: 8, denoise: 0.4, sampler_name: "euler_a",
        source_image: { kind: "image", job_id: "origin-image", index: 4, sha256: "abc", size: 3, media_type: "image/png" },
      },
    });
    const target = await renderPanel({ reuse: recorded });
    await vi.waitFor(() => expect(target.querySelector('[data-testid="reused-settings-caption"]')).not.toBeNull());
    expect(target.querySelector('[data-testid="reused-settings-caption"]')?.textContent)
      .toBe("Reused settings: CFG 8, sampler euler_a, Denoise 0.4");
  });

  it("reuse on a redefined workflow uses only current preset params", async () => {
    const fetchMock = setupPresets();
    const recorded = job("succeeded", { preset: "style-preset", workflow: "old-anime", inputs: {
      prompt: "saved", negative_prompt: "saved negative", steps: 32, seed: 99,
      cfg: 12, width: 512, height: 512, sampler: "old", obsolete: true,
    } });
    const target = await renderPanel({ reuse: recorded });
    expect(target.textContent).not.toContain("Reused settings:");
    await submitForm(target);
    expect(sentRequest(fetchMock)).toEqual({ preset: "style-preset", workflow: "anime", inputs: {
      ...defaultPreset.params, prompt: "saved", negative_prompt: "saved negative", steps: 32, seed: 99,
    } });
  });

  it("reuse overrides only preset keys and caption disappears on selecting or clearing", async () => {
    const fetchMock = setupPresets();
    const recorded = job("succeeded", { preset: "style-preset", workflow: "anime", inputs: {
      prompt: "saved", negative_prompt: "", steps: 32, seed: 99,
      cfg: 6, width: 640, height: 960, obsolete: true,
    } });
    const target = await renderPanel({ reuse: recorded });
    const caption = [...target.querySelectorAll("p")].find((node) => node.textContent?.startsWith("Reused settings:"));
    expect(caption?.textContent).toBe("Reused settings: CFG 6, width 640, height 960");
    // The caption belongs to Output, after the Content level, and stays out of the Model row above Prompt.
    expect(caption?.closest('[data-testid="output-block"]')).not.toBeNull();
    expect(target.querySelector('[data-testid="output-model"]')?.contains(caption ?? null)).toBe(false);
    expect(caption?.parentElement?.className).toContain("generate-panel__output-content");
    await openPresetInfo(target);
    expect(document.body.querySelector('[data-testid="preset-info-popover"]')?.textContent).toContain(`Model licence: ${defaultPreset.license}`);
    await submitForm(target);
    expect(sentRequest(fetchMock).inputs).toEqual({ ...defaultPreset.params,
      prompt: "saved", negative_prompt: "", steps: 32, seed: 99, cfg: 6, width: 640, height: 960,
    });
    await choosePreset(target, "base-preset");
    expect(target.textContent).not.toContain("Reused settings:");
    await submitForm(target);
    expect(sentRequest(fetchMock).inputs?.cfg).toBe(7);
    await rerenderPanel({ reuse: { ...recorded } });
    expect(target.textContent).toContain("Reused settings:");
    await choosePreset(target, "style-preset");
    expect(target.textContent).not.toContain("Reused settings:");
    await submitForm(target);
    expect(sentRequest(fetchMock)).toEqual({ workflow: "txt2img", inputs: {
      prompt: "saved", negative_prompt: "", steps: 32, seed: 99,
    } });
  });

  it("shows the reused LoRA caption when the selected preset's ordered strengths differ", async () => {
    const currentLoras = [
      { name: "detail", strength_model: 0.75, strength_clip: 1.25, license: "CC-BY", source_url: "https://example.test/detail" },
      { name: "style", strength_model: 0.5, strength_clip: 0.6, license: "OpenRAIL", source_url: "https://example.test/style" },
    ];
    setupPresets([basePreset, { ...defaultPreset, loras: currentLoras }]);
    const matching = job("succeeded", {
      preset: "style-preset",
      workflow: "anime",
      inputs: { prompt: "saved", steps: 28, seed: 99, cfg: 5, loras: currentLoras },
    });
    const target = await renderPanel({ reuse: matching });
    expect(target.textContent).not.toContain("This job used different LoRAs than the selected preset has now.");

    const changedStrength = job("succeeded", {
      ...matching,
      inputs: {
        ...matching.inputs,
        loras: [
          { name: "detail", strength_model: 0.7, strength_clip: 1.25 },
          { name: "style", strength_model: 0.5, strength_clip: 0.6 },
        ],
      },
    });
    await rerenderPanel({ reuse: changedStrength });
    expect(target.textContent).toContain("This job used different LoRAs than the selected preset has now.");

    await rerenderPanel({ reuse: { ...matching, inputs: { ...matching.inputs, loras: [...currentLoras].reverse() } } });
    expect(target.textContent).toContain("This job used different LoRAs than the selected preset has now.");

    await rerenderPanel({ reuse: { ...matching, inputs: { ...matching.inputs, loras: [] } } });
    expect(target.textContent).toContain("This job used different LoRAs than the selected preset has now.");

    await choosePreset(target, "base-preset");
    expect(target.textContent).not.toContain("This job used different LoRAs than the selected preset has now.");
  });

  it("does not show the differing-LoRAs caption while presets are pending and no preset is selected", async () => {
    let resolve!: (value: Preset[]) => void;
    vi.mocked(getPresets).mockReturnValue(new Promise((done) => { resolve = done; }));
    const recorded = job("succeeded", {
      preset: "disabled-lora",
      inputs: { loras: [{ name: "saved", strength_model: 0.7, strength_clip: 0.8 }] },
    });
    const target = await renderPanel({ reuse: recorded });

    expect(target.querySelector<HTMLInputElement>("#preset")?.value).toBe("");
    expect(target.textContent).not.toContain("This job used different LoRAs than the selected preset has now.");
    await act(async () => { resolve([basePreset]); });
  });

  it("does not show the differing-LoRAs caption without a reused job", async () => {
    setupPresets([{ ...defaultPreset, loras: [{ name: "detail", strength_model: 0.75, strength_clip: 1.25, license: "CC-BY", source_url: "https://example.test/detail" }] }]);
    const target = await renderPanel();
    expect(target.textContent).not.toContain("This job used different LoRAs than the selected preset has now.");
  });

  it("retry loads the default preset and clears the alert", async () => {
    const fetchMock = setupPresets();
    vi.mocked(getPresets).mockRejectedValueOnce(new Error("offline"));
    const target = await renderPanel();
    await act(async () => { [...target.querySelectorAll("button")].find((button) => button.textContent === "Retry")!.click(); });
    expect(getPresets).toHaveBeenCalledTimes(2);
    expect(target.querySelector('[role="alert"]')).toBeNull();
    expect(target.querySelector<HTMLInputElement>("#preset")?.value).toBe("style-preset");
    expect(target.querySelector<HTMLInputElement>("#steps")?.value).toBe("28");
    expect(tags(target, "style-tags")).toEqual(defaultPreset.style_tags);
    await submitForm(target);
    expect(sentRequest(fetchMock).preset).toBe("style-preset");
  });

  it("retry preserves steps edited during the outage and while retry is loading", async () => {
    setupPresets();
    let resolve!: (value: Preset[]) => void;
    vi.mocked(getPresets).mockRejectedValueOnce(new Error("offline"))
      .mockReturnValueOnce(new Promise((done) => { resolve = done; }));
    const target = await renderPanel();
    await act(async () => { enterValue(target.querySelector<HTMLInputElement>("#steps")!, "41"); });
    await act(async () => { [...target.querySelectorAll("button")].find((button) => button.textContent === "Retry")!.click(); });
    expect(target.querySelector<HTMLInputElement>("#steps")?.value).toBe("41");
    await act(async () => { enterValue(target.querySelector<HTMLInputElement>("#steps")!, "43"); });
    await act(async () => { resolve([basePreset, defaultPreset]); });
    expect(target.querySelector<HTMLInputElement>("#preset")?.value).toBe("style-preset");
    expect(target.querySelector<HTMLInputElement>("#steps")?.value).toBe("43");
  });

  it("retry preserves a reused preset and its recorded settings", async () => {
    const fetchMock = setupPresets();
    vi.mocked(getPresets).mockRejectedValueOnce(new Error("offline"));
    const recorded = job("succeeded", { preset: "base-preset", inputs: {
      prompt: "saved", negative_prompt: "saved negative", steps: 39, seed: 88, cfg: 4, width: 640, height: 960,
    } });
    const target = await renderPanel();
    await rerenderPanel({ reuse: recorded });
    await act(async () => { [...target.querySelectorAll("button")].find((button) => button.textContent === "Retry")!.click(); });
    expect(target.querySelector<HTMLInputElement>("#preset")?.value).toBe("base-preset");
    expect(tags(target, "style-tags")).toEqual([]);
    expect(target.querySelector<HTMLInputElement>("#steps")?.value).toBe("39");
    expect(target.textContent).toContain("Reused settings: CFG 4");
    await submitForm(target);
    expect(sentRequest(fetchMock).inputs).toEqual(recorded.inputs);
  });

  it("tags allow free entry and suggest only the selected presets removed tags", async () => {
    const fetchMock = setupPresets();
    const target = await renderPanel();
    for (const id of ["style-tags", "negative-tags"]) {
      const toggleTestId = id === "style-tags" ? "toggle-style-tags" : "toggle-negative-block";
      await act(async () => target.querySelector<HTMLButtonElement>(`[data-testid="${toggleTestId}"]`)?.click());
      const input = target.querySelector<HTMLInputElement>(`#${id}`)!;
      const root = input.closest(".mantine-TagsInput-root")!;
      await act(async () => { root.querySelector<HTMLButtonElement>("button")!.click(); });
      await act(async () => { input.click(); input.focus(); });
      await act(async () => {
        input.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", code: "ArrowDown", bubbles: true }));
      });
      await act(async () => {
        await vi.waitFor(() => expect(input.getAttribute("aria-controls")).not.toBeNull());
      });
      const listbox = document.getElementById(input.getAttribute("aria-controls")!);
      const options = [...listbox!.querySelectorAll<HTMLElement>('[role="option"]')];
      const removed = id === "style-tags" ? "masterpiece" : "low quality";
      expect(options.map((option) => option.textContent)).toContain(removed);
      expect(options.some((option) => option.textContent?.includes("base"))).toBe(false);
      await act(async () => { options.find((option) => option.textContent === removed)!.click(); });
      await act(async () => input.focus());
      await act(async () => { enterValue(input, "custom tag"); });
      await act(async () => { input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", code: "Enter", bubbles: true })); });
      expect(tags(target, id)).toContain("custom tag");
      expect(tags(target, id)).toContain(removed);
    }
    await submitForm(target);
    expect(sentRequest(fetchMock).inputs?.prompt).toContain("custom tag");
    expect(sentRequest(fetchMock).inputs?.negative_prompt).toContain("custom tag");
  });
});

describe("GeneratePanel size control", () => {
  it("starts from the preset size and resets it when the preset changes", async () => {
    setupPresets();
    const target = await renderPanel();
    expect(target.querySelector('[data-testid="size-readout"]')?.textContent)
      .toBe("832 × 1216 · 1.0 MP");
    await choosePreset(target, "base-preset");
    expect(target.querySelector('[data-testid="size-readout"]')?.textContent)
      .toBe("1024 × 1024 · 1.0 MP");
  });

  it("applies a pressed chip to the readout and submitted dimensions", async () => {
    const fetchMock = setupPresets();
    const target = await renderPanel();
    const square = target.querySelector<HTMLButtonElement>('[data-testid="size-chip"][data-aspect="1:1"]');
    expect(square).not.toBeNull();
    await act(async () => { square?.click(); });
    expect(square?.getAttribute("aria-pressed")).toBe("true");
    expect(target.querySelector('[data-testid="size-readout"]')?.textContent)
      .toBe("1024 × 1024 · 1.0 MP");
    await submitForm(target);
    expect(sentRequest(fetchMock).inputs).toMatchObject({ width: 1024, height: 1024 });
    expect(target.querySelector('[aria-label="Orientation"]')).toBeNull();
  });

  it("swaps the selected chip dimensions with the orientation switch", async () => {
    setupPresets();
    const target = await renderPanel();
    const landscape = target.querySelector<HTMLInputElement>('[aria-label="Orientation"] input[value="landscape"]');
    expect(landscape).not.toBeNull();
    await act(async () => { landscape?.click(); });
    expect(target.querySelector('[data-testid="size-readout"]')?.textContent)
      .toBe("1216 × 832 · 1.0 MP");
    expect(target.querySelector('[data-testid="size-chip"][data-aspect="3:2"]')?.getAttribute("aria-pressed"))
      .toBe("true");
  });

  it("keeps custom valid dimensions unpressed when no chip matches", async () => {
    setupPresets();
    const target = await renderPanel();
    await act(async () => { target.querySelector<HTMLButtonElement>('[data-testid="toggle-custom-size"]')?.click(); });
    const width = target.querySelector<HTMLInputElement>('input[data-testid="size-width"]');
    const height = target.querySelector<HTMLInputElement>('input[data-testid="size-height"]');
    expect(width).not.toBeNull();
    expect(height).not.toBeNull();
    await act(async () => {
      enterValue(width!, "800");
      enterValue(height!, "1200");
    });
    expect(target.querySelector('[data-testid="size-readout"]')?.textContent)
      .toBe("800 × 1200 · 1.0 MP");
    expect([...target.querySelectorAll('[data-testid="size-chip"]')]
      .every((chip) => chip.getAttribute("aria-pressed") === "false")).toBe(true);
  });

  it("shows field and footer errors and disables Generate for invalid dimensions", async () => {
    setupPresets();
    const target = await renderPanel();
    await act(async () => { target.querySelector<HTMLButtonElement>('[data-testid="toggle-custom-size"]')?.click(); });
    const width = target.querySelector<HTMLInputElement>('input[data-testid="size-width"]')!;
    const height = target.querySelector<HTMLInputElement>('input[data-testid="size-height"]')!;
    await act(async () => { enterValue(width, "834"); });
    expect(width.closest(".mantine-InputWrapper-root")?.textContent).toContain("Width must be a multiple of 8.");
    expect(target.querySelector('[data-testid="generate-disabled-reason"]')?.textContent)
      .toBe("Width must be a multiple of 8.");
    expect(target.querySelector<HTMLButtonElement>('button[type="submit"]')?.disabled).toBe(true);
    await act(async () => {
      enterValue(width, "832");
      enterValue(height, "2056");
    });
    expect(height.closest(".mantine-InputWrapper-root")?.textContent).toContain("Height must be at most 2048.");
    expect(target.querySelector('[data-testid="generate-disabled-reason"]')?.textContent)
      .toBe("Height must be at most 2048.");
    expect(target.querySelector<HTMLButtonElement>('button[type="submit"]')?.disabled).toBe(true);
  });

  it("warns only beyond the exact half and 1.6x native pixel area", async () => {
    const nativePreset: Preset = {
      ...defaultPreset,
      params: { ...defaultPreset.params, width: 1000, height: 1024 },
      size: {
        width: { default: 1000, min: 64, max: 2048 },
        height: { default: 1024, min: 64, max: 2048 },
      },
    };
    setupPresets([nativePreset]);
    const target = await renderPanel();
    await act(async () => { target.querySelector<HTMLButtonElement>('[data-testid="toggle-custom-size"]')?.click(); });
    const width = target.querySelector<HTMLInputElement>('input[data-testid="size-width"]')!;
    const height = target.querySelector<HTMLInputElement>('input[data-testid="size-height"]')!;
    const warning = () => target.querySelector('[data-testid="size-warning"]')?.textContent ?? null;
    const generate = () => target.querySelector<HTMLButtonElement>('button[type="submit"]')!;

    await act(async () => {
      enterValue(width, "800");
      enterValue(height, "2048");
    });
    expect(warning()).toBeNull();
    expect(generate().disabled).toBe(false);

    await act(async () => { enterValue(width, "808"); });
    expect(warning()).toBe("This is far from the model's native size (1000 × 1024); quality can drop.");
    expect(generate().disabled).toBe(false);

    await act(async () => {
      enterValue(width, "512");
      enterValue(height, "1000");
    });
    expect(warning()).toBeNull();
    expect(generate().disabled).toBe(false);

    await act(async () => { enterValue(width, "504"); });
    expect(warning()).toBe("This is far from the model's native size (1000 × 1024); quality can drop.");
    expect(generate().disabled).toBe(false);
  });

  it("shows the multiple-of-8 error for 1004 and accepts 1008", async () => {
    setupPresets();
    const target = await renderPanel();
    await act(async () => { target.querySelector<HTMLButtonElement>('[data-testid="toggle-custom-size"]')?.click(); });
    const width = target.querySelector<HTMLInputElement>('input[data-testid="size-width"]')!;

    await act(async () => { enterValue(width, "1004"); });
    expect(width.closest(".mantine-InputWrapper-root")?.textContent).toContain("Width must be a multiple of 8.");
    expect(target.querySelector('[data-testid="generate-disabled-reason"]')?.textContent)
      .toBe("Width must be a multiple of 8.");
    expect(target.querySelector<HTMLButtonElement>('button[type="submit"]')?.disabled).toBe(true);

    await act(async () => { enterValue(width, "1008"); });
    expect(width.closest(".mantine-InputWrapper-root")?.textContent).not.toContain("multiple of 8");
    expect(target.querySelector('[data-testid="generate-disabled-reason"]')).toBeNull();
    expect(target.querySelector<HTMLButtonElement>('button[type="submit"]')?.disabled).toBe(false);
  });

  it("refuses a dispatched form submit while txt2img size is invalid", async () => {
    const fetchMock = setupPresets([defaultPreset]);
    const target = await renderPanel();
    await act(async () => { target.querySelector<HTMLButtonElement>('[data-testid="toggle-custom-size"]')?.click(); });
    const width = target.querySelector<HTMLInputElement>('input[data-testid="size-width"]')!;
    await act(async () => { enterValue(width, "1004"); });

    expect(target.querySelector('[data-testid="generate-disabled-reason"]')?.textContent)
      .toBe("Width must be a multiple of 8.");
    await submitForm(target);
    expect(fetchMock.mock.calls.filter(([input, init]) =>
      String(input).endsWith("/jobs") && init?.method === "POST")).toHaveLength(0);
    expect(target.querySelector('[data-testid="generate-disabled-reason"]')?.textContent)
      .toBe("Width must be a multiple of 8.");
  });

  it("submits a source image despite a stale invalid txt2img size", async () => {
    const fetchMock = setupPresets([img2imgPreset]);
    const target = await renderPanel();
    await act(async () => { target.querySelector<HTMLButtonElement>('[data-testid="toggle-custom-size"]')?.click(); });
    const width = target.querySelector<HTMLInputElement>('input[data-testid="size-width"]')!;
    await act(async () => { enterValue(width, "1004"); });
    expect(target.querySelector('[data-testid="generate-disabled-reason"]')?.textContent)
      .toBe("Width must be a multiple of 8.");

    await chooseSourceFile(target, new File(["source"], "source.png", { type: "image/png" }));
    expect(target.querySelector('[data-testid="size-source-note"]')?.textContent)
      .toBe("Size follows the source image.");
    expect(target.querySelector('[data-testid="generate-disabled-reason"]')).toBeNull();
    await submitForm(target);
    await waitForJobPost(fetchMock);

    const request = sentRequest(fetchMock);
    expect(request.workflow).toBe("anime-img2img");
    expect(request.source?.kind).toBe("upload");
    expect(request.inputs).not.toHaveProperty("width");
    expect(request.inputs).not.toHaveProperty("height");
  });

  it("warns above and below the native area without blocking Generate", async () => {
    setupPresets();
    const target = await renderPanel();
    await act(async () => { target.querySelector<HTMLButtonElement>('[data-testid="toggle-custom-size"]')?.click(); });
    const width = target.querySelector<HTMLInputElement>('input[data-testid="size-width"]')!;
    const height = target.querySelector<HTMLInputElement>('input[data-testid="size-height"]')!;
    await act(async () => {
      enterValue(width, "2048");
      enterValue(height, "2048");
    });
    expect(target.querySelector('[data-testid="size-warning"]')?.textContent)
      .toContain("This is far from the model's native size (832 × 1216); quality can drop.");
    expect(target.querySelector<HTMLButtonElement>('button[type="submit"]')?.disabled).toBe(false);
    await act(async () => {
      enterValue(width, "256");
      enterValue(height, "256");
    });
    expect(target.querySelector('[data-testid="size-warning"]')).not.toBeNull();
    expect(target.querySelector<HTMLButtonElement>('button[type="submit"]')?.disabled).toBe(false);
  });

  it("disables the size control for a source image and restores it when removed", async () => {
    setupPresets([img2imgPreset]);
    const target = await renderPanel();
    await chooseSourceFile(target, new File(["abc"], "source.png", { type: "image/png" }));
    expect(target.querySelector('[data-testid="size-source-note"]')?.textContent)
      .toBe("Size follows the source image.");
    expect(target.querySelector<HTMLButtonElement>('[data-testid="size-chip"]')?.disabled).toBe(true);
    await removeSource(target);
    expect(target.querySelector('[data-testid="size-source-note"]')).toBeNull();
    expect(target.querySelector<HTMLButtonElement>('[data-testid="size-chip"]')?.disabled).toBe(false);
  });

  it("restores a reused size with its matching chip and keeps the default when dimensions are absent", async () => {
    setupPresets([defaultPreset]);
    const recorded = job("succeeded", {
      preset: "style-preset",
      workflow: "anime",
      inputs: { prompt: "saved", negative_prompt: "", steps: 28, seed: 17, width: 1024, height: 1024 },
    });
    const target = await renderPanel({ reuse: recorded });
    await vi.waitFor(() => {
      expect(target.querySelector('[data-testid="size-readout"]')?.textContent)
        .toBe("1024 × 1024 · 1.0 MP");
    });
    expect(target.querySelector('[data-testid="size-chip"][data-aspect="1:1"]')?.getAttribute("aria-pressed"))
      .toBe("true");

    await rerenderPanel({ reuse: job("succeeded", {
      preset: "style-preset",
      workflow: "anime",
      inputs: { prompt: "saved", negative_prompt: "", steps: 28, seed: 17 },
    }) });
    expect(target.querySelector('[data-testid="size-readout"]')?.textContent)
      .toBe("832 × 1216 · 1.0 MP");
  });

  it("restores a reused custom size with no pressed chip", async () => {
    setupPresets([defaultPreset]);
    const target = await renderPanel({ reuse: job("succeeded", {
      preset: "style-preset",
      workflow: "anime",
      inputs: { prompt: "saved", negative_prompt: "", steps: 28, seed: 17, width: 800, height: 1200 },
    }) });
    await vi.waitFor(() => {
      expect(target.querySelector('[data-testid="size-readout"]')?.textContent)
        .toBe("800 × 1200 · 1.0 MP");
    });
    expect([...target.querySelectorAll('[data-testid="size-chip"]')]
      .every((chip) => chip.getAttribute("aria-pressed") === "false")).toBe(true);
  });

  it("hides a null size and omits width and height from its request", async () => {
    const fetchMock = setupPresets([{ ...defaultPreset, size: null }]);
    const target = await renderPanel();
    expect(target.querySelector('[data-testid="size-control"]')).toBeNull();
    await submitForm(target);
    expect(sentRequest(fetchMock).inputs).not.toHaveProperty("width");
    expect(sentRequest(fetchMock).inputs).not.toHaveProperty("height");
  });
});
describe("GeneratePanel img2img", () => {
  it("shows image input only for a selected preset with img2img", async () => {
    setupPresets([basePreset, img2imgPreset]);
    const target = await renderPanel();
    expect(target.querySelector("#source-image")).not.toBeNull();

    await choosePreset(target, "base-preset");
    expect(target.querySelector("#source-image")).toBeNull();
    await openPresetInfo(target);
    expect(document.body.textContent).toContain("This model has no image input");

    await choosePreset(target, "base-preset");
    expect(target.querySelector("#source-image")).toBeNull();
    expect(document.body.textContent).not.toContain("This model has no image input");
  });

  it("submits img2img workflow with bare base64 and no width or height", async () => {
    const fetchMock = setupPresets([img2imgPreset]);
    const target = await renderPanel();
    await chooseSourceFile(target, new File(["abc"], "source.png", { type: "image/png" }));

    expect(target.textContent).toContain("Output size follows the source image.");
    await submitForm(target, { prompt: "fox", negativePrompt: "blur" });
    await waitForJobPost(fetchMock);

    const request = sentRequest(fetchMock);
    expect(request).toEqual({
      preset: "style-preset",
      workflow: "anime-img2img",
      inputs: {
        steps: 28,
        cfg: 5,
        prompt: "fox, masterpiece, best quality",
        negative_prompt: "blur, low quality",
        seed: 17,
        denoise: 0.65,
      },
      source: { kind: "upload", data: "YWJj" },
    });
    expect(uploadData(request)).not.toContain("data:");
  });

  it("keeps txt2img request free of source-only keys when no file is selected", async () => {
    const fetchMock = setupPresets([img2imgPreset]);
    const target = await renderPanel();
    await submitForm(target, { prompt: "fox", negativePrompt: "blur" });

    const request = sentRequest(fetchMock);
    expect(request.workflow).toBe("anime");
    expect(request.inputs).not.toHaveProperty("denoise");
    expect(request.inputs).not.toHaveProperty("source_image");
    expect(request).not.toHaveProperty("source");
  });

  it("does not carry txt2img dimensions into an img2img upload after reuse", async () => {
    const fetchMock = setupPresets([img2imgPreset]);
    const recorded = job("succeeded", {
      preset: "style-preset",
      workflow: "anime",
      inputs: {
        prompt: "saved subject",
        negative_prompt: "saved negative",
        steps: 32,
        seed: 82,
        cfg: 9,
        width: 640,
        height: 960,
      },
    });
    const target = await renderPanel({ reuse: recorded });
    await chooseSourceFile(target, new File(["x"], "new-source.png", { type: "image/png" }));
    await submitForm(target);
    await waitForJobPost(fetchMock);

    const request = sentRequest(fetchMock);
    expect(request.workflow).toBe("anime-img2img");
    expect(request.inputs).not.toHaveProperty("width");
    expect(request.inputs).not.toHaveProperty("height");
    expect(request.inputs?.["cfg"]).toBe(5);
  });

  it("hides denoise without a source and uses the preset default and bounds with one", async () => {
    setupPresets([img2imgPreset]);
    const target = await renderPanel();
    expect(target.querySelector('[aria-label="Denoise"]')).toBeNull();

    await chooseSourceFile(target, new File(["x"], "source.webp", { type: "image/webp" }));
    const slider = target.querySelector('[role="slider"]');
    expect(slider?.getAttribute("aria-valuemin")).toBe("0.2");
    expect(slider?.getAttribute("aria-valuemax")).toBe("0.9");
    expect(slider?.getAttribute("aria-valuenow")).toBe("0.65");
    await act(async () => {
      (slider as HTMLElement).focus();
      slider?.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }));
    });
    expect(target.querySelector('[role="slider"]')?.getAttribute("aria-valuenow")).toBe("0.7");
    expect(target.querySelector<HTMLInputElement>("#source-image")?.accept).toBe(
      "image/png,image/jpeg,image/webp",
    );
  });

  it("changing img2img presets resets denoise to the new default and drops the file", async () => {
    setupPresets([img2imgPreset, secondImg2imgPreset]);
    const target = await renderPanel();
    await chooseSourceFile(target, new File(["x"], "first.png", { type: "image/png" }));
    const slider = target.querySelector<HTMLElement>('[role="slider"]')!;
    expect(slider.getAttribute("aria-valuenow")).toBe("0.65");
    await act(async () => {
      slider.focus();
      slider.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }));
    });
    expect(target.querySelector('[role="slider"]')?.getAttribute("aria-valuenow")).toBe("0.7");

    await choosePreset(target, "alternate-style");
    expect(target.querySelector('[alt="Chosen source image"]')).toBeNull();
    expect(target.querySelector('[role="slider"]')).toBeNull();
    await chooseSourceFile(target, new File(["y"], "second.png", { type: "image/png" }));
    expect(target.querySelector('[role="slider"]')?.getAttribute("aria-valuenow")).toBe("0.4");
  });

  it("ignores a held source after its preset loses img2img", () => {
    const file = new File(["x"], "stale.png", { type: "image/png" });
    const upload: SourceImageValue = { kind: "upload", file };
    const reference: SourceImageValue = { kind: "image", job_id: "origin", index: 2 };
    expect(sourceForPreset(upload, img2imgPreset)).toBe(upload);
    expect(sourceForPreset(reference, img2imgPreset)).toBe(reference);
    expect(sourceForPreset(reference, { ...basePreset, img2img: undefined })).toBeNull();
  });

  it("rejects a source larger than 8 MiB without keeping it", async () => {
    setupPresets([img2imgPreset]);
    const target = await renderPanel();
    const file = new File(["x"], "large.png", { type: "image/png" });
    Object.defineProperty(file, "size", { configurable: true, value: 8 * 1024 * 1024 + 1 });
    await chooseSourceFile(target, file);

    expect(target.textContent).toContain("Source image must be at most 8 MiB.");
    expect(target.querySelector('[aria-label="Denoise"]')).toBeNull();
    expect(target.querySelector('[alt="Chosen source image"]')).toBeNull();
  });

  it("accepts a source exactly 8 MiB", async () => {
    setupPresets([img2imgPreset]);
    const target = await renderPanel();
    const file = new File(["x"], "limit.png", { type: "image/png" });
    Object.defineProperty(file, "size", { configurable: true, value: 8 * 1024 * 1024 });
    await chooseSourceFile(target, file);

    expect(target.querySelector('[aria-label="Denoise"]')).not.toBeNull();
    expect(target.querySelector('[role="alert"]')).toBeNull();
  });

  it("rejects GIF sources without keeping them", async () => {
    setupPresets([img2imgPreset]);
    const target = await renderPanel();
    await chooseSourceFile(target, new File(["gif"], "animated.gif", { type: "image/gif" }));

    expect(target.textContent).toContain("Source image must be PNG, JPEG or WebP.");
    expect(target.querySelector('[aria-label="Denoise"]')).toBeNull();
    expect(target.querySelector('[alt="Chosen source image"]')).toBeNull();
  });

  it("drops a source when changing to a preset without img2img", async () => {
    setupPresets([basePreset, img2imgPreset]);
    const target = await renderPanel();
    await chooseSourceFile(target, new File(["x"], "source.jpg", { type: "image/jpeg" }));
    expect(target.querySelector('[aria-label="Denoise"]')).not.toBeNull();

    await choosePreset(target, "base-preset");
    await openPresetInfo(target);
    expect(document.body.textContent).toContain("This model has no image input");
    expect(target.querySelector("#source-image")).toBeNull();
    expect(target.querySelector('[aria-label="Denoise"]')).toBeNull();

    await choosePreset(target, "style-preset");
    expect(target.querySelector("#source-image")).not.toBeNull();
    expect(target.querySelector('[alt="Chosen source image"]')).toBeNull();
  });

  it("drops a source and hides the section when clearing the preset", async () => {
    setupPresets([img2imgPreset]);
    const target = await renderPanel();
    await chooseSourceFile(target, new File(["x"], "source.png", { type: "image/png" }));

    await choosePreset(target, "style-preset");
    expect(target.querySelector<HTMLInputElement>("#preset")?.value).toBe("");
    expect(target.querySelector("#source-image")).toBeNull();
    expect(target.textContent).not.toContain("Source image");

    await choosePreset(target, "style-preset");
    expect(target.querySelector("#source-image")).not.toBeNull();
    expect(target.querySelector('[alt="Chosen source image"]')).toBeNull();
  });

  it("reuses img2img settings and submits its stored source by reference", async () => {
    const fetchMock = setupPresets([img2imgPreset]);
    const readSource = vi.spyOn(FileReader.prototype, "readAsDataURL");
    const recorded = job("succeeded", {
      id: "earlier-img2img",
      preset: "style-preset",
      workflow: "anime-img2img",
      inputs: {
        prompt: "saved subject", negative_prompt: "saved negative", steps: 31,
        seed: 82, cfg: 8, denoise: 0.4,
        source_image: { kind: "image", job_id: "origin-image", index: 4, sha256: "abc", size: 3, media_type: "image/png" },
      },
    });
    const target = await renderPanel({ reuse: recorded });
    expect(target.querySelector<HTMLInputElement>("#seed")?.value).toBe("82");
    expect(target.querySelector<HTMLInputElement>("#steps")?.value).toBe("31");
    expect(target.querySelector<HTMLImageElement>('[alt="Source image preview"]')?.getAttribute("src")).toBe(sourceUrl(recorded.id));
    expect(target.querySelector('[role="slider"]')?.getAttribute("aria-valuenow")).toBe("0.4");
    expect(target.textContent).toContain("Denoise 0.4");

    await submitForm(target);
    await waitForJobPost(fetchMock);
    expect(sentRequest(fetchMock)).toEqual({
      preset: "style-preset",
      workflow: "anime-img2img",
      inputs: { steps: 31, cfg: 8, prompt: "saved subject", negative_prompt: "saved negative", seed: 82, denoise: 0.4 },
      source: { kind: "source", job_id: recorded.id },
    });
    expect(readSource).not.toHaveBeenCalled();

    const txt2imgReuse = job("succeeded", {
      preset: "style-preset", workflow: "anime",
      inputs: { prompt: "text subject", seed: 19, steps: 27,
        source_image: { kind: "image", job_id: "older-source", index: 1, sha256: "def", size: 3, media_type: "image/png" } },
    });
    await rerenderPanel({ reuse: txt2imgReuse });
    expect(target.querySelector('[alt="Source image preview"]')).toBeNull();
    expect(target.querySelector('[role="slider"]')).toBeNull();
    expect(target.textContent).not.toContain("Denoise 0.4");
    await chooseSourceFile(target, new File(["y"], "new-source.png", { type: "image/png" }));
    expect(target.querySelector('[role="slider"]')?.getAttribute("aria-valuenow")).toBe("0.65");
  });

  it("restores an img2img source when reuse arrives before a matching preset", async () => {
    setupPresets([img2imgPreset]);
    let resolvePresets!: (loaded: Preset[]) => void;
    vi.mocked(getPresets).mockReturnValueOnce(new Promise((resolve) => { resolvePresets = resolve; }));
    const recorded = job("succeeded", {
      id: "late-img2img",
      preset: "style-preset",
      workflow: "anime-img2img",
      inputs: {
        prompt: "saved", negative_prompt: "", seed: 18, steps: 26, denoise: 0.35,
        source_image: { kind: "image", job_id: "origin", index: 1, sha256: "abc", size: 3, media_type: "image/png" },
      },
    });
    const target = await renderPanel({ reuse: recorded });
    expect(target.querySelector('[alt="Source image preview"]')).toBeNull();
    await act(async () => { resolvePresets([img2imgPreset]); });
    expect(target.querySelector<HTMLImageElement>('[alt="Source image preview"]')?.getAttribute("src")).toBe(sourceUrl(recorded.id));
    expect(target.querySelector('[role="slider"]')?.getAttribute("aria-valuenow")).toBe("0.35");
  });

  it("removes a stored-source reference and hides denoise", async () => {
    setupPresets([img2imgPreset]);
    const recorded = job("succeeded", {
      id: "stored-source-job", preset: "style-preset", workflow: "anime-img2img",
      inputs: { prompt: "saved", seed: 8, steps: 28, denoise: 0.45,
        source_image: { kind: "upload", sha256: "abc", size: 3, media_type: "image/png" } },
    });
    const target = await renderPanel({ reuse: recorded });
    expect(target.querySelector('[alt="Source image preview"]')).not.toBeNull();
    await removeSource(target);
    expect(target.querySelector('[alt="Source image preview"]')).toBeNull();
    expect(target.querySelector('[role="slider"]')).toBeNull();
    expect(target.textContent).not.toContain("Denoise 0.45");
  });

  it("submits an image reference without reading a file or sending dimensions", async () => {
    const fetchMock = setupPresets([img2imgPreset]);
    const readSource = vi.spyOn(FileReader.prototype, "readAsDataURL");
    const target = await renderPanel();
    const imageReference: ImageSourceReference = { kind: "image", job_id: "origin-job", index: 2 };
    await chooseSourceReference(imageReference);
    expect(target.querySelector<HTMLImageElement>('[alt="Source image preview"]')?.getAttribute("src"))
      .toBe(imageUrl({ index: 2, url: "/jobs/origin-job/images/2" }));
    await submitForm(target);
    await waitForJobPost(fetchMock);
    expect(sentRequest(fetchMock)).toEqual({
      preset: "style-preset",
      workflow: "anime-img2img",
      inputs: { steps: 28, cfg: 5, prompt: "1girl, masterpiece, best quality", negative_prompt: "low quality", seed: 17, denoise: 0.65 },
      source: imageReference,
    });
    expect(readSource).not.toHaveBeenCalled();
    expect(sentRequest(fetchMock).inputs).not.toHaveProperty("width");
    expect(sentRequest(fetchMock).inputs).not.toHaveProperty("height");
    expect(sentRequest(fetchMock).inputs).not.toHaveProperty("source_image");
  });

  it("generates a fresh idempotency key for every referenced submit", async () => {
    const fetchMock = setupPresets([img2imgPreset]);
    const randomUUID = vi.fn().mockReturnValueOnce("reference-key-1").mockReturnValueOnce("reference-key-2");
    vi.stubGlobal("crypto", { randomUUID });
    const target = await renderPanel();
    await chooseSourceReference({ kind: "image", job_id: "origin-job", index: 0 });
    await submitForm(target);
    await submitForm(target);
    const keys = fetchMock.mock.calls
      .filter(([, init]) => init?.method === "POST")
      .map(([, init]) => new Headers(init?.headers).get("Idempotency-Key"));
    expect(keys).toEqual(["reference-key-1", "reference-key-2"]);
  });

  it("a file replaces a reference, a reference replaces a file, and Remove clears a reference", async () => {
    setupPresets([img2imgPreset]);
    const target = await renderPanel();
    await chooseSourceReference({ kind: "image", job_id: "origin-job", index: 0 });
    expect(target.querySelector('[alt="Source image preview"]')).not.toBeNull();
    await chooseSourceFile(target, new File(["x"], "replacement.png", { type: "image/png" }));
    expect(target.querySelector('[alt="Source image preview"]')).toBeNull();
    expect(target.querySelector('[alt="Chosen source image"]')).not.toBeNull();
    await chooseSourceReference({ kind: "image", job_id: "new-origin", index: 1 });
    expect(target.querySelector('[alt="Chosen source image"]')).toBeNull();
    expect(target.querySelector('[alt="Source image preview"]')).not.toBeNull();
    await removeSource(target);
    expect(target.querySelector('[alt="Source image preview"]')).toBeNull();
    expect(target.querySelector('[role="slider"]')).toBeNull();
  });

  it("restores the same reference after Remove when it arrives as a fresh value", async () => {
    setupPresets([img2imgPreset]);
    const target = await renderPanel();
    await chooseSourceReference({ kind: "image", job_id: "origin-job", index: 0 });
    expect(target.querySelector('[alt="Source image preview"]')).not.toBeNull();

    await removeSource(target);
    expect(target.querySelector('[alt="Source image preview"]')).toBeNull();

    await chooseSourceReference({ kind: "image", job_id: "origin-job", index: 0 });
    expect(target.querySelector('[alt="Source image preview"]')).not.toBeNull();
  });

  it("drops each reference kind when the preset changes to one without img2img", async () => {
    setupPresets([basePreset, img2imgPreset]);
    const target = await renderPanel();
    await chooseSourceReference({ kind: "image", job_id: "origin-job", index: 0 });
    expect(target.querySelector('[alt="Source image preview"]')).not.toBeNull();
    await choosePreset(target, "base-preset");
    expect(target.querySelector('[alt="Source image preview"]')).toBeNull();
    expect(target.querySelector('[role="slider"]')).toBeNull();

    await choosePreset(target, "style-preset");
    expect(target.querySelector('[alt="Source image preview"]')).toBeNull();
    const recorded = job("succeeded", {
      id: "stored-source-job", preset: "style-preset", workflow: "anime-img2img",
      inputs: { prompt: "saved", seed: 8, steps: 28, denoise: 0.45,
        source_image: { kind: "upload", sha256: "abc", size: 3, media_type: "image/png" } },
    });
    await rerenderPanel({ reuse: recorded });
    expect(target.querySelector<HTMLImageElement>('[alt="Source image preview"]')?.getAttribute("src")).toBe(sourceUrl(recorded.id));
    await choosePreset(target, "base-preset");
    expect(target.querySelector('[alt="Source image preview"]')).toBeNull();
    await choosePreset(target, "style-preset");
    expect(target.querySelector('[alt="Source image preview"]')).toBeNull();
  });

  it("shows a notice without an image-input preset and clears it when the preset changes", async () => {
    setupPresets([basePreset, img2imgPreset]);
    const target = await renderPanel();
    await act(async () => {
      enterValue(target.querySelector<HTMLTextAreaElement>("#prompt")!, "keep this prompt");
      enterValue(target.querySelector<HTMLInputElement>("#seed")!, "91");
    });
    await choosePreset(target, "base-preset");
    await chooseSourceReference({ kind: "image", job_id: "origin-job", index: 0 });
    expect(target.querySelector('[role="alert"]')?.textContent)
      .toContain("Choose a model with an image input to use this image as a source.");
    expect(target.querySelector('[alt="Source image preview"]')).toBeNull();

    await choosePreset(target, "style-preset");
    expect(target.querySelector('[role="alert"]')?.textContent ?? "")
      .not.toContain("Choose a model with an image input to use this image as a source.");

    // Selecting the current option again clears the preset.
    await choosePreset(target, "style-preset");
    expect(target.querySelector<HTMLInputElement>("#preset")?.value).toBe("");
    await chooseSourceReference({ kind: "image", job_id: "origin-job", index: 0 });
    expect(target.querySelector('[role="alert"]')?.textContent)
      .toContain("Choose a model with an image input to use this image as a source.");
    expect(target.querySelector('[alt="Source image preview"]')).toBeNull();
    expect(target.querySelector<HTMLTextAreaElement>("#prompt")?.value).toBe("keep this prompt");
    expect(target.querySelector<HTMLInputElement>("#seed")?.value).toBe("91");
  });

  it("maps a missing image reference and keeps it available to remove", async () => {
    await expectMissingReferenceToBeMapped({ kind: "image", job_id: "gone-origin", index: 0 });
  });

  it("maps a missing source reference and keeps it available to remove", async () => {
    await expectMissingReferenceToBeMapped({ kind: "source", job_id: "gone-origin" });
  });

  it("keeps a reference through local submit refusal and api failure", async () => {
    const fetchMock = setupPresets([img2imgPreset]);
    fetchMock.mockResolvedValueOnce(jsonResponse({ detail: "temporarily unavailable" }, 503));
    const target = await renderPanel();
    await chooseSourceReference({ kind: "image", job_id: "origin-job", index: 0 });
    await act(async () => { enterValue(target.querySelector<HTMLInputElement>("#seed")!, "bad"); });
    await submitForm(target);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(target.querySelector('[alt="Source image preview"]')).not.toBeNull();
    await act(async () => { enterValue(target.querySelector<HTMLInputElement>("#seed")!, "17"); });
    await submitForm(target);
    await waitForAlert(target, "temporarily unavailable");
    expect(target.querySelector('[alt="Source image preview"]')).not.toBeNull();
  });

  it("reports a file read failure, reenables submit, and allows a later submit", async () => {
    const fetchMock = setupPresets([img2imgPreset]);
    const readError = new DOMException("The object can not be found here.", "NotFoundError");
    vi.spyOn(FileReader.prototype, "readAsDataURL").mockImplementationOnce(function (this: FileReader) {
      Object.defineProperty(this, "error", { configurable: true, value: readError });
      queueMicrotask(() => {
        this.onerror?.call(this, new ProgressEvent("error") as ProgressEvent<FileReader>);
      });
    });
    const target = await renderPanel();
    await chooseSourceFile(target, new File(["x"], "source.png", { type: "image/png" }));
    await submitForm(target);

    await vi.waitFor(() => {
      expect(target.querySelector<HTMLButtonElement>('button[type="submit"]')?.disabled).toBe(false);
    });
    expect(target.querySelector('[role="alert"]')?.textContent).toBe("Unable to read source image.");
    expect(fetchMock).not.toHaveBeenCalled();
    expect(target.querySelector<HTMLButtonElement>('button[type="submit"]')?.disabled).toBe(false);

    await submitForm(target);
    await waitForJobPost(fetchMock);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(target.querySelector<HTMLButtonElement>('button[type="submit"]')?.disabled).toBe(false);
  });

  it("revokes preview object URLs when changing, removing, and unmounting", async () => {
    setupPresets([img2imgPreset]);
    const createUrl = vi.spyOn(URL, "createObjectURL")
      .mockReturnValueOnce("blob:first")
      .mockReturnValueOnce("blob:second")
      .mockReturnValueOnce("blob:third");
    const revokeUrl = vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => undefined);
    const target = await renderPanel();
    await chooseSourceFile(target, new File(["1"], "first.png", { type: "image/png" }));
    await chooseSourceFile(target, new File(["2"], "second.png", { type: "image/png" }));
    expect(revokeUrl).toHaveBeenCalledWith("blob:first");
    const remove = [...target.querySelectorAll<HTMLButtonElement>("button")]
      .find((button) => button.textContent === "Remove");
    expect(remove).toBeDefined();
    await act(async () => { remove!.click(); });
    expect(revokeUrl).toHaveBeenCalledWith("blob:second");

    await chooseSourceFile(target, new File(["3"], "third.png", { type: "image/png" }));
    expect(createUrl).toHaveBeenCalledTimes(3);
    await act(async () => { root?.unmount(); });
    root = undefined;
    expect(revokeUrl).toHaveBeenCalledWith("blob:third");
  });

  it("does not render a revoked preview URL after a file change", async () => {
    setupPresets([img2imgPreset]);
    vi.spyOn(URL, "createObjectURL")
      .mockReturnValueOnce("blob:first")
      .mockReturnValueOnce("blob:second");
    const target = await renderPanel();
    let firstUrlWasRenderedWhenRevoked: boolean | null = null;
    const revokeUrl = vi.spyOn(URL, "revokeObjectURL").mockImplementation((url) => {
      if (url === "blob:first") {
        firstUrlWasRenderedWhenRevoked = [...target.querySelectorAll("img")]
          .some((image) => image.getAttribute("src") === url);
      }
    });

    await chooseSourceFile(target, new File(["1"], "first.png", { type: "image/png" }));
    await chooseSourceFile(target, new File(["2"], "second.png", { type: "image/png" }));

    expect(revokeUrl).toHaveBeenCalledWith("blob:first");
    expect(firstUrlWasRenderedWhenRevoked).toBe(false);
  });

  it("keeps submit disabled while reading the source and sending the request", async () => {
    setupPresets([img2imgPreset]);
    let reader: FileReader | null = null;
    vi.spyOn(FileReader.prototype, "readAsDataURL").mockImplementation(function (this: FileReader) {
      reader = this;
    });
    let resolveFetch!: (response: Response) => void;
    const fetchMock = vi.fn<FetchMock>().mockReturnValue(new Promise((resolve) => {
      resolveFetch = resolve;
    }));
    vi.stubGlobal("fetch", fetchMock);
    const target = await renderPanel();
    await chooseSourceFile(target, new File(["x"], "source.png", { type: "image/png" }));
    await submitForm(target);

    const submit = target.querySelector<HTMLButtonElement>('button[type="submit"]')!;
    expect(submit.disabled).toBe(true);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(reader).not.toBeNull();

    await act(async () => {
      Object.defineProperty(reader!, "result", {
        configurable: true,
        value: "data:image/png;base64,eA==",
      });
      reader!.onload?.call(reader!, new ProgressEvent("load") as ProgressEvent<FileReader>);
      await Promise.resolve();
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(submit.disabled).toBe(true);

    await act(async () => {
      resolveFetch(jsonResponse(job("queued")));
      for (let index = 0; index < 5; index += 1) await Promise.resolve();
    });
    expect(submit.disabled).toBe(false);
  });

  it("blocks duplicate submits while reading and generates the idempotency key after the read", async () => {
    setupPresets([img2imgPreset]);
    let reader: FileReader | null = null;
    const readSource = vi.spyOn(FileReader.prototype, "readAsDataURL").mockImplementation(function (this: FileReader) {
      reader = this;
    });
    let readComplete = false;
    const uuid = vi.fn(() => {
      expect(readComplete).toBe(true);
      return "after-read-key";
    });
    vi.stubGlobal("crypto", { randomUUID: uuid });
    const fetchMock = vi.fn<FetchMock>().mockResolvedValue(jsonResponse(job("succeeded")));
    vi.stubGlobal("fetch", fetchMock);
    const target = await renderPanel();
    await chooseSourceFile(target, new File(["x"], "source.png", { type: "image/png" }));
    const form = target.querySelector<HTMLFormElement>("form")!;

    await act(async () => {
      form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
      form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    });
    expect(target.querySelector<HTMLButtonElement>('button[type="submit"]')?.disabled).toBe(true);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(uuid).not.toHaveBeenCalled();
    expect(readSource).toHaveBeenCalledTimes(1);

    await act(async () => {
      Object.defineProperty(reader!, "result", {
        configurable: true,
        value: "data:image/png;base64,eA==",
      });
      readComplete = true;
      reader!.onload?.call(reader!, new ProgressEvent("load") as ProgressEvent<FileReader>);
      for (let index = 0; index < 10; index += 1) await Promise.resolve();
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(uuid).toHaveBeenCalledTimes(1);
    expect(new Headers(fetchMock.mock.calls[0]?.[1]?.headers).get("Idempotency-Key")).toBe("after-read-key");
  });

  it("shows an api-only 422 and keeps the source available for replacement", async () => {
    const fetchMock = setupPresets([img2imgPreset]);
    fetchMock
      .mockResolvedValueOnce(jsonResponse({ detail: "animated source images are not supported" }, 422))
      .mockResolvedValueOnce(jsonResponse(job("succeeded")));
    const target = await renderPanel();
    await chooseSourceFile(target, new File(["first"], "animated.webp", { type: "image/webp" }));
    await submitForm(target);
    await waitForAlert(target, "animated source images are not supported");

    expect(target.querySelector('[role="alert"]')?.textContent).toBe("animated source images are not supported");
    expect(target.querySelector('[alt="Chosen source image"]')).not.toBeNull();
    expect(target.querySelector<HTMLButtonElement>('button[type="submit"]')?.disabled).toBe(false);

    await chooseSourceFile(target, new File(["replacement"], "replacement.png", { type: "image/png" }));
    await submitForm(target);
    await waitForJobPost(fetchMock, 2);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    const replacementRequest = JSON.parse(String(fetchMock.mock.calls[1]?.[1]?.body)) as CreateJobRequest;
    expect(uploadData(replacementRequest)).toBe("cmVwbGFjZW1lbnQ=");
  });

  it("creates a job after unmount during file reading and ignores the result", async () => {
    setupPresets([img2imgPreset]);
    let reader: FileReader | null = null;
    vi.spyOn(FileReader.prototype, "readAsDataURL").mockImplementation(function (this: FileReader) {
      reader = this;
    });
    const onJobSettled = vi.fn();
    const fetchMock = vi.fn<FetchMock>().mockResolvedValue(jsonResponse(job("succeeded")));
    vi.stubGlobal("fetch", fetchMock);
    const target = await renderPanel({ onJobSettled });
    await chooseSourceFile(target, new File(["x"], "source.png", { type: "image/png" }));
    await submitForm(target);

    await act(async () => { root?.unmount(); });
    root = undefined;
    await act(async () => {
      Object.defineProperty(reader!, "result", {
        configurable: true,
        value: "data:image/png;base64,eA==",
      });
      reader!.onload?.call(reader!, new ProgressEvent("load") as ProgressEvent<FileReader>);
      for (let index = 0; index < 10; index += 1) await Promise.resolve();
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(onJobSettled).not.toHaveBeenCalled();
  });

});


describe("GeneratePanel model licence", () => {
  it("shows the selected licence and safe model card link and switches both", async () => {
    setupPresets();
    const target = await renderPanel();
    async function expectNotice(preset: Preset) {
      await openPresetInfo(target);
      expect(document.body.textContent).toContain(`Model licence: ${preset.license}`);
      const link = document.body.querySelector<HTMLAnchorElement>('[data-testid="preset-info-popover"] a');
      expect(link?.textContent).toBe("Model card");
      expect(link?.getAttribute("href")).toBe(preset.source_url);
      expect(link?.target).toBe("_blank");
      expect(link?.rel).toBe("noopener noreferrer");
    }
    await expectNotice(defaultPreset);
    await choosePreset(target, "base-preset");
    await expectNotice(basePreset);
    expect(document.body.querySelector('[data-testid="preset-info-popover"]')?.textContent).not.toContain(defaultPreset.license);
  });

  it("preset information button shows an svg info icon and keeps its accessible name", async () => {
    setupPresets();
    const target = await renderPanel();
    const button = target.querySelector<HTMLButtonElement>('[data-testid="preset-info-button"]')!;
    expect(button.getAttribute("aria-label")).toBe("Preset information");
    expect(button.textContent).toBe("");
    expect(button.querySelector("svg.tabler-icon-info-circle")?.getAttribute("aria-hidden")).toBe("true");
  });

  it("hides the notice with no selection including disabled reuse and clearing", async () => {
    setupPresets();
    const target = await renderPanel({ reuse: job("succeeded", { preset: "disabled" }) });
    expect(target.textContent).not.toContain("Model licence:");
    expect(target.querySelector("a")).toBeNull();
    await choosePreset(target, "style-preset");
    await openPresetInfo(target);
    expect(document.body.textContent).toContain("Model licence:");
    await act(async () => target.querySelector<HTMLButtonElement>('[aria-label="Preset information"]')?.click());
    await choosePreset(target, "style-preset");
    expect(target.textContent).not.toContain("Model licence:");
    expect(target.querySelector("a")).toBeNull();
  });

  it("hides the notice while presets are pending and after a load failure", async () => {
    setupPresets();
    let reject!: (reason: Error) => void;
    vi.mocked(getPresets).mockReturnValue(new Promise((_resolve, fail) => { reject = fail; }));
    const target = await renderPanel();
    expect(target.textContent).not.toContain("Model licence:");
    expect(target.querySelector("a")).toBeNull();
    await act(async () => { reject(new Error("offline")); });
    expect(target.textContent).toContain("Presets unavailable: offline");
    expect(target.textContent).not.toContain("Model licence:");
    expect(target.querySelector("a")).toBeNull();
  });

  it("shows each selected preset LoRA licence and safe source link", async () => {
    const longName = "longunbrokenlora".repeat(12);
    const preset = {
      ...defaultPreset,
      loras: [
        { name: "face detail", strength_model: 0.75, strength_clip: 1.25, license: "CC-BY", source_url: "https://example.test/face" },
        { name: "soft light", strength_model: 0.5, strength_clip: 0.6, license: "OpenRAIL", source_url: "https://example.test/light" },
        { name: longName, strength_model: 1, strength_clip: 1, license: "MIT", source_url: "https://example.test/long" },
      ],
    };
    setupPresets([basePreset, preset]);
    const target = await renderPanel();
    await openPresetInfo(target);

    const info = document.body.querySelector<HTMLElement>('[data-testid="preset-info-popover"]')!;
    expect(info.textContent).toContain("LoRA: face detail (model 0.75, CLIP 1.25) · Licence: CC-BY · Source");
    expect(info.textContent).toContain("LoRA: soft light (model 0.5, CLIP 0.6) · Licence: OpenRAIL · Source");
    expect(info.textContent).toContain(`LoRA: ${longName} (model 1, CLIP 1) · Licence: MIT · Source`);
    const presetLines = [...info.querySelectorAll("p")].filter((line) => line.textContent?.startsWith("LoRA: "));
    expect(presetLines.map((line) => {
      const text = line.textContent ?? "";
      return text.slice("LoRA: ".length, text.indexOf(" (model"));
    })).toEqual(["face detail", "soft light", longName]);
    presetLines.forEach((line) => expectWrappedWithoutClamp(line));
    const sourceLinks = [...info.querySelectorAll<HTMLAnchorElement>("a")].filter((link) => link.textContent === "Source");
    expect(sourceLinks).toHaveLength(3);
    expect(sourceLinks[0]?.getAttribute("href")).toBe("https://example.test/face");
    expect(sourceLinks[0]?.target).toBe("_blank");
    expect(sourceLinks[0]?.rel).toBe("noopener noreferrer");

    await choosePreset(target, "base-preset");
    expect(info.textContent).not.toContain("LoRA:");
    expect([...info.querySelectorAll("a")].some((link) => link.textContent === "Source")).toBe(false);
  });
});


const ratedPreset: Preset = { ...defaultPreset, rating: {
  safe: { style: ["safe"], negative: ["nsfw", "explicit"] },
  sensitive: { style: ["sensitive"], negative: ["explicit"] },
} };

async function chooseLevel(target: HTMLDivElement, value: string) {
  const radio = target.querySelector<HTMLInputElement>(`input[type="radio"][value="${value}"]`)!;
  await act(async () => { radio.click(); });
}

function selectedLevel(target: HTMLDivElement) {
  return target.querySelector<HTMLInputElement>('[aria-label="Content level"] input[type="radio"]:checked')?.value;
}

describe("GeneratePanel rating", () => {
  it("defaults to Safe with exact caption and tags last without rating chips or job metadata", async () => {
    const fetchMock = setupPresets([basePreset, ratedPreset]);
    const target = await renderPanel();
    expect(selectedLevel(target)).toBe("safe");
    expect(target.querySelector('[data-testid="rating-caption"]')?.textContent).toBe("Positive: safe; Negative: nsfw, explicit; adds tags; not a filter");
    expect(tags(target, "style-tags")).toEqual(ratedPreset.style_tags);
    expect(tags(target, "negative-tags")).toEqual(ratedPreset.negative_tags);
    await submitForm(target, { prompt: "fox", negativePrompt: "blur" });
    expect(sentRequest(fetchMock)).toEqual({ preset: "style-preset", workflow: "anime", inputs: {
      ...ratedPreset.params, seed: 17, prompt: "fox, masterpiece, best quality, safe", negative_prompt: "blur, low quality, nsfw, explicit",
    } });
  });

  it("chooses Sensitive and Unrestricted and lists exactly their additions", async () => {
    const fetchMock = setupPresets([ratedPreset]);
    const target = await renderPanel();
    await chooseLevel(target, "sensitive");
    expect(selectedLevel(target)).toBe("sensitive");
    expect(target.querySelector('[data-testid="rating-caption"]')?.textContent).toBe("Positive: sensitive; Negative: explicit; adds tags; not a filter");
    await submitForm(target, { prompt: "fox", negativePrompt: "" });
    expect(sentRequest(fetchMock).inputs).toMatchObject({ prompt: "fox, masterpiece, best quality, sensitive", negative_prompt: "low quality, explicit" });
    await chooseLevel(target, "unrestricted");
    expect(selectedLevel(target)).toBe("unrestricted");
    expect(target.querySelector('[data-testid="rating-caption"]')?.textContent).toBe("Positive: none; Negative: none; adds tags; not a filter");
    await submitForm(target, { prompt: "", negativePrompt: "" });
    expect(sentRequest(fetchMock).inputs).toMatchObject({ prompt: "masterpiece, best quality", negative_prompt: "low quality" });
  });

  it("keeps the level across presets and distinguishes mapped, unmapped, and no selection", async () => {
    const fetchMock = setupPresets([basePreset, ratedPreset]);
    const target = await renderPanel();
    await chooseLevel(target, "sensitive");
    await choosePreset(target, "base-preset");
    expect(target.querySelector('[aria-label="Content"]')?.textContent).toContain(
      "This model has no content control",
    );
    expect(selectedLevel(target)).toBeUndefined();
    await submitForm(target, { prompt: "fox", negativePrompt: "" });
    expect(sentRequest(fetchMock).inputs).toMatchObject({ prompt: "fox, base style", negative_prompt: "base negative" });
    await choosePreset(target, "style-preset");
    expect(selectedLevel(target)).toBe("sensitive");
    expect(target.textContent).not.toContain("This model has no content control");
    await choosePreset(target, "style-preset");
    expect(target.querySelector('[aria-label="Content"]')).toBeNull();
    expect(target.textContent).not.toContain("This model has no content control");
    await submitForm(target, { prompt: "fox", negativePrompt: "" });
    expect(sentRequest(fetchMock).inputs).toEqual({ prompt: "fox", negative_prompt: "", steps: 28, seed: 17 });
  });

  it("shows the rating controls for a mapped preset", async () => {
    setupPresets([ratedPreset]);
    const target = await renderPanel();
    expect(target.querySelector('[aria-label="Content"]')).not.toBeNull();
    expect(target.textContent).not.toContain("This model has no content control");
    expect(selectedLevel(target)).toBe("safe");
  });

  async function remountPanel(target: HTMLDivElement): Promise<HTMLDivElement> {
    await act(async () => { root?.unmount(); });
    target.remove();
    return renderPanel();
  }

  it("restores the level last chosen in this browser after a remount", async () => {
    const fetchMock = setupPresets([ratedPreset]);
    const target = await renderPanel();
    await chooseLevel(target, "unrestricted");
    expect(window.localStorage.getItem("waifu.generate.contentLevel")).toBe("unrestricted");
    const fresh = await remountPanel(target);
    expect(selectedLevel(fresh)).toBe("unrestricted");
    expect(fresh.querySelector('[data-testid="rating-caption"]')?.textContent).toBe("Positive: none; Negative: none; adds tags; not a filter");
    await submitForm(fresh, { prompt: "fox", negativePrompt: "" });
    expect(rawSentRequest(fetchMock).settings?.rating).toBe("unrestricted");
    expect(sentRequest(fetchMock).inputs).toMatchObject({ prompt: "fox, masterpiece, best quality", negative_prompt: "low quality" });
  });

  it("starts at Safe on first use, for an unknown stored level, and when storage is blocked", async () => {
    setupPresets([ratedPreset]);
    const target = await renderPanel();
    expect(window.localStorage.getItem("waifu.generate.contentLevel")).toBeNull();
    expect(selectedLevel(target)).toBe("safe");
    window.localStorage.setItem("waifu.generate.contentLevel", "explicit");
    const unknown = await remountPanel(target);
    expect(selectedLevel(unknown)).toBe("safe");
    expect(window.localStorage.getItem("waifu.generate.contentLevel")).toBe("explicit");
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => { throw new Error("blocked"); });
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new Error("blocked"); });
    const blocked = await remountPanel(unknown);
    expect(selectedLevel(blocked)).toBe("safe");
    const errors: unknown[] = [];
    const recordError = (event: ErrorEvent) => { errors.push(event.error); event.preventDefault(); };
    window.addEventListener("error", recordError);
    await chooseLevel(blocked, "sensitive");
    window.removeEventListener("error", recordError);
    expect(errors).toEqual([]);
    expect(selectedLevel(blocked)).toBe("sensitive");
    const again = await remountPanel(blocked);
    expect(selectedLevel(again)).toBe("safe");
  });

  it("reuse restores the recorded level without changing the saved choice", async () => {
    setupPresets([ratedPreset]);
    window.localStorage.setItem("waifu.generate.contentLevel", "sensitive");
    const target = await renderPanel();
    expect(selectedLevel(target)).toBe("sensitive");
    const structured = job("succeeded", { id: "structured-rating-reuse", preset: "style-preset", workflow: "anime",
      inputs: { prompt: "typed prompt", negative_prompt: "", steps: 28, seed: 9 },
      settings: { version: 1, prompt: "typed prompt", negative_prompt: "", style_tags: [], negative_tags: [], tag_groups: [], rating: "unrestricted", character: null } });
    await rerenderPanel({ reuse: structured });
    expect(selectedLevel(target)).toBe("unrestricted");
    expect(window.localStorage.getItem("waifu.generate.contentLevel")).toBe("sensitive");
    await rerenderPanel({ reuse: { ...structured, id: "null-rating-reuse", settings: { ...structured.settings!, rating: null } } });
    expect(selectedLevel(target)).toBeUndefined();
    expect(window.localStorage.getItem("waifu.generate.contentLevel")).toBe("sensitive");
    await rerenderPanel({ reuse: job("succeeded", { id: "legacy-rating-reuse", preset: "style-preset", workflow: "anime", inputs: { prompt: "saved, safe", negative_prompt: "", steps: 28, seed: 9 } }) });
    expect(selectedLevel(target)).toBeUndefined();
    expect(window.localStorage.getItem("waifu.generate.contentLevel")).toBe("sensitive");
    const fresh = await remountPanel(target);
    expect(selectedLevel(fresh)).toBe("sensitive");
  });

  it("skips empty prompt parts and accepts optional level lists", async () => {
    const fetchMock = setupPresets([{ ...ratedPreset, style_tags: ["", "style", " "], negative_tags: ["", "negative"], rating: { safe: { style: ["safe"] }, sensitive: { negative: ["explicit"] } } }]);
    const target = await renderPanel();
    await submitForm(target, { prompt: "", negativePrompt: " " });
    expect(sentRequest(fetchMock).inputs).toMatchObject({ prompt: "style, safe", negative_prompt: "negative" });
    await chooseLevel(target, "sensitive");
    await submitForm(target, { prompt: "", negativePrompt: "" });
    expect(sentRequest(fetchMock).inputs).toMatchObject({ prompt: "style", negative_prompt: "negative, explicit" });
  });

  it("suppresses additions on both reuse paths and exits on an explicit level or preset choice", async () => {
    const recorded = job("succeeded", { preset: "style-preset", workflow: "anime", inputs: { prompt: "saved, sensitive", negative_prompt: "explicit", steps: 28, seed: 9 } });
    const fetchMock = setupPresets([basePreset, ratedPreset]);
    fetchMock.mockResolvedValue(jsonResponse(recorded));
    const target = await renderPanel({ reuse: recorded });
    function expectReused() {
      expect(selectedLevel(target)).toBeUndefined();
      expect(target.querySelector('[data-testid="rating-caption"]')?.textContent).toBe("reused: no tags added; any rating tags in the reused prompt are kept");
    }
    expectReused();
    await submitForm(target);
    const legacyReuseRequest = rawSentRequest(fetchMock);
    expect(legacyReuseRequest.settings?.rating).toBeNull();
    expect(legacyReuseRequest.inputs?.["prompt"]).toBe("saved, sensitive");
    expect(legacyReuseRequest.inputs?.["negative_prompt"]).toBe("explicit");
    expect(legacyReuseRequest.inputs?.["prompt"]?.toString().split(", ").filter((tag) => tag === "sensitive")).toHaveLength(1);
    expect(legacyReuseRequest.inputs?.["negative_prompt"]?.toString().split(", ").filter((tag) => tag === "explicit")).toHaveLength(1);
    await chooseLevel(target, "sensitive");
    expect(selectedLevel(target)).toBe("sensitive");
    await submitForm(target);
    expect(sentRequest(fetchMock).inputs).toMatchObject({ prompt: "saved, sensitive", negative_prompt: "explicit" });
    await rerenderPanel({ reuse: { ...recorded } });
    expectReused();
    await choosePreset(target, "base-preset");
    await choosePreset(target, "style-preset");
    expect(selectedLevel(target)).toBe("safe");
    await submitForm(target);
    expect(sentRequest(fetchMock).inputs?.prompt).toBe("saved, sensitive, masterpiece, best quality, safe");
    await rerenderPanel({ reuse: { ...recorded } });
    expectReused();
    await submitForm(target, { prompt: "rewritten prompt", negativePrompt: "rewritten negative" });
    expectReused();
    expect(sentRequest(fetchMock).inputs).toMatchObject({ prompt: "rewritten prompt", negative_prompt: "rewritten negative" });
    await rerenderPanel({ reuse: { ...recorded } });
    await chooseLevel(target, "safe");
    await submitForm(target);
    expect(sentRequest(fetchMock).inputs).toMatchObject({ prompt: "saved, sensitive, safe", negative_prompt: "explicit, nsfw" });
  });

  it("clearing an unmapped preset after reuse hides Content and reselecting starts at Safe", async () => {
    const fetchMock = setupPresets([basePreset, ratedPreset]);
    const recorded = job("succeeded", { preset: "base-preset", workflow: "txt2img", inputs: {
      prompt: "saved prompt", negative_prompt: "saved negative", steps: 31, seed: 9, cfg: 6,
    } });
    const target = await renderPanel({ reuse: recorded });
    expect(selectedLevel(target)).toBeUndefined();
    expect(target.querySelector('[aria-label="Content"]')?.textContent).toContain(
      "This model has no content control",
    );
    await choosePreset(target, "base-preset");
    expect(target.querySelector<HTMLInputElement>("#preset")?.value).toBe("");
    expect(target.querySelector('[aria-label="Content"]')).toBeNull();
    expect(target.textContent).not.toContain("This model has no content control");
    await submitForm(target);
    expect(sentRequest(fetchMock)).toEqual({ workflow: "txt2img", inputs: {
      prompt: "saved prompt", negative_prompt: "saved negative", steps: 31, seed: 9,
    } });
    await choosePreset(target, "style-preset");
    expect(selectedLevel(target)).toBe("safe");
    await submitForm(target);
    expect(sentRequest(fetchMock).inputs).toMatchObject({
      prompt: "saved prompt, masterpiece, best quality, safe", negative_prompt: "saved negative, low quality, nsfw, explicit",
    });
  });

  it("presets Retry after reuse preserves the no-tags state and recorded prompts", async () => {
    const fetchMock = setupPresets([ratedPreset]);
    vi.mocked(getPresets).mockRejectedValueOnce(new Error("offline"));
    const target = await renderPanel();
    expect(target.textContent).toContain("Presets unavailable: offline");
    const recorded = job("succeeded", { preset: "style-preset", workflow: "anime", inputs: {
      prompt: "saved without rating tags", negative_prompt: "saved negative", steps: 31, seed: 9, cfg: 6,
    } });
    await rerenderPanel({ reuse: recorded });
    await act(async () => { [...target.querySelectorAll("button")].find((button) => button.textContent === "Retry")!.click(); });
    expect(getPresets).toHaveBeenCalledTimes(2);
    expect(target.querySelector('[role="alert"]')).toBeNull();
    expect(target.querySelector<HTMLInputElement>("#preset")?.value).toBe("style-preset");
    expect(selectedLevel(target)).toBeUndefined();
    expect(target.querySelector('[data-testid="rating-caption"]')?.textContent).toBe("reused: no tags added; any rating tags in the reused prompt are kept");
    expect(tags(target, "style-tags")).toEqual([]);
    expect(tags(target, "negative-tags")).toEqual([]);
    await submitForm(target);
    expect(sentRequest(fetchMock).inputs).toEqual({ ...ratedPreset.params, ...recorded.inputs });
    await chooseLevel(target, "safe");
    expect(selectedLevel(target)).toBe("safe");
    await submitForm(target);
    expect(sentRequest(fetchMock).inputs).toMatchObject({
      prompt: "saved without rating tags, safe", negative_prompt: "saved negative, nsfw, explicit",
    });
  });

  it("keeps reuse suppression when presets arrive late", async () => {
    const fetchMock = setupPresets();
    let resolve!: (value: Preset[]) => void;
    vi.mocked(getPresets).mockReturnValue(new Promise((done) => { resolve = done; }));
    const target = await renderPanel({ reuse: job("succeeded", { preset: "style-preset", workflow: "anime", inputs: { prompt: "saved, safe", negative_prompt: "explicit", seed: 9, steps: 28 } }) });
    expect(target.querySelector('[aria-label="Content"]')).toBeNull();
    await act(async () => { resolve([ratedPreset]); });
    expect(selectedLevel(target)).toBeUndefined();
    await submitForm(target);
    expect(sentRequest(fetchMock).inputs).toMatchObject({ prompt: "saved, safe", negative_prompt: "explicit" });
  });
});

describe("GeneratePanel structured settings", () => {
  it("submits a pack entry snapshot with its long name and tag unchanged", async () => {
    const fetchMock = setupPresets([basePreset]);
    const longName = "W".repeat(68);
    const longTag = `woven ${"x".repeat(183)}`;
    const packModule = {
      id: "pack:garment-notes:outer-01",
      name: longName,
      label: "",
      description: "",
      kind: "style" as const,
      category: "outfit",
      group: "Outer layers",
      group_label: "",
      pick: "many" as const,
      pack: "garment-notes",
      pack_title: "Garment notes",
      tags: [longTag],
      source: "pack" as const,
    };
    vi.mocked(listTagGroups).mockResolvedValueOnce([]);
    vi.mocked(listPromptModules).mockResolvedValueOnce({ modules: [packModule], errors: [], error_count: 0 });
    const target = await renderPanel();
    await openTagGroups(target);
    await vi.waitFor(() => expect(document.body.querySelector('[data-group-name="Outer layers"] button')).not.toBeNull());
    await act(async () => { document.body.querySelector<HTMLButtonElement>('[data-group-name="Outer layers"] button')?.click(); });
    await vi.waitFor(() => expect(document.body.querySelector('[data-testid="tag-group-pack:garment-notes:outer-01"]')).not.toBeNull());
    await toggleTagGroup(target, packModule.id);
    await submitForm(target, { prompt: "typed", negativePrompt: "" });

    const request = rawSentRequest(fetchMock);
    expect(request.settings?.tag_groups).toEqual([
      { id: packModule.id, name: longName, kind: "style", tags: [longTag] },
    ]);
    expect(request.settings?.tag_groups[0]?.name).toHaveLength(68);
    expect(request.settings?.tag_groups[0]?.tags[0]).toHaveLength(189);
  });

  it("composes the same prompt from palette traits, tag groups and a pack entry in English and in Traditional Chinese", async () => {
    const packModule = {
      id: "pack:garment-notes:coat", name: "Warm coat", label: "", description: "", kind: "style" as const,
      category: "outfit", group: "Outer layers", group_label: "", pick: "many" as const, pack: "garment-notes",
      pack_title: "Garment notes", tags: ["woven coat"], source: "pack" as const,
    };
    const composed: unknown[] = [];
    for (const locale of ["en", "zh-Hant"] as const) {
      window.localStorage.setItem("waifu.locale", locale);
      vi.mocked(listTagGroups).mockResolvedValueOnce(tagGroupFixtures);
      vi.mocked(listPromptModules).mockResolvedValueOnce({ modules: [packModule], errors: [], error_count: 0 });
      const fetchMock = setupPresets([defaultPreset]);
      const target = await renderPanel();
      await openCharacterDraftFromPicker(target);
      await clickInModal("tag-btn-pink-hair");
      await clickInModal("tab-hair_style");
      await clickInModal("tag-btn-short-twintails");
      await clickInModal("group-face");
      await clickInModal("section-toggle-eye_color_effects");
      await clickInModal("tag-btn-heterochromia");
      await clickInModal("tag-btn-blue-eyes");
      await clickInModal("tag-btn-red-eyes");
      await clickInModal("btn-apply-draft");
      await closeCharacterDrawer();
      await openTagGroups(target);
      await toggleTagGroup(target, "tg-style-1");
      await toggleTagGroup(target, "tg-neg-1");
      await act(async () => { document.body.querySelector<HTMLButtonElement>('[data-group-name="Outer layers"] button')?.click(); });
      await toggleTagGroup(target, packModule.id);
      await submitForm(target, { prompt: "1girl, {characters}, classroom", negativePrompt: "blurry" });
      const request = rawSentRequest(fetchMock);
      composed.push({ prompt: request.inputs?.["prompt"], negative: request.inputs?.["negative_prompt"], characters: charactersFromSettings(request) });
      await act(async () => root?.unmount());
      root = undefined;
      container?.remove();
    }
    window.localStorage.clear();
    expect(composed[1]).toEqual(composed[0]);
    expect(composed[0]).toEqual({
      prompt: "1girl, pink hair, short twintails, heterochromia, blue eyes, red eyes, classroom, masterpiece, best quality, retro, sepia, grain, woven coat",
      negative: "blurry, low quality, lowres, artifacts",
      characters: [{ id: "draft-random-key", name: "Unsaved character", tags: "pink hair, short twintails, heterochromia, blue eyes, red eyes", weight: 1, draft: true }],
    });
  });

  it("reuses a present pack module and reports edited and deleted pack modules", async () => {
    const recordedSettings = {
      version: 2 as const,
      mode: "create" as const,
      prompt: "saved prompt",
      negative_prompt: "",
      style_tags: [],
      negative_tags: [],
      tag_groups: [
        { id: "pack:weather-set:clear", name: "Clear sky", kind: "style" as const, tags: ["blue sky"] },
        { id: "pack:garment-set:coat", name: "Warm coat", kind: "style" as const, tags: ["wool sleeves"] },
        { id: "pack:weather-set:gone", name: "Old rain", kind: "style" as const, tags: ["soft drizzle"] },
      ],
      rating: null,
      characters: [],
    };
    const recorded = job("succeeded", {
      id: "pack-reuse",
      workflow: "anime",
      inputs: { prompt: "saved prompt", negative_prompt: "", steps: 25, seed: 7 },
      settings: recordedSettings,
    });
    const currentModules = [
      {
        id: "pack:weather-set:clear", name: "Clear sky", label: "", group_label: "", description: "", kind: "style" as const,
        category: "scene", group: "Weather", pick: "many" as const, pack: "weather-set",
        pack_title: "Weather notes", tags: ["blue sky"], source: "pack" as const,
      },
      {
        id: "pack:garment-set:coat", name: "Warm coat revised", label: "", group_label: "", description: "", kind: "style" as const,
        category: "outfit", group: "Outer layers", pick: "one" as const, pack: "garment-set",
        pack_title: "Garment notes", tags: ["lined coat"], source: "pack" as const,
      },
    ];
    vi.mocked(listTagGroups).mockResolvedValueOnce([]);
    vi.mocked(listPromptModules).mockResolvedValueOnce({ modules: currentModules, errors: [], error_count: 0 });
    const target = await renderPanel({ reuse: recorded });
    await vi.waitFor(() => expect(target.querySelector('[data-testid="reuse-group-notice"]')).not.toBeNull());
    const notice = target.querySelector<HTMLElement>('[data-testid="reuse-group-notice"]')!;
    expect(notice.textContent).toContain("Warm coat (now Warm coat revised; recorded tags: wool sleeves; current tags: lined coat)");
    expect(notice.textContent).toContain("Old rain (deleted; its recorded tags were added back as plain tags to Style tags: soft drizzle)");
    // The deleted module's snapshot gives its tags back as plain Style tags; the edited one does not.
    expect(tags(target, "style-tags")).toEqual(["soft drizzle"]);

    await openTagGroups(target);
    await vi.waitFor(() => expect(document.body.querySelector('[data-testid="tag-group-pack:weather-set:clear"]')?.getAttribute("aria-pressed")).toBe("true"));
    expect(document.body.querySelector('[data-testid="tag-group-pack:garment-set:coat"]')?.getAttribute("aria-pressed")).toBe("true");
    expect(document.body.querySelector('[data-testid="tag-group-pack:weather-set:gone"]')).toBeNull();
  });

  it("keeps the pack warning for a drawer opened after a reuse already loaded the groups", async () => {
    const recorded = job("succeeded", {
      id: "pack-reuse-offline",
      workflow: "anime",
      inputs: { prompt: "saved prompt", negative_prompt: "", steps: 25, seed: 7 },
      settings: {
        version: 2 as const,
        mode: "create" as const,
        prompt: "saved prompt",
        negative_prompt: "",
        style_tags: [],
        negative_tags: [],
        tag_groups: [{ id: "pack:weather-set:clear", name: "Clear sky", kind: "style" as const, tags: ["blue sky"] }],
        rating: null,
        characters: [],
      },
    });
    vi.mocked(listTagGroups).mockResolvedValueOnce([]);
    vi.mocked(listPromptModules).mockRejectedValueOnce(new Error("module service offline"));
    const target = await renderPanel({ reuse: recorded });
    await vi.waitFor(() => expect(target.querySelector('[data-testid="reuse-group-notice"]')).not.toBeNull());
    // The module may still exist, so it is named as unchecked and its tags are not added.
    expect(target.querySelector('[data-testid="reuse-group-notice"]')?.querySelector("p")?.textContent).toBe([
      "Tag groups could not be checked since the image was made. Recorded groups:",
      "• Clear sky: blue sky",
    ].join("\n"));
    expect(tags(target, "style-tags")).toEqual([]);
    await openTagGroups(target);
    await vi.waitFor(() => expect(document.body.querySelector('[data-testid="prompt-pack-warning"]')?.textContent).toContain("module service offline"));
  });

  it("submits typed fields and UI settings separately from composed prompt strings", async () => {
    const fetchMock = setupPresets([ratedPreset]);
    vi.mocked(listTagGroups).mockResolvedValueOnce(tagGroupFixtures);
    vi.mocked(listCharacters).mockResolvedValueOnce([{
      id: "char-silv",
      name: "Silver",
      prompt_tags: "",
      seed: null,
      preset: null,
      album_id: null,
      created_at: "2026-01-01T00:00:00Z",
      updated_at: "2026-01-01T00:00:00Z",
    }]);
    const target = await renderPanel();
    await openTagGroups(target);
    await toggleTagGroup(target, "tg-style-1");
    await toggleTagGroup(target, "tg-neg-1");
    await chooseLevel(target, "sensitive");
    await openCharacterDrawer(target);
    await toggleCharacterCard("char-silv");
    await submitForm(target, { prompt: "typed prompt", negativePrompt: "typed negative" });

    const request = rawSentRequest(fetchMock);
    expect(request.settings).toEqual({
      version: 2 as const,
      prompt: "typed prompt",
      negative_prompt: "typed negative",
      style_tags: ratedPreset.style_tags,
      negative_tags: ratedPreset.negative_tags,
      tag_groups: [
        { id: "tg-style-1", name: "Vintage", kind: "style", tags: ["retro", "sepia", "grain"] },
        { id: "tg-neg-1", name: "Low Quality", kind: "negative", tags: ["lowres", "blurry", "artifacts"] },
      ],
      rating: "sensitive",
      characters: [{ id: "char-silv", name: "Silver", tags: "", weight: 1 }],
    });
    expect(request.inputs?.["prompt"]).toBe("typed prompt, masterpiece, best quality, retro, sepia, grain, sensitive");
    expect(request.inputs?.["negative_prompt"]).toBe("typed negative, low quality, lowres, blurry, artifacts, explicit");
  });

  it("draws empty slots A and B that change nothing the form targets or sends", async () => {
    const fetchMock = setupPresets([ratedPreset]);
    vi.mocked(listTagGroups).mockResolvedValueOnce(tagGroupFixtures);
    const target = await renderPanel();
    expect(target.querySelector('[data-testid="character-slot-A"]')?.textContent).toBe("A · empty");
    expect(target.querySelector('[data-testid="character-slot-B"]')?.textContent).toBe("B · empty");
    // An empty slot is not a target: the Tags drawer offers none and says its groups go to the shared prompt.
    await openTagGroups(target);
    expect(document.body.querySelector('[data-testid="tag-target"]')).toBeNull();
    expect(document.body.querySelector('[data-testid="tag-target-none"]')).not.toBeNull();
    await toggleTagGroup(target, "tg-style-1");
    await submitForm(target, { prompt: "typed prompt", negativePrompt: "typed negative" });

    const request = rawSentRequest(fetchMock);
    expect(charactersFromSettings(request)).toEqual([]);
    expect(request.settings).toMatchObject({
      tag_groups: [{ id: "tg-style-1", name: "Vintage", kind: "style", tags: ["retro", "sepia", "grain"] }],
    });
    expect(request.inputs?.["prompt"]).toBe("typed prompt, masterpiece, best quality, retro, sepia, grain, safe");
    expect(request.inputs?.["negative_prompt"]).toBe("typed negative, low quality, nsfw, explicit");
  });

  it("keeps a group description out of the snapshot and does not report it as an edit on reuse", async () => {
    const fetchMock = setupPresets([basePreset]);
    const [style] = tagGroupFixtures;
    vi.mocked(listTagGroups).mockResolvedValueOnce([{ ...style!, description: "Fades on dark scenes" }]);
    const recorded = job("succeeded", {
      id: "reuse-description",
      inputs: { prompt: "typed", negative_prompt: "", steps: 28, seed: 9 },
      settings: {
        version: 1 as const,
        prompt: "typed",
        negative_prompt: "",
        style_tags: [],
        negative_tags: [],
        tag_groups: [{ id: style!.id, name: style!.name, kind: "style" as const, tags: style!.tags }],
        rating: null,
        character: null,
      },
    });
    const target = await renderPanel({ reuse: recorded });
    await vi.waitFor(() => expect(listTagGroups).toHaveBeenCalled());
    await submitForm(target, { prompt: "typed", negativePrompt: "" });

    expect(target.querySelector('[data-testid="reuse-group-notice"]')).toBeNull();
    expect(rawSentRequest(fetchMock).settings?.tag_groups).toEqual([
      { id: style!.id, name: style!.name, kind: "style", tags: style!.tags },
    ]);
  });

  it("restores structured fields and reports edited, deleted, and unchecked groups", async () => {
    const fetchMock = setupPresets([basePreset, ratedPreset]);
    const changedStyle = { ...tagGroupFixtures[0]!, name: "Vintage revised", tags: ["current paint"] };
    const currentGroups = [changedStyle, tagGroupFixtures[1]!];
    const recordedSettings = {
      version: 1 as const,
      prompt: "typed prompt",
      negative_prompt: "typed negative",
      style_tags: ["recorded chip"],
      negative_tags: ["recorded negative"],
      tag_groups: [
        { id: "tg-style-1", name: "Vintage", kind: "style" as const, tags: ["retro", "sepia", "grain"] },
        { id: "tg-style-2", name: "Crisp", kind: "style" as const, tags: ["Sepia", "crisp"] },
        { id: "tg-neg-1", name: "Low Quality", kind: "negative" as const, tags: ["lowres", "blurry", "artifacts"] },
      ],
      rating: "sensitive" as const,
      character: { id: "char-silv", name: "Silver" },
    };
    const recorded = job("succeeded", {
      id: "structured-reuse",
      preset: "style-preset",
      workflow: "anime",
      inputs: {
        prompt: "typed prompt, preset, old groups, sensitive",
        negative_prompt: "typed negative, old groups, explicit",
        steps: 28,
        seed: 9,
      },
      settings: recordedSettings,
    });
    vi.mocked(listTagGroups).mockResolvedValueOnce(currentGroups);
    vi.mocked(listCharacters).mockResolvedValueOnce([
      characterCard("char-silv", "Silver", "silver traits"),
    ]);

    // The selector has never been opened; reuse itself still loads and checks its groups.
    const target = await renderPanel({ reuse: recorded });
    await vi.waitFor(() => expect(target.querySelector('[data-testid="reuse-group-notice"]')).not.toBeNull());
    expect(target.querySelector<HTMLTextAreaElement>("#prompt")?.value).toBe("typed prompt");
    expect(target.querySelector<HTMLTextAreaElement>("#negative-prompt")?.value).toBe("typed negative");
    // The edited Vintage keeps its current definition and adds no plain tags; the deleted Low Quality adds its recorded ones.
    expect(tags(target, "style-tags")).toEqual(["recorded chip"]);
    expect(tags(target, "negative-tags")).toEqual(["recorded negative", "lowres", "blurry", "artifacts"]);
    expect(selectedLevel(target)).toBe("sensitive");
    expect(target.querySelector('[data-testid="rating-caption"]')?.textContent).toContain("adds tags; not a filter");
    expect(target.querySelector('[data-testid="rating-caption"]')?.textContent).not.toContain("reused");
    await vi.waitFor(() => expect(target.querySelector('[aria-label="Remove Silver"]')).not.toBeNull());
    const notice = target.querySelector<HTMLElement>('[data-testid="reuse-group-notice"]')!;
    expect(notice.querySelector("p")?.style.whiteSpace).toBe("pre-line");
    expect(notice.textContent).toContain("Tag groups changed since the image was made");
    expect(notice.textContent).toContain("recorded tags: retro, sepia, grain");
    expect(notice.textContent).toContain("current tags: current paint");
    expect(notice.textContent).toContain("Low Quality (deleted; its recorded tags were added back as plain tags to Negative tags: lowres, blurry, artifacts)");

    await openTagGroups(target);
    expect(document.body.querySelector('[data-testid="tag-group-tg-style-1"]')?.getAttribute("aria-pressed")).toBe("true");
    expect(document.body.querySelector('[data-testid="tag-group-tg-style-2"]')?.getAttribute("aria-pressed")).toBe("true");
    expect(document.body.querySelector('[data-testid="tag-group-tg-neg-1"]')).toBeNull();
    await submitForm(target);
    const request = rawSentRequest(fetchMock);
    expect(request.settings?.prompt).toBe("typed prompt");
    expect(request.inputs?.["prompt"]).toBe("silver traits, typed prompt, recorded chip, current paint, Sepia, crisp, sensitive");
    expect(request.inputs?.["negative_prompt"]).toBe("typed negative, recorded negative, lowres, blurry, artifacts, explicit");

    await act(async () => { notice.querySelector<HTMLButtonElement>("button")!.click(); });
    expect(target.querySelector('[data-testid="reuse-group-notice"]')).toBeNull();

    const unchangedSettings = {
      ...recordedSettings,
      tag_groups: [
        { id: "tg-style-1", name: "Vintage revised", kind: "style" as const, tags: ["current paint"] },
        recordedSettings.tag_groups[1]!,
      ],
    };
    vi.mocked(listTagGroups).mockResolvedValueOnce(currentGroups);
    await rerenderPanel({ reuse: { ...recorded, settings: unchangedSettings } });
    await vi.waitFor(() => expect(listTagGroups).toHaveBeenCalledTimes(2));
    expect(target.querySelector('[data-testid="reuse-group-notice"]')).toBeNull();

    vi.mocked(listTagGroups).mockRejectedValueOnce(new Error("offline"));
    await rerenderPanel({ reuse: { ...recorded, id: "unchecked-reuse" } });
    await vi.waitFor(() => expect(target.querySelector('[data-testid="reuse-group-notice"]')).not.toBeNull());
    const uncheckedNotice = target.querySelector<HTMLElement>('[data-testid="reuse-group-notice"]')!;
    expect(uncheckedNotice.textContent).toContain("Tag groups could not be checked");
    expect(uncheckedNotice.textContent).toContain("Vintage: retro, sepia, grain");
    expect(uncheckedNotice.textContent).toContain("Low Quality: lowres, blurry, artifacts");
    // Groups that could not be checked add nothing to the plain tags.
    expect(tags(target, "style-tags")).toEqual(["recorded chip"]);
    expect(tags(target, "negative-tags")).toEqual(["recorded negative"]);
  });

  it("adds the recorded tags of deleted style and negative groups to the plain tags of their kind, after the recorded ones and without repeats", async () => {
    const fetchMock = setupPresets([basePreset]);
    vi.mocked(listTagGroups).mockResolvedValueOnce([]);
    const recorded = job("succeeded", {
      id: "deleted-groups-reuse",
      preset: basePreset.name,
      workflow: basePreset.workflow,
      inputs: { prompt: "typed, base style, Sepia, retro, grain, crisp", negative_prompt: "typed negative, blurry, lowres, artifacts", steps: 20, seed: 9 },
      settings: {
        version: 2 as const,
        mode: "create" as const,
        prompt: "typed",
        negative_prompt: "typed negative",
        style_tags: ["base style", "Sepia"],
        negative_tags: ["blurry"],
        tag_groups: [
          { id: "tg-gone-1", name: "Old film", kind: "style" as const, tags: ["retro", "sepia", "grain"] },
          { id: "tg-gone-2", name: "Old crisp", kind: "style" as const, tags: ["grain", "crisp"] },
          { id: "tg-gone-neg", name: "Old negative", kind: "negative" as const, tags: ["lowres", "Blurry", "artifacts"] },
          { id: "tg-gone-3", name: "Old repeat", kind: "style" as const, tags: ["retro", "SEPIA"] },
          { id: "tg-gone-blank", name: "Old blank", kind: "style" as const, tags: ["  ", ""] },
        ],
        rating: null,
        characters: [],
      },
    });

    const target = await renderPanel({ reuse: recorded });
    await vi.waitFor(() => expect(target.querySelector('[data-testid="reuse-group-notice"]')).not.toBeNull());
    expect(tags(target, "style-tags")).toEqual(["base style", "Sepia", "retro", "grain", "crisp"]);
    expect(tags(target, "negative-tags")).toEqual(["blurry", "lowres", "artifacts"]);
    expect(target.querySelector('[data-testid="reuse-group-notice"]')?.querySelector("p")?.textContent).toBe([
      "Tag groups changed since the image was made. Check these groups before generating:",
      "• Old film (deleted; its recorded tags were added back as plain tags to Style tags: retro, grain; already there: sepia)",
      "• Old crisp (deleted; its recorded tags were added back as plain tags to Style tags: crisp; already there: grain)",
      "• Old negative (deleted; its recorded tags were added back as plain tags to Negative tags: lowres, artifacts; already there: Blurry)",
      // Every tag of this one was already there, so its line does not say any were added back.
      "• Old repeat (deleted; already there: retro, SEPIA)",
      // Its recorded tags are all blank, so there is nothing to add back or report.
      "• Old blank (deleted; recorded tags: none)",
    ].join("\n"));

    await submitForm(target);
    const request = rawSentRequest(fetchMock);
    expect(request.settings?.style_tags).toEqual(["base style", "Sepia", "retro", "grain", "crisp"]);
    expect(request.settings?.negative_tags).toEqual(["blurry", "lowres", "artifacts"]);
    expect(request.settings?.tag_groups).toEqual([]);
    expect(request.inputs?.["prompt"]).toBe("typed, base style, Sepia, retro, grain, crisp");
    expect(request.inputs?.["negative_prompt"]).toBe("typed negative, blurry, lowres, artifacts");
  });

  it("composes the original job's prompts again when the groups it used were deleted before the reuse", async () => {
    const fetchMock = setupPresets([basePreset]);
    vi.mocked(listTagGroups).mockResolvedValueOnce(tagGroupFixtures);
    const target = await renderPanel();
    await openTagGroups(target);
    await toggleTagGroup(target, "tg-style-1");
    await toggleTagGroup(target, "tg-neg-1");
    await submitForm(target, { prompt: "typed prompt", negativePrompt: "typed negative" });
    const original = rawSentRequest(fetchMock);
    expect(original.settings?.tag_groups.map((group) => group.id)).toEqual(["tg-style-1", "tg-neg-1"]);

    vi.mocked(listTagGroups).mockResolvedValueOnce([]);
    await rerenderPanel({ reuse: job("succeeded", {
      id: "original-job",
      preset: basePreset.name,
      workflow: basePreset.workflow,
      inputs: original.inputs as Job["inputs"],
      settings: original.settings,
    }) });
    await vi.waitFor(() => expect(target.querySelector('[data-testid="reuse-group-notice"]')).not.toBeNull());
    await submitForm(target);
    const reused = rawSentRequest(fetchMock);
    expect(reused.settings?.tag_groups).toEqual([]);
    expect(reused.inputs?.["prompt"]).toBe(original.inputs?.["prompt"]);
    expect(reused.inputs?.["negative_prompt"]).toBe(original.inputs?.["negative_prompt"]);
    expect(reused.inputs?.["prompt"]).toContain("retro, sepia, grain");
    expect(reused.inputs?.["negative_prompt"]).toContain("lowres, blurry, artifacts");
  });

  it("adds a deleted character group to the extra tags of a slot that was put back, also when the groups load before the cards, and not for a card that is gone", async () => {
    const fetchMock = setupPresets([basePreset, defaultPreset]);
    const first = characterCard("char-first", "First", "silver hair");
    let finishCards: (cards: CharacterCard[]) => void = () => {};
    vi.mocked(listCharacters).mockReturnValueOnce(new Promise((resolve) => { finishCards = resolve; }));
    vi.mocked(listTagGroups).mockResolvedValueOnce([]);
    const recorded = job("succeeded", {
      id: "slot-group-deleted",
      preset: "style-preset",
      workflow: "anime",
      inputs: { prompt: "2girls", negative_prompt: "", steps: 28, seed: 9 },
      settings: {
        version: 2 as const,
        prompt: "2girls",
        negative_prompt: "",
        style_tags: [],
        negative_tags: [],
        tag_groups: [],
        rating: null,
        characters: [
          {
            id: first.id,
            name: "First",
            tags: "silver hair",
            weight: 1,
            extra: "red scarf",
            tag_groups: [
              { id: "tg-gone", name: "Old outfit", kind: "style" as const, tags: ["Red scarf", "beret"] },
              { id: "tg-gone-scarf", name: "Old scarf", kind: "style" as const, tags: ["RED SCARF"] },
            ],
          },
          {
            id: "char-gone",
            name: "Gone card",
            tags: "black hair",
            weight: 1,
            tag_groups: [{ id: "tg-gone-2", name: "Old pose", kind: "style" as const, tags: ["sitting"] }],
          },
        ],
      },
    });

    const target = await renderPanel({ reuse: recorded });
    await vi.waitFor(() => expect(listTagGroups).toHaveBeenCalled());
    await act(async () => { await Promise.resolve(); });
    await act(async () => { finishCards([first]); });
    await vi.waitFor(() => expect(target.querySelector('[data-testid="reuse-group-notice"]')).not.toBeNull());
    expect(target.querySelector<HTMLTextAreaElement>('[data-testid="character-extra-A"]')?.value).toBe("red scarf, beret");
    const notice = target.querySelector<HTMLElement>('[data-testid="reuse-group-notice"]')!.textContent;
    expect(notice).toContain("Old outfit for First (deleted; its recorded tags were added back to the character's extra tags: beret; already there: Red scarf)");
    // Its only recorded tag is already in the extra tags, so its line does not say any were added back.
    expect(notice).toContain("Old scarf for First (deleted; already there: RED SCARF)");
    // The card is gone, so its group has no slot to go to; it is reported as before and the shared list stays as recorded.
    expect(notice).toContain("Old pose for Gone card (deleted; recorded tags: sitting)");
    expect(tags(target, "style-tags")).toEqual([]);

    await submitForm(target);
    const request = rawSentRequest(fetchMock);
    expect(charactersFromSettings(request)).toEqual([
      { id: first.id, name: "First", tags: "silver hair", weight: 1, extra: "red scarf, beret" },
    ]);
    expect(request.inputs?.["prompt"]).not.toContain("sitting");
  });

  it("treats a bracketed group in a slot's extra tags as one tag when adding a deleted character group back", async () => {
    setupPresets([basePreset, defaultPreset]);
    const first = characterCard("char-first", "First", "silver hair");
    vi.mocked(listCharacters).mockResolvedValueOnce([first]);
    vi.mocked(listTagGroups).mockResolvedValueOnce([]);
    const recorded = job("succeeded", {
      id: "slot-group-bracketed",
      preset: "style-preset",
      workflow: "anime",
      inputs: { prompt: "1girl", negative_prompt: "", steps: 28, seed: 9 },
      settings: {
        version: 2 as const,
        prompt: "1girl",
        negative_prompt: "",
        style_tags: [],
        negative_tags: [],
        tag_groups: [],
        rating: null,
        characters: [{
          id: first.id,
          name: "First",
          tags: "silver hair",
          weight: 1,
          extra: "(red scarf, beret, smile:1.2)",
          tag_groups: [{ id: "tg-gone", name: "Old outfit", kind: "style" as const, tags: ["beret", "(Red scarf, beret, smile:1.2)"] }],
        }],
      },
    });

    const target = await renderPanel({ reuse: recorded });
    await vi.waitFor(() => expect(target.querySelector('[data-testid="reuse-group-notice"]')).not.toBeNull());
    expect(target.querySelector<HTMLTextAreaElement>('[data-testid="character-extra-A"]')?.value).toBe("(red scarf, beret, smile:1.2), beret");
    expect(target.querySelector<HTMLElement>('[data-testid="reuse-group-notice"]')!.textContent).toContain(
      "Old outfit for First (deleted; its recorded tags were added back to the character's extra tags: beret; already there: (Red scarf, beret, smile:1.2))",
    );
  });

  it("does not select a shared group that has become the other kind and adds its recorded tags to the plain tags of its recorded kind", async () => {
    const fetchMock = setupPresets([basePreset]);
    const [vintage, crisp, lowQuality] = tagGroupFixtures;
    vi.mocked(listTagGroups).mockResolvedValueOnce([
      { ...vintage!, kind: "negative" },
      crisp!,
      { ...lowQuality!, kind: "style" },
    ]);
    const recorded = job("succeeded", {
      id: "kind-changed-reuse",
      preset: basePreset.name,
      workflow: basePreset.workflow,
      inputs: { prompt: "typed", negative_prompt: "typed negative", steps: 20, seed: 9 },
      settings: {
        version: 2 as const,
        mode: "create" as const,
        prompt: "typed",
        negative_prompt: "typed negative",
        style_tags: [],
        negative_tags: [],
        tag_groups: [
          { id: vintage!.id, name: "Vintage", kind: "style" as const, tags: ["retro", "sepia", "grain"] },
          { id: crisp!.id, name: "Crisp", kind: "style" as const, tags: ["crisp"] },
          { id: lowQuality!.id, name: "Low Quality", kind: "negative" as const, tags: ["lowres", "blurry", "artifacts"] },
        ],
        rating: null,
        characters: [],
      },
    });

    const target = await renderPanel({ reuse: recorded });
    await vi.waitFor(() => expect(target.querySelector('[data-testid="reuse-group-notice"]')).not.toBeNull());
    expect(target.querySelector('[data-testid="reuse-group-notice"]')?.querySelector("p")?.textContent).toBe([
      "Tag groups changed since the image was made. Check these groups before generating:",
      "• Vintage (now Vintage, a negative group, so it was not selected; its recorded tags were added back as plain tags to Style tags: retro, sepia, grain)",
      // An edited group of the same kind keeps its current definition.
      "• Crisp (edited; recorded tags: crisp; current tags: Sepia, crisp)",
      "• Low Quality (now Low Quality, a style group, so it was not selected; its recorded tags were added back as plain tags to Negative tags: lowres, blurry, artifacts)",
    ].join("\n"));
    expect(tags(target, "style-tags")).toEqual(["retro", "sepia", "grain"]);
    expect(tags(target, "negative-tags")).toEqual(["lowres", "blurry", "artifacts"]);

    await submitForm(target);
    const request = rawSentRequest(fetchMock);
    expect(request.settings?.tag_groups).toEqual([{ id: crisp!.id, name: "Crisp", kind: "style", tags: ["Sepia", "crisp"] }]);
    expect(request.inputs?.["prompt"]).toBe("typed, retro, sepia, grain, crisp");
    expect(request.inputs?.["negative_prompt"]).toBe("typed negative, lowres, blurry, artifacts");
  });

  it("names recorded pack modules as unchecked when the packs report errors, and still adds back a deleted database group", async () => {
    const fetchMock = setupPresets([basePreset]);
    const clearSky = {
      id: "pack:weather-set:clear", name: "Clear sky", label: "", group_label: "", description: "", kind: "style" as const,
      category: "scene", group: "Weather", pick: "many" as const, pack: "weather-set",
      pack_title: "Weather notes", tags: ["blue sky"], source: "pack" as const,
    };
    vi.mocked(listTagGroups).mockResolvedValueOnce([]);
    vi.mocked(listPromptModules).mockResolvedValueOnce({
      modules: [clearSky], errors: [{ path: "packs/rain.yaml", message: "unreadable" }], error_count: 1,
    });
    const recorded = job("succeeded", {
      id: "pack-errors-reuse",
      preset: basePreset.name,
      workflow: basePreset.workflow,
      inputs: { prompt: "typed", negative_prompt: "", steps: 20, seed: 9 },
      settings: {
        version: 2 as const,
        mode: "create" as const,
        prompt: "typed",
        negative_prompt: "",
        style_tags: [],
        negative_tags: [],
        tag_groups: [
          { id: "tg-style-1", name: "Vintage", kind: "style" as const, tags: ["retro", "sepia", "grain"] },
          { id: clearSky.id, name: "Clear sky", kind: "style" as const, tags: ["blue sky"] },
          { id: "pack:weather-set:rain", name: "Old rain", kind: "style" as const, tags: ["soft drizzle"] },
        ],
        rating: null,
        characters: [],
      },
    });

    const target = await renderPanel({ reuse: recorded });
    await vi.waitFor(() => expect(target.querySelector('[data-testid="reuse-group-notice"]')).not.toBeNull());
    expect(target.querySelector('[data-testid="reuse-group-notice"]')?.querySelector("p")?.textContent).toBe([
      "Tag groups changed since the image was made. Check these groups before generating:",
      "• Vintage (deleted; its recorded tags were added back as plain tags to Style tags: retro, sepia, grain)",
      "• Old rain (could not be checked; recorded tags: soft drizzle)",
    ].join("\n"));
    expect(tags(target, "style-tags")).toEqual(["retro", "sepia", "grain"]);
    await submitForm(target);
    expect(rawSentRequest(fetchMock).settings?.tag_groups).toEqual([
      { id: clearSky.id, name: "Clear sky", kind: "style", tags: ["blue sky"] },
    ]);
  });

  it("leaves out fallback tags that the api would refuse and says which and why", async () => {
    const fetchMock = setupPresets([basePreset, defaultPreset]);
    const first = characterCard("char-first", "First", "silver hair");
    vi.mocked(listCharacters).mockResolvedValueOnce([first]);
    vi.mocked(listTagGroups).mockResolvedValueOnce([]);
    const recordedTags = Array.from({ length: 127 }, (_, index) => `t${index + 1}`);
    const longTag = "x".repeat(129);
    const longExtra = "e".repeat(4090);
    const recorded = job("succeeded", {
      id: "fallback-limits",
      preset: "style-preset",
      workflow: "anime",
      inputs: { prompt: "1girl", negative_prompt: "", steps: 28, seed: 9 },
      settings: {
        version: 2 as const,
        prompt: "1girl",
        negative_prompt: "",
        style_tags: recordedTags,
        negative_tags: [],
        tag_groups: [{ id: "tg-gone", name: "Wide", kind: "style" as const, tags: ["a", longTag, "b"] }],
        rating: null,
        characters: [{
          id: first.id,
          name: "First",
          tags: "silver hair",
          weight: 1,
          extra: longExtra,
          tag_groups: [{ id: "tg-gone-hat", name: "Hat", kind: "style" as const, tags: ["ok", "beret"] }],
        }],
      },
    });

    const target = await renderPanel({ reuse: recorded });
    await vi.waitFor(() => expect(target.querySelector('[data-testid="reuse-group-notice"]')).not.toBeNull());
    expect(target.querySelector('[data-testid="reuse-group-notice"]')?.querySelector("p")?.textContent).toBe([
      "Tag groups changed since the image was made. Check these groups before generating:",
      `• Wide (deleted; its recorded tags were added back as plain tags to Style tags: a; left out, longer than 128 characters: ${longTag}; left out, the list would exceed 128 tags: b)`,
      "• Hat for First (deleted; its recorded tags were added back to the character's extra tags: ok; left out, the extra tags would exceed 4096 characters: beret)",
    ].join("\n"));
    expect(tags(target, "style-tags")).toEqual([...recordedTags, "a"]);
    expect(target.querySelector<HTMLTextAreaElement>('[data-testid="character-extra-A"]')?.value).toBe(`${longExtra}, ok`);

    await submitForm(target);
    const request = rawSentRequest(fetchMock);
    expect(request.settings?.style_tags).toHaveLength(128);
    expect(charactersFromSettings(request)?.[0]?.extra).toHaveLength(4094);
  });

  it("ignores the group check of an earlier reuse that a later one replaced", async () => {
    setupPresets([basePreset]);
    let finishEarlier: (groups: typeof tagGroupFixtures) => void = () => {};
    vi.mocked(listTagGroups).mockReturnValueOnce(new Promise((resolve) => { finishEarlier = resolve; }));
    const settings = (styleTags: string[], groups: { id: string; name: string; kind: "style"; tags: string[] }[]) => ({
      version: 2 as const,
      mode: "create" as const,
      prompt: "typed",
      negative_prompt: "",
      style_tags: styleTags,
      negative_tags: [],
      tag_groups: groups,
      rating: null,
      characters: [],
    });
    const reuse = (id: string, jobSettings: ReturnType<typeof settings>) => job("succeeded", {
      id, preset: basePreset.name, workflow: basePreset.workflow, inputs: { prompt: "typed", negative_prompt: "", steps: 20, seed: 9 }, settings: jobSettings,
    });

    const target = await renderPanel({ reuse: reuse("earlier", settings(["earlier chip"], [{ id: "tg-gone", name: "Old film", kind: "style", tags: ["retro"] }])) });
    await vi.waitFor(() => expect(listTagGroups).toHaveBeenCalled());
    await rerenderPanel({ reuse: reuse("later", settings(["later chip"], [])) });
    await act(async () => { finishEarlier([]); });

    expect(tags(target, "style-tags")).toEqual(["later chip"]);
    expect(target.querySelector('[data-testid="reuse-group-notice"]')).toBeNull();
  });

  it("adds a character's fallback tags onto the extra tags the user typed while the check ran, and says what it added", async () => {
    const fetchMock = setupPresets([basePreset, defaultPreset]);
    const first = characterCard("char-first", "First", "silver hair");
    vi.mocked(listCharacters).mockResolvedValueOnce([first]);
    let finishGroups: (groups: typeof tagGroupFixtures) => void = () => {};
    vi.mocked(listTagGroups).mockReturnValueOnce(new Promise((resolve) => { finishGroups = resolve; }));
    const recorded = job("succeeded", {
      id: "extra-typed-during-check",
      preset: "style-preset",
      workflow: "anime",
      inputs: { prompt: "1girl", negative_prompt: "", steps: 28, seed: 9 },
      settings: {
        version: 2 as const,
        prompt: "1girl",
        negative_prompt: "",
        style_tags: [],
        negative_tags: [],
        tag_groups: [],
        rating: null,
        characters: [{
          id: first.id, name: "First", tags: "silver hair", weight: 1, extra: "red scarf",
          tag_groups: [{ id: "tg-gone", name: "Old hat", kind: "style" as const, tags: ["beret", "Smile"] }],
        }],
      },
    });

    const target = await renderPanel({ reuse: recorded });
    await vi.waitFor(() => expect(target.querySelector<HTMLTextAreaElement>('[data-testid="character-extra-A"]')?.value).toBe("red scarf"));
    await act(async () => { enterValue(target.querySelector<HTMLTextAreaElement>('[data-testid="character-extra-A"]')!, "red scarf, smile"); });
    await act(async () => { finishGroups([]); });
    await vi.waitFor(() => expect(target.querySelector('[data-testid="reuse-group-notice"]')).not.toBeNull());

    expect(target.querySelector<HTMLTextAreaElement>('[data-testid="character-extra-A"]')?.value).toBe("red scarf, smile, beret");
    expect(target.querySelector('[data-testid="reuse-group-notice"]')?.textContent)
      .toContain("Old hat for First (deleted; its recorded tags were added back to the character's extra tags: beret; already there: Smile)");
    await submitForm(target);
    const request = rawSentRequest(fetchMock);
    expect(charactersFromSettings(request)?.[0]?.extra).toBe("red scarf, smile, beret");
    expect(request.inputs?.["prompt"]).toContain("silver hair, red scarf, smile, beret");
  });

  it("adds nothing for a character removed from its slot while the check ran, and lists its group's recorded tags", async () => {
    const fetchMock = setupPresets([basePreset, defaultPreset]);
    const first = characterCard("char-first", "First", "silver hair");
    vi.mocked(listCharacters).mockResolvedValueOnce([first]);
    let finishGroups: (groups: typeof tagGroupFixtures) => void = () => {};
    vi.mocked(listTagGroups).mockReturnValueOnce(new Promise((resolve) => { finishGroups = resolve; }));
    const recorded = job("succeeded", {
      id: "card-removed-during-check",
      preset: "style-preset",
      workflow: "anime",
      inputs: { prompt: "1girl", negative_prompt: "", steps: 28, seed: 9 },
      settings: {
        version: 2 as const,
        prompt: "1girl",
        negative_prompt: "",
        style_tags: [],
        negative_tags: [],
        tag_groups: [],
        rating: null,
        characters: [{
          id: first.id, name: "First", tags: "silver hair", weight: 1, extra: "red scarf",
          tag_groups: [{ id: "tg-gone", name: "Old hat", kind: "style" as const, tags: ["beret"] }],
        }],
      },
    });

    const target = await renderPanel({ reuse: recorded });
    await vi.waitFor(() => expect(target.querySelector('[aria-label="Remove First"]')).not.toBeNull());
    await act(async () => { target.querySelector<HTMLButtonElement>('[aria-label="Remove First"]')!.click(); });
    expect(target.querySelector('[data-testid="character-extra-A"]')).toBeNull();
    await act(async () => { finishGroups([]); });
    await vi.waitFor(() => expect(target.querySelector('[data-testid="reuse-group-notice"]')).not.toBeNull());

    const notice = target.querySelector('[data-testid="reuse-group-notice"]')!.textContent;
    expect(notice).toContain("Old hat for First (deleted; recorded tags: beret)");
    expect(notice).not.toContain("added back");
    expect(tags(target, "style-tags")).toEqual([]);
    await submitForm(target);
    const request = rawSentRequest(fetchMock);
    expect(charactersFromSettings(request)).toEqual([]);
    expect(request.inputs?.["prompt"]).not.toContain("beret");
  });

  it("adds fallback tags against the Style chips the user added while the check ran, up to the limit", async () => {
    const fetchMock = setupPresets([basePreset]);
    let finishGroups: (groups: typeof tagGroupFixtures) => void = () => {};
    vi.mocked(listTagGroups).mockReturnValueOnce(new Promise((resolve) => { finishGroups = resolve; }));
    const recordedTags = Array.from({ length: 126 }, (_, index) => `t${index + 1}`);
    const recorded = job("succeeded", {
      id: "chip-added-during-check",
      preset: basePreset.name,
      workflow: basePreset.workflow,
      inputs: { prompt: "typed", negative_prompt: "", steps: 20, seed: 9 },
      settings: {
        version: 2 as const,
        mode: "create" as const,
        prompt: "typed",
        negative_prompt: "",
        style_tags: recordedTags,
        negative_tags: [],
        tag_groups: [{ id: "tg-gone", name: "Old film", kind: "style" as const, tags: ["a", "b", "c"] }],
        rating: null,
        characters: [],
      },
    });

    const target = await renderPanel({ reuse: recorded });
    await vi.waitFor(() => expect(listTagGroups).toHaveBeenCalled());
    const toggle = target.querySelector<HTMLButtonElement>('[data-testid="toggle-style-tags"]')!;
    const input = target.querySelector<HTMLInputElement>("#style-tags")!;
    await act(async () => { toggle.click(); });
    const collapse = input.closest<HTMLElement>('[style*="display"]')!;
    await act(async () => {
      await vi.waitFor(() => expect(collapse.style.display).not.toBe("none"));
    });
    await act(async () => { input.focus(); });
    await act(async () => { enterValue(input, "warm light"); });
    await act(async () => { input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", code: "Enter", bubbles: true })); });
    expect(tags(target, "style-tags")).toEqual([...recordedTags, "warm light"]);
    await act(async () => { finishGroups([]); });
    await vi.waitFor(() => expect(target.querySelector('[data-testid="reuse-group-notice"]')).not.toBeNull());

    expect(tags(target, "style-tags")).toEqual([...recordedTags, "warm light", "a"]);
    expect(target.querySelector('[data-testid="reuse-group-notice"]')?.textContent)
      .toContain("Old film (deleted; its recorded tags were added back as plain tags to Style tags: a; left out, the list would exceed 128 tags: b, c)");
    await submitForm(target);
    expect(rawSentRequest(fetchMock).settings?.style_tags).toEqual([...recordedTags, "warm light", "a"]);
  });

  it("adds a restored unsaved character's deleted group to its extra tags when the cards cannot be loaded", async () => {
    const fetchMock = setupPresets([basePreset, defaultPreset]);
    vi.mocked(listCharacters).mockRejectedValueOnce(new Error("cards offline"));
    vi.mocked(listTagGroups).mockResolvedValueOnce([]);
    const recorded = job("succeeded", {
      id: "draft-group-deleted",
      preset: "style-preset",
      workflow: "anime",
      inputs: { prompt: "1girl", negative_prompt: "", steps: 28, seed: 9 },
      settings: {
        version: 2 as const,
        prompt: "1girl",
        negative_prompt: "",
        style_tags: [],
        negative_tags: [],
        tag_groups: [],
        rating: null,
        characters: [{
          id: "draft-1", name: "Rikka", tags: "pink hair", weight: 1, draft: true,
          tag_groups: [{ id: "tg-gone", name: "Old hat", kind: "style" as const, tags: ["beret"] }],
        }],
      },
    });

    const target = await renderPanel({ reuse: recorded });
    await vi.waitFor(() => expect(target.querySelector('[data-testid="reuse-group-notice"]')).not.toBeNull());
    expect(target.querySelector('[data-testid="reuse-group-notice"]')?.textContent)
      .toContain("Old hat for Rikka (deleted; its recorded tags were added back to the character's extra tags: beret)");
    expect(target.querySelector<HTMLTextAreaElement>('[data-testid="character-extra-A"]')?.value).toBe("beret");
    await submitForm(target);
    expect(charactersFromSettings(rawSentRequest(fetchMock))?.[0]).toMatchObject({ id: "draft-1", draft: true, extra: "beret" });
  });

  it("adds nothing for a deleted group of a card that did not fit in the two slots", async () => {
    setupPresets([basePreset, defaultPreset]);
    const cards = [
      characterCard("char-first", "First", "silver hair"),
      characterCard("char-second", "Second", "black hair"),
      characterCard("char-third", "Third", "red hair"),
    ];
    vi.mocked(listCharacters).mockResolvedValueOnce(cards);
    vi.mocked(listTagGroups).mockResolvedValueOnce([]);
    const recorded = job("succeeded", {
      id: "group-of-unfitted-card",
      preset: "style-preset",
      workflow: "anime",
      inputs: { prompt: "3girls", negative_prompt: "", steps: 28, seed: 9 },
      settings: {
        version: 2 as const,
        prompt: "3girls",
        negative_prompt: "",
        style_tags: [],
        negative_tags: [],
        tag_groups: [],
        rating: null,
        characters: cards.map((card) => ({
          id: card.id, name: card.name, tags: card.prompt_tags, weight: 1,
          ...(card.id === "char-third" ? { tag_groups: [{ id: "tg-gone", name: "Old hat", kind: "style" as const, tags: ["beret"] }] } : {}),
        })),
      },
    });

    const target = await renderPanel({ reuse: recorded });
    await vi.waitFor(() => expect(target.querySelector('[data-testid="reuse-group-notice"]')).not.toBeNull());
    await vi.waitFor(() => expect(target.querySelector('[aria-label="Remove Second"]')).not.toBeNull());
    expect(target.querySelector('[data-testid="reuse-group-notice"]')?.textContent).toContain("Old hat for Third (deleted; recorded tags: beret)");
    expect(target.querySelector<HTMLTextAreaElement>('[data-testid="character-extra-A"]')?.value).toBe("");
    expect(target.querySelector<HTMLTextAreaElement>('[data-testid="character-extra-B"]')?.value).toBe("");
    expect(tags(target, "style-tags")).toEqual([]);
  });

  it("keeps a character's added-back tags inside its weight group and its Side by side region", async () => {
    const fetchMock = setupPresets([basePreset, defaultPreset]);
    const first = characterCard("char-first", "First", "silver hair");
    const second = characterCard("char-second", "Second", "black hair");
    vi.mocked(listCharacters).mockResolvedValueOnce([first, second]);
    vi.mocked(listTagGroups).mockResolvedValueOnce([]);
    const recorded = job("succeeded", {
      id: "slot-fallback-placement",
      preset: "style-preset",
      workflow: "anime",
      inputs: { prompt: "2girls", negative_prompt: "", steps: 28, seed: 9 },
      settings: {
        version: 2 as const,
        prompt: "2girls",
        negative_prompt: "",
        style_tags: [],
        negative_tags: [],
        tag_groups: [],
        rating: null,
        layout: "side_by_side" as const,
        characters: [
          {
            id: first.id, name: "First", tags: "silver hair", weight: 1.2,
            tag_groups: [{ id: "tg-gone", name: "Old hat", kind: "style" as const, tags: ["beret"] }],
          },
          { id: second.id, name: "Second", tags: "black hair", weight: 1 },
        ],
      },
    });

    const target = await renderPanel({ reuse: recorded });
    await vi.waitFor(() => expect(target.querySelector('[data-testid="reuse-group-notice"]')).not.toBeNull());
    await vi.waitFor(() => expect(target.querySelector('[aria-label="Remove Second"]')).not.toBeNull());
    await submitForm(target);
    const sideBySide = rawSentRequest(fetchMock);
    expect(sideBySide.regions?.parts).toEqual(["(silver hair, beret:1.2)", "black hair"]);
    expect(sideBySide.inputs?.["prompt"]).not.toContain("beret");

    await chooseLayout(target, "blend");
    await submitForm(target);
    expect(rawSentRequest(fetchMock).inputs?.["prompt"]).toBe("(silver hair, beret:1.2), black hair, 2girls");
  });

  it("reuses version 2 character snapshots in order and reports edited and deleted cards", async () => {
    const stable = characterCard("char-stable", "Stable", "same traits");
    const edited = characterCard("char-edited", "Current name", "current traits");
    vi.mocked(listCharacters).mockResolvedValueOnce([stable, edited]);
    const fetchMock = setupPresets([defaultPreset]);
    const settings = {
      version: 2 as const,
      prompt: "typed prompt",
      negative_prompt: "typed negative",
      style_tags: [],
      negative_tags: [],
      tag_groups: [],
      rating: null,
      characters: [
        { id: stable.id, name: stable.name, tags: stable.prompt_tags },
        { id: edited.id, name: "Old name", tags: "old traits" },
        { id: "char-deleted", name: "Deleted", tags: "recorded traits" },
      ],
    };
    const recorded = job("succeeded", {
      id: "cast-reuse",
      preset: "style-preset",
      workflow: "anime",
      inputs: { prompt: "typed prompt", negative_prompt: "typed negative", seed: 9, steps: 28 },
      settings,
    });
    const target = await renderPanel({ reuse: recorded });
    await vi.waitFor(() => expect(target.querySelector('[data-testid="reuse-cast-notice"]')).not.toBeNull());

    expect(target.querySelector('[aria-label="Remove Stable"]')).not.toBeNull();
    expect(target.querySelector('[aria-label="Remove Current name"]')).not.toBeNull();
    expect(target.querySelector('[aria-label="Remove Deleted"]')).toBeNull();
    const notice = target.querySelector<HTMLElement>('[data-testid="reuse-cast-notice"]')!;
    const noticeLines = [...notice.querySelectorAll("p")].map((line) => line.textContent ?? "");
    expect(noticeLines).toHaveLength(3);
    expect(noticeLines[1]).toContain("Old name (now Current name; recorded tags: old traits; current tags: current traits)");
    expect(noticeLines[2]).toContain("Deleted (deleted; recorded tags: recorded traits)");
    expect(notice.querySelector("button")).not.toBeNull();
    await act(async () => { notice.querySelector<HTMLButtonElement>("button")!.click(); });
    expect(target.querySelector('[data-testid="reuse-cast-notice"]')).toBeNull();

    await submitForm(target);
    const request = rawSentRequest(fetchMock);
    expect(charactersFromSettings(request)).toEqual([
      { id: stable.id, name: stable.name, tags: stable.prompt_tags, weight: 1 },
      { id: edited.id, name: edited.name, tags: edited.prompt_tags, weight: 1 },
    ]);

    await rerenderPanel({ reuse: job("succeeded", {
      id: "legacy-clears-cast",
      preset: "style-preset",
      workflow: "anime",
      inputs: { prompt: "legacy prompt", negative_prompt: "", seed: 10, steps: 28 },
      settings: null,
    }) });
    expect(target.querySelectorAll('[data-testid="character-chip-remove"]')).toHaveLength(0);
    expect(target.querySelector('[data-testid="reuse-cast-notice"]')).toBeNull();

    await rerenderPanel({ reuse: { ...recorded, id: "unchanged-cast", settings: {
      ...settings,
      characters: [{ id: stable.id, name: stable.name, tags: stable.prompt_tags }],
    } } });
    expect(target.querySelector('[data-testid="reuse-cast-notice"]')).toBeNull();
    expect(target.querySelector('[aria-label="Remove Stable"]')).not.toBeNull();
  });

  it("lists recorded version 2 cards when the current cards cannot be loaded", async () => {
    vi.mocked(listCharacters).mockRejectedValueOnce(new Error("offline"));
    setupPresets([defaultPreset]);
    const target = await renderPanel({ reuse: job("succeeded", {
      id: "unavailable-cast",
      preset: "style-preset",
      workflow: "anime",
      inputs: { prompt: "typed prompt", negative_prompt: "", seed: 9, steps: 28 },
      settings: {
        version: 2,
        prompt: "typed prompt",
        negative_prompt: "",
        style_tags: [],
        negative_tags: [],
        tag_groups: [],
        rating: null,
        characters: [{ id: "char-gone", name: "Recorded", tags: "old traits" }],
      },
    }) });

    await vi.waitFor(() => expect(target.querySelector('[data-testid="reuse-cast-notice"]')).not.toBeNull());
    expect(target.querySelector('[data-testid="reuse-cast-notice"]')?.textContent).toContain("Recorded: old traits");
    expect(target.querySelector('[aria-label="Remove Recorded"]')).toBeNull();
    expect(target.querySelectorAll('[data-testid="character-chip-remove"]')).toHaveLength(0);
  });

  it("reports same-count tag replacements and tag reordering during reuse", async () => {
    setupPresets([basePreset, defaultPreset]);
    const recorded = job("succeeded", {
      id: "same-count-tag-reuse",
      preset: "style-preset",
      workflow: "anime",
      inputs: { prompt: "typed prompt", negative_prompt: "typed negative", steps: 28, seed: 9 },
      settings: {
        version: 1,
        prompt: "typed prompt",
        negative_prompt: "typed negative",
        style_tags: [],
        negative_tags: [],
        tag_groups: [
          { id: "tg-style-1", name: "Vintage", kind: "style", tags: ["retro", "sepia", "grain"] },
          { id: "tg-style-2", name: "Order Only", kind: "style", tags: ["first", "second"] },
        ],
        rating: null,
        character: null,
      },
    });
    vi.mocked(listTagGroups).mockResolvedValueOnce([
      { ...tagGroupFixtures[0]!, tags: ["retro", "sepia", "noise"] },
      { ...tagGroupFixtures[1]!, name: "Order Only", tags: ["second", "first"] },
    ]);

    const target = await renderPanel({ reuse: recorded });
    await vi.waitFor(() =>
      expect(target.querySelector('[data-testid="reuse-group-notice"]')).not.toBeNull(),
    );
    const notice = target.querySelector<HTMLElement>('[data-testid="reuse-group-notice"]')!;
    expect(notice.textContent).toContain(
      "Vintage (edited; recorded tags: retro, sepia, grain; current tags: retro, sepia, noise)",
    );
    expect(notice.textContent).toContain(
      "Order Only (edited; recorded tags: first, second; current tags: second, first)",
    );
  });

  it("clears an earlier group notice on structured reuse with no groups", async () => {
    setupPresets([basePreset, defaultPreset]);
    const settings = {
      version: 1 as const,
      prompt: "typed prompt",
      negative_prompt: "typed negative",
      style_tags: [],
      negative_tags: [],
      tag_groups: [
        { id: "tg-style-1", name: "Vintage", kind: "style" as const, tags: ["retro", "sepia", "grain"] },
      ],
      rating: null,
      character: null,
    };
    const previousReuse = job("succeeded", {
      id: "reuse-with-group-notice",
      preset: "style-preset",
      workflow: "anime",
      inputs: { prompt: "typed prompt", negative_prompt: "typed negative", steps: 28, seed: 9 },
      settings,
    });
    vi.mocked(listTagGroups).mockResolvedValueOnce([
      { ...tagGroupFixtures[0]!, tags: ["current paint"] },
    ]);

    const target = await renderPanel({ reuse: previousReuse });
    await vi.waitFor(() =>
      expect(target.querySelector('[data-testid="reuse-group-notice"]')).not.toBeNull(),
    );
    await rerenderPanel({
      reuse: job("succeeded", {
        id: "reuse-without-groups",
        preset: "style-preset",
        workflow: "anime",
        inputs: { prompt: "next prompt", negative_prompt: "next negative", steps: 28, seed: 10 },
        settings: { ...settings, tag_groups: [] },
      }),
    });

    expect(target.querySelector('[data-testid="reuse-group-notice"]')).toBeNull();
  });

  it("restores each character's own tag groups, names the character in the change notice and clears them on the next reuse", async () => {
    const fetchMock = setupPresets([basePreset, defaultPreset]);
    const first = characterCard("char-first", "First", "silver hair");
    const second = characterCard("char-second", "Second", "black hair");
    const editedMaid = { ...slotGroupFixtures[1]!, tags: ["maid"] };
    vi.mocked(listTagGroups).mockResolvedValueOnce([slotGroupFixtures[0]!, editedMaid, slotGroupFixtures[2]!]);
    vi.mocked(listCharacters).mockResolvedValueOnce([first, second]);
    const recordedSettings = {
      version: 2 as const,
      prompt: "2girls",
      negative_prompt: "",
      style_tags: [],
      negative_tags: [],
      tag_groups: [],
      rating: null,
      characters: [
        {
          id: first.id,
          name: "First",
          tags: "silver hair",
          weight: 1,
          tag_groups: [{ id: "tg-outfit-1", name: "White shirt", kind: "style" as const, tags: ["white shirt", "necktie"] }],
        },
        {
          id: second.id,
          name: "Second",
          tags: "black hair",
          weight: 1,
          tag_groups: [
            { id: "tg-outfit-2", name: "Maid", kind: "style" as const, tags: ["maid", "maid headdress"] },
            { id: "tg-gone", name: "Gone", kind: "style" as const, tags: ["old"] },
          ],
        },
      ],
    };
    const reuse = (id: string, settings: typeof recordedSettings) => job("succeeded", {
      id,
      preset: "style-preset",
      workflow: "anime",
      inputs: { prompt: "2girls", negative_prompt: "", steps: 28, seed: 9 },
      settings,
    });

    const target = await renderPanel({ reuse: reuse("slot-group-reuse", recordedSettings) });
    await vi.waitFor(() => expect(target.querySelector('[data-testid="reuse-group-notice"]')).not.toBeNull());
    await vi.waitFor(() => expect(target.querySelector('[aria-label="Remove Second"]')).not.toBeNull());
    const notice = target.querySelector<HTMLElement>('[data-testid="reuse-group-notice"]')!.textContent;
    expect(notice).toContain("Maid for Second (edited; recorded tags: maid, maid headdress; current tags: maid)");
    expect(notice).toContain("Gone for Second (deleted; its recorded tags were added back to the character's extra tags: old)");
    expect(notice).not.toContain("White shirt");
    expect(target.querySelector<HTMLTextAreaElement>('[data-testid="character-extra-A"]')?.value).toBe("");
    expect(target.querySelector<HTMLTextAreaElement>('[data-testid="character-extra-B"]')?.value).toBe("old");
    expect(tags(target, "style-tags")).toEqual([]);

    await openTagGroups(target);
    const labels = document.body.querySelector('[data-testid="tag-target"]')!.textContent;
    expect(labels).toContain("A: First · 1");
    expect(labels).toContain("B: Second · 1");
    await chooseTagTarget("A");
    expect(groupPressed("tg-outfit-1")).toBe("true");
    await chooseTagTarget("B");
    expect(groupPressed("tg-outfit-2")).toBe("true");
    await submitForm(target);
    const request = rawSentRequest(fetchMock);
    expect(charactersFromSettings(request)?.[1]?.tag_groups).toEqual([
      { id: "tg-outfit-2", name: "Maid", kind: "style", tags: ["maid"] },
    ]);
    expect(charactersFromSettings(request)?.[1]?.extra).toBe("old");

    await rerenderPanel({
      reuse: reuse("slot-group-reuse-plain", {
        ...recordedSettings,
        characters: recordedSettings.characters.map(({ tag_groups: _dropped, ...card }) => card as typeof card & { tag_groups: never[] }),
      }),
    });
    await vi.waitFor(() => expect(target.querySelector('[data-testid="reuse-group-notice"]')).toBeNull());
    await vi.waitFor(() => expect(target.querySelector('[data-testid="tag-group-selected-count"]')?.textContent).toBe("0 selected"));
    await submitForm(target);
    for (const character of charactersFromSettings(rawSentRequest(fetchMock)) ?? []) {
      expect(character).not.toHaveProperty("tag_groups");
    }
  });

  it("names every recorded character group in the notice when the groups cannot be loaded", async () => {
    setupPresets([basePreset, defaultPreset]);
    const first = characterCard("char-first", "First", "silver hair");
    vi.mocked(listTagGroups).mockRejectedValueOnce(new Error("offline"));
    vi.mocked(listCharacters).mockResolvedValueOnce([first]);
    const recorded = job("succeeded", {
      id: "slot-group-offline",
      preset: "style-preset",
      workflow: "anime",
      inputs: { prompt: "1girl", negative_prompt: "", steps: 28, seed: 9 },
      settings: {
        version: 2 as const,
        prompt: "1girl",
        negative_prompt: "",
        style_tags: [],
        negative_tags: [],
        tag_groups: [],
        rating: null,
        characters: [{
          id: first.id,
          name: "First",
          tags: "silver hair",
          weight: 1,
          tag_groups: [{ id: "tg-outfit-1", name: "White shirt", kind: "style" as const, tags: ["white shirt"] }],
        }],
      },
    });

    const target = await renderPanel({ reuse: recorded });
    await vi.waitFor(() => expect(target.querySelector('[data-testid="reuse-group-notice"]')).not.toBeNull());
    expect(target.querySelector('[data-testid="reuse-group-notice"]')?.textContent)
      .toContain("White shirt for First: white shirt");
    expect(target.querySelector('[data-testid="tag-group-selected-count"]')?.textContent).toBe("0 selected");
    await vi.waitFor(() => expect(target.querySelector('[aria-label="Remove First"]')).not.toBeNull());
    expect(target.querySelector<HTMLTextAreaElement>('[data-testid="character-extra-A"]')?.value).toBe("");
  });

  it("names the recorded groups of a character card that no longer exists in the card notice", async () => {
    setupPresets([basePreset, defaultPreset]);
    vi.mocked(listCharacters).mockResolvedValueOnce([]);
    vi.mocked(listTagGroups).mockResolvedValueOnce(slotGroupFixtures);
    const recorded = job("succeeded", {
      id: "slot-group-deleted-card",
      preset: "style-preset",
      workflow: "anime",
      inputs: { prompt: "1girl", negative_prompt: "", steps: 28, seed: 9 },
      settings: {
        version: 2 as const,
        prompt: "1girl",
        negative_prompt: "",
        style_tags: [],
        negative_tags: [],
        tag_groups: [],
        rating: null,
        characters: [{
          id: "char-gone",
          name: "Gone card",
          tags: "silver hair",
          weight: 1,
          tag_groups: [
            { id: "tg-outfit-1", name: "White shirt", kind: "style" as const, tags: ["white shirt", "necktie"] },
            { id: "tg-light-1", name: "Rim light", kind: "style" as const, tags: ["rim light"] },
          ],
        }],
      },
    });

    const target = await renderPanel({ reuse: recorded });
    await vi.waitFor(() => expect(target.querySelector('[data-testid="reuse-cast-notice"]')).not.toBeNull());
    expect(target.querySelector('[data-testid="reuse-cast-notice"]')?.textContent)
      .toContain("Gone card (deleted; recorded tags: silver hair; recorded groups: White shirt, Rim light)");
  });

  it("holds the submit while a reused job's tag groups are loading, then submits the restored slot groups", async () => {
    const fetchMock = setupPresets([basePreset, defaultPreset]);
    const first = characterCard("char-first", "First", "silver hair");
    vi.mocked(listCharacters).mockResolvedValueOnce([first]);
    let finishLoading: (groups: typeof slotGroupFixtures) => void = () => {};
    vi.mocked(listTagGroups).mockReturnValueOnce(new Promise((resolve) => { finishLoading = resolve; }));
    const recorded = job("succeeded", {
      id: "slot-group-slow-load",
      preset: "style-preset",
      workflow: "anime",
      inputs: { prompt: "1girl", negative_prompt: "", steps: 28, seed: 9 },
      settings: {
        version: 2 as const,
        prompt: "1girl",
        negative_prompt: "",
        style_tags: [],
        negative_tags: [],
        tag_groups: [],
        rating: null,
        characters: [{
          id: first.id,
          name: "First",
          tags: "silver hair",
          weight: 1,
          tag_groups: [{ id: "tg-outfit-1", name: "White shirt", kind: "style" as const, tags: ["white shirt", "necktie"] }],
        }],
      },
    });

    const target = await renderPanel({ reuse: recorded });
    await vi.waitFor(() => expect(target.querySelector('[aria-label="Remove First"]')).not.toBeNull());
    const submitButton = () => target.querySelector<HTMLButtonElement>('button[type="submit"]')!;
    expect(submitButton().disabled).toBe(true);
    expect(target.querySelector('[data-testid="generate-disabled-reason"]')?.textContent).toContain("Checking the tag groups");
    await act(async () => {
      target.querySelector<HTMLFormElement>("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    });
    expect(fetchMock).not.toHaveBeenCalled();

    await act(async () => { finishLoading(slotGroupFixtures); });
    await vi.waitFor(() => expect(submitButton().disabled).toBe(false));
    expect(target.querySelector('[data-testid="generate-disabled-reason"]')).toBeNull();
    await submitForm(target);
    expect(charactersFromSettings(rawSentRequest(fetchMock))?.[0]?.tag_groups).toEqual([
      { id: "tg-outfit-1", name: "White shirt", kind: "style", tags: ["white shirt", "necktie"] },
    ]);
  });

  it("does not select a character's recorded group that has since become a negative group", async () => {
    const fetchMock = setupPresets([basePreset, defaultPreset]);
    const first = characterCard("char-first", "First", "silver hair");
    vi.mocked(listCharacters).mockResolvedValueOnce([first]);
    vi.mocked(listTagGroups).mockResolvedValueOnce([{ ...slotGroupFixtures[0]!, kind: "negative" as const }]);
    const recorded = job("succeeded", {
      id: "slot-group-became-negative",
      preset: "style-preset",
      workflow: "anime",
      inputs: { prompt: "1girl", negative_prompt: "", steps: 28, seed: 9 },
      settings: {
        version: 2 as const,
        prompt: "1girl",
        negative_prompt: "",
        style_tags: [],
        negative_tags: [],
        tag_groups: [],
        rating: null,
        characters: [{
          id: first.id,
          name: "First",
          tags: "silver hair",
          weight: 1,
          tag_groups: [{ id: "tg-outfit-1", name: "White shirt", kind: "style" as const, tags: ["white shirt", "necktie"] }],
        }],
      },
    });

    const target = await renderPanel({ reuse: recorded });
    await vi.waitFor(() => expect(target.querySelector('[data-testid="reuse-group-notice"]')).not.toBeNull());
    expect(target.querySelector('[data-testid="reuse-group-notice"]')?.textContent)
      .toContain("White shirt for First (now White shirt, a negative group, so it was not selected; its recorded tags were added back to the character's extra tags: white shirt, necktie)");
    expect(target.querySelector('[data-testid="tag-group-selected-count"]')?.textContent).toBe("0 selected");
    // The recorded Style tags go to the slot, not to the negative list the group now belongs to.
    expect(target.querySelector<HTMLTextAreaElement>('[data-testid="character-extra-A"]')?.value).toBe("white shirt, necktie");
    expect(tags(target, "negative-tags")).toEqual([]);
    await submitForm(target);
    const request = rawSentRequest(fetchMock);
    expect(charactersFromSettings(request)?.[0]).toEqual({ id: "char-first", name: "First", tags: "silver hair", weight: 1, extra: "white shirt, necktie" });
    expect(request.inputs?.["prompt"]).toContain("silver hair, white shirt, necktie");
    expect(request.inputs?.["negative_prompt"]).not.toContain("white shirt");
  });

  it("clears an earlier group notice on legacy reuse", async () => {
    setupPresets([basePreset, defaultPreset]);
    const previousReuse = job("succeeded", {
      id: "reuse-with-group-notice",
      preset: "style-preset",
      workflow: "anime",
      inputs: { prompt: "typed prompt", negative_prompt: "typed negative", steps: 28, seed: 9 },
      settings: {
        version: 1,
        prompt: "typed prompt",
        negative_prompt: "typed negative",
        style_tags: [],
        negative_tags: [],
        tag_groups: [
          { id: "tg-style-1", name: "Vintage", kind: "style", tags: ["retro", "sepia", "grain"] },
        ],
        rating: null,
        character: null,
      },
    });
    vi.mocked(listTagGroups).mockResolvedValueOnce([
      { ...tagGroupFixtures[0]!, tags: ["current paint"] },
    ]);

    const target = await renderPanel({ reuse: previousReuse });
    await vi.waitFor(() =>
      expect(target.querySelector('[data-testid="reuse-group-notice"]')).not.toBeNull(),
    );
    await rerenderPanel({
      reuse: job("succeeded", {
        id: "legacy-reuse",
        preset: "style-preset",
        workflow: "anime",
        inputs: { prompt: "legacy prompt", negative_prompt: "legacy negative", steps: 28, seed: 11 },
        settings: null,
      }),
    });

    expect(target.querySelector('[data-testid="reuse-group-notice"]')).toBeNull();
  });

  it("restores a null rating as the reused no-tags state on a mapped preset", async () => {
    const fetchMock = setupPresets([ratedPreset]);
    const recorded = job("succeeded", {
      id: "null-rating-reuse",
      preset: "style-preset",
      workflow: "anime",
      inputs: {
        prompt: "typed prompt",
        negative_prompt: "typed negative",
        steps: 28,
        seed: 9,
      },
      settings: {
        version: 1,
        prompt: "typed prompt",
        negative_prompt: "typed negative",
        style_tags: [],
        negative_tags: [],
        tag_groups: [],
        rating: null,
        character: null,
      },
    });

    window.localStorage.setItem("waifu.generate.contentLevel", "sensitive");
    const target = await renderPanel({ reuse: recorded });
    expect(selectedLevel(target)).toBeUndefined();
    expect(target.querySelector('[data-testid="rating-caption"]')?.textContent).toBe(
      "reused: no tags added; any rating tags in the reused prompt are kept",
    );
    expect(window.localStorage.getItem("waifu.generate.contentLevel")).toBe("sensitive");
    await submitForm(target);
    const noTagsRequest = rawSentRequest(fetchMock);
    expect(noTagsRequest.settings?.rating).toBeNull();
    expect(noTagsRequest.inputs?.["prompt"]).toBe("typed prompt");
    expect(noTagsRequest.inputs?.["negative_prompt"]).toBe("typed negative");

    await chooseLevel(target, "sensitive");
    expect(selectedLevel(target)).toBe("sensitive");
    expect(target.querySelector('[data-testid="rating-caption"]')?.textContent).not.toContain("reused");
    await submitForm(target);
    const explicitChoiceRequest = rawSentRequest(fetchMock);
    expect(explicitChoiceRequest.settings?.rating).toBe("sensitive");
    expect(explicitChoiceRequest.inputs?.["prompt"]).toBe("typed prompt, sensitive");
    expect(explicitChoiceRequest.inputs?.["negative_prompt"]).toBe("typed negative, explicit");
  });

  it("records a null rating and hides the content controls without a rating map", async () => {
    const fetchMock = setupPresets([{ ...basePreset, default: true }]);
    const target = await renderPanel();

    expect(target.textContent).toContain("This model has no content control");
    expect(target.querySelector('[aria-label="Content level"] input[type="radio"]')).toBeNull();
    await submitForm(target, { prompt: "typed prompt", negativePrompt: "typed negative" });

    const request = rawSentRequest(fetchMock);
    expect(request.settings?.rating).toBeNull();
    expect(request.inputs?.["prompt"]).toBe("typed prompt, base style");
    expect(request.inputs?.["negative_prompt"]).toBe("typed negative, base negative");
  });

  it("a tag list added from Reverse tags is appended to Prompt once without duplicates, a second list appends to Negative prompt and opens its block, and each request is consumed", async () => {
    setupPresets([{ ...basePreset, default: true }]);
    const consumed = vi.fn();
    const target = await renderPanel();
    const prompt = () => target.querySelector<HTMLTextAreaElement>("#prompt")!;
    const negative = () => target.querySelector<HTMLTextAreaElement>("#negative-prompt")!;
    const negativeToggle = () => target.querySelector<HTMLButtonElement>('[data-testid="toggle-negative-block"]')!;
    await act(async () => { enterValue(prompt(), "1girl, long hair"); });
    expect(negativeToggle().getAttribute("aria-expanded")).toBe("false");

    const first = { field: "prompt" as const, tags: ["Long hair", "smile", "saber \\(fate\\)"] };
    await rerenderPanel({ addTags: first, onAddTagsConsumed: consumed });
    expect(prompt().value).toBe("1girl, long hair, smile, saber \\(fate\\)");
    expect(consumed).toHaveBeenLastCalledWith(first);
    expect(negative().value).toBe("");

    // The same tags again are another request and add nothing, the parenthesised tag included.
    const again = { ...first };
    await rerenderPanel({ addTags: again, onAddTagsConsumed: consumed });
    expect(prompt().value).toBe("1girl, long hair, smile, saber \\(fate\\)");
    expect(consumed).toHaveBeenLastCalledWith(again);

    const toNegative = { field: "negative" as const, tags: ["blurry", "bad hands"] };
    await rerenderPanel({ addTags: toNegative, onAddTagsConsumed: consumed });
    expect(negative().value).toBe("blurry, bad hands");
    expect(negativeToggle().getAttribute("aria-expanded")).toBe("true");
    expect(prompt().value).toBe("1girl, long hair, smile, saber \\(fate\\)");
    expect(consumed).toHaveBeenCalledTimes(3);
    expect(consumed).toHaveBeenLastCalledWith(toNegative);
  });
});
