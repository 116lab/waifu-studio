import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { localDayRange, type Album, type AlbumItem, type Job } from "../api/client";
import { LOCALE_STORAGE_KEY } from "../i18n";
import { zhHant } from "../i18n/messages/zh-Hant";
import { makeAlbumItem, makeJob, makeJobImage } from "../test-factories";
import { AppProviders } from "../theme";
import GalleryArea from "./gallery/GalleryArea";
import { englishWords, LocaleSwitch, namesNotStartingWithVisibleText } from "./localeTestKit";
import { FILTER_DEBOUNCE_MS } from "./gallery/useGalleryFilters";
import { withJobBatches } from "./jobBatchTestKit";
import { openView, viewTabs } from "./galleryNavTestKit";

Object.defineProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT", { configurable: true, value: true });

// User-given text: it must reach the api and the screen as typed, in every language.
const PROMPT = "1girl, smile";
const NEGATIVE = "low quality";
const PRESET = "anime";
const OTHER_PRESET = "real";
const KEYWORD = "cat ears";
const ALBUM = "Keep";
const USER_TEXT = [PROMPT, NEGATIVE, PRESET, OTHER_PRESET, KEYWORD, ALBUM];

type Call = { method: string; path: string; params: URLSearchParams };

let root: Root | undefined;
let container: HTMLDivElement | undefined;
let calls: Call[] = [];
// The job list the api answers with for a /jobs request; Unfiled, Trash and paging read the query.
let jobsFor: (params: URLSearchParams) => Job[] = () => [];
let itemsFor: (params: URLSearchParams) => AlbumItem[] = () => [];
let favoritesFor: () => AlbumItem[] = () => [];
// The jobs the api listed, by id, so that moving one to Trash and back answers with that job.
const served = new Map<string, Job>();
const KEEP: Album = { id: "a1", name: ALBUM, created_at: "2026-01-01", updated_at: "2026-01-01", item_count: 2, cover: null };
let albums: Album[] = [KEEP];
let trashCount = 0;
// Answers a /jobs request itself when it returns a response, so a test can hold one back.
let holdJobs: (params: URLSearchParams) => Promise<Response> | null = () => null;

function response(body: unknown, status = 200): Response {
  return { ok: status >= 200 && status < 300, status, json: async () => body } as Response;
}

async function flush(): Promise<void> {
  for (let index = 0; index < 30; index++) await Promise.resolve();
}

function job(id: string, second: number, overrides: Partial<Job> = {}): Job {
  return makeJob({
    id, created_at: new Date(Date.UTC(2026, 0, 1, 0, 0, second)).toISOString(),
    images: [makeJobImage(0, { url: `/jobs/${id}/images/0` })], inputs: { prompt: PROMPT }, ...overrides,
  });
}

function page(high: number, count = 24): Job[] {
  return Array.from({ length: count }, (_, index) => job(`j${high - index}`, high - index));
}

function serve(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const url = new URL(String(input), "http://api.test");
  const method = init?.method ?? "GET";
  calls.push({ method, path: url.pathname + url.search, params: url.searchParams });
  if (url.pathname === "/albums") return Promise.resolve(response(albums));
  if (url.pathname === "/albums/a1/items" && method === "GET") return Promise.resolve(response(itemsFor(url.searchParams)));
  if (/^\/albums\/[^/]+\/items\/[^/]+\/\d+$/.test(url.pathname)) return Promise.resolve(response({}, method === "PUT" ? 200 : 204));
  if (url.pathname === "/jobs/trash/summary") return Promise.resolve(response({ count: trashCount, retention_days: 30 }));
  if (url.pathname === "/presets") return Promise.resolve(response([{ name: PRESET }, { name: OTHER_PRESET }]));
  if (url.pathname === "/jobs") {
    const held = holdJobs(url.searchParams);
    if (held) return held;
    const listed = jobsFor(url.searchParams);
    for (const value of listed) served.set(value.id, value);
    return Promise.resolve(response(listed));
  }
  if (url.pathname === "/favorites") return Promise.resolve(response(favoritesFor().map(item => ({ ...item, favorite: true, favorited_at: "2026-01-02T00:00:00Z" }))));
  if (/^\/jobs\/[^/]+$/.test(url.pathname)) return Promise.resolve(response(served.get(url.pathname.slice("/jobs/".length)) ?? job(url.pathname.slice("/jobs/".length), 1)));
  if (/^\/jobs\/[^/]+\/albums$/.test(url.pathname)) return Promise.resolve(response([]));
  const trash = /^\/jobs\/([^/]+)\/(trash|restore)$/.exec(url.pathname);
  if (trash) {
    // The api answers with the job as it is, without unfiled_indexes, which only a list carries.
    const { unfiled_indexes: _unfiled, ...known } = served.get(trash[1]!) ?? job(trash[1]!, 1);
    return Promise.resolve(response({ ...known, trashed_at: trash[2] === "trash" ? "2026-02-01T00:00:00Z" : null }));
  }
  throw new Error(`Unexpected request ${method} ${url.pathname}${url.search}`);
}

async function render(): Promise<HTMLDivElement> {
  vi.stubGlobal("fetch", vi.fn(withJobBatches(serve)));
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  await act(async () => {
    root!.render(<AppProviders><LocaleSwitch /><GalleryArea initialView="all" /></AppProviders>);
    await flush();
  });
  return container;
}

/** The /jobs requests in order, without the trash summary. */
function jobRequests(): Call[] {
  return calls.filter(call => call.method === "GET" && call.params !== undefined && new URL(call.path, "http://api.test").pathname === "/jobs");
}

function lastJobQuery(): Record<string, string> {
  return Object.fromEntries(jobRequests().at(-1)!.params);
}

function itemRequests(): Call[] {
  return calls.filter(call => call.method === "GET" && call.path.startsWith("/albums/a1/items"));
}

function searchBox(): HTMLInputElement {
  return container!.querySelector<HTMLInputElement>('.gallery-toolbar [role="searchbox"]')!;
}

async function type(input: HTMLInputElement, value: string): Promise<void> {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(input, value);
    input.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText", data: value }));
    await flush();
  });
}

async function enter(input: HTMLInputElement): Promise<void> {
  await act(async () => {
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
    await flush();
  });
}

async function search(input: HTMLInputElement, value: string): Promise<void> {
  await type(input, value);
  await enter(input);
}

async function click(element: Element | null | undefined): Promise<void> {
  if (!element) throw new Error("Nothing to click");
  await act(async () => {
    (element as HTMLElement).click();
    await flush();
  });
}

function button(text: string, scope: ParentNode = document.body): HTMLButtonElement {
  const found = Array.from(scope.querySelectorAll<HTMLButtonElement>("button")).find(candidate => candidate.textContent?.trim() === text);
  if (!found) throw new Error(`Missing button ${text}`);
  return found;
}

/** The selection bar's Add to album dialog, which Mantine mounts in the body. */
function addToAlbumDialog(): HTMLElement {
  const found = document.body.querySelector<HTMLElement>('[role="dialog"]');
  if (!found) throw new Error("Missing the Add to album dialog");
  return found;
}
function named(label: string, scope: ParentNode = document.body): HTMLElement {
  const found = scope.querySelector<HTMLElement>(`[aria-label="${label}"]`);
  if (!found) throw new Error(`Missing ${label}`);
  return found;
}

/**
 * The viewer once it is drawn. Its code is a chunk loaded on first use, which takes as long as the machine takes,
 * so this waits for the dialog rather than for a fixed number of ticks.
 */
async function openedViewer(position?: string): Promise<HTMLElement> {
  return vi.waitFor(() => {
    const viewer = document.body.querySelector<HTMLElement>('[role="dialog"]');
    if (viewer === null) throw new Error("The viewer is not open yet");
    if (position !== undefined) expect(viewer.textContent).toContain(position);
    return viewer;
  });
}

/** An album chip in the viewer, once the viewer's albums have loaded. */
async function albumChip(viewer: HTMLElement, name: string, image: number): Promise<HTMLElement> {
  return vi.waitFor(() => {
    const chip = named(`${name} for image ${image}`, viewer);
    return chip.querySelector("input") ?? chip;
  });
}

function panel(): HTMLElement {
  const found = document.body.querySelector<HTMLElement>(".gallery-filters-panel");
  if (!found) throw new Error("The Filters panel is closed");
  return found;
}

async function openFilters(label = "Filters"): Promise<HTMLElement> {
  if (document.body.querySelector(".gallery-filters-panel") === null) {
    await click(container!.querySelector(`.gallery-toolbar-filters`));
  }
  expect(document.getElementById(panel().getAttribute("aria-labelledby")!)?.textContent).toBe(label);
  return panel();
}

/** The input a visible label names, inside the Filters panel. */
function field<T extends HTMLElement = HTMLInputElement>(label: string): T {
  const element = Array.from(panel().querySelectorAll("label")).find(candidate => candidate.textContent?.trim() === label);
  const control = element?.htmlFor ? document.getElementById(element.htmlFor) : null;
  if (!control) throw new Error(`Missing field ${label}`);
  return control as T;
}

async function choose(select: HTMLSelectElement, value: string): Promise<void> {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value")?.set?.call(select, value);
    select.dispatchEvent(new Event("change", { bubbles: true }));
    await flush();
  });
}

async function chooseKind(value: string): Promise<void> {
  await click(panel().querySelector(`input[type="radio"][value="${value}"]`));
}

/** The tiles' names without the prompt line a job tile shows, whose name the tiles tests hold. */
function tiles(): string[] {
  return Array.from(container!.querySelectorAll(".gallery-tile-action"), tile => {
    const line = tile.querySelector(".gallery-tile-prompt")?.textContent;
    return tile.getAttribute("aria-label")!.replace(line ? `, ${line}` : "", "");
  });
}

/** The names the Preset field offers, from its datalist. */
function presetOptions(): string[] {
  const list = document.getElementById(field("Preset").getAttribute("list")!);
  return Array.from(list?.querySelectorAll("option") ?? [], option => option.value);
}

function chips(): string[] {
  return Array.from(container!.querySelectorAll(".gallery-filter-chip .mantine-Pill-label"), chip => chip.textContent!);
}

/**
 * The view named `name` as its place in the gallery shows it: a tab, which says whether it is the current one;
 * Trash, which has no tab, current while its way back shows; and an album, current while its breadcrumb names it.
 */
function album(name: string): { getAttribute(attribute: string): string | null } {
  const tab = viewTabs(container!).find(candidate => candidate.textContent === name);
  if (tab !== undefined) return tab;
  const current = name === "Trash" ? container!.querySelector(".gallery-trash-back") !== null
    : container!.querySelector('.gallery-breadcrumb [aria-current="page"]')?.textContent === name;
  return { getAttribute: () => current ? "true" : null };
}

beforeEach(() => {
  albums = [KEEP];
  favoritesFor = () => [];
  trashCount = 0;
  holdJobs = () => null;
  calls = [];
  served.clear();
  jobsFor = () => [];
  itemsFor = () => [];
});

afterEach(async () => {
  if (root) await act(async () => root!.unmount());
  root = undefined;
  container?.remove();
  container = undefined;
  vi.useRealTimers();
  vi.unstubAllGlobals();
  window.localStorage.clear();
});

describe("Gallery search", () => {
  it("the keyword box and each Filters control send their own condition, and an emptied one sends none", async () => {
    jobsFor = () => [job("j1", 1)];
    await render();
    expect(jobRequests().map(call => call.path)).toEqual(["/jobs?limit=24"]);

    await search(searchBox(), KEYWORD);
    expect(lastJobQuery()).toEqual({ limit: "24", q: KEYWORD });

    await openFilters();
    await search(field("Prompt"), PROMPT);
    expect(lastJobQuery()).toEqual({ limit: "24", q: KEYWORD, prompt: PROMPT });
    await search(field("Negative prompt"), NEGATIVE);
    expect(lastJobQuery()).toMatchObject({ negative_prompt: NEGATIVE });
    await search(field("Preset"), PRESET);
    expect(lastJobQuery()).toMatchObject({ preset: PRESET });
    expect(presetOptions()).toEqual([PRESET, OTHER_PRESET]);
    expect(field("Preset").getAttribute("placeholder")).toBe("Any preset");
    await search(field("From"), "2026-01-01");
    expect(lastJobQuery()).toMatchObject({ created_from: localDayRange("2026-01-01").created_from });
    expect(lastJobQuery()).not.toHaveProperty("created_to");
    await search(field("To"), "2026-01-31");
    expect(lastJobQuery()).toMatchObject(localDayRange("2026-01-01", "2026-01-31"));
    for (const kind of ["create", "retouch", "detail", "extend"]) {
      await chooseKind(kind);
      expect(lastJobQuery().kind).toBe(kind);
    }
    for (const rating of ["safe", "sensitive", "unrestricted", "none"]) {
      await choose(field<HTMLSelectElement>("Content level"), rating);
      expect(lastJobQuery().rating).toBe(rating);
    }
    expect(lastJobQuery()).toEqual({
      limit: "24", q: KEYWORD, prompt: PROMPT, negative_prompt: NEGATIVE, preset: PRESET, ...localDayRange("2026-01-01", "2026-01-31"),
      kind: "extend", rating: "none",
    });

    // Emptied or set back to all, a condition is left out; blank text is no condition.
    await search(field("Prompt"), "   ");
    await chooseKind("");
    await choose(field<HTMLSelectElement>("Content level"), "");
    await search(field("From"), "");
    expect(lastJobQuery()).toEqual({ limit: "24", q: KEYWORD, negative_prompt: NEGATIVE, preset: PRESET, created_to: localDayRange(undefined, "2026-01-31").created_to });
    // A chip removes its condition, and Clear all every condition, the keyword included.
    expect(chips()).toEqual([`Negative prompt: ${NEGATIVE}`, `Preset: ${PRESET}`, "Date: through 2026-01-31"]);
    await click(named(`Remove filter Preset: ${PRESET}`));
    expect(lastJobQuery()).not.toHaveProperty("preset");
    await click(button("Clear all", container!));
    expect(jobRequests().at(-1)!.path).toBe("/jobs?limit=24");
    expect(searchBox().value).toBe("");
    expect(chips()).toEqual([]);
  });

  it("typing searches 300 ms after the last key, and Enter searches at once", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    jobsFor = () => [job("j1", 1)];
    await render();
    const before = jobRequests().length;
    await type(searchBox(), "ca");
    await act(async () => { vi.advanceTimersByTime(FILTER_DEBOUNCE_MS - 1); await flush(); });
    await type(searchBox(), "cat");
    await act(async () => { vi.advanceTimersByTime(FILTER_DEBOUNCE_MS - 1); await flush(); });
    expect(jobRequests()).toHaveLength(before);
    await act(async () => { vi.advanceTimersByTime(1); await flush(); });
    expect(jobRequests()).toHaveLength(before + 1);
    expect(lastJobQuery()).toEqual({ limit: "24", q: "cat" });

    await type(searchBox(), "cat ears");
    expect(jobRequests()).toHaveLength(before + 1);
    await enter(searchBox());
    expect(jobRequests()).toHaveLength(before + 2);
    expect(lastJobQuery()).toEqual({ limit: "24", q: "cat ears" });
    // The pause after the typing that Enter already searched sends nothing more.
    await act(async () => { vi.advanceTimersByTime(FILTER_DEBOUNCE_MS * 2); await flush(); });
    expect(jobRequests()).toHaveLength(before + 2);
  });

  it("a new search loads the first filtered page in place of the loaded pages, and Load more keeps the search", async () => {
    jobsFor = params => params.get("q") === KEYWORD ? (params.get("before") ? [job("m1", 1)] : page(90).map(value => ({ ...value, id: `m${value.id}` }))) : page(60);
    await render();
    await click(button("Load more"));
    expect(tiles()).toHaveLength(24);
    await search(searchBox(), KEYWORD);
    expect(jobRequests().at(-1)!.path).toBe(`/jobs?limit=24&q=${encodeURIComponent(KEYWORD).replace(/%20/g, "+")}`);
    expect(tiles()).toHaveLength(24);
    expect(tiles().every(label => /^mj\d+ succeeded, view details$/.test(label))).toBe(true);
    await click(button("Load more"));
    expect(lastJobQuery()).toEqual({ before: "mj67", limit: "24", q: KEYWORD });
    expect(tiles()).toHaveLength(25);
    expect(container!.textContent).not.toContain("Load more");
  });

  it("the search stays when switching between All jobs, an album, Unfiled and Trash, and Unfiled is never asked of Trash", async () => {
    jobsFor = () => [job("j1", 1, { unfiled_indexes: [0] })];
    itemsFor = () => [makeAlbumItem({ job_id: "j1" })];
    await render();
    await search(searchBox(), KEYWORD);
    await openFilters();
    await chooseKind("retouch");
    const searched = { q: KEYWORD, kind: "retouch" };

    await openView(ALBUM);
    expect(Object.fromEntries(itemRequests().at(-1)!.params)).toEqual(searched);
    await openView("Unfiled");
    expect(album("Unfiled").getAttribute("aria-current")).toBe("true");
    expect(lastJobQuery()).toEqual({ limit: "24", unfiled: "true", ...searched });
    await openView("Trash");
    expect(lastJobQuery()).toEqual({ limit: "24", trashed: "true", ...searched });
    await openView("All jobs");
    expect(lastJobQuery()).toEqual({ limit: "24", ...searched });
    expect(searchBox().value).toBe(KEYWORD);
    expect(chips()).toEqual(["Type: Retouch"]);
    expect(jobRequests().some(call => call.params.get("trashed") === "true" && call.params.has("unfiled"))).toBe(false);
  });

  it("Unfiled shows only the images in no album, and filing one from the selection bar takes it out without a reload", async () => {
    const images = [0, 1, 2].map(index => makeJobImage(index, { url: `/jobs/u1/images/${index}` }));
    jobsFor = params => params.get("unfiled") === "true"
      ? [job("u1", 2, { images, unfiled_indexes: [0, 2] }), job("u2", 1, { unfiled_indexes: [0] })]
      : [job("u1", 2, { images }), job("u2", 1)];
    await render();
    await openView("Unfiled");
    const grid = named("Unfiled images", container!);
    expect(tiles()).toEqual(["View image 1 for job u1", "View image 3 for job u1", "View image 1 for job u2"]);
    expect(Array.from(grid.querySelectorAll("img"), image => image.getAttribute("src"))).toEqual([
      expect.stringContaining("/jobs/u1/images/0/thumbnail"), expect.stringContaining("/jobs/u1/images/2/thumbnail"), expect.stringContaining("/jobs/u2/images/0/thumbnail"),
    ]);

    const requests = jobRequests().length;
    await click(named("Select image 3 for job u1"));
    await click(named("Select image 1 for job u2"));
    const bar = named("Selection actions");
    await click(button("Add to album…", bar));
    expect(addToAlbumDialog().textContent).toContain("Add 2 images");
    await click(button(ALBUM, addToAlbumDialog()));
    expect(calls.filter(call => call.method === "PUT").map(call => call.path)).toEqual(["/albums/a1/items/u1/2", "/albums/a1/items/u2/0"]);
    expect(tiles()).toEqual(["View image 1 for job u1"]);
    expect(jobRequests()).toHaveLength(requests);
    expect(container!.querySelector('[aria-label="Selection actions"]')).toBeNull();
  });

  it("in Unfiled a job moved to Trash takes all its tiles, and Undo brings back only its unfiled images", async () => {
    const images = [0, 1, 2].map(index => makeJobImage(index, { url: `/jobs/u1/images/${index}` }));
    jobsFor = params => params.get("unfiled") === "true"
      ? [job("u1", 2, { images, unfiled_indexes: [0, 2] }), job("u2", 1, { unfiled_indexes: [0] })] : [];
    await render();
    await openView("Unfiled");
    await click(named("Select image 1 for job u1"));
    await click(button("Move 1 job to trash", named("Selection actions")));
    expect(calls.filter(call => call.method === "POST").map(call => call.path)).toEqual(["/jobs/u1/trash"]);
    expect(tiles()).toEqual(["View image 1 for job u2"]);
    await click(button("Undo"));
    expect(tiles()).toEqual(["View image 1 for job u1", "View image 3 for job u1", "View image 1 for job u2"]);
  });

  it("in Unfiled the viewer moves within the unfiled images, and filing from the viewer takes the image out of the grid", async () => {
    const images = [0, 1, 2].map(index => makeJobImage(index, { url: `/jobs/u1/images/${index}` }));
    jobsFor = params => params.get("unfiled") === "true"
      ? [job("u1", 2, { images, unfiled_indexes: [0, 2] }), job("u2", 1, { unfiled_indexes: [0] })] : [];
    await render();
    await openView("Unfiled");
    await click(named("View image 3 for job u1"));
    const viewer = await openedViewer("2 / 3");
    await click(named("Next image", viewer));
    expect(viewer.textContent).toContain("3 / 3");
    await click(named("Previous image", viewer));
    expect(viewer.textContent).toContain("2 / 3");
    expect(viewer.textContent).toContain("Move job to trash");
    await click(await albumChip(viewer, ALBUM, 3));
    expect(calls.filter(call => call.method === "PUT").map(call => call.path)).toEqual(["/albums/a1/items/u1/2"]);
    expect(viewer.textContent).toContain("2 / 3");
    expect(tiles()).toEqual(["View image 1 for job u1", "View image 1 for job u2"]);
  });

  it("the viewer moves only within the filtered results, and a filtered job moved to Trash comes back on Undo", async () => {
    jobsFor = params => params.get("q") ? [job("f2", 2), job("f1", 1)] : page(30);
    await render();
    await search(searchBox(), KEYWORD);
    expect(tiles()).toEqual(["f2 succeeded, view details", "f1 succeeded, view details"]);
    await click(container!.querySelector<HTMLElement>('[aria-label^="f2 succeeded, "]'));
    const viewer = await openedViewer("1 / 2");
    await click(named("Next image", viewer));
    expect(viewer.textContent).toContain("2 / 2");
    await click(named("Close", viewer));

    await click(button("Select", container!));
    await click(named("Select job f1"));
    await click(button("Move to trash", named("Selection actions")));
    expect(tiles()).toEqual(["f2 succeeded, view details"]);
    await click(button("Undo"));
    expect(tiles()).toEqual(["f2 succeeded, view details", "f1 succeeded, view details"]);
  });

  it("Undo after the search changed leaves the job out of the new results, and the plain job list takes it back", async () => {
    jobsFor = params => params.get("q") === KEYWORD ? [job("f2", 2), job("f1", 1)] : params.get("q") ? [job("d1", 3)] : [job("f1", 1)];
    await render();
    await search(searchBox(), KEYWORD);
    await click(button("Select", container!));
    await click(named("Select job f1"));
    await click(button("Move to trash", named("Selection actions")));
    await search(searchBox(), "dog");
    expect(tiles()).toEqual(["d1 succeeded, view details"]);
    await click(button("Undo"));
    expect(tiles()).toEqual(["d1 succeeded, view details"]);

    // Trashed from a filtered list, a job restored while the plain job list shows is put back there.
    await search(searchBox(), KEYWORD);
    await click(named("Select job f2"));
    await click(button("Move to trash", named("Selection actions")));
    await search(searchBox(), "");
    expect(tiles()).toEqual(["f1 succeeded, view details"]);
    await click(button("Undo"));
    expect(tiles()).toEqual(["f2 succeeded, view details", "f1 succeeded, view details"]);
  });

  it("an empty filtered view says nothing matches and Clear filters searches again, in All jobs, Unfiled and an album", async () => {
    jobsFor = params => params.get("q") ? [] : [job("j1", 1, { unfiled_indexes: [0] })];
    itemsFor = params => params.get("q") ? [] : [makeAlbumItem({ job_id: "j1" })];
    await render();
    for (const view of ["All jobs", "Unfiled", ALBUM]) {
      await openView(view);
      await search(searchBox(), KEYWORD);
      expect(container!.textContent).toContain("No images match these filters.");
      expect(container!.textContent).not.toContain("No jobs yet");
      expect(container!.textContent).not.toContain("No images in this album");
      await click(button("Clear filters", container!));
      expect(container!.textContent).not.toContain("No images match these filters.");
      expect(tiles()).toHaveLength(1);
    }
    // Without a search an empty view keeps its own message.
    jobsFor = () => [];
    await openView("Unfiled");
    await click(button("Refresh", container!));
    expect(container!.textContent).toContain("Every image is in an album.");
  });

  it("a date that is not on the calendar, before 1970 or after the end date shows a message and sends no request", async () => {
    jobsFor = () => [job("j1", 1)];
    await render();
    await openFilters();
    const before = jobRequests().length;
    for (const [from, to, message] of [
      ["2026-02-30", "", "Enter a date as YYYY-MM-DD, from 1970 on."],
      ["1969-12-31", "", "Enter a date as YYYY-MM-DD, from 1970 on."],
      ["2026/01/01", "", "Enter a date as YYYY-MM-DD, from 1970 on."],
      ["2026-02-01", "2026-01-31", "The start date is after the end date."],
    ] as const) {
      await type(field("From"), from);
      await search(field("To"), to);
      expect(panel().querySelector('[role="alert"]')?.textContent).toBe(message);
      expect(field("From").getAttribute("aria-invalid")).toBe("true");
    }
    expect(jobRequests()).toHaveLength(before);
    expect(chips()).toEqual([]);
    // Another condition still applies while the dates are wrong; the dates stay out of it.
    await search(field("Prompt"), PROMPT);
    expect(lastJobQuery()).toEqual({ limit: "24", prompt: PROMPT });
    await search(field("To"), "2026-02-28");
    expect(panel().querySelector('[role="alert"]')).toBeNull();
    expect(lastJobQuery()).toEqual({ limit: "24", prompt: PROMPT, ...localDayRange("2026-02-01", "2026-02-28") });
  });

  it("buttons are named starting with their visible text and the Filters button counts the active conditions", async () => {
    jobsFor = () => [job("j1", 1)];
    await render();
    await openFilters();
    await search(field("Prompt"), PROMPT);
    await chooseKind("create");
    const filtersButton = container!.querySelector<HTMLButtonElement>(".gallery-toolbar-filters")!;
    expect(filtersButton.getAttribute("aria-label")).toBe("Filters (2 active)");
    expect(filtersButton.textContent).toBe("Filters");
    expect(filtersButton.querySelector(".gallery-filters-count")?.getAttribute("data-count")).toBe("2");
    // The job tiles are named by their job, not by the job id and state they show, as before this search.
    expect(namesNotStartingWithVisibleText(container!.querySelector(".gallery-toolbar")!)).toEqual([]);
    expect(namesNotStartingWithVisibleText(container!.querySelector(".gallery-filter-chips")!)).toEqual([]);
    expect(namesNotStartingWithVisibleText(panel())).toEqual([]);
  });
});

describe("Gallery search after review", () => {
  it("the date fields use the text keyboard, which has the “-” that YYYY-MM-DD needs", async () => {
    await render();
    await openFilters();
    for (const label of ["From", "To"]) {
      expect(field(label).getAttribute("inputmode")).toBeNull();
      expect(field(label).getAttribute("type") ?? "text").toBe("text");
    }
  });

  it("an input method's composition holds the search until it ends, and Enter while composing searches nothing", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    jobsFor = () => [job("j1", 1)];
    await render();
    const box = searchBox();
    const before = jobRequests().length;
    await act(async () => { box.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true })); await flush(); });
    await type(box, "ㄇㄠ");
    await act(async () => { vi.advanceTimersByTime(FILTER_DEBOUNCE_MS * 3); await flush(); });
    await act(async () => {
      box.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", isComposing: true, bubbles: true, cancelable: true }));
      box.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", keyCode: 229, bubbles: true, cancelable: true }));
      await flush();
    });
    expect(jobRequests()).toHaveLength(before);
    // The composed text is searched as composition ends, without waiting.
    await type(box, "貓");
    await act(async () => { box.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true, data: "貓" })); await flush(); });
    expect(jobRequests()).toHaveLength(before + 1);
    expect(lastJobQuery()).toEqual({ limit: "24", q: "貓" });
    expect(jobRequests().some(call => call.params.get("q") === "ㄇㄠ")).toBe(false);
    // After composition typing waits for its pause again.
    await type(box, "貓耳");
    expect(jobRequests()).toHaveLength(before + 1);
    await act(async () => { vi.advanceTimersByTime(FILTER_DEBOUNCE_MS); await flush(); });
    expect(lastJobQuery()).toEqual({ limit: "24", q: "貓耳" });
  });

  it("a new search clears the selection, in All jobs and in Trash, so the bar never counts hidden tiles", async () => {
    jobsFor = params => params.get("trashed") === "true" ? [job("t1", 1, { trashed_at: "2026-02-01T00:00:00Z" })] : [job("j1", 1)];
    await render();
    for (const [view, tile] of [["All jobs", "Select job j1"], ["Trash", "Select job t1"]] as const) {
      await openView(view);
      await search(searchBox(), "");
      await click(named(tile));
      expect(named("Selection actions").textContent).toContain("1 selected");
      await search(searchBox(), KEYWORD);
      expect(container!.querySelector('[aria-label="Selection actions"]')).toBeNull();
    }
  });

  it("Delete permanently is disabled while no selected job is listed, and never asks to delete none", async () => {
    let listed = true;
    jobsFor = () => listed ? [job("t1", 1, { trashed_at: "2026-02-01T00:00:00Z" })] : [];
    trashCount = 1;
    await render();
    await openView("Trash");
    await click(named("Select job t1"));
    expect(button("Delete permanently…", named("Selection actions")).disabled).toBe(false);
    // Another tab emptied the trash; the selection outlives the refreshed list.
    listed = false;
    await click(button("Refresh", container!));
    const bar = named("Selection actions");
    expect(bar.textContent).toContain("1 selected");
    expect(button("Delete permanently…", bar).disabled).toBe(true);
    await click(button("Delete permanently…", bar));
    expect(document.body.textContent).not.toContain("Delete 0 permanently");
    expect(calls.some(call => call.method === "DELETE")).toBe(false);
  });

  it("in a filtered Trash, Empty trash is disabled with a hint that it acts on the whole trash", async () => {
    jobsFor = () => [job("t1", 1, { trashed_at: "2026-02-01T00:00:00Z" })];
    trashCount = 3;
    await render();
    await openView("Trash");
    expect(button("Empty trash", container!).disabled).toBe(false);
    await search(searchBox(), KEYWORD);
    const empty = button("Empty trash", container!);
    expect(empty.disabled).toBe(true);
    const hint = document.getElementById(empty.getAttribute("aria-describedby")!);
    expect(hint?.textContent).toBe("Empty trash acts on the whole trash, not only the search results; clear the search to use it.");
    await search(searchBox(), "");
    expect(button("Empty trash", container!).disabled).toBe(false);
    expect(container!.textContent).not.toContain("acts on the whole trash");
  });

  it("Preset takes a typed name, exact and trimmed, and keeps a chosen name listed after it is gone", async () => {
    jobsFor = () => [job("j1", 1)];
    await render();
    await openFilters();
    expect(presetOptions()).toEqual([PRESET, OTHER_PRESET]);
    await search(field("Preset"), "retired-preset");
    expect(lastJobQuery()).toEqual({ limit: "24", preset: "retired-preset" });
    expect(chips()).toEqual(["Preset: retired-preset"]);
    // Closed and opened again, the panel lists the chosen name with the installed presets.
    await click(container!.querySelector(".gallery-toolbar-filters"));
    expect(document.body.querySelector(".gallery-filters-panel")).toBeNull();
    await openFilters();
    expect(field("Preset").value).toBe("retired-preset");
    expect(presetOptions()).toEqual(["retired-preset", PRESET, OTHER_PRESET]);
    await search(field("Preset"), ` ${PRESET} `);
    expect(lastJobQuery()).toEqual({ limit: "24", preset: PRESET });
    expect(presetOptions()).toEqual([PRESET, OTHER_PRESET]);
  });

  it("in Unfiled, taking an image out of its last album in the viewer puts it back in the grid", async () => {
    albums = [KEEP, { ...KEEP, id: "a2", name: "Other" }];
    const images = [0, 1, 2].map(index => makeJobImage(index, { url: `/jobs/u1/images/${index}` }));
    jobsFor = params => params.get("unfiled") === "true"
      ? [job("u1", 2, { images, unfiled_indexes: [0, 2] }), job("u2", 1, { unfiled_indexes: [0] })] : [];
    await render();
    await openView("Unfiled");
    await click(named("View image 3 for job u1"));
    const viewer = await openedViewer();
    const chip = (name: string) => albumChip(viewer, name, 3);
    await click(await chip(ALBUM));
    await click(await chip("Other"));
    expect(tiles()).toEqual(["View image 1 for job u1", "View image 1 for job u2"]);
    // Still in Other, the image stays out of Unfiled.
    await click(await chip(ALBUM));
    expect(tiles()).toEqual(["View image 1 for job u1", "View image 1 for job u2"]);
    await click(await chip("Other"));
    expect(calls.filter(call => call.method === "DELETE").map(call => call.path)).toEqual(["/albums/a1/items/u1/2", "/albums/a2/items/u1/2"]);
    expect(tiles()).toEqual(["View image 1 for job u1", "View image 3 for job u1", "View image 1 for job u2"]);
    // A job that had left the list comes back in its place.
    await click(named("Close", viewer));
    await click(named("View image 1 for job u2"));
    const second = await openedViewer();
    await click(await albumChip(second, ALBUM, 1));
    expect(tiles()).toEqual(["View image 1 for job u1", "View image 3 for job u1"]);
    await click(await albumChip(second, ALBUM, 1));
    expect(tiles()).toEqual(["View image 1 for job u1", "View image 3 for job u1", "View image 1 for job u2"]);
  });

  /** 25 jobs of one unfiled image each, newest first; filed images leave the list, 24 a page. */
  function unfiledPages(params: URLSearchParams): Job[] {
    const filed = new Set(calls.filter(call => call.method === "PUT").map(call => call.path.split("/").at(-2)));
    const all = Array.from({ length: 25 }, (_, index) => job(`u${25 - index}`, 25 - index, { unfiled_indexes: [0] }))
      .filter(value => params.get("unfiled") !== "true" || !filed.has(value.id));
    const before = params.get("before");
    const start = before === null ? 0 : all.findIndex(value => value.id === before) + 1;
    return all.slice(start, start + 24);
  }

  it("in Unfiled, a job unfiled again returns to its own place even when creation times tie", async () => {
    // The api breaks ties by its own row order, which the client cannot see: done-24 is listed first.
    jobsFor = params => params.get("unfiled") === "true"
      ? [job("done-24", 1, { unfiled_indexes: [0] }), job("done-23", 1, { unfiled_indexes: [0] }), job("done-22", 1, { unfiled_indexes: [0] })] : [];
    await render();
    await openView("Unfiled");
    for (const id of ["done-24", "done-23"]) {
      await click(named(`View image 1 for job ${id}`));
      const viewer = await openedViewer();
      const chip = () => albumChip(viewer, ALBUM, 1);
      await click(await chip());
      expect(tiles()).not.toContain(`View image 1 for job ${id}`);
      await click(await chip());
      expect(tiles()).toEqual(["View image 1 for job done-24", "View image 1 for job done-23", "View image 1 for job done-22"]);
      await click(named("Close", viewer));
    }
  });

  it("Unfiled Load more keeps asking for unfiled images", async () => {
    jobsFor = unfiledPages;
    await render();
    await openView("Unfiled");
    expect(tiles()).toHaveLength(24);
    await click(button("Load more", container!));
    expect(lastJobQuery()).toEqual({ before: "u2", limit: "24", unfiled: "true" });
    expect(tiles()).toHaveLength(25);
  });

  it("filing every loaded Unfiled image loads the next unfiled images, and filing the last one says every image is filed", async () => {
    jobsFor = unfiledPages;
    await render();
    await openView("Unfiled");
    await click(button("Select", container!));
    const grid = named("Unfiled images", container!);
    await act(async () => { grid.dispatchEvent(new KeyboardEvent("keydown", { key: "a", ctrlKey: true, bubbles: true })); await flush(); });
    await click(button("Add to album…", named("Selection actions")));
    await click(button(ALBUM, addToAlbumDialog()));
    expect(calls.filter(call => call.method === "PUT")).toHaveLength(24);
    expect(container!.textContent).not.toContain("Every image is in an album.");
    expect(tiles()).toEqual(["View image 1 for job u1"]);
    expect(lastJobQuery()).toEqual({ limit: "24", unfiled: "true" });
    // The last unfiled image filed, its job leaves the list and nothing is left to load.
    await click(named("Select image 1 for job u1"));
    await click(button("Add to album…", named("Selection actions")));
    await click(button(ALBUM, addToAlbumDialog()));
    expect(tiles()).toEqual([]);
    expect(container!.querySelector('[aria-label="Unfiled images"]')).toBeNull();
    expect(container!.textContent).toContain("Every image is in an album.");
  });

  it("a Load more answered after the search changed adds nothing", async () => {
    let release: (() => void) | undefined;
    jobsFor = params => params.get("q") ? [job("f1", 1)] : params.get("before") ? page(36) : page(60);
    holdJobs = params => params.get("before") === null ? null
      : new Promise(resolve => { release = () => resolve(response(jobsFor(params))); });
    await render();
    await click(button("Load more", container!));
    await search(searchBox(), KEYWORD);
    expect(tiles()).toEqual(["f1 succeeded, view details"]);
    await act(async () => { release!(); await flush(); });
    expect(tiles()).toEqual(["f1 succeeded, view details"]);
    expect(container!.textContent).not.toContain("Load more");
  });

  it("the search lasts for the session only: a new gallery starts without one and nothing is stored", async () => {
    jobsFor = () => [job("j1", 1)];
    await render();
    await search(searchBox(), KEYWORD);
    await openFilters();
    await chooseKind("retouch");
    expect(lastJobQuery()).toEqual({ limit: "24", q: KEYWORD, kind: "retouch" });
    expect([window.localStorage.length, window.sessionStorage.length]).toEqual([0, 0]);
    await act(async () => root!.unmount());
    container!.remove();
    calls = [];
    await render();
    expect(searchBox().value).toBe("");
    expect(chips()).toEqual([]);
    expect(jobRequests().map(call => call.path)).toEqual(["/jobs?limit=24"]);
  });

  it("a wrong date stays in its field without a request, and the dates applied before stay in force", async () => {
    jobsFor = () => [job("j1", 1)];
    await render();
    await openFilters();
    await search(field("From"), "2026-01-01");
    const applied = { limit: "24", ...localDayRange("2026-01-01") };
    expect(lastJobQuery()).toEqual(applied);
    const before = jobRequests().length;
    await search(field("From"), "2026-02-30");
    expect(jobRequests()).toHaveLength(before);
    expect(field("From").value).toBe("2026-02-30");
    expect(panel().querySelector('[role="alert"]')?.textContent).toBe("Enter a date as YYYY-MM-DD, from 1970 on.");
    expect(chips()).toEqual(["Date: from 2026-01-01"]);
    // Another condition applies with the dates applied before, not the wrong one and not none.
    await chooseKind("create");
    expect(lastJobQuery()).toEqual({ ...applied, kind: "create" });
  });
  /** Files every loaded Unfiled image into the album through Select, Ctrl+A and Add to album. */
  async function fileAllLoaded(): Promise<void> {
    await click(button("Select", container!));
    const grid = named("Unfiled images", container!);
    await act(async () => { grid.dispatchEvent(new KeyboardEvent("keydown", { key: "a", ctrlKey: true, bubbles: true })); await flush(); });
    await click(button("Add to album…", named("Selection actions")));
    await click(button(ALBUM, addToAlbumDialog()));
  }

  function unfiledRequests(): Call[] {
    return jobRequests().filter(call => call.params.get("unfiled") === "true");
  }

  it("a reload of the remaining Unfiled pages that fails shows its error and is not tried again by itself", async () => {
    jobsFor = unfiledPages;
    // Once the 24 loaded images are filed, the api fails every Unfiled list.
    holdJobs = params => params.get("unfiled") === "true" && calls.filter(call => call.method === "PUT").length >= 24
      ? Promise.resolve(response({ detail: "jobs unavailable" }, 500)) : null;
    await render();
    await openView("Unfiled");
    await fileAllLoaded();
    for (let round = 0; round < 10; round++) await act(async () => { await flush(); });
    // The first page, then the one reload after filing emptied it.
    expect(unfiledRequests()).toHaveLength(2);
    expect(Array.from(container!.querySelectorAll('[role="alert"]'), alert => alert.textContent)).toContain("jobs unavailable");
    expect(container!.textContent).not.toContain("Loading jobs…");
    expect(container!.textContent).not.toContain("Every image is in an album.");
    // Refresh is the way to try again, once per press.
    await click(button("Refresh", container!));
    for (let round = 0; round < 10; round++) await act(async () => { await flush(); });
    expect(unfiledRequests()).toHaveLength(3);
  });

  it("while the reload of the remaining Unfiled pages is in flight it says Loading jobs…, not that every image is filed", async () => {
    let release: (() => void) | undefined;
    jobsFor = unfiledPages;
    holdJobs = params => params.get("unfiled") === "true" && calls.filter(call => call.method === "PUT").length >= 24
      ? new Promise(resolve => { release = () => resolve(response(jobsFor(params))); }) : null;
    await render();
    await openView("Unfiled");
    // Every text the gallery ever shows, including a render that lasts only until the reload starts.
    const shown: string[] = [];
    const observer = new MutationObserver(records => {
      // React reuses elements between renders, so the text a render showed is read from what later
      // renders removed or overwrote, too.
      for (const record of records) {
        for (const node of [...Array.from(record.addedNodes), ...Array.from(record.removedNodes)]) shown.push(node.textContent ?? "");
        if (record.oldValue !== null) shown.push(record.oldValue);
      }
    });
    observer.observe(container!, { childList: true, subtree: true, characterData: true, characterDataOldValue: true });
    await fileAllLoaded();
    observer.disconnect();
    expect(release).toBeDefined();
    expect(container!.textContent).toContain("Loading jobs…");
    expect(container!.textContent).not.toContain("Every image is in an album.");
    expect(shown.some(text => text.includes("Every image is in an album."))).toBe(false);
    await act(async () => { release!(); await flush(); });
    expect(tiles()).toEqual(["View image 1 for job u1"]);
    expect(container!.textContent).not.toContain("Loading jobs…");
  });

  it("Preset searches on Enter, on a picked name or on leaving the field, never on the pause after typing", async () => {
    jobsFor = () => [job("j1", 1)];
    await render();
    await openFilters();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const preset = field("Preset");
    const presetSent = () => jobRequests().filter(call => call.params.has("preset")).map(call => call.params.get("preset"));
    await type(preset, "ani");
    await act(async () => { vi.advanceTimersByTime(FILTER_DEBOUNCE_MS * 3); await flush(); });
    expect(presetSent()).toEqual([]);
    // The keyword's own pause searches without the part of a name typed in Preset.
    await type(searchBox(), KEYWORD);
    await act(async () => { vi.advanceTimersByTime(FILTER_DEBOUNCE_MS); await flush(); });
    expect(lastJobQuery()).toEqual({ limit: "24", q: KEYWORD });
    // So does a choice.
    await chooseKind("create");
    expect(lastJobQuery()).toEqual({ limit: "24", q: KEYWORD, kind: "create" });
    // Leaving the field searches the name in it.
    await act(async () => { preset.dispatchEvent(new FocusEvent("focusout", { bubbles: true })); await flush(); });
    expect(presetSent()).toEqual(["ani"]);
    // A name picked from the list arrives as one replacement and searches at once.
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(preset, OTHER_PRESET);
      preset.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertReplacementText", data: OTHER_PRESET }));
      await flush();
    });
    expect(presetSent()).toEqual(["ani", OTHER_PRESET]);
    // Typing a whole offered name is still typing; Enter searches it.
    await type(preset, PRESET);
    await act(async () => { vi.advanceTimersByTime(FILTER_DEBOUNCE_MS * 3); await flush(); });
    expect(presetSent()).toEqual(["ani", OTHER_PRESET]);
    await enter(preset);
    expect(presetSent()).toEqual(["ani", OTHER_PRESET, PRESET]);
    expect(lastJobQuery()).toEqual({ limit: "24", q: KEYWORD, kind: "create", preset: PRESET });
    // Typing in Preset does not put off the keyword's own pause.
    await type(searchBox(), "dog");
    await act(async () => { vi.advanceTimersByTime(FILTER_DEBOUNCE_MS - 100); await flush(); });
    await type(preset, "x");
    await act(async () => { vi.advanceTimersByTime(100); await flush(); });
    expect(lastJobQuery()).toEqual({ limit: "24", q: "dog", kind: "create", preset: PRESET });
  });

  it("the Enter that Safari sends with key code 229 after composition ends searches nothing", async () => {
    jobsFor = () => [job("j1", 1)];
    await render();
    await openFilters();
    const preset = field("Preset");
    const before = jobRequests().length;
    await act(async () => { preset.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true })); await flush(); });
    await type(preset, "ㄇㄠ");
    await type(preset, "貓");
    await act(async () => { preset.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true, data: "貓" })); await flush(); });
    // Safari ends composition first, then sends the Enter that picked the candidate, with key code 229.
    await act(async () => {
      preset.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", keyCode: 229, bubbles: true, cancelable: true }));
      await flush();
    });
    expect(jobRequests()).toHaveLength(before);
    await enter(preset);
    expect(lastJobQuery()).toEqual({ limit: "24", preset: "貓" });
  });
});

describe("Gallery search on a phone", () => {
  it("Filters is a named icon button with its count that opens the panel as a bottom sheet, and the search box stays in the toolbar", async () => {
    vi.stubGlobal("matchMedia", ((media: string) => ({
      matches: media.includes("max-width: 63.999em") || media.includes("max-width: 47.999em"), media, onchange: null,
      addListener: () => undefined, removeListener: () => undefined, addEventListener: () => undefined, removeEventListener: () => undefined, dispatchEvent: () => false,
    })) as typeof window.matchMedia);
    jobsFor = () => [job("j1", 1)];
    await render();
    const toolbar = container!.querySelector<HTMLElement>(".gallery-toolbar")!;
    expect(toolbar.querySelector('[role="radiogroup"][aria-label="Columns"]')).not.toBeNull();
    expect(searchBox().closest(".gallery-toolbar")).toBe(toolbar);
    const filtersButton = toolbar.querySelector<HTMLButtonElement>("button.gallery-toolbar-filters")!;
    expect(filtersButton.getAttribute("aria-label")).toBe("Filters");
    // The second row: the search box, Filters and Select, without the column control and Refresh.
    const row = toolbar.querySelector<HTMLElement>(".gallery-toolbar-row")!;
    expect([searchBox(), filtersButton, button("Select", toolbar)].every(element => row.contains(element))).toBe(true);
    expect(row.querySelector('[aria-label="Columns"]')).toBeNull();
    expect(row.textContent).not.toContain("Refresh");
    expect(filtersButton.textContent).toBe("");
    await click(filtersButton);
    expect(document.body.querySelector(".gallery-filters-panel")).toBeNull();
    const sheet = document.body.querySelector<HTMLElement>(".gallery-filters-sheet [role='dialog']")!;
    expect(sheet.querySelector(".mantine-Drawer-title")?.textContent).toBe("Filters");
    expect(sheet.closest(".gallery-filters-sheet")?.querySelector(".mantine-Drawer-inner, .mantine-Drawer-content")).not.toBeNull();
    const prompt = Array.from(sheet.querySelectorAll("label")).find(label => label.textContent === "Prompt")!;
    const input = document.getElementById(prompt.htmlFor) as HTMLInputElement;
    await search(input, PROMPT);
    await click(sheet.querySelector('input[type="radio"][value="retouch"]'));
    expect(lastJobQuery()).toEqual({ limit: "24", prompt: PROMPT, kind: "retouch" });
    expect(filtersButton.getAttribute("aria-label")).toBe("Filters (2 active)");
    expect(filtersButton.textContent).toBe("");
    expect(filtersButton.querySelector(".gallery-filters-count")?.getAttribute("data-count")).toBe("2");
    expect(chips()).toEqual([`Prompt: ${PROMPT}`, "Type: Retouch"]);
  });
});

describe("Gallery search box name", () => {
  it("names the search box by what it searches, in the placeholder's words, in English and in Traditional Chinese", async () => {
    jobsFor = () => [job("j1", 1)];
    await render();
    expect(searchBox().getAttribute("aria-label")).toBe("Search prompts and tags");
    expect(searchBox().getAttribute("placeholder")).toBe("Search prompts and tags");
    act(() => root!.unmount());
    container!.remove();
    window.localStorage.setItem(LOCALE_STORAGE_KEY, "zh-Hant");
    await render();
    expect(searchBox().getAttribute("aria-label")).toBe("搜尋提示詞與標籤");
    expect(searchBox().getAttribute("placeholder")).toBe("搜尋提示詞與標籤");
  });
});

describe("Gallery search in Traditional Chinese", () => {
  beforeEach(() => window.localStorage.setItem(LOCALE_STORAGE_KEY, "zh-Hant"));

  it("the search box, Filters panel, chips, Unfiled and the no-match state are translated, and user text stays as typed", async () => {
    jobsFor = params => params.get("q") ? [] : [job("j1", 1, { unfiled_indexes: [0] })];
    await render();
    expect(searchBox().getAttribute("aria-label")).toBe("搜尋提示詞與標籤");
    expect(album("未加入相簿")).toBeDefined();
    const filters = await openFilters("篩選條件");
    await search(field("提示詞"), PROMPT);
    await search(field("負面提示詞"), NEGATIVE);
    await search(field("預設集"), PRESET);
    await search(field("開始日期"), "2026-01-01");
    await search(field("結束日期"), "2026-01-31");
    await chooseKind("extend");
    await choose(field<HTMLSelectElement>("內容分級"), "unrestricted");
    expect(Array.from(filters.querySelectorAll('input[type="radio"] + label, label[for]'), label => label.textContent).join("|")).toContain("全部|生成|修圖|擴圖");
    expect(Array.from(field<HTMLSelectElement>("內容分級").options, option => option.textContent)).toEqual(["全部分級", "安全", "敏感", "不限", "未記錄"]);
    expect(chips()).toEqual([`提示詞：${PROMPT}`, `負面提示詞：${NEGATIVE}`, `預設集：${PRESET}`, "日期：2026-01-01 – 2026-01-31", "類型：擴圖", "內容分級：不限"]);
    // What is sent is the same in every language.
    expect(lastJobQuery()).toEqual({
      limit: "24", prompt: PROMPT, negative_prompt: NEGATIVE, preset: PRESET, ...localDayRange("2026-01-01", "2026-01-31"), kind: "extend", rating: "unrestricted",
    });
    await search(searchBox(), KEYWORD);
    expect(container!.textContent).toContain("沒有符合篩選條件的圖片。");
    expect(button("清除篩選", container!)).toBeDefined();
    await type(field("開始日期"), "2026-02-30");
    await enter(field("開始日期"));
    expect(filters.querySelector('[role="alert"]')?.textContent).toBe("請以 YYYY-MM-DD 格式輸入 1970 年（含）以後的日期。");

    // The slider's unit and the date format stay as they are in every language.
    const allowed = [...USER_TEXT, "YYYY-MM-DD", "px", "Shift", "Ctrl", "Esc"];
    expect(englishWords(container!, allowed)).toEqual([]);
    expect(englishWords(filters, allowed)).toEqual([]);
    expect(namesNotStartingWithVisibleText(container!.querySelector(".gallery-toolbar")!)).toEqual([]);
    expect(namesNotStartingWithVisibleText(container!.querySelector(".gallery-filter-chips")!)).toEqual([]);
    expect(namesNotStartingWithVisibleText(filters)).toEqual([]);
    expect(container!.querySelector(".gallery-toolbar-filters")!.getAttribute("aria-label")).toBe("篩選（已套用 6 項）");
  });

  it("one-sided dates, the type note, the preset placeholder and the content levels use the agreed wording", async () => {
    // One term for the unrestricted level everywhere: the filter says what the create form's Content control says.
    expect(zhHant["gallery.filters.rating.unrestricted"]).toBe(zhHant["generate.content.unrestricted"]);
    jobsFor = () => [job("j1", 1)];
    await render();
    await openFilters("篩選條件");
    expect(field("預設集").getAttribute("placeholder")).toBe("不限預設集");
    expect(panel().textContent).toContain("修圖包含擴圖；較早的擴圖工作僅歸類為修圖。");
    await search(field("開始日期"), "2026-01-01");
    expect(chips()).toEqual(["日期：2026-01-01 起"]);
    await search(field("開始日期"), "");
    await search(field("結束日期"), "2026-01-31");
    expect(chips()).toEqual(["日期：截至 2026-01-31"]);
  });

  it("an applied search follows a language switch without searching again", async () => {
    jobsFor = () => [job("j1", 1)];
    await render();
    await search(searchBox(), KEYWORD);
    await openFilters("篩選條件");
    await search(field("預設集"), PRESET);
    await chooseKind("retouch");
    expect(chips()).toEqual([`預設集：${PRESET}`, "類型：修圖"]);
    const requests = calls.length;
    await click(document.body.querySelector('[data-testid="locale-switch"]'));
    expect(chips()).toEqual([`Preset: ${PRESET}`, "Type: Retouch"]);
    expect(searchBox().value).toBe(KEYWORD);
    expect(container!.querySelector(".gallery-toolbar-filters")!.getAttribute("aria-label")).toBe("Filters (2 active)");
    expect(named(`Remove filter Type: Retouch`)).toBeDefined();
    expect(calls.filter(call => call.path !== "/albums" && call.path !== "/jobs/trash/summary").length).toBe(
      calls.slice(0, requests).filter(call => call.path !== "/albums" && call.path !== "/jobs/trash/summary").length,
    );
    expect(lastJobQuery()).toEqual({ limit: "24", q: KEYWORD, preset: PRESET, kind: "retouch" });
  });
});

describe("Gallery search from the viewer", () => {
  const PRESET_SEARCH = `${PRESET}, search jobs with this preset`;

  function viewer(): HTMLElement | null {
    return Array.from(document.body.querySelectorAll<HTMLElement>('[role="dialog"]')).find(dialog => dialog.textContent?.includes("Image viewer")) ?? null;
  }

  async function searchPresetFromViewer(): Promise<void> {
    await click(container!.querySelector(".gallery-tile-action"));
    const preset = named(PRESET_SEARCH, viewer()!);
    expect(preset.textContent).toBe(PRESET);
    await click(preset);
  }

  it("the preset searches for that exact preset in place of the search applied, in All jobs, Unfiled and Trash, and focuses the search box", async () => {
    jobsFor = () => [job("p1", 2, { preset: PRESET, unfiled_indexes: [0] })];
    await render();
    for (const [view, query] of [["All jobs", {}], ["Unfiled", { unfiled: "true" }], ["Trash", { trashed: "true" }]] as const) {
      await openView(view);
      await search(searchBox(), KEYWORD);
      await openFilters();
      await chooseKind("retouch");
      await searchPresetFromViewer();
      expect(viewer(), view).toBeNull();
      expect(album(view).getAttribute("aria-current"), view).toBe("true");
      expect(lastJobQuery(), view).toEqual({ limit: "24", preset: PRESET, ...query });
      // The search shows as if typed: an empty search box, the Preset chip and the Filters field.
      expect(searchBox().value, view).toBe("");
      expect(chips(), view).toEqual([`Preset: ${PRESET}`]);
      expect(document.activeElement, view).toBe(searchBox());
      await openFilters("Filters");
      expect(field("Preset").value, view).toBe(PRESET);
      expect(panel().querySelector<HTMLInputElement>('input[type="radio"]:checked')?.value ?? "", view).toBe("");
      await click(container!.querySelector(".gallery-toolbar-filters"));
    }
  });

  it("the preset searches All jobs from an album, whose search covers only its images, and from Favorites, which has none", async () => {
    jobsFor = () => [job("p1", 2, { preset: PRESET })];
    itemsFor = () => [makeAlbumItem({ job_id: "p1" })];
    favoritesFor = () => [makeAlbumItem({ job_id: "p1" })];
    await render();
    for (const view of [ALBUM, "Favorites"]) {
      await openView(view);
      expect(album(view).getAttribute("aria-current"), view).toBe("true");
      await searchPresetFromViewer();
      expect(viewer(), view).toBeNull();
      expect(album("All jobs").getAttribute("aria-current"), view).toBe("true");
      expect(lastJobQuery(), view).toEqual({ limit: "24", preset: PRESET });
      expect(chips(), view).toEqual([`Preset: ${PRESET}`]);
      expect(document.activeElement, view).toBe(searchBox());
    }
  });

  it("a job without a preset offers nothing to search", async () => {
    jobsFor = () => [job("n1", 2)];
    await render();
    await click(container!.querySelector(".gallery-tile-action"));
    expect(viewer()!.querySelector(".gallery-viewer__search")).toBeNull();
    expect(viewer()!.textContent).toContain("Preset: none");
  });
});

describe("Gallery keyword search from the viewer", () => {
  const settings: NonNullable<Job["settings"]> = {
    version: 2, prompt: PROMPT, negative_prompt: "", style_tags: [], negative_tags: [],
    tag_groups: [{ id: "g-1", name: "Sky", kind: "style", tags: ["blue sky", "clouds"] }], rating: null,
    characters: [
      { id: "c-1", name: "Silver", tags: "1girl, silver hair", weight: 1, tag_groups: [{ id: "g-2", name: "Uniform", kind: "style", tags: ["white shirt"] }] },
      // A draft without a name records only its label, which is not a name the user gave.
      { id: "c-2", name: "Unsaved character", tags: "1girl", weight: 1, draft: true },
    ],
  };
  // Each button by its name, and the keyword it searches for.
  const searches = [
    ["blue sky, search by keyword", "blue sky"],
    ["white shirt, search by keyword", "white shirt"],
    ["Silver, search by keyword", "Silver"],
  ] as const;

  function viewer(): HTMLElement | null {
    return Array.from(document.body.querySelectorAll<HTMLElement>('[role="dialog"]')).find(dialog => dialog.textContent?.includes("Image viewer")) ?? null;
  }

  async function searchFromViewer(name: string): Promise<void> {
    await click(container!.querySelector(".gallery-tile-action"));
    await click(named(name, viewer()!));
  }

  /** Makes the pointer coarse, as on a touch screen, with the desktop layout. */
  function stubCoarsePointer(): void {
    vi.stubGlobal("matchMedia", ((media: string) => ({
      matches: media.includes("pointer: coarse"), media, onchange: null,
      addListener: () => undefined, removeListener: () => undefined, addEventListener: () => undefined, removeEventListener: () => undefined, dispatchEvent: () => false,
    })) as typeof window.matchMedia);
  }

  it("a tag of a shared or a character's group and a character's name search by keyword in place of the search applied, in All jobs, Unfiled and Trash, and focus the search box", async () => {
    jobsFor = () => [job("k1", 2, { preset: PRESET, unfiled_indexes: [0], settings })];
    await render();
    for (const [view, query] of [["All jobs", {}], ["Unfiled", { unfiled: "true" }], ["Trash", { trashed: "true" }]] as const) {
      await openView(view);
      for (const [name, keyword] of searches) {
        const at = `${view}: ${name}`;
        await search(searchBox(), KEYWORD);
        await openFilters();
        await chooseKind("retouch");
        await type(field("Preset"), OTHER_PRESET);
        await enter(field("Preset"));
        await click(container!.querySelector(".gallery-toolbar-filters"));
        expect(chips(), at).toEqual(["Preset: real", "Type: Retouch"]);
        await searchFromViewer(name);
        expect(viewer(), at).toBeNull();
        expect(album(view).getAttribute("aria-current"), at).toBe("true");
        expect(lastJobQuery(), at).toEqual({ limit: "24", q: keyword, ...query });
        // The keyword shows in the search box as if typed; a keyword alone shows no chip.
        expect(searchBox().value, at).toBe(keyword);
        expect(chips(), at).toEqual([]);
        expect(document.activeElement, at).toBe(searchBox());
      }
    }
  });

  it("a tag and a character's name search All jobs from an album and from Favorites", async () => {
    jobsFor = () => [job("k1", 2, { settings })];
    itemsFor = () => [makeAlbumItem({ job_id: "k1" })];
    favoritesFor = () => [makeAlbumItem({ job_id: "k1" })];
    await render();
    for (const view of [ALBUM, "Favorites"]) {
      for (const [name, keyword] of searches) {
        const at = `${view}: ${name}`;
        await openView(view);
        expect(album(view).getAttribute("aria-current"), at).toBe("true");
        await searchFromViewer(name);
        expect(viewer(), at).toBeNull();
        expect(album("All jobs").getAttribute("aria-current"), at).toBe("true");
        expect(lastJobQuery(), at).toEqual({ limit: "24", q: keyword });
        expect(searchBox().value, at).toBe(keyword);
        expect(document.activeElement, at).toBe(searchBox());
      }
    }
  });

  it("a search from an album leaves it as choosing All jobs does: Select mode, the selection and auto-add are off", async () => {
    jobsFor = () => [job("k1", 2, { settings }), job("k2", 1, { settings })];
    itemsFor = () => [makeAlbumItem({ job_id: "k1" }), makeAlbumItem({ job_id: "k2" })];
    await render();
    await openView(ALBUM);
    // The album already searches for the tag searched below, so the search does not change and does not
    // clear the selection itself: only leaving the album does.
    await search(searchBox(), "blue sky");
    const autoAdd = () => container!.querySelector<HTMLInputElement>('input[aria-label="New images go to this album"]');
    await click(autoAdd());
    expect(autoAdd()!.checked).toBe(true);
    await click(button("Select"));
    await click(container!.querySelector('[role="checkbox"][aria-label="Select image 1 for job k2"]'));
    expect(container!.querySelector('[role="group"][aria-label="Selection actions"]')?.textContent).toContain("1 selected");
    // The menu's Open opens the viewer while a selection exists.
    await click(container!.querySelector('.gallery-tile-menu[aria-label="More actions for image 1 of job k1"]'));
    await click(Array.from(document.body.querySelectorAll('[role="menuitem"]')).find(item => item.textContent?.trim() === "Open"));
    await click(named("blue sky, search by keyword", viewer()!));
    expect(album("All jobs").getAttribute("aria-current")).toBe("true");
    expect(container!.querySelector('[role="group"][aria-label="Selection actions"]')).toBeNull();
    expect(lastJobQuery()).toEqual({ limit: "24", q: "blue sky" });
    expect(container!.querySelector(".gallery-toolbar-select")!.getAttribute("aria-pressed")).toBe("false");
    // Back in Select mode nothing is selected, and the bar counts nothing.
    await click(button("Select"));
    expect(container!.querySelector('[role="checkbox"][aria-checked="true"]')).toBeNull();
    expect(container!.querySelector('[role="group"][aria-label="Selection actions"]')).toBeNull();
    await click(button("Leave select mode"));
    await openView(ALBUM);
    expect(autoAdd()!.checked).toBe(false);
  });

  it("with a coarse pointer the search focuses the results instead of the search box, so no on-screen keyboard covers them", async () => {
    stubCoarsePointer();
    jobsFor = () => [job("k1", 2, { preset: PRESET, settings })];
    itemsFor = () => [makeAlbumItem({ job_id: "k1" })];
    await render();
    for (const name of ["blue sky, search by keyword", `${PRESET}, search jobs with this preset`]) {
      await searchFromViewer(name);
      expect(viewer(), name).toBeNull();
      expect(document.activeElement, name).toBe(container!.querySelector('[role="region"][aria-label="All jobs grid"]'));
    }
    await openView(ALBUM);
    await searchFromViewer("Silver, search by keyword");
    expect(album("All jobs").getAttribute("aria-current")).toBe("true");
    expect(document.activeElement).toBe(container!.querySelector('[role="region"][aria-label="All jobs grid"]'));
    expect(document.activeElement).not.toBe(searchBox());
  });

  it("with a coarse pointer a search that finds nothing focuses Clear filters and the no-match text is announced politely", async () => {
    stubCoarsePointer();
    jobsFor = params => params.get("q") === "clouds" ? [] : [job("k1", 2, { settings })];
    await render();
    await searchFromViewer("clouds, search by keyword");
    expect(lastJobQuery()).toEqual({ limit: "24", q: "clouds" });
    const status = container!.querySelector<HTMLElement>('[role="status"].gallery-no-match-status');
    expect(status?.textContent).toBe("No images match these filters.");
    expect(status).toBeDefined();
    expect(document.activeElement).toBe(button("Clear filters", container!));
  });

  it("with a coarse pointer a search equal to the one applied loads nothing and focuses the results at once, and a later load moves no focus", async () => {
    stubCoarsePointer();
    jobsFor = () => [job("k1", 2, { settings })];
    await render();
    const grid = () => container!.querySelector<HTMLElement>('[role="region"][aria-label="All jobs grid"]');
    await searchFromViewer("blue sky, search by keyword");
    expect(document.activeElement).toBe(grid());
    const requests = jobRequests().length;
    await searchFromViewer("blue sky, search by keyword");
    expect(jobRequests()).toHaveLength(requests);
    expect(document.activeElement).toBe(grid());
    // No hand-off is left waiting: focus put on the gallery stays there through the next load.
    const main = container!.querySelector<HTMLElement>(".gallery-main")!;
    await act(async () => { main.focus(); });
    await click(button("Refresh", container!));
    expect(jobRequests().length).toBeGreaterThan(requests);
    expect(document.activeElement).toBe(main);
  });

  it("with a coarse pointer a search from an album whose search All jobs already holds loads nothing and focuses the results at once, and a later load moves no focus", async () => {
    stubCoarsePointer();
    jobsFor = () => [job("k1", 2, { settings })];
    itemsFor = () => [makeAlbumItem({ job_id: "k1" })];
    await render();
    await openView(ALBUM);
    // The album searches for the tag already, and so does the job list kept for All jobs behind it.
    await search(searchBox(), "blue sky");
    expect(lastJobQuery()).toEqual({ limit: "24", q: "blue sky" });
    const requests = jobRequests().length;
    await click(container!.querySelector(".gallery-tile-action"));
    await click(named("blue sky, search by keyword", viewer()!));
    expect(album("All jobs").getAttribute("aria-current")).toBe("true");
    expect(jobRequests()).toHaveLength(requests);
    const grid = container!.querySelector<HTMLElement>('[role="region"][aria-label="All jobs grid"]');
    expect(grid).not.toBeNull();
    expect(document.activeElement).toBe(grid);
    // No hand-off is left waiting: focus put on the gallery stays there through the next load.
    const main = container!.querySelector<HTMLElement>(".gallery-main")!;
    await act(async () => { main.focus(); });
    await click(button("Refresh", container!));
    expect(jobRequests().length).toBeGreaterThan(requests);
    expect(document.activeElement).toBe(main);
  });

  it("the no-match status stays mounted and keeps its text through a reload of the same search, so it is announced once", async () => {
    jobsFor = params => params.get("q") === "clouds" ? [] : [job("k1", 2, { settings })];
    await render();
    // Without a search there is nothing to announce, so no status is mounted.
    expect(container!.querySelector(".gallery-no-match-status")).toBeNull();
    await search(searchBox(), "clouds");
    const status = container!.querySelector<HTMLElement>(".gallery-no-match-status")!;
    expect(status.getAttribute("role")).toBe("status");
    expect(status.textContent).toBe("No images match these filters.");
    expect(Array.from(container!.querySelectorAll('[role="status"]')).filter(element => element.textContent === "No images match these filters.")).toHaveLength(1);
    const changes: MutationRecord[] = [];
    const observer = new MutationObserver(records => changes.push(...records));
    observer.observe(status, { childList: true, characterData: true, subtree: true });
    let release!: () => void;
    holdJobs = params => params.get("q") === "clouds" ? new Promise<Response>(resolve => { release = () => resolve(response([])); }) : null;
    await click(button("Refresh", container!));
    // While the same search reloads, the loading text takes the no-match state's place, and the status keeps its text.
    expect(container!.textContent).toContain("Loading jobs…");
    expect(container!.querySelector(".gallery-no-match-status")).toBe(status);
    expect(status.textContent).toBe("No images match these filters.");
    await act(async () => { release(); await flush(); });
    expect(container!.querySelector(".gallery-no-match-status")).toBe(status);
    expect(status.textContent).toBe("No images match these filters.");
    observer.disconnect();
    expect(changes).toEqual([]);
    // Another search's results clear it, and with no search left it goes.
    holdJobs = () => null;
    await search(searchBox(), "sky");
    expect(container!.querySelector(".gallery-no-match-status")).toBe(status);
    expect(status.textContent).toBe("");
    await click(named("Clear search", container!));
    expect(container!.querySelector(".gallery-no-match-status")).toBeNull();
  });

  it("every character with a name searches by keyword for its name, and an unnamed draft has no button", async () => {
    jobsFor = () => [job("k1", 2, { settings })];
    await render();
    await click(container!.querySelector(".gallery-tile-action"));
    const parameters = viewer()!.querySelector<HTMLElement>('[aria-label="Generation parameters"]')!;
    const row = Array.from(parameters.children).find(element => element.textContent === "Character: Unsaved character");
    expect(row).toBeDefined();
    expect(row!.querySelector("button")).toBeNull();
    expect(Array.from(parameters.querySelectorAll(".gallery-viewer__search"), button => button.getAttribute("aria-label"))).toEqual([
      "blue sky, search by keyword", "clouds, search by keyword", "Silver, search by keyword", "white shirt, search by keyword",
    ]);
  });
});

describe("Gallery Kind radio group", () => {
  it("keeps one named native radio group in the arrow-key order", async () => {
    jobsFor = () => [job("j1", 1)];
    await render();
    await openFilters();

    const group = panel().querySelector<HTMLElement>(".gallery-filters-kind");
    expect(group?.getAttribute("role")).toBe("radiogroup");
    expect(group?.parentElement?.classList.contains("gallery-filters-kind-container")).toBe(true);
    const labelId = group?.getAttribute("aria-labelledby");
    expect(labelId).not.toBeNull();
    expect(document.getElementById(labelId!)?.textContent).toBe("Type");

    const radios = Array.from(group!.querySelectorAll<HTMLInputElement>('input[type="radio"]'));
    // Native radios with one name follow their DOM order when the browser moves selection with arrow keys.
    expect(radios.map(radio => radio.value)).toEqual(["", "create", "retouch", "extend", "detail"]);
    expect(new Set(radios.map(radio => radio.name)).size).toBe(1);
    expect(Array.from(group!.querySelectorAll("label"), label => label.textContent?.trim())).toEqual([
      "All", "Create", "Retouch", "Extend", "Detail",
    ]);
    expect(radios.filter(radio => radio.checked).map(radio => radio.value)).toEqual([""]);
  });
});
