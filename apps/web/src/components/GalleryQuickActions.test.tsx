import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Album, AlbumItem, Job } from "../api/client";
import { makeAlbumItem, makeJob, makeJobImage } from "../test-factories";
import { AppProviders } from "../theme";
import GalleryArea from "./GalleryArea";
import { englishWords, LocaleSwitch, namesNotStartingWithVisibleText } from "./localeTestKit";
import { appendLog, EMPTY_LOG, type JobLog } from "./jobLog";
import { withJobBatches } from "./jobBatchTestKit";
import { openTrash, openView } from "./galleryNavTestKit";

Object.defineProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT", { configurable: true, value: true });

const LONG = "Portraits from the summer evening festival by the river, with paper lanterns";
const ALBUMS: Album[] = [
  { id: "a1", name: "Keep", created_at: "2026-01-01", updated_at: "2026-01-01", item_count: 3, cover: null },
  { id: "a2", name: LONG, created_at: "2026-01-01", updated_at: "2026-01-01", item_count: 0, cover: null },
];

function job(id: string, second: number, imageCount: number, overrides: Partial<Job> = {}): Job {
  return makeJob({
    id, created_at: new Date(Date.UTC(2026, 0, 1, 0, 0, second)).toISOString(),
    images: Array.from({ length: imageCount }, (_, index) => makeJobImage(index, { url: `/jobs/${id}/images/${index}`, thumbnail_url: `/jobs/${id}/images/${index}/thumbnail` })),
    ...overrides,
  });
}

// All jobs: one with three images, one with one, a failed one without images, a queued and a running one.
function liveJobs(): Job[] {
  return [
    job("m3", 9, 3),
    job("s1", 8, 1),
    job("f1", 7, 0, { state: "failed" }),
    job("q1", 6, 0, { state: "queued" }),
    job("r1", 5, 0, { state: "running" }),
  ];
}

function trashJobs(): Job[] {
  return [
    job("t2", 4, 1, { trashed_at: "2026-01-03T00:00:00Z", purge_at: "2099-01-01T00:00:00Z" }),
    job("t1", 3, 1, { trashed_at: "2026-01-02T00:00:00Z", purge_at: "2099-01-01T00:00:00Z" }),
  ];
}

/** What the fake api holds; each test starts from a fresh copy. */
let live: Job[] = [];
let trashed: Job[] = [];
let albumItems: AlbumItem[] = [];
let unfiled: Record<string, number[]> = {};
/** Every request that changes something, as `METHOD /path?query`. */
let changes: string[] = [];
/** Answers that fail instead, by request. */
let failures: Record<string, { status: number; body: unknown }> = {};
/** Requests to move a job to the trash wait for this, so a test can hold the gallery busy. */
let trashAnswer: Promise<void> = Promise.resolve();
/** Album items and single-job reads wait for these, so a test can see what shows meanwhile. */
let itemsAnswer: Promise<void> = Promise.resolve();
let jobAnswer: Promise<void> = Promise.resolve();
/** Job lists wait for this; a keyword search lists the jobs `matches` lets through. */
let jobsAnswer: Promise<void> = Promise.resolve();
/** Restoring a job from the trash waits for this. */
let restoreAnswer: Promise<void> = Promise.resolve();
let matches: (job: Job, keyword: string) => boolean = (job, keyword) => job.id.includes(keyword);
/** Every request, also reads, as `METHOD /path?query`. */
let requests: string[] = [];

function reset() {
  live = liveJobs();
  trashed = trashJobs();
  albumItems = [makeAlbumItem({ job_id: "m3", image_index: 1 }), makeAlbumItem({ job_id: "s1", image_index: 0 }), makeAlbumItem({ job_id: "m3", image_index: 2 })];
  unfiled = { m3: [0], s1: [0] };
  changes = [];
  failures = {};
  trashAnswer = Promise.resolve();
  itemsAnswer = Promise.resolve();
  jobAnswer = Promise.resolve();
  jobsAnswer = Promise.resolve();
  restoreAnswer = Promise.resolve();
  matches = (job, keyword) => job.id.includes(keyword);
  requests = [];
}

/** A gate a test opens when it is ready. */
function gate(): { wait: Promise<void>; open: () => void } {
  let open = () => {};
  const wait = new Promise<void>(resolve => { open = resolve; });
  return { wait, open };
}

function response(body: unknown, status = 200): Response {
  return { ok: status >= 200 && status < 300, status, json: async () => body } as Response;
}

async function serve(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const url = new URL(String(input), "http://api.test");
  const method = init?.method ?? "GET";
  const path = url.pathname;
  const request = `${method} ${path}${url.search}`;
  if (method !== "GET") changes.push(request);
  requests.push(request);
  if (path === "/albums/a1/items") await itemsAnswer;
  if (/^\/jobs\/[a-z]\d$/.test(path) && method === "GET") await jobAnswer;
  const failure = failures[request];
  if (failure) return response(failure.body, failure.status);
  if (path === "/albums") return response(ALBUMS);
  if (path === "/albums/a1" && method === "PATCH") return response({ ...ALBUMS[0], name: JSON.parse(String(init?.body)).name });
  if (path === "/albums/a1/items") return response(albumItems);
  if (path === "/albums/a2/items") return response([]);
  if (path === "/jobs/trash/summary") return response({ count: trashed.length, retention_days: 30 });
  if (path === "/jobs") {
    await jobsAnswer;
    const keyword = url.searchParams.get("q");
    const listed = keyword === null ? live : live.filter(value => matches(value, keyword));
    if (url.searchParams.get("trashed") === "true") return response(trashed);
    if (url.searchParams.get("unfiled") === "true") {
      return response(listed.filter(value => unfiled[value.id]?.length).map(value => ({ ...value, unfiled_indexes: unfiled[value.id] })));
    }
    return response(listed);
  }
  if (/^\/jobs\/[^/]+\/albums$/.test(path)) return response([]);
  const item = /^\/albums\/(a\d)\/items\/([^/]+)\/(\d+)$/.exec(path);
  if (item && method === "PUT") return response(undefined, 204);
  if (item && method === "DELETE") {
    albumItems = albumItems.filter(value => !(value.job_id === item[2] && value.image_index === Number(item[3])));
    return response(undefined, 204);
  }
  const trash = /^\/jobs\/([^/]+)\/trash$/.exec(path);
  if (trash && method === "POST") {
    await trashAnswer;
    const moved = live.find(value => value.id === trash[1])!;
    live = live.filter(value => value !== moved);
    const record = { ...moved, trashed_at: "2026-02-01T00:00:00Z", purge_at: "2099-01-01T00:00:00Z" };
    trashed = [record, ...trashed];
    return response(record);
  }
  const restore = /^\/jobs\/([^/]+)\/restore$/.exec(path);
  if (restore && method === "POST") {
    await restoreAnswer;
    const back = trashed.find(value => value.id === restore[1])!;
    trashed = trashed.filter(value => value !== back);
    const record = { ...back, trashed_at: null, purge_at: null };
    live = [...live, record];
    return response(record);
  }
  const one = /^\/jobs\/([^/]+)$/.exec(path);
  if (one && method === "DELETE") {
    trashed = trashed.filter(value => value.id !== one[1]);
    return response(undefined, 204);
  }
  if (one) return response([...live, ...trashed].find(value => value.id === one[1]));
  throw new Error(`Unexpected request ${request}`);
}

let root: Root | undefined;
let container: HTMLDivElement | undefined;

async function flush(): Promise<void> {
  for (let index = 0; index < 30; index++) await Promise.resolve();
}

async function render(): Promise<void> {
  reset();
  vi.stubGlobal("fetch", vi.fn(withJobBatches(serve)));
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  await rerender({});
}

/** Renders the gallery again with these props, as the app does when a job is deleted elsewhere. */
async function rerender(props: { queueDeletedJobIds?: JobLog<string>; settledJobs?: JobLog<Job> }): Promise<void> {
  await act(async () => {
    root!.render(<AppProviders><LocaleSwitch /><GalleryArea initialView="all" {...props} /></AppProviders>);
    await flush();
  });
}

afterEach(async () => {
  await act(async () => root?.unmount());
  container?.remove();
  root = undefined;
  container = undefined;
  document.body.innerHTML = "";
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

async function click(element: Element | null | undefined): Promise<void> {
  if (!element) throw new Error("Nothing to click");
  await act(async () => {
    (element as HTMLElement).click();
    await flush();
  });
}

function navItem(name: string): HTMLButtonElement {
  return Array.from(container!.querySelectorAll<HTMLButtonElement>("nav button.gallery-nav-item")).find(candidate => candidate.textContent?.startsWith(name))!;
}

function grid(): HTMLElement | null {
  return container!.querySelector<HTMLElement>(".gallery-grid");
}

// A tile of the grid or of the Generating row above it, which holds the queued and running jobs.
function tile(key: string): HTMLElement | null {
  return container!.querySelector<HTMLElement>(`[data-tile-key="${key}"]`);
}

function tileKeys(): string[] {
  return Array.from(grid()?.querySelectorAll<HTMLElement>("[data-tile-key]") ?? []).map(element => element.dataset.tileKey!);
}

function generatingKeys(): string[] {
  return Array.from(container!.querySelectorAll<HTMLElement>(".gallery-generating [data-tile-key]")).map(element => element.dataset.tileKey!);
}

function openButton(key: string): HTMLElement {
  return tile(key)!.querySelector<HTMLElement>(".gallery-tile-action")!;
}

function menuButton(key: string): HTMLElement {
  return tile(key)!.querySelector<HTMLElement>(".gallery-tile-menu")!;
}

function checkbox(key: string): HTMLElement {
  return tile(key)!.querySelector<HTMLElement>('[role="checkbox"]')!;
}

async function openMenu(key: string): Promise<HTMLElement> {
  // A menu left open closes first, as it does when the user presses Escape.
  for (const open of Array.from(document.body.querySelectorAll<HTMLElement>('[role="menu"]'))) {
    await act(async () => {
      open.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
      await flush();
    });
  }
  // A click focuses the button in a browser; jsdom's click() does not.
  menuButton(key).focus();
  await click(menuButton(key));
  const id = menuButton(key).getAttribute("aria-controls");
  const menu = id === null ? null : document.getElementById(id);
  if (!menu) throw new Error(`The menu of ${key} did not open`);
  return menu;
}

function items(menu: HTMLElement): HTMLElement[] {
  return Array.from(menu.querySelectorAll<HTMLElement>('[role="menuitem"]'));
}

function labels(menu: HTMLElement): string[] {
  return items(menu).map(item => item.textContent?.trim() ?? "");
}

async function choose(key: string, label: string): Promise<void> {
  const menu = await openMenu(key);
  const item = items(menu).find(candidate => candidate.textContent?.trim() === label);
  if (!item) throw new Error(`No ${label} in ${labels(menu).join(", ")}`);
  await click(item);
}

function dialog(name: string): HTMLElement | null {
  return Array.from(document.body.querySelectorAll<HTMLElement>('[role="dialog"]')).find(element => {
    const labelledBy = element.getAttribute("aria-labelledby");
    return (labelledBy ? document.getElementById(labelledBy)?.textContent : element.getAttribute("aria-label")) === name;
  }) ?? null;
}

function buttons(scope: HTMLElement): HTMLButtonElement[] {
  return Array.from(scope.querySelectorAll<HTMLButtonElement>(".mantine-Stack-root button"));
}

function buttonTexts(scope: HTMLElement): string[] {
  return buttons(scope).map(button => button.textContent?.trim() ?? "");
}

async function press(scope: HTMLElement, text: string): Promise<void> {
  await click(Array.from(scope.querySelectorAll<HTMLButtonElement>("button")).find(button => button.textContent?.trim() === text));
}

function selection(): string | null {
  return container!.querySelector('[role="group"][aria-label="Selection actions"]')?.textContent ?? null;
}

function statusText(): string {
  return Array.from(container!.querySelectorAll('[role="status"], [role="alert"]')).map(element => element.textContent).join(" | ");
}

function focused(): Element | null {
  return document.activeElement;
}

function expectDisabled(element: HTMLElement, name: string) {
  expect(element.hasAttribute("disabled") || element.getAttribute("aria-disabled") === "true" || element.hasAttribute("data-disabled"), name).toBe(true);
}

describe("Gallery quick actions", () => {
  it("in All jobs a job offers Add to album… and Move to trash, named with its images where it has several, and a queued or running job offers neither", async () => {
    await render();
    expect(tileKeys()).toEqual(["job:m3", "job:s1", "job:f1"]);
    // The queued and running jobs are tiles of the Generating row above the grid, the running one first.
    expect(generatingKeys()).toEqual(["job:r1", "job:q1"]);
    expect(labels(await openMenu("job:m3"))).toEqual(["Select", "Open", "Add to album…", "Favorites…", "Move job to trash (3 images)"]);
    expect(labels(await openMenu("job:s1"))).toEqual(["Select", "Open", "Add to album…", "Add to favorites", "Move to trash"]);
    // A failed job without images has nothing to add, and can go to the trash.
    expect(labels(await openMenu("job:f1"))).toEqual(["Select", "Open", "Move to trash"]);
    // The api refuses to trash a queued or running job, so neither entry is offered, not even disabled.
    expect(labels(await openMenu("job:q1"))).toEqual(["Open"]);
    expect(labels(await openMenu("job:r1"))).toEqual(["Open"]);
    expect(changes).toEqual([]);
  });

  it("Move to trash from a job's menu moves that job alone, leaves the selection as it was, gives focus to the next tile, and Undo brings it back", async () => {
    await render();
    await click(checkbox("job:f1"));
    expect(selection()).toContain("1 selected");
    await choose("job:m3", "Move job to trash (3 images)");
    expect(changes).toEqual(["POST /jobs/m3/trash"]);
    expect(tileKeys()).toEqual(["job:s1", "job:f1"]);
    expect(statusText()).toContain("1 job moved to the trash");
    // The selection is the one made before, not the tile the menu acted on.
    expect(selection()).toContain("1 selected");
    expect(checkbox("job:f1").getAttribute("aria-checked")).toBe("true");
    expect(focused()).toBe(openButton("job:s1"));
    await press(container!, "Undo");
    expect(changes).toEqual(["POST /jobs/m3/trash", "POST /jobs/m3/restore"]);
    expect(tileKeys()).toEqual(["job:m3", "job:s1", "job:f1"]);
    expect(statusText()).toContain("Restored 1 job, with their albums.");
    expect(selection()).toContain("1 selected");
  });

  it("the last tile moved to the trash gives focus to the tile before it, and a failed move keeps the tile, shows the error and focuses its More actions", async () => {
    await render();
    live = live.filter(value => value.id !== "q1" && value.id !== "r1");
    await click(container!.querySelector(".gallery-toolbar-refresh"));
    expect(tileKeys()).toEqual(["job:m3", "job:s1", "job:f1"]);
    await choose("job:f1", "Move to trash");
    expect(tileKeys()).toEqual(["job:m3", "job:s1"]);
    expect(focused()).toBe(openButton("job:s1"));

    failures["POST /jobs/s1/trash"] = { status: 500, body: { detail: "disk full", code: "internal_error" } };
    await choose("job:s1", "Move to trash");
    expect(tileKeys()).toEqual(["job:m3", "job:s1"]);
    expect(container!.querySelector('[role="alert"]')?.textContent).toMatch(/^s1: /);
    expect(focused()).toBe(menuButton("job:s1"));
  });

  it("focus the user moved elsewhere while a menu action ran stays where they put it", async () => {
    let finish = () => {};
    await render();
    trashAnswer = new Promise(resolve => { finish = resolve; });
    await choose("job:m3", "Move job to trash (3 images)");
    expect(statusText()).toContain("Moving to trash");
    const search = container!.querySelector<HTMLInputElement>('input[aria-label="Search prompts and tags"]')!;
    search.focus();
    await act(async () => {
      finish();
      await flush();
    });
    expect(tileKeys()).toEqual(["job:s1", "job:f1"]);
    expect(focused()).toBe(search);
  });

  it("Add to album… on a job with several images asks which images, each by number or All images, before the album, and adds only those", async () => {
    await render();
    await click(checkbox("job:s1"));
    await choose("job:m3", "Add to album…");
    let picker = dialog("Add to album")!;
    expect(picker).not.toBeNull();
    expect(picker.textContent).toContain("Which images of job m3?");
    expect(buttonTexts(picker)).toEqual(["All images (3)", "Image 1", "Image 2", "Image 3"]);
    // The first choice has focus, so the keyboard starts inside the picker.
    expect(focused()).toBe(buttons(picker)[0]);
    await press(picker, "Image 2");
    expect(picker.textContent).toContain("Adds image 2 of job m3");
    expect(buttonTexts(picker)).toEqual(["Keep", LONG, "New album…", "Back"]);
    expect(focused()).toBe(buttons(picker)[0]);
    // A long name ends in an ellipsis, with the full name as the title.
    const long = buttons(picker)[1]!;
    expect(long.getAttribute("title")).toBe(LONG);
    expect(long.querySelector(".gallery-picker-name")?.textContent).toBe(LONG);
    // Back returns to the images.
    await press(picker, "Back");
    expect(buttonTexts(picker)).toEqual(["All images (3)", "Image 1", "Image 2", "Image 3"]);
    await press(picker, "Image 2");
    await press(picker, "Keep");
    expect(dialog("Add to album")).toBeNull();
    expect(changes).toEqual(["PUT /albums/a1/items/m3/1"]);
    expect(statusText()).toContain("Added 1 image to Keep");
    expect(selection()).toContain("1 selected");
    expect(checkbox("job:s1").getAttribute("aria-checked")).toBe("true");
    // The tile stays in All jobs, and focus is back on its More actions button.
    expect(focused()).toBe(menuButton("job:m3"));

    changes = [];
    await choose("job:m3", "Add to album…");
    picker = dialog("Add to album")!;
    await press(picker, "All images (3)");
    expect(picker.textContent).toContain("Adds all 3 images of job m3");
    await press(picker, LONG);
    expect(changes).toEqual(["PUT /albums/a2/items/m3/0", "PUT /albums/a2/items/m3/1", "PUT /albums/a2/items/m3/2"]);
    expect(statusText()).toContain(`Added 3 images to ${LONG}`);
  });

  it("Add to album… on a job with one image asks only for the album, and closing the picker adds nothing", async () => {
    await render();
    await choose("job:s1", "Add to album…");
    const picker = dialog("Add to album")!;
    expect(picker.textContent).toContain("Adds image 1 of job s1");
    expect(buttonTexts(picker)).toEqual(["Keep", LONG, "New album…"]);
    await act(async () => {
      picker.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
      await flush();
    });
    expect(dialog("Add to album")).toBeNull();
    expect(changes).toEqual([]);
    expect(focused()).toBe(menuButton("job:s1"));
  });

  it("New album… from the picker creates the album and adds the chosen images, keeping the selection", async () => {
    await render();
    const created: Album = { id: "a3", name: "Fresh", created_at: "2026-01-01", updated_at: "2026-01-01", item_count: 0, cover: null };
    const base = vi.mocked(fetch).getMockImplementation()!;
    vi.mocked(fetch).mockImplementation(async (input, init) => {
      const url = new URL(String(input), "http://api.test");
      if (url.pathname === "/albums" && init?.method === "POST") {
        changes.push("POST /albums");
        return response(created, 201);
      }
      if (url.pathname === "/albums/a3/items" && (init?.method ?? "GET") === "GET") return response([]);
      return base(input, init);
    });
    await click(checkbox("job:s1"));
    await choose("job:m3", "Add to album…");
    await press(dialog("Add to album")!, "Image 3");
    await press(dialog("Add to album")!, "New album…");
    const nameDialog = dialog("New album")!;
    const input = nameDialog.querySelector<HTMLInputElement>("input")!;
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
      setter.call(input, "Fresh");
      input.dispatchEvent(new Event("input", { bubbles: true }));
      await flush();
    });
    await press(nameDialog, "Save album");
    expect(changes).toEqual(["POST /albums", "PUT /albums/a3/items/m3/2"]);
    expect(statusText()).toContain("Added 1 image to Fresh");
    expect(selection()).toContain("1 selected");
  });

  it("in an album an image offers Remove from album, for that image alone, and Move job to trash, for its whole job, named with the job's images", async () => {
    await render();
    await openView("Keep");
    expect(tileKeys()).toEqual(["image:m3:1", "image:s1:0", "image:m3:2"]);
    await click(checkbox("image:m3:2"));
    await click(checkbox("image:m3:1"));
    // The menu learns how many images the job has, which album items do not say.
    expect(labels(await openMenu("image:m3:1"))).toEqual(["Deselect", "Open", "Remove from album", "Add to favorites", "Move job to trash (3 images)"]);
    expect(labels(await openMenu("image:s1:0"))).toEqual(["Select", "Open", "Remove from album", "Add to favorites", "Move job to trash"]);
    await choose("image:m3:1", "Remove from album");
    expect(changes).toEqual(["DELETE /albums/a1/items/m3/1"]);
    expect(statusText()).toContain("Removed 1 image from Keep. The jobs stay in All jobs.");
    // Sighted users see the reassurance too, as a brief line, since the status is for screen readers.
    expect(container!.querySelector(".gallery-notices .brief-notice")?.textContent).toBe("Removed 1 image from Keep. The jobs stay in All jobs.");
    expect(tileKeys()).toEqual(["image:s1:0", "image:m3:2"]);
    expect(focused()).toBe(openButton("image:s1:0"));
    // The removed image left the album and the selection; the other selected image stays selected.
    expect(selection()).toContain("1 selected");
    expect(checkbox("image:m3:2").getAttribute("aria-checked")).toBe("true");

    changes = [];
    await choose("image:s1:0", "Move job to trash");
    expect(changes).toEqual(["POST /jobs/s1/trash"]);
    expect(statusText()).toContain("1 job moved to the trash with all its images");
    expect(statusText()).toContain("1 job moved to the trash");
    expect(tileKeys()).toEqual(["image:m3:2"]);
    expect(focused()).toBe(openButton("image:m3:2"));
    expect(selection()).toContain("1 selected");
    // Moving the selected image's job takes the selection with the tile, which has left the view.
    await choose("image:m3:2", "Move job to trash (3 images)");
    expect(tileKeys()).toEqual([]);
    expect(selection()).toBeNull();
    expect(focused()).toBe(grid());
  });

  it("in Unfiled an image offers Add to album…, for that image alone without asking which, and Move job to trash for its whole job", async () => {
    await render();
    await openView("Unfiled");
    expect(tileKeys()).toEqual(["image:m3:0", "image:s1:0"]);
    await click(checkbox("image:s1:0"));
    expect(labels(await openMenu("image:m3:0"))).toEqual(["Select", "Open", "Add to album…", "Add to favorites", "Move job to trash (3 images)"]);
    expect(labels(await openMenu("image:s1:0"))).toEqual(["Deselect", "Open", "Add to album…", "Add to favorites", "Move job to trash"]);
    await choose("image:m3:0", "Add to album…");
    const picker = dialog("Add to album")!;
    expect(picker.textContent).toContain("Adds image 1 of job m3");
    expect(buttonTexts(picker)).toEqual(["Keep", LONG, "New album…"]);
    await press(picker, "Keep");
    expect(changes).toEqual(["PUT /albums/a1/items/m3/0"]);
    // Filed, it leaves Unfiled at once, and focus goes to the next tile.
    expect(tileKeys()).toEqual(["image:s1:0"]);
    expect(focused()).toBe(openButton("image:s1:0"));
    expect(selection()).toContain("1 selected");
  });

  it("in Trash a job offers Restore and Delete permanently…, which asks first; Cancel deletes nothing and the last job's deletion focuses the gallery", async () => {
    await render();
    await openTrash();
    expect(tileKeys()).toEqual(["job:t2", "job:t1"]);
    await click(checkbox("job:t1"));
    await click(checkbox("job:t2"));
    expect(labels(await openMenu("job:t2"))).toEqual(["Deselect", "Open", "Restore", "Delete permanently…"]);
    await choose("job:t2", "Restore");
    expect(changes).toEqual(["POST /jobs/t2/restore"]);
    expect(tileKeys()).toEqual(["job:t1"]);
    expect(focused()).toBe(openButton("job:t1"));
    // The restored job has left Trash, and the selection with it; the other stays selected.
    expect(selection()).toContain("1 selected");
    expect(checkbox("job:t1").getAttribute("aria-checked")).toBe("true");

    changes = [];
    await choose("job:t1", "Delete permanently…");
    let confirm = dialog("Delete 1 job permanently?")!;
    expect(confirm.textContent).toContain("1 job and all their images will be deleted for good.");
    await press(confirm, "Cancel");
    expect(changes).toEqual([]);
    expect(tileKeys()).toEqual(["job:t1"]);
    expect(focused()).toBe(menuButton("job:t1"));
    expect(selection()).toContain("1 selected");

    await choose("job:t1", "Delete permanently…");
    confirm = dialog("Delete 1 job permanently?")!;
    await press(confirm, "Delete 1 permanently");
    expect(changes).toEqual(["DELETE /jobs/t1?only_if_trashed=true"]);
    expect(container!.textContent).toContain("The trash is empty.");
    expect(selection()).toBeNull();
    // No tile and no grid are left, so focus goes to the gallery rather than the page body.
    expect(focused()).toBe(container!.querySelector(".gallery-main"));
  });

  it("a deletion that lost a race says the job is already gone, as the selection bar does", async () => {
    await render();
    await openTrash();
    failures["DELETE /jobs/t2?only_if_trashed=true"] = { status: 409, body: { detail: "not trashed", code: "job_not_trashed" } };
    await choose("job:t2", "Delete permanently…");
    await press(dialog("Delete 1 job permanently?")!, "Delete 1 permanently");
    expect(statusText()).toContain("Already restored or deleted.");
    expect(tileKeys()).toEqual(["job:t1"]);
    expect(focused()).toBe(openButton("job:t1"));
  });

  it("while a batch runs every entry is disabled, as the checkbox is, and does nothing", async () => {
    let finish = () => {};
    await render();
    trashAnswer = new Promise(resolve => { finish = resolve; });
    try {
      await click(checkbox("job:f1"));
      await press(container!.querySelector<HTMLElement>('[role="group"][aria-label="Selection actions"]')!, "Move to trash");
      expect(statusText()).toContain("Moving to trash");
      expectDisabled(checkbox("job:m3"), "checkbox");
      const menu = await openMenu("job:m3");
      expect(labels(menu)).toEqual(["Select", "Open", "Add to album…", "Favorites…", "Move job to trash (3 images)"]);
      for (const item of items(menu)) expectDisabled(item, item.textContent ?? "");
      await click(items(menu).find(item => item.textContent?.startsWith("Move job"))!);
      await click(items(await openMenu("job:m3")).find(item => item.textContent === "Add to album…")!);
      expect(dialog("Add to album")).toBeNull();
    } finally {
      finish();
      await act(async () => { await flush(); });
    }
    expect(changes).toEqual(["POST /jobs/f1/trash"]);
  });
});

function albumButton(key: string): HTMLElement | null {
  return tile(key)?.querySelector<HTMLElement>(".gallery-tile-album") ?? null;
}

function albumButtonKeys(): string[] {
  return Array.from(container!.querySelectorAll<HTMLElement>("[data-tile-key]")).filter(element => element.querySelector(".gallery-tile-album")).map(element => element.dataset.tileKey!);
}

describe("Gallery tile Add to album button", () => {
  it("the button's add gives the brief line in the toast's place, as the selection bar and the tile's menu do, because it ends in the same function", async () => {
    await render();
    await click(albumButton("job:s1"));
    await press(dialog("Add to album")!, "Keep");
    expect(changes).toEqual(["PUT /albums/a1/items/s1/0"]);
    expect(container!.querySelector(".gallery-area .gallery-views > .gallery-notices .brief-notice")?.textContent).toBe("Added 1 image to Keep");
    expect(container!.querySelector(".gallery-result-status")?.textContent).toBe("Added 1 image to Keep");
  });

  it("opens the picker for the tile's images: a job's images, and an Unfiled image alone without asking which, focus coming back to it", async () => {
    await render();
    // The button stands between the open button and More actions, so Tab reaches it in that order.
    const children = Array.from(tile("job:m3")!.children);
    expect(children.indexOf(albumButton("job:m3")!)).toBe(children.indexOf(openButton("job:m3")) + 1);
    expect(children.indexOf(menuButton("job:m3"))).toBe(children.indexOf(albumButton("job:m3")!) + 1);
    expect(albumButton("job:m3")!.getAttribute("aria-label")).toBe("Add job m3 to album");

    await click(albumButton("job:m3"));
    let picker = dialog("Add to album")!;
    expect(picker.textContent).toContain("Which images of job m3?");
    expect(buttonTexts(picker)).toEqual(["All images (3)", "Image 1", "Image 2", "Image 3"]);
    await press(picker, "Image 3");
    await press(picker, "Keep");
    expect(changes).toEqual(["PUT /albums/a1/items/m3/2"]);

    changes = [];
    albumButton("job:s1")!.focus();
    await click(albumButton("job:s1"));
    picker = dialog("Add to album")!;
    expect(picker.textContent).toContain("Adds image 1 of job s1");
    await press(picker, LONG);
    expect(changes).toEqual(["PUT /albums/a2/items/s1/0"]);
    expect(statusText()).toContain(`Added 1 image to ${LONG}`);
    expect(focused()).toBe(albumButton("job:s1"));

    changes = [];
    await openView("Unfiled");
    expect(albumButton("image:m3:0")!.getAttribute("aria-label")).toBe("Add image 1 of job m3 to album");
    await click(albumButton("image:m3:0"));
    picker = dialog("Add to album")!;
    expect(picker.textContent).not.toContain("Which images");
    expect(picker.textContent).toContain("Adds image 1 of job m3");
    await press(picker, "Keep");
    expect(changes).toEqual(["PUT /albums/a1/items/m3/0"]);
    // Filed, the image leaves Unfiled, and focus goes to the next tile.
    expect(tileKeys()).toEqual(["image:s1:0"]);
    expect(focused()).toBe(openButton("image:s1:0"));
  });

  it("is absent where a tile offers no filing: a job without images, a queued or running one, an album, Trash, Select mode and a selection", async () => {
    await render();
    expect(generatingKeys()).toEqual(["job:r1", "job:q1"]);
    expect(albumButtonKeys()).toEqual(["job:m3", "job:s1"]);

    await click(Array.from(container!.querySelectorAll<HTMLButtonElement>("button")).find(button => button.textContent === "Select"));
    expect(albumButtonKeys()).toEqual([]);
    await click(Array.from(container!.querySelectorAll<HTMLButtonElement>("button")).find(button => button.textContent === "Leave select mode"));
    expect(albumButtonKeys()).toEqual(["job:m3", "job:s1"]);
    await click(checkbox("job:f1"));
    expect(albumButtonKeys()).toEqual([]);
    await act(async () => {
      grid()!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
      await flush();
    });
    expect(selection()).toBeNull();
    expect(albumButtonKeys()).toEqual(["job:m3", "job:s1"]);

    await openView("Keep");
    expect(tileKeys()).toEqual(["image:m3:1", "image:s1:0", "image:m3:2"]);
    expect(albumButtonKeys()).toEqual([]);
    await openTrash();
    expect(tileKeys()).toEqual(["job:t2", "job:t1"]);
    expect(albumButtonKeys()).toEqual([]);
    expect(changes).toEqual([]);
  });

  it("is disabled while an action runs and opens no picker, as the checkbox is", async () => {
    let finish = () => {};
    await render();
    trashAnswer = new Promise(resolve => { finish = resolve; });
    try {
      // A tile's own action runs without a selection, so the other tiles keep their button.
      await choose("job:m3", "Move job to trash (3 images)");
      expect(statusText()).toContain("Moving to trash");
      expect(selection()).toBeNull();
      expectDisabled(checkbox("job:s1"), "checkbox");
      expectDisabled(albumButton("job:s1")!, "Add to album");
      await click(albumButton("job:s1"));
      expect(dialog("Add to album")).toBeNull();
    } finally {
      finish();
      await act(async () => { await flush(); });
    }
    expect(changes).toEqual(["POST /jobs/m3/trash"]);
    expect(albumButton("job:s1")!.hasAttribute("disabled")).toBe(false);
  });

  it("is named in Traditional Chinese", async () => {
    await render();
    await click(document.querySelector('[data-testid="locale-switch"]'));
    expect(albumButton("job:m3")!.getAttribute("aria-label")).toBe("將工作 m3 加入相簿");
    expect(albumButton("job:m3")!.getAttribute("title")).toBe("加入相簿");
    await openView("未加入相簿");
    expect(albumButton("image:m3:0")!.getAttribute("aria-label")).toBe("將工作 m3 的第 1 張圖片加入相簿");
  });
});

describe("Gallery quick actions in Traditional Chinese", () => {
  it("name every entry and the picker in Traditional Chinese, keep album names as typed, and start each name with its visible text", async () => {
    await render();
    await click(document.querySelector('[data-testid="locale-switch"]'));
    expect(labels(await openMenu("job:m3"))).toEqual(["選取", "檢視", "加入相簿…", "收藏…", "將整個工作移到垃圾桶（共 3 張圖片）"]);
    expect(labels(await openMenu("job:s1"))).toEqual(["選取", "檢視", "加入相簿…", "加入收藏", "移到垃圾桶"]);
    await choose("job:m3", "加入相簿…");
    const picker = dialog("加入相簿")!;
    expect(picker.textContent).toContain("要加入工作 m3 的哪些圖片？");
    expect(buttonTexts(picker)).toEqual(["所有圖片（3 張）", "第 1 張", "第 2 張", "第 3 張"]);
    expect(englishWords(picker, ["m3"])).toEqual([]);
    expect(namesNotStartingWithVisibleText(picker)).toEqual([]);
    // One image by its number, then back to the choice.
    await press(picker, "第 2 張");
    expect(picker.textContent).toContain("將加入工作 m3 的第 2 張圖片");
    expect(englishWords(picker, ["m3", "Keep", LONG])).toEqual([]);
    await press(picker, "返回");
    await press(picker, "所有圖片（3 張）");
    expect(picker.textContent).toContain("將加入工作 m3 的所有圖片（共 3 張）");
    expect(buttonTexts(picker)).toEqual(["Keep", LONG, "新增相簿…", "返回"]);
    // The album names are user data and stay as typed; nothing else is left in English.
    expect(englishWords(picker, ["m3", "Keep", LONG])).toEqual([]);
    expect(namesNotStartingWithVisibleText(picker)).toEqual([]);
    await press(picker, "Keep");
    expect(statusText()).toContain("已將 3 張圖片加入「Keep」");

    await openView("Keep");
    expect(labels(await openMenu("image:m3:1"))).toEqual(["選取", "檢視", "從相簿移除", "加入收藏", "將整個工作移到垃圾桶（共 3 張圖片）"]);
    expect(labels(await openMenu("image:s1:0"))).toEqual(["選取", "檢視", "從相簿移除", "加入收藏", "將工作移到垃圾桶"]);
    await openView("未加入相簿");
    expect(labels(await openMenu("image:m3:0"))).toEqual(["選取", "檢視", "加入相簿…", "加入收藏", "將整個工作移到垃圾桶（共 3 張圖片）"]);
    await openView("垃圾桶");
    expect(labels(await openMenu("job:t2"))).toEqual(["選取", "檢視", "還原", "永久刪除…"]);
    await choose("job:t2", "永久刪除…");
    expect(dialog("要永久刪除 1 個工作嗎？")).not.toBeNull();
  });
});

async function typeInto(input: HTMLInputElement, value: string): Promise<void> {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
    await flush();
  });
}

function albumLoadError(): string | null {
  return container!.querySelector('[aria-label="Album load error"]')?.textContent ?? null;
}

describe("Gallery quick actions after review", () => {
  it("an album whose load failed shows its images, and no error, once a reload after an action succeeds", async () => {
    await render();
    failures["GET /albums/a1/items"] = { status: 500, body: { detail: "down", code: "internal_error" } };
    await openView("Keep");
    expect(albumLoadError()).toContain("Retry");
    expect(tileKeys()).toEqual([]);
    delete failures["GET /albums/a1/items"];
    // Renaming the album reloads the albums and the open album's items, as any album action does.
    await click(container!.querySelector('button[aria-label="Album options for Keep"]'));
    await click(Array.from(document.body.querySelectorAll<HTMLElement>('[role="menuitem"]')).find(item => item.textContent?.trim() === "Rename"));
    const rename = dialog("Rename album")!;
    await typeInto(rename.querySelector("input")!, "Keepers");
    await press(rename, "Save album");
    expect(changes).toEqual(["PATCH /albums/a1"]);
    expect(albumLoadError()).toBeNull();
    expect(tileKeys()).toEqual(["image:m3:1", "image:s1:0", "image:m3:2"]);
  });

  it("Refresh in an album shows “Loading album…” until the new items replace the shown ones", async () => {
    await render();
    await openView("Keep");
    expect(tileKeys()).toEqual(["image:m3:1", "image:s1:0", "image:m3:2"]);
    const held = gate();
    itemsAnswer = held.wait;
    albumItems = albumItems.slice(1);
    await click(container!.querySelector(".gallery-toolbar-refresh"));
    expect(container!.textContent).toContain("Loading album…");
    expect(grid()).toBeNull();
    await act(async () => { held.open(); await flush(); });
    expect(container!.textContent).not.toContain("Loading album…");
    expect(tileKeys()).toEqual(["image:s1:0", "image:m3:2"]);
  });

  it("Retry after a failed album load shows “Loading album…” in place of the error, then the images", async () => {
    await render();
    failures["GET /albums/a1/items"] = { status: 500, body: { detail: "down", code: "internal_error" } };
    await openView("Keep");
    expect(albumLoadError()).toContain("Retry");
    delete failures["GET /albums/a1/items"];
    const held = gate();
    itemsAnswer = held.wait;
    await press(container!, "Retry");
    expect(albumLoadError()).toBeNull();
    expect(container!.textContent).toContain("Loading album…");
    await act(async () => { held.open(); await flush(); });
    expect(tileKeys()).toEqual(["image:m3:1", "image:s1:0", "image:m3:2"]);
  });

  it("the tile's Add to album picker closes when its job leaves the view, by a Refresh or a deletion elsewhere, and sends nothing", async () => {
    await render();
    await choose("job:m3", "Add to album…");
    expect(dialog("Add to album")).not.toBeNull();
    // A Refresh that no longer lists the job.
    live = live.filter(value => value.id !== "m3");
    await click(container!.querySelector(".gallery-toolbar-refresh"));
    expect(tileKeys()).toEqual(["job:s1", "job:f1"]);
    expect(dialog("Add to album")).toBeNull();
    expect(focused()).toBe(openButton("job:s1"));

    // The job deleted from elsewhere, as the queue does.
    await choose("job:s1", "Add to album…");
    expect(dialog("Add to album")).not.toBeNull();
    await rerender({ queueDeletedJobIds: appendLog(EMPTY_LOG, ["s1"]) });
    expect(tileKeys()).toEqual(["job:f1"]);
    expect(dialog("Add to album")).toBeNull();
    expect(changes).toEqual([]);
  });

  it("Undo of a Trash, from a tile's menu or from the selection bar, gives focus to the first restored tile's open button", async () => {
    await render();
    await choose("job:m3", "Move job to trash (3 images)");
    let undo = Array.from(container!.querySelectorAll<HTMLButtonElement>("button")).find(button => button.textContent === "Undo")!;
    undo.focus();
    await click(undo);
    expect(tileKeys()).toContain("job:m3");
    expect(focused()).toBe(openButton("job:m3"));

    await click(checkbox("job:f1"));
    await click(checkbox("job:s1"));
    await press(container!.querySelector<HTMLElement>('[role="group"][aria-label="Selection actions"]')!, "Move to trash");
    expect(tileKeys()).toEqual(["job:m3"]);
    undo = Array.from(container!.querySelectorAll<HTMLButtonElement>("button")).find(button => button.textContent === "Undo")!;
    undo.focus();
    await click(undo);
    expect(tileKeys()).toEqual(["job:m3", "job:s1", "job:f1"]);
    // The first restored job in the view's order.
    expect(focused()).toBe(openButton("job:s1"));
  });

  it("an album tile's menu reads its job once while a read is under way, and again on a later open after a failed read", async () => {
    await render();
    await openView("Keep");
    const held = gate();
    jobAnswer = held.wait;
    await openMenu("image:m3:1");
    await openMenu("image:m3:2");
    await openMenu("image:m3:1");
    expect(requests.filter(request => request === "GET /jobs/m3")).toHaveLength(1);
    await act(async () => { held.open(); await flush(); });
    expect(labels(await openMenu("image:m3:1"))).toContain("Move job to trash (3 images)");
    expect(requests.filter(request => request === "GET /jobs/m3")).toHaveLength(1);

    failures["GET /jobs/s1"] = { status: 500, body: { detail: "down", code: "internal_error" } };
    expect(labels(await openMenu("image:s1:0"))).toContain("Move job to trash");
    delete failures["GET /jobs/s1"];
    await openMenu("image:s1:0");
    expect(requests.filter(request => request === "GET /jobs/s1")).toHaveLength(2);
  });
});

async function search(keyword: string): Promise<void> {
  const box = container!.querySelector<HTMLInputElement>('input[aria-label="Search prompts and tags"]')!;
  await typeInto(box, keyword);
  await act(async () => {
    box.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
    await flush();
  });
}

function undoButton(): HTMLButtonElement {
  return Array.from(container!.querySelectorAll<HTMLButtonElement>("button")).find(button => button.textContent === "Undo")!;
}

describe("Gallery quick actions while the view reloads", () => {
  it("the tile's picker stays open while a reload of the list still holds its job, and the add still works", async () => {
    await render();
    for (const [view, key, image] of [["All jobs", "job:m3", "Image 1"], ["Unfiled", "image:m3:0", null]] as const) {
      if (view === "Unfiled") await openView("Unfiled");
      changes = [];
      await choose(key, "Add to album…");
      expect(dialog("Add to album"), view).not.toBeNull();
      // Refresh reloads the list behind the open picker.
      const held = gate();
      jobsAnswer = held.wait;
      await click(container!.querySelector(".gallery-toolbar-refresh"));
      expect(dialog("Add to album"), `${view} while the list reloads`).not.toBeNull();
      await act(async () => { held.open(); await flush(); });
      expect(tileKeys(), view).toContain(key);
      const picker = dialog("Add to album");
      expect(picker, `${view} after the reload`).not.toBeNull();
      if (image !== null) await press(picker!, image);
      await press(dialog("Add to album")!, "Keep");
      expect(changes, view).toEqual(["PUT /albums/a1/items/m3/0"]);
    }
  });

  it("an Undo whose job the search does not list drops its focus request, so a later load that lists it takes no focus", async () => {
    await render();
    await choose("job:m3", "Move job to trash (3 images)");
    await search("s1");
    expect(tileKeys()).toEqual(["job:s1"]);
    const undo = undoButton();
    undo.focus();
    await click(undo);
    expect(changes).toContain("POST /jobs/m3/restore");
    // The search does not list m3, so it is not shown again and focus stays on the page body.
    expect(tileKeys()).toEqual(["job:s1"]);
    expect(focused()).toBe(document.body);
    // An unrelated load of the same search now lists it: focus stays where it is.
    matches = () => true;
    await click(container!.querySelector(".gallery-toolbar-refresh"));
    expect(tileKeys()).toContain("job:m3");
    expect(focused()).toBe(document.body);
  });

  it("an Undo in an album waits for the album's reload, then gives focus to the restored image", async () => {
    await render();
    await openView("Keep");
    await choose("image:s1:0", "Move job to trash");
    expect(tileKeys()).toEqual(["image:m3:1", "image:m3:2"]);
    const held = gate();
    itemsAnswer = held.wait;
    const undo = undoButton();
    undo.focus();
    await click(undo);
    expect(focused()).toBe(document.body);
    await act(async () => { held.open(); await flush(); });
    expect(tileKeys()).toEqual(["image:m3:1", "image:s1:0", "image:m3:2"]);
    expect(focused()).toBe(openButton("image:s1:0"));
  });

  it("an Undo leaves focus where the user moved it while the restore was under way", async () => {
    await render();
    await choose("job:m3", "Move job to trash (3 images)");
    const held = gate();
    restoreAnswer = held.wait;
    const undo = undoButton();
    undo.focus();
    await click(undo);
    const box = container!.querySelector<HTMLInputElement>('input[aria-label="Search prompts and tags"]')!;
    box.focus();
    await act(async () => { held.open(); await flush(); });
    expect(tileKeys()).toContain("job:m3");
    expect(focused()).toBe(box);
  });

  it("an Undo answered after the view changed takes no focus in the new view", async () => {
    await render();
    await choose("job:m3", "Move job to trash (3 images)");
    const held = gate();
    restoreAnswer = held.wait;
    const undo = undoButton();
    undo.focus();
    await click(undo);
    // The album opened meanwhile holds two of the job's images, which come back with the restore.
    await openView("Keep");
    expect(tileKeys()).toEqual(["image:s1:0"]);
    await act(async () => { held.open(); await flush(); });
    expect(tileKeys()).toEqual(["image:m3:1", "image:s1:0", "image:m3:2"]);
    // The restore moved no focus: it is where opening the album put it, on the album's name.
    expect(focused()).toBe(container!.querySelector(".gallery-breadcrumb__name"));
  });

  it("an Undo in an album waits for the reload its restore asks for, not for an auto-add that shows its images meanwhile", async () => {
    await render();
    await openView("Keep");
    await click(container!.querySelector('input[aria-label="New images go to this album"]'));
    await choose("image:s1:0", "Move job to trash");
    expect(tileKeys()).toEqual(["image:m3:1", "image:m3:2"]);
    const restoring = gate();
    restoreAnswer = restoring.wait;
    const undo = undoButton();
    undo.focus();
    await click(undo);
    // A generation settles while the restore runs: auto-add files it, and the album shows it at once
    // without reloading its items.
    const itemReads = requests.filter(request => request.startsWith("GET /albums/a1/items")).length;
    await rerender({ settledJobs: appendLog(EMPTY_LOG, [job("n1", 10, 1)]) });
    expect(changes).toContain("PUT /albums/a1/items/n1/0");
    expect(tileKeys()).toEqual(["image:n1:0", "image:m3:1", "image:m3:2"]);
    expect(requests.filter(request => request.startsWith("GET /albums/a1/items")).length).toBe(itemReads);
    // The reload the restore asks for is held, then answers with the restored image.
    const reloading = gate();
    itemsAnswer = reloading.wait;
    await act(async () => { restoring.open(); await flush(); });
    expect(focused()).toBe(document.body);
    await act(async () => { reloading.open(); await flush(); });
    expect(tileKeys()).toEqual(["image:m3:1", "image:s1:0", "image:m3:2"]);
    expect(focused()).toBe(openButton("image:s1:0"));
  });
});

describe("Gallery notices in quick succession", () => {
  const toasts = () => Array.from(container!.querySelectorAll<HTMLElement>(".undo-toast"));

  /** The views band measures `width` px, and the screen is a phone's, matching 47.999em, or not. */
  function bandOf(width: () => number, phone: boolean) {
    const real = HTMLElement.prototype.getBoundingClientRect;
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
      return this.classList.contains("gallery-views") ? new DOMRect(0, 0, width(), 44) : real.call(this);
    });
    vi.stubGlobal("matchMedia", ((media: string) => ({
      matches: phone && media.includes("max-width: 47.999em"), media, onchange: null,
      addListener: () => undefined, removeListener: () => undefined, addEventListener: () => undefined, removeEventListener: () => undefined, dispatchEvent: () => false,
    })) as typeof window.matchMedia);
    // The band's ResizeObserver, which the test calls as a browser does when the band's size changes.
    const observers: ResizeObserverCallback[] = [];
    vi.stubGlobal("ResizeObserver", class {
      constructor(callback: ResizeObserverCallback) { observers.push(callback); }
      observe() {}
      unobserve() {}
      disconnect() {}
    });
    return { resized: async () => act(async () => { for (const callback of observers) callback([], {} as ResizeObserver); await flush(); }) };
  }

  it("on a phone the notices stand fixed at the foot, outside the band's tabs row, and the tabs and their menu stay in reach while one shows", async () => {
    bandOf(() => 358, true);
    await render();
    await choose("job:s1", "Move to trash");
    const area = container!.querySelector(".gallery-area")!;
    const lane = area.querySelector<HTMLElement>(".gallery-notices")!;
    expect(lane.getAttribute("data-place")).toBe("foot");
    expect(lane.querySelector(".undo-toast")).not.toBeNull();
    // Nothing is drawn over the tabs or the menu: they are not hidden, and a tab pressed meanwhile changes the view.
    expect(area.querySelector(".gallery-views")!.hasAttribute("data-notices")).toBe(false);
    for (const tab of Array.from(area.querySelectorAll<HTMLElement>(".gallery-view-tab, .gallery-view-more"))) expect(tab.closest("[hidden]")).toBeNull();
    await openView("Albums");
    expect(container!.querySelector(".gallery-album-cards")).not.toBeNull();
    expect(toasts()).toHaveLength(1);
  });

  it("on a screen 48em or wider with a band too narrow for them beside the tabs, the notices have a row of their own in the band, under the tabs and kept whether or not one shows", async () => {
    bandOf(() => 720, false);
    await render();
    const lane = container!.querySelector<HTMLElement>(".gallery-notices")!;
    // Kept while no notice shows, so that the grid does not move when one comes.
    expect(lane.getAttribute("data-place")).toBe("row");
    expect(lane.parentElement!.classList.contains("gallery-views")).toBe(true);
    expect(lane.previousElementSibling!.classList.contains("gallery-view-tabs")).toBe(true);
    await choose("job:s1", "Move to trash");
    expect(lane.getAttribute("data-place")).toBe("row");
    expect(lane.querySelector(".undo-toast")).not.toBeNull();
    expect(container!.querySelector(".gallery-area > .gallery-notices")).toBeNull();
  });

  it("where the band is wide enough, the notices stand in it beside the tabs", async () => {
    bandOf(() => 900, false);
    await render();
    await choose("job:s1", "Move to trash");
    const lane = container!.querySelector<HTMLElement>(".gallery-notices")!;
    expect(lane.getAttribute("data-place")).toBe("band");
    expect(lane.parentElement!.classList.contains("gallery-views")).toBe(true);
  });

  it("the band's 52rem is read in the page's own rem: at a root font size of 20px a 900px band is narrow", async () => {
    document.documentElement.style.fontSize = "20px";
    try {
      bandOf(() => 900, false);
      await render();
      expect(container!.querySelector(".gallery-notices")!.getAttribute("data-place")).toBe("row");
    } finally {
      document.documentElement.style.fontSize = "";
    }
  });

  it("the notices are one element that moves by CSS only, so a toast keeps its focus on Undo as the band crosses the breakpoint", async () => {
    let width = 900;
    const band = bandOf(() => width, false);
    await render();
    await choose("job:s1", "Move to trash");
    const lane = container!.querySelector<HTMLElement>(".gallery-notices")!;
    const toast = toasts()[0]!;
    const undo = undoButton();
    undo.focus();
    expect(document.activeElement).toBe(undo);
    for (const [next, place] of [[720, "row"], [900, "band"]] as const) {
      width = next;
      await band.resized();
      expect(lane.getAttribute("data-place")).toBe(place);
      // The very elements, not new ones: nothing was remounted, so focus stayed.
      expect(container!.querySelector(".gallery-notices")).toBe(lane);
      expect(toasts()[0]).toBe(toast);
      expect(undoButton()).toBe(undo);
      expect(document.activeElement).toBe(undo);
    }
  });

  it("moves to the trash from tiles' menus while the toast shows share it, counting them, and its Undo brings every job back to its place", async () => {
    await render();
    await choose("job:m3", "Move job to trash (3 images)");
    await choose("job:s1", "Move to trash");
    await choose("job:f1", "Move to trash");
    expect(tileKeys()).toEqual([]);
    expect(toasts()).toHaveLength(1);
    expect(toasts()[0]!.textContent).toContain("3 jobs moved to the trash");
    // The toast is in the views band at the top of the gallery, outside the grid and the tiles' column.
    expect(container!.querySelector(".gallery-area .gallery-views > .gallery-notices .undo-toast")).toBe(toasts()[0]);
    // Not in the main column, which holds the grid, either.
    expect(container!.querySelector(".gallery-main .gallery-notices")).toBeNull();
    await press(container!, "Undo");
    expect(changes).toEqual([
      "POST /jobs/m3/trash", "POST /jobs/s1/trash", "POST /jobs/f1/trash",
      "POST /jobs/m3/restore", "POST /jobs/s1/restore", "POST /jobs/f1/restore",
    ]);
    expect(tileKeys()).toEqual(["job:m3", "job:s1", "job:f1"]);
    expect(toasts()).toEqual([]);
    // What Undo did is said to a screen reader only, with no line above the grid.
    const result = container!.querySelector<HTMLElement>(".gallery-result-status")!;
    expect(result.getAttribute("role")).toBe("status");
    expect(result.textContent).toBe("Restored 3 jobs, with their albums.");
  });

  it("an error stays while later actions succeed, until it is dismissed", async () => {
    await render();
    failures["POST /jobs/s1/trash"] = { status: 500, body: { detail: "disk full", code: "internal_error" } };
    await choose("job:s1", "Move to trash");
    const alert = () => container!.querySelector('[role="alert"]')?.textContent ?? null;
    expect(alert()).toMatch(/^s1: /);
    await choose("job:m3", "Move job to trash (3 images)");
    await choose("job:f1", "Move to trash");
    expect(tileKeys()).toEqual(["job:s1"]);
    expect(alert()).toMatch(/^s1: /);
    expect(toasts()[0]!.textContent).toContain("2 jobs moved to the trash");
    await click(container!.querySelector('button[aria-label="Clear messages"]'));
    expect(alert()).toBeNull();
    expect(toasts()).toHaveLength(1);
  });

  it("an action made while an Undo is under way starts a new toast, which that Undo leaves shown", async () => {
    await render();
    await choose("job:m3", "Move job to trash (3 images)");
    let finish = () => {};
    restoreAnswer = new Promise(resolve => { finish = resolve; });
    // The restore of the first move waits, and a second move is made meanwhile.
    await press(container!, "Undo");
    await choose("job:s1", "Move to trash");
    expect(toasts()).toHaveLength(1);
    expect(toasts()[0]!.textContent).toContain("1 job moved to the trash");
    await act(async () => { finish(); await flush(); });
    // m3 is back, and the toast of the second move is still there with its own Undo.
    expect(tileKeys()).toEqual(["job:m3", "job:f1"]);
    expect(toasts()).toHaveLength(1);
    expect(toasts()[0]!.textContent).toContain("1 job moved to the trash");
    await press(container!, "Undo");
    expect(changes.filter(change => change.endsWith("/restore"))).toEqual(["POST /jobs/m3/restore", "POST /jobs/s1/restore"]);
    expect(toasts()).toEqual([]);
  });

  it("a job moved to the trash, restored from Trash and moved again while the toast shows is held once, so its Undo sends one restore", async () => {
    await render();
    await choose("job:m3", "Move job to trash (3 images)");
    await openTrash();
    await choose("job:m3", "Restore");
    await openView("All jobs");
    await choose("job:m3", "Move job to trash (3 images)");
    expect(toasts()[0]!.textContent).toContain("1 job moved to the trash");
    await press(container!, "Undo");
    // One restore from Trash, and one from Undo for the job held once.
    expect(changes.filter(change => change === "POST /jobs/m3/restore")).toHaveLength(2);
  });

  it("the same failure again is counted, so the line changes and is announced, and another failure is listed beside it", async () => {
    await render();
    failures["POST /jobs/s1/trash"] = { status: 500, body: { detail: "disk full", code: "internal_error" } };
    const alerts = () => Array.from(container!.querySelectorAll('[role="alert"]'), alert => alert.textContent);
    await choose("job:s1", "Move to trash");
    const first = alerts()[0]!;
    expect(alerts()).toEqual([first]);
    expect(first).toMatch(/^s1: /);
    expect(first).not.toContain("×");
    await choose("job:s1", "Move to trash");
    expect(alerts()).toEqual([`${first} (×2)`]);
    await choose("job:s1", "Move to trash");
    expect(alerts()).toEqual([`${first} (×3)`]);
    failures["POST /jobs/f1/trash"] = { status: 500, body: { detail: "disk full", code: "internal_error" } };
    await choose("job:f1", "Move to trash");
    expect(alerts()).toHaveLength(1);
    // The latest first: the new failure comes before the counted one.
    expect(alerts()[0]!.endsWith(`; ${first} (×3)`)).toBe(true);
    expect(alerts()[0]!.startsWith("f1: ")).toBe(true);
    // A failure that happens again goes to the front too, so the newest is never in the middle of the line.
    await choose("job:s1", "Move to trash");
    expect(alerts()[0]!.startsWith(`${first} (×4); f1: `)).toBe(true);
    await click(container!.querySelector('button[aria-label="Clear messages"]'));
    expect(alerts()).toEqual([]);
  });

  it("closing the toast with its Close button gives focus back to the control that had it before", async () => {
    await render();
    await choose("job:m3", "Move job to trash (3 images)");
    const before = openButton("job:s1");
    await act(async () => { before.focus(); });
    const close = container!.querySelector<HTMLButtonElement>('.undo-toast [aria-label="Close"]')!;
    await act(async () => { close.focus(); });
    expect(document.activeElement).toBe(close);
    await click(close);
    expect(toasts()).toEqual([]);
    expect(document.activeElement).toBe(before);
  });

  it("closing the toast with nothing to go back to gives focus to the grid, not the page body", async () => {
    await render();
    await choose("job:m3", "Move job to trash (3 images)");
    await act(async () => { (document.activeElement as HTMLElement | null)?.blur(); });
    const close = container!.querySelector<HTMLButtonElement>('.undo-toast [aria-label="Close"]')!;
    await act(async () => { close.focus(); });
    await click(close);
    expect(toasts()).toEqual([]);
    expect(document.activeElement).toBe(grid());
  });

  it("images added to an album show a brief line in the toast's place, which gives way to an Undo toast", async () => {
    await render();
    await click(checkbox("job:s1"));
    const bar = container!.querySelector<HTMLElement>(".gallery-selection-bar")!;
    await press(bar, "Add to album ▾");
    await press(bar.querySelector<HTMLElement>('[role="menu"]')!, "Keep");
    const brief = () => container!.querySelector(".gallery-area .gallery-views > .gallery-notices .brief-notice");
    expect(brief()?.textContent).toBe("Added 1 image to Keep");
    // It asks nothing: no button, and no live region of its own, for the result is announced by the status.
    expect(brief()!.querySelector("button")).toBeNull();
    expect(brief()!.getAttribute("role")).toBeNull();
    expect(container!.querySelector(".gallery-result-status")?.textContent).toBe("Added 1 image to Keep");
    await choose("job:m3", "Move job to trash (3 images)");
    expect(brief()).toBeNull();
    expect(toasts()).toHaveLength(1);
  });

  it("a brief line set while an Undo toast shows is announced but not kept to show after the toast goes", async () => {
    await render();
    await choose("job:m3", "Move job to trash (3 images)");
    await click(checkbox("job:s1"));
    const bar = container!.querySelector<HTMLElement>(".gallery-selection-bar")!;
    await press(bar, "Add to album ▾");
    await press(bar.querySelector<HTMLElement>('[role="menu"]')!, "Keep");
    // The toast has the place, and the status says the result.
    expect(container!.querySelector(".brief-notice")).toBeNull();
    expect(container!.querySelector(".gallery-result-status")?.textContent).toBe("Added 1 image to Keep");
    await click(container!.querySelector('.undo-toast [aria-label="Close"]'));
    expect(toasts()).toEqual([]);
    // Nothing from before the toast turns up in its place afterwards.
    expect(container!.querySelector(".brief-notice")).toBeNull();
  });

  it("a brief line showing when an Undo toast comes gives way to it and does not come back when the toast goes", async () => {
    await render();
    await click(checkbox("job:s1"));
    const bar = container!.querySelector<HTMLElement>(".gallery-selection-bar")!;
    await press(bar, "Add to album ▾");
    await press(bar.querySelector<HTMLElement>('[role="menu"]')!, "Keep");
    expect(container!.querySelector(".brief-notice")).not.toBeNull();
    await choose("job:m3", "Move job to trash (3 images)");
    expect(container!.querySelector(".brief-notice")).toBeNull();
    await click(container!.querySelector('.undo-toast [aria-label="Close"]'));
    expect(toasts()).toEqual([]);
    expect(container!.querySelector(".brief-notice")).toBeNull();
  });

  it("clearing the messages gives focus back to the control that had it before, or to the grid", async () => {
    await render();
    failures["POST /jobs/s1/trash"] = { status: 500, body: { detail: "disk full", code: "internal_error" } };
    await choose("job:s1", "Move to trash");
    const clear = () => container!.querySelector<HTMLButtonElement>('button[aria-label="Clear messages"]')!;
    const before = openButton("job:m3");
    await act(async () => { before.focus(); });
    await act(async () => { clear().focus(); });
    await click(clear());
    expect(container!.querySelector('[role="alert"]')).toBeNull();
    expect(document.activeElement).toBe(before);
    // With nothing to go back to, to the grid.
    await choose("job:s1", "Move to trash");
    await act(async () => { (document.activeElement as HTMLElement | null)?.blur(); });
    await act(async () => { clear().focus(); });
    await click(clear());
    expect(container!.querySelector('[role="alert"]')).toBeNull();
    expect(document.activeElement).toBe(grid());
  });

  it("a toast closed after the control that had focus before it was removed gives focus to the grid", async () => {
    await render();
    await choose("job:m3", "Move job to trash (3 images)");
    const before = openButton("job:s1");
    await act(async () => { before.focus(); });
    const close = container!.querySelector<HTMLButtonElement>('.undo-toast [aria-label="Close"]')!;
    await act(async () => { close.focus(); });
    // The job is deleted elsewhere while focus is on the toast, so its tile, the control before, is gone.
    await rerender({ queueDeletedJobIds: appendLog(EMPTY_LOG, ["s1"]) });
    expect(before.isConnected).toBe(false);
    await click(close);
    expect(toasts()).toEqual([]);
    expect(document.activeElement).toBe(grid());
  });

  it("the errors line lists the latest three, and says how many more there are", async () => {
    await render();
    live = [...live, job("x1", 4, 1), job("x2", 3, 1)];
    await click(container!.querySelector(".gallery-toolbar-refresh"));
    for (const id of ["m3", "s1", "f1", "x1"]) failures[`POST /jobs/${id}/trash`] = { status: 500, body: { detail: "disk full", code: "internal_error" } };
    for (const id of ["m3", "s1", "f1", "x1"]) await choose(`job:${id}`, id === "m3" ? "Move job to trash (3 images)" : "Move to trash");
    const alertText = container!.querySelector('[role="alert"]')!.textContent!;
    // The newest first, the oldest left out and counted.
    expect(alertText.split("; ")).toEqual(["x1: Request failed.", "f1: Request failed.", "s1: Request failed.", "and 1 more error"]);
    // One that happens again moves to the front and takes nothing from the rest.
    await choose("job:m3", "Move job to trash (3 images)");
    expect(container!.querySelector('[role="alert"]')!.textContent!.split("; ")).toEqual(["m3: Request failed. (×2)", "x1: Request failed.", "f1: Request failed.", "and 1 more error"]);
    // Two beyond the three shown, in the plural.
    failures["POST /jobs/x2/trash"] = { status: 500, body: { detail: "disk full", code: "internal_error" } };
    await choose("job:x2", "Move to trash");
    expect(container!.querySelector('[role="alert"]')!.textContent!.split("; ")).toEqual(["x2: Request failed.", "m3: Request failed. (×2)", "x1: Request failed.", "and 2 more errors"]);
  });
});
