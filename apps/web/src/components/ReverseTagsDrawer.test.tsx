import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { TagAnalysis } from "../api/client";
import { LOCALE_STORAGE_KEY } from "../i18n";
import { AppProviders } from "../theme";
import { CreateRequestsContext, type TagsToAdd } from "./jobs/CreateRequestsContext";
import { englishWords, LocaleSwitch, namesNotStartingWithVisibleText } from "./localeTestKit";
import ReverseTagsDrawer from "./tools/ReverseTagsDrawer";
import { copiedTag, promptTag, tagsPrompt } from "./tools/reverseTags";

Object.defineProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT", { configurable: true, value: true });

const apiBase = `${window.location.origin}/api`;
const MODEL = "my-tagger.onnx";

// As the api sends them: each list in score order, names as WD14 writes them.
const ANALYSIS: TagAnalysis = {
  character: [
    { tag: "hatsune_miku", score: 0.97 },
    { tag: "kagamine_rin_(cosplay)", score: 0.88 },
  ],
  general: [
    { tag: "long_hair", score: 0.991 },
    { tag: "^_^", score: 0.72 },
    { tag: "smile", score: 0.354 },
  ],
  rating: { general: 0.81, sensitive: 0.15, questionable: 0.03, explicit: 0.01 },
  model: MODEL,
};

type Answer = { status: number; body: unknown } | Promise<{ status: number; body: unknown }>;

let root: Root | undefined;
let container: HTMLDivElement | undefined;
let answers: Answer[];
let requests: { url: string; init: RequestInit | undefined }[];
let clipboard: string[];
let clipboardFails: boolean;
// Off when a test needs an answer that was already on its way when its request was cancelled.
let honourAbort: boolean;

async function flush(): Promise<void> {
  for (let index = 0; index < 30; index++) await Promise.resolve();
}

/** Lets the file reader and the answer run, a turn at a time, until no analysis is pending. */
async function settle(): Promise<void> {
  for (let turn = 0; turn < 1000; turn++) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 5));
      await flush();
    });
    const pending = document.body.querySelector('[role="status"] .mantine-Loader-root') !== null;
    if (!pending && requests.length > 0) return;
  }
  throw new Error("The analysis did not finish");
}

async function render(): Promise<void> {
  vi.stubEnv("VITE_API_BASE", apiBase);
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    requests.push({ url: String(input), init });
    const next = answers.shift();
    // Like fetch, a request whose signal aborts rejects at once with an AbortError.
    const answer = await new Promise<{ status: number; body: unknown } | undefined>((resolve, reject) => {
      const signal = init?.signal;
      const abort = () => reject(new DOMException("The operation was aborted.", "AbortError"));
      if (honourAbort && signal?.aborted) abort();
      if (honourAbort) signal?.addEventListener("abort", abort);
      Promise.resolve(next).then(resolve, reject);
    });
    if (answer === undefined) throw new TypeError("Failed to fetch");
    return { ok: answer.status < 300, status: answer.status, json: async () => answer.body } as Response;
  }));
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  await act(async () => {
    root?.render(page(true));
    await flush();
  });
}

// What listens for the Add buttons' request, and what closes the drawer; a test names them to look at them.
let addTags: ((request: TagsToAdd) => void) | undefined;
let closeDrawer: () => void = () => undefined;

function page(opened: boolean) {
  const element = <ReverseTagsDrawer opened={opened} onClose={closeDrawer} />;
  return <AppProviders><LocaleSwitch />{addTags === undefined ? element : <CreateRequestsContext.Provider value={{ onAddTags: addTags }}>{element}</CreateRequestsContext.Provider>}</AppProviders>;
}

/** Closes or opens the drawer as the layout does, keeping it mounted. */
async function setOpened(opened: boolean): Promise<void> {
  await act(async () => {
    root?.render(page(opened));
    await flush();
  });
}

function drawer(): HTMLElement {
  const found = document.body.querySelector<HTMLElement>('[data-testid="reverse-tags-drawer"] .mantine-Drawer-content');
  if (found === null) throw new Error("Expected the Reverse tags drawer");
  return found;
}

function buttonNamed(name: string, scope: ParentNode = drawer()): HTMLButtonElement | undefined {
  return Array.from(scope.querySelectorAll<HTMLButtonElement>("button"))
    .find((button) => (button.getAttribute("aria-label") ?? button.textContent?.trim()) === name);
}

function image(name = "picture.png", type = "image/png", bytes = "PNGDATA"): File {
  return new File([bytes], name, { type });
}

async function pick(file: File): Promise<void> {
  const input = drawer().ownerDocument.querySelector<HTMLInputElement>('[data-testid="reverse-tags-drawer"] input[type="file"]')
    ?? document.body.querySelector<HTMLInputElement>('input[type="file"]');
  if (input === null) throw new Error("Expected the file input");
  Object.defineProperty(input, "files", { configurable: true, value: [file] });
  await act(async () => {
    input.dispatchEvent(new Event("change", { bubbles: true }));
    await flush();
  });
}

function rows(section: string): string[][] {
  const heading = Array.from(drawer().querySelectorAll("h3")).find((candidate) => candidate.textContent === section);
  if (heading === undefined) throw new Error(`Expected the ${section} section`);
  return Array.from(heading.closest("section")!.querySelectorAll("li"), (row) =>
    Array.from(row.querySelectorAll("p"), (cell) => cell.textContent ?? ""));
}

function status(): string {
  return drawer().querySelector('[role="status"]')?.textContent ?? "";
}

beforeEach(() => {
  answers = [];
  requests = [];
  clipboard = [];
  clipboardFails = false;
  honourAbort = true;
  addTags = undefined;
  closeDrawer = () => undefined;
  vi.stubGlobal("navigator", Object.assign(Object.create(navigator), {
    clipboard: {
      writeText: async (text: string) => {
        if (clipboardFails) throw new Error("denied");
        clipboard.push(text);
      },
    },
  }));
  let previews = 0;
  URL.createObjectURL = vi.fn(() => `blob:preview-${++previews}`);
  URL.revokeObjectURL = vi.fn();
});

afterEach(async () => {
  if (root !== undefined) await act(async () => root?.unmount());
  root = undefined;
  container?.remove();
  container = undefined;
  document.documentElement.lang = "";
  window.localStorage.clear();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

const BUSY = { status: 429, body: { detail: "another image is being analyzed", code: "tagger_busy" } };

/**
 * Picks an image and holds its first answer, then switches to fake timers, so the retry
 * waits only when a test moves the clock.
 */
async function pickHeld(file: File = image()): Promise<(answer: { status: number; body: unknown }) => void> {
  let release!: (answer: { status: number; body: unknown }) => void;
  answers.push(new Promise((resolve) => { release = resolve; }));
  await pick(file);
  await act(async () => { await vi.waitFor(() => expect(requests).toHaveLength(1)); });
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  return async (answer) => {
    await act(async () => { release(answer); await flush(); });
  };
}

async function advance(ms: number): Promise<void> {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
    await flush();
  });
}

describe("Reverse tags", () => {
  it("uploads a chosen image as base64, shows its preview and Analyzing… until the tags arrive", async () => {
    let answer!: (value: { status: number; body: unknown }) => void;
    answers.push(new Promise((resolve) => { answer = resolve; }));
    await render();
    expect(drawer().querySelector(".mantine-Drawer-title")?.textContent).toBe("Reverse tags");
    expect(buttonNamed("Choose image")).toBeDefined();
    expect(drawer().textContent).toContain("or drop an image here");

    await pick(image());
    await act(async () => {
      await vi.waitFor(() => expect(requests).toHaveLength(1));
    });
    expect(status()).toBe("Analyzing…");
    expect(drawer().querySelector<HTMLImageElement>('img[alt="Image being analyzed"]')?.src).toBe("blob:preview-1");
    expect(requests[0]?.url).toBe(`${apiBase}/tags/analyze`);
    expect(requests[0]?.init?.method).toBe("POST");
    expect(JSON.parse(String(requests[0]?.init?.body))).toEqual({ source: { kind: "upload", data: btoa("PNGDATA") } });

    await act(async () => answer({ status: 200, body: ANALYSIS }));
    await settle();
    // The status says the analysis finished, since the results render outside it.
    expect(status()).toBe("Found 5 tags");
    expect(drawer().textContent).toContain(`Model: ${MODEL}`);
  });

  it("lists character tags, then general tags, in the api's score order with percentages, then the four ratings", async () => {
    answers.push({ status: 200, body: ANALYSIS });
    await render();
    await pick(image());
    await settle();

    const headings = Array.from(drawer().querySelectorAll("h3"), (heading) => heading.textContent);
    expect(headings).toEqual(["Character tags", "General tags", "Rating"]);
    expect(rows("Character tags")).toEqual([["hatsune miku", "97%"], ["kagamine rin (cosplay)", "88%"]]);
    expect(rows("General tags")).toEqual([["long hair", "99%"], ["^_^", "72%"], ["smile", "35%"]]);
    expect(rows("Rating")).toEqual([["General", "81%"], ["Sensitive", "15%"], ["Questionable", "3%"], ["Explicit", "1%"]]);
  });

  it("says when no tag reached a threshold and disables Copy tags", async () => {
    answers.push({ status: 200, body: { ...ANALYSIS, character: [], general: [] } });
    await render();
    await pick(image());
    await settle();
    expect(rows("Character tags")).toEqual([]);
    expect(drawer().textContent).toContain("No tag reached the threshold.");
    expect(buttonNamed("Copy tags")?.disabled).toBe(true);
  });

  it("Copy tags copies the shown tags as one prompt, and each tag copies alone", async () => {
    answers.push({ status: 200, body: ANALYSIS });
    await render();
    await pick(image());
    await settle();

    await act(async () => { buttonNamed("Copy tags")?.click(); await flush(); });
    expect(clipboard).toEqual(["hatsune miku, kagamine rin \\(cosplay\\), long hair, ^_^, smile"]);
    expect(status()).toBe("Copied the tags");

    const copyOne = buttonNamed("Copy long hair")!;
    expect(copyOne.textContent).toBe("");
    await act(async () => { copyOne.click(); await flush(); });
    expect(clipboard.at(-1)).toBe("long hair");
    expect(status()).toBe("Copied long hair");
    await act(async () => { buttonNamed("Copy ^_^")?.click(); await flush(); });
    expect(clipboard.at(-1)).toBe("^_^");
    // Shown as WD14 names it, copied with its parentheses escaped.
    expect(rows("Character tags")[1]?.[0]).toBe("kagamine rin (cosplay)");
    await act(async () => { buttonNamed("Copy kagamine rin (cosplay)")?.click(); await flush(); });
    expect(clipboard.at(-1)).toBe("kagamine rin \\(cosplay\\)");
    expect(status()).toBe("Copied kagamine rin (cosplay)");
  });

  it("Add to Prompt and Add to Negative send the shown tags, spelled as they are copied, through the context, say so in the status and keep the drawer open", async () => {
    answers.push({ status: 200, body: ANALYSIS });
    const sent = vi.fn();
    const closed = vi.fn();
    addTags = sent;
    closeDrawer = closed;
    await render();
    await pick(image());
    await settle();

    const tags = ["hatsune miku", "kagamine rin \\(cosplay\\)", "long hair", "^_^", "smile"];
    await act(async () => { buttonNamed("Add to Prompt")?.click(); await flush(); });
    expect(sent).toHaveBeenLastCalledWith({ field: "prompt", tags });
    expect(status()).toBe("Added the tags to Prompt");
    await act(async () => { buttonNamed("Add to Negative")?.click(); await flush(); });
    expect(sent).toHaveBeenLastCalledWith({ field: "negative", tags });
    expect(status()).toBe("Added the tags to Negative prompt");
    // The same Add again puts new text in the status, so a screen reader reads it again.
    const said = drawer().querySelector('[role="status"] > *');
    await act(async () => { buttonNamed("Add to Negative")?.click(); await flush(); });
    expect(status()).toBe("Added the tags to Negative prompt");
    expect(drawer().querySelector('[role="status"] > *')).not.toBe(said);
    expect(sent).toHaveBeenCalledTimes(3);
    // The result and the drawer stay, so the tags can also be copied.
    expect(closed).not.toHaveBeenCalled();
    expect(drawer().querySelector('[data-testid="reverse-tags-result"]')).not.toBeNull();
    expect(clipboard).toEqual([]);
  });

  it("without a listener the Add buttons are not offered, and with no tag found they are disabled", async () => {
    answers.push({ status: 200, body: ANALYSIS });
    await render();
    await pick(image());
    await settle();
    expect(buttonNamed("Copy tags")).toBeDefined();
    expect(buttonNamed("Add to Prompt")).toBeUndefined();
    expect(buttonNamed("Add to Negative")).toBeUndefined();

    await act(async () => root?.unmount());
    root = undefined;
    container?.remove();
    answers.push({ status: 200, body: { ...ANALYSIS, character: [], general: [] } });
    addTags = vi.fn();
    await render();
    await pick(image());
    await settle();
    expect(buttonNamed("Add to Prompt")?.disabled).toBe(true);
    expect(buttonNamed("Add to Negative")?.disabled).toBe(true);
    expect(buttonNamed("Copy tags")?.disabled).toBe(true);
  });

  it("writes tags as this app's prompts do: spaces for underscores, kaomoji kept, parentheses escaped when copied", () => {
    expect(promptTag("long_hair")).toBe("long hair");
    expect(promptTag("hatsune_miku_(vocaloid)")).toBe("hatsune miku (vocaloid)");
    expect(["^_^", ">_<", "o_o", "0_0", "||_||"].map(promptTag)).toEqual(["^_^", ">_<", "o_o", "0_0", "||_||"]);
    expect(copiedTag("saber_(fate)")).toBe("saber \\(fate\\)");
    expect(copiedTag("(o)_(o)")).toBe("\\(o\\)_\\(o\\)");
    expect(copiedTag("long_hair")).toBe("long hair");
    expect(tagsPrompt(ANALYSIS)).toBe("hatsune miku, kagamine rin \\(cosplay\\), long hair, ^_^, smile");
  });

  it("says when the clipboard is blocked", async () => {
    answers.push({ status: 200, body: ANALYSIS });
    clipboardFails = true;
    await render();
    await pick(image());
    await settle();
    await act(async () => { buttonNamed("Copy tags")?.click(); await flush(); });
    expect(drawer().querySelector('[role="alert"]')?.textContent).toBe("Copy is blocked here; select the text instead");
    expect(status()).toBe("");
  });

  it("explains that a tagger model must be added in local/ when the api has none", async () => {
    answers.push({ status: 503, body: { detail: "no tagger model is locked", code: "tagger_unavailable" } });
    await render();
    await pick(image());
    await settle();
    const notice = drawer().querySelector<HTMLElement>('[data-testid="reverse-tags-unavailable"]')!;
    expect(notice.textContent).toContain("No tagger model");
    expect(notice.textContent).toContain(
      "Add a WD14 tagger model in local/ as the README section “Reverse tags (WD14 tagger)” describes, then try again.");
    expect(notice.textContent).toContain("no tagger model is locked");
    expect(drawer().querySelector('[data-testid="reverse-tags-result"]')).toBeNull();
  });

  it("refuses other file types and large files before any request, and shows api and network errors", async () => {
    await render();
    await pick(image("anim.gif", "image/gif"));
    expect(drawer().querySelector('[role="alert"]')?.textContent).toBe("The image must be PNG, JPEG or WebP.");
    await pick(new File([new Uint8Array(8 * 1024 * 1024 + 1)], "big.png", { type: "image/png" }));
    expect(drawer().querySelector('[role="alert"]')?.textContent).toBe("The image must be at most 8 MiB.");
    expect(requests).toEqual([]);
    expect(drawer().querySelector("img")).toBeNull();

    answers.push({ status: 413, body: { detail: "source image must be at most 8 MiB", code: "source_image_too_large" } });
    await pick(image());
    await settle();
    expect(drawer().querySelector('[role="alert"]')?.textContent).toBe("source image must be at most 8 MiB");

    answers.push({ status: 422, body: { detail: "source image could not be decoded", code: "source_image_invalid" } });
    await pick(image());
    await settle();
    expect(drawer().querySelector('[role="alert"]')?.textContent).toBe("source image could not be decoded");

    answers.push({ status: 500, body: { detail: "Internal Server Error", code: "internal_error" } });
    await pick(image());
    await settle();
    expect(drawer().querySelector('[role="alert"]')?.textContent).toBe("Unable to analyze the image.");

    // No answer: the request fails before reaching the api.
    await pick(image());
    await settle();
    expect(drawer().querySelector('[role="alert"]')?.textContent).toBe("Failed to fetch");
  });

  it("offers Retry for an analysis that failed after it was sent, and sends the same image again", async () => {
    await render();
    answers.push({ status: 500, body: { detail: "Internal Server Error", code: "internal_error" } });
    await pick(image());
    await settle();
    expect(drawer().querySelector('[role="alert"]')?.textContent).toBe("Unable to analyze the image.");
    answers.push({ status: 200, body: ANALYSIS });
    await act(async () => { buttonNamed("Retry")?.click(); await flush(); });
    await settle();
    expect(requests).toHaveLength(2);
    expect(requests[1]?.init?.body).toBe(requests[0]?.init?.body);
    expect(status()).toBe("Found 5 tags");
    expect(drawer().querySelector('[role="alert"]')).toBeNull();
    expect(buttonNamed("Retry")).toBeUndefined();
  });

  it("keeps focus on Retry while it sends the image again, ignores a second press, and keeps it when it fails again", async () => {
    await render();
    answers.push({ status: 500, body: { detail: "Internal Server Error", code: "internal_error" } });
    await pick(image());
    await settle();
    const retry = buttonNamed("Retry")!;
    let release!: (answer: { status: number; body: unknown }) => void;
    answers.push(new Promise((resolve) => { release = resolve; }));
    await act(async () => retry.focus());
    await act(async () => { retry.click(); await flush(); });
    await act(async () => { await vi.waitFor(() => expect(requests).toHaveLength(2)); });
    // The error stays, with Retry as the same button, busy and still focused, while the status says it is analyzing.
    expect(buttonNamed("Retry")).toBe(retry);
    expect(retry.getAttribute("aria-disabled")).toBe("true");
    expect(document.activeElement).toBe(retry);
    expect(status()).toBe("Analyzing…");
    await act(async () => { retry.click(); await flush(); });
    expect(requests).toHaveLength(2);

    await act(async () => { release({ status: 500, body: { detail: "Internal Server Error", code: "internal_error" } }); await flush(); });
    await settle();
    expect(drawer().querySelector('[role="alert"]')?.textContent).toBe("Unable to analyze the image.");
    expect(buttonNamed("Retry")).toBe(retry);
    expect(retry.getAttribute("aria-disabled")).toBeNull();
    expect(document.activeElement).toBe(retry);
    expect(status()).toBe("");
  });

  it("offers no Retry for an image that was refused before it was sent", async () => {
    await render();
    await pick(image("big.png", "image/png", "x".repeat(8 * 1024 * 1024 + 1)));
    expect(drawer().querySelector('[role="alert"]')?.textContent).toBe("The image must be at most 8 MiB.");
    expect(buttonNamed("Retry")).toBeUndefined();
    expect(requests).toEqual([]);
  });

  it("analyzes a dropped image", async () => {
    answers.push({ status: 200, body: ANALYSIS });
    await render();
    const zone = drawer().querySelector<HTMLElement>('[role="group"][aria-label="Image to analyze"]')!;
    const dropped = Object.assign(new Event("drop", { bubbles: true, cancelable: true }), {
      dataTransfer: { files: [image("dropped.webp", "image/webp", "WEBP")] },
    });
    await act(async () => { zone.dispatchEvent(dropped); await flush(); });
    await settle();
    expect(dropped.defaultPrevented).toBe(true);
    expect(JSON.parse(String(requests[0]?.init?.body)).source.data).toBe(btoa("WEBP"));
    expect(rows("General tags")[0]).toEqual(["long hair", "99%"]);
  });

  it("shows only the result of the image chosen last, cancelling the earlier request and hiding its error", async () => {
    let first!: (value: { status: number; body: unknown }) => void;
    answers.push(new Promise((resolve) => { first = resolve; }));
    answers.push({ status: 200, body: { ...ANALYSIS, model: "second.onnx" } });
    await render();
    await pick(image("one.png"));
    await act(async () => { await vi.waitFor(() => expect(requests).toHaveLength(1)); });
    await pick(image("two.png"));
    await settle();

    // The first request's fetch rejected with an AbortError when the second image was chosen.
    expect(requests[0]?.init?.signal?.aborted).toBe(true);
    expect(drawer().querySelector('[role="alert"]')).toBeNull();
    expect(status()).toBe("Found 5 tags");
    await act(async () => { first({ status: 200, body: ANALYSIS }); await flush(); });
    expect(drawer().textContent).toContain("Model: second.onnx");
  });

  it("does not show an error for an earlier image that arrives after the later result", async () => {
    honourAbort = false;
    let first!: (value: { status: number; body: unknown }) => void;
    answers.push(new Promise((resolve) => { first = resolve; }));
    answers.push({ status: 200, body: ANALYSIS });
    await render();
    await pick(image("one.png"));
    await act(async () => { await vi.waitFor(() => expect(requests).toHaveLength(1)); });
    await pick(image("two.png"));
    await settle();
    expect(status()).toBe("Found 5 tags");

    await act(async () => {
      first({ status: 503, body: { detail: "no tagger model is locked", code: "tagger_unavailable" } });
      await flush();
    });
    expect(drawer().querySelector('[data-testid="reverse-tags-unavailable"]')).toBeNull();
    expect(drawer().querySelector('[data-testid="reverse-tags-result"]')).not.toBeNull();
    expect(status()).toBe("Found 5 tags");
  });

  it("closing the drawer cancels the analysis, lets the preview go and opens empty again", async () => {
    let first!: (value: { status: number; body: unknown }) => void;
    answers.push(new Promise((resolve) => { first = resolve; }));
    await render();
    await pick(image());
    await act(async () => { await vi.waitFor(() => expect(requests).toHaveLength(1)); });
    expect(URL.revokeObjectURL).not.toHaveBeenCalled();

    await setOpened(false);
    expect(requests[0]?.init?.signal?.aborted).toBe(true);
    expect(vi.mocked(URL.revokeObjectURL).mock.calls).toEqual([["blob:preview-1"]]);

    await setOpened(true);
    // An answer that still arrives after the close is not shown.
    await act(async () => { first({ status: 200, body: ANALYSIS }); await flush(); });
    expect(drawer().querySelector("img")).toBeNull();
    expect(drawer().querySelector('[data-testid="reverse-tags-result"]')).toBeNull();
    expect(drawer().querySelector('[role="alert"]')).toBeNull();
    expect(status()).toBe("");
  });

  it("closing the drawer after a result clears it, and the next image is analyzed afresh", async () => {
    answers.push({ status: 200, body: ANALYSIS }, { status: 200, body: { ...ANALYSIS, model: "second.onnx" } });
    await render();
    await pick(image());
    await settle();
    expect(status()).toBe("Found 5 tags");

    await setOpened(false);
    await setOpened(true);
    expect(drawer().querySelector('[data-testid="reverse-tags-result"]')).toBeNull();
    expect(status()).toBe("");

    await pick(image("two.png"));
    await settle();
    expect(drawer().textContent).toContain("Model: second.onnx");
  });

  it("unmounting the drawer cancels the analysis and lets the preview go", async () => {
    answers.push(new Promise(() => undefined));
    await render();
    await pick(image());
    await act(async () => { await vi.waitFor(() => expect(requests).toHaveLength(1)); });

    await act(async () => root?.unmount());
    root = undefined;

    expect(requests[0]?.init?.signal?.aborted).toBe(true);
    expect(vi.mocked(URL.revokeObjectURL).mock.calls).toEqual([["blob:preview-1"]]);
  });

  it("lets each preview go when it is replaced and when the drawer goes", async () => {
    answers.push({ status: 200, body: ANALYSIS }, { status: 200, body: ANALYSIS });
    await render();
    await pick(image("one.png"));
    await settle();
    expect(URL.revokeObjectURL).not.toHaveBeenCalled();
    await pick(image("two.png"));
    await settle();
    expect(vi.mocked(URL.revokeObjectURL).mock.calls).toEqual([["blob:preview-1"]]);
    await act(async () => root?.unmount());
    root = undefined;
    expect(vi.mocked(URL.revokeObjectURL).mock.calls).toEqual([["blob:preview-1"], ["blob:preview-2"]]);
  });

  it("while the tagger is busy it retries the image every second until it is analyzed", async () => {
    await render();
    const answer = await pickHeld();
    await answer(BUSY);
    expect(status()).toBe("The tagger is busy with another image; retrying…");
    expect(drawer().querySelector('[role="alert"]')).toBeNull();
    const switchLocale = () => document.body.querySelector<HTMLButtonElement>('[data-testid="locale-switch"]')?.click();
    await act(async () => switchLocale());
    expect(status()).toBe("標籤模型正在分析另一張圖片，正在自動重試…");
    await act(async () => switchLocale());

    // The gateway's own refusal, a 429 with an HTML page and no code, counts as busy too.
    answers.push({ status: 429, body: "<html>429 Too Many Requests</html>" });
    await advance(999);
    expect(requests).toHaveLength(1);
    await advance(1);
    expect(requests).toHaveLength(2);
    expect(status()).toBe("The tagger is busy with another image; retrying…");

    answers.push({ status: 200, body: ANALYSIS });
    await advance(1000);
    expect(requests).toHaveLength(3);
    expect(requests[2]?.init?.body).toBe(requests[0]?.init?.body);
    expect(status()).toBe("Found 5 tags");
    expect(rows("General tags")[0]).toEqual(["long hair", "99%"]);
  });

  it("gives up after 15 retries and says to try again, in both languages", async () => {
    await render();
    const answer = await pickHeld();
    for (let index = 0; index < 15; index++) answers.push(BUSY);
    await answer(BUSY);
    for (let second = 0; second < 15; second++) await advance(1000);

    expect(requests).toHaveLength(16);
    expect(drawer().querySelector('[role="alert"]')?.textContent).toBe("Another image is being analyzed. Try again in a moment.");
    expect(status()).toBe("");
    await advance(30_000);
    expect(requests).toHaveLength(16);
    await act(async () => document.body.querySelector<HTMLButtonElement>('[data-testid="locale-switch"]')?.click());
    expect(drawer().querySelector('[role="alert"]')?.textContent).toBe("另一張圖片正在分析中，請稍後再試。");
  });

  it("a gateway 429 without a code that is never retried shows the busy message, not a failure", async () => {
    await render();
    const answer = await pickHeld();
    for (let index = 0; index < 15; index++) answers.push({ status: 429, body: undefined });
    await answer({ status: 429, body: undefined });
    for (let second = 0; second < 15; second++) await advance(1000);
    expect(drawer().querySelector('[role="alert"]')?.textContent).toBe("Another image is being analyzed. Try again in a moment.");
  });

  it("stops retrying when another image is chosen", async () => {
    await render();
    const answer = await pickHeld(image("one.png"));
    await answer(BUSY);
    answers.push({ status: 200, body: { ...ANALYSIS, model: "second.onnx" } });
    await pick(image("two.png", "image/png", "SECOND"));
    await act(async () => { await vi.waitFor(() => expect(requests).toHaveLength(2)); });
    expect(vi.getTimerCount()).toBe(0);
    await advance(30_000);

    // Only the new image was sent; the first image's retry never came.
    expect(requests).toHaveLength(2);
    expect(JSON.parse(String(requests[1]?.init?.body)).source.data).toBe(btoa("SECOND"));
    expect(drawer().textContent).toContain("Model: second.onnx");
  });

  it("stops retrying when the drawer closes", async () => {
    await render();
    const answer = await pickHeld();
    await answer(BUSY);
    expect(vi.getTimerCount()).toBe(1);
    await setOpened(false);
    // The second's wait is cancelled at once, not left to run out; the drawer's own close
    // takes a few milliseconds.
    await advance(10);
    expect(vi.getTimerCount()).toBe(0);
    await advance(30_000);
    expect(requests).toHaveLength(1);
    await setOpened(true);
    expect(status()).toBe("");
    expect(drawer().querySelector('[role="alert"]')).toBeNull();
  });

  it("tells a missing models folder apart from a missing tagger", async () => {
    answers.push({
      status: 503,
      body: { detail: "the models folder is not available to the api", code: "tagger_folder_unavailable" },
    });
    await render();
    await pick(image());
    await settle();
    const notice = drawer().querySelector<HTMLElement>('[data-testid="reverse-tags-unavailable"]')!;
    expect(notice.textContent).toContain("Models folder not available");
    expect(notice.textContent).toContain("Reverse tags needs that folder mounted into the api; the Swarm stack does not mount it.");
    expect(notice.textContent).toContain("README section “Reverse tags (WD14 tagger)”");
    expect(notice.textContent).not.toContain("No tagger model");
    await act(async () => document.body.querySelector<HTMLButtonElement>('[data-testid="locale-switch"]')?.click());
    expect(notice.textContent).toContain("api 服務讀不到模型資料夾");
    expect(notice.textContent).toContain("api 服務讀不到標籤模型所在的資料夾。反推標籤需要將這個資料夾掛載到 api 服務");
    expect(notice.textContent).toContain("api 服務無法使用模型資料夾。");
  });

  it("is translated into Traditional Chinese while tags and the model name stay as written", async () => {
    window.localStorage.setItem(LOCALE_STORAGE_KEY, "zh-Hant");
    addTags = vi.fn();
    answers.push({ status: 200, body: ANALYSIS });
    answers.push({ status: 503, body: { detail: "tagger file my-tagger.onnx is missing", code: "tagger_unavailable" } });
    await render();
    expect(drawer().querySelector(".mantine-Drawer-title")?.textContent).toBe("反推標籤");
    expect(drawer().querySelector(".mantine-Drawer-close")?.getAttribute("aria-label")).toBe("關閉");
    expect(buttonNamed("選擇圖片")).toBeDefined();
    expect(drawer().textContent).toContain("或將圖片拖放到這裡");

    await pick(image());
    await settle();
    expect(Array.from(drawer().querySelectorAll("h3"), (heading) => heading.textContent)).toEqual(["角色標籤", "一般標籤", "內容分級"]);
    expect(rows("內容分級")).toEqual([["一般", "81%"], ["敏感", "15%"], ["尺度較大", "3%"], ["露骨", "1%"]]);
    expect(buttonNamed("複製 long hair")).toBeDefined();
    expect(status()).toBe("找到 5 個標籤");
    await act(async () => { buttonNamed("複製標籤")?.click(); await flush(); });
    expect(status()).toBe("已複製標籤");
    await act(async () => { buttonNamed("加到提示詞")?.click(); await flush(); });
    expect(status()).toBe("已把標籤加到提示詞");
    await act(async () => { buttonNamed("加到負面提示詞")?.click(); await flush(); });
    expect(status()).toBe("已把標籤加到負面提示詞");
    const allowed = [MODEL, "hatsune miku", "kagamine rin (cosplay)", "long hair", "smile", "WD14", "api", "CPU"];
    expect(englishWords(drawer(), allowed)).toEqual([]);
    expect(namesNotStartingWithVisibleText(drawer())).toEqual([]);

    await pick(image());
    await settle();
    const notice = drawer().querySelector<HTMLElement>('[data-testid="reverse-tags-unavailable"]')!;
    expect(notice.textContent).toContain("尚未加入標籤模型");
    expect(notice.textContent).toContain("請依照 README 的「Reverse tags (WD14 tagger)」一節，在 local/ 加入 WD14 標籤模型後再試一次。");
    expect(notice.textContent).toContain("無法使用標籤模型：tagger file my-tagger.onnx is missing");

    await act(async () => document.body.querySelector<HTMLButtonElement>('[data-testid="locale-switch"]')?.click());
    expect(drawer().querySelector(".mantine-Drawer-title")?.textContent).toBe("Reverse tags");
    expect(notice.textContent).toContain("tagger file my-tagger.onnx is missing");
  });
});
