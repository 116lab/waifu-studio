import type { Page, Request, Route } from "@playwright/test";
import type { components } from "../src/api/schema";
import { CREATE_OPEN_KEY } from "../src/components/shell/createPanelOpen";
import viteConfig from "../vite.config";

export { CREATE_OPEN_KEY };

type Schemas = components["schemas"];

// The api paths are the dev server's proxy contexts, matched the way Vite matches them.
const apiContexts = Object.keys(viteConfig.server?.proxy ?? {});

function isApiPath(pathname: string): boolean {
  return apiContexts.some((context) =>
    context.startsWith("^") ? new RegExp(context).test(pathname) : pathname.startsWith(context),
  );
}

// What the Vite dev server itself serves: the page, its modules and Vite's own endpoints.
function isDevServerAsset(pathname: string): boolean {
  return (
    pathname === "/" ||
    pathname === "/index.html" ||
    pathname.startsWith("/assets/") ||
    pathname.startsWith("/@") ||
    pathname.startsWith("/src/") ||
    pathname.startsWith("/node_modules/")
  );
}

const createdAt = "2026-10-01T00:00:00Z";

const presets: Schemas["PresetResponse"][] = [
  {
    name: "anime",
    workflow: "anime",
    model: "anime-model.safetensors",
    license: "Example licence",
    source_url: "https://example.test/anime",
    style_tags: ["masterpiece", "best quality"],
    negative_tags: ["low quality"],
    rating: {},
    params: { steps: 28, cfg: 5, width: 832, height: 1216, sampler: "euler" },
    size: {
      width: { default: 832, min: 64, max: 2048 },
      height: { default: 1216, min: 64, max: 2048 },
    },
    inpaint: null,
    default: true,
  },
];

function job(id: string, imageCount: number): Schemas["Job"] {
  return {
    id,
    workflow: "anime",
    preset: "anime",
    contract_version: 1,
    inputs: { prompt: "1girl, smile" },
    settings: null,
    state: "succeeded",
    images: Array.from({ length: imageCount }, (_, index) => {
      const url = `/jobs/${id}/images/${index}`;
      return { index, url, thumbnail_url: `${url}/thumbnail`, width: null, height: null, favorite: false };
    }),
    error: null,
    created_at: createdAt,
    updated_at: createdAt,
    trashed_at: null,
    purge_at: null,
  };
}

const jobs: Schemas["Job"][] = [job("job-3", 2), job("job-2", 1), job("job-1", 1)];

/** A gallery search keyword that no fixture job matches. */
export const NO_MATCH = "no-such-image";

/** Succeeded jobs with one image each, newest first as the api lists them; 24 fill a page. */
export function finishedJobs(count: number): Schemas["Job"][] {
  return Array.from({ length: count }, (_, index) => job(`done-${count - index}`, 1));
}

/** A succeeded job with the given number of images. */
export function jobWithImages(id: string, imageCount: number): Schemas["Job"] {
  return job(id, imageCount);
}

/** The same jobs moved to the trash, most recently trashed first as the api lists them. */
export function trashedJobs(count: number): Schemas["Job"][] {
  return finishedJobs(count).map((trashed) => ({
    ...trashed,
    id: trashed.id.replace("done-", "trashed-"),
    trashed_at: "2026-10-20T00:00:00Z",
    purge_at: "2026-11-19T00:00:00Z",
  }));
}

/** An album that holds the first image of each given job. */
export function albumWith(id: string, name: string, members: Schemas["Job"][]): Album {
  return {
    album: {
      id, name, created_at: createdAt, item_count: members.length, updated_at: createdAt,
      // The cover is the newest item, as the api picks it while none is chosen.
      cover: members[0] === undefined ? null : {
        job_id: members[0].id, image_index: 0, url: `/jobs/${members[0].id}/images/0`,
        thumbnail_url: `/jobs/${members[0].id}/images/0/thumbnail`, width: null, height: null,
      },
    },
    items: members.map((member) => ({
      job_id: member.id,
      image_index: 0,
      url: `/jobs/${member.id}/images/0`,
      thumbnail_url: `/jobs/${member.id}/images/0/thumbnail`,
      added_at: createdAt,
      width: null,
      height: null,
      favorite: false,
    })),
  };
}

/** Active jobs for a spec that needs a queue, newest first as the api lists them. */
export function activeJobs(count: number): Schemas["Job"][] {
  return Array.from({ length: count }, (_, index) => {
    const number = count - index;
    const created = new Date(Date.UTC(2026, 9, 2, 0, 0, number)).toISOString();
    return {
      ...job(`active-${number}`, 0),
      state: number === 1 ? "running" : "queued",
      inputs: { prompt: `queued prompt ${number}` },
      created_at: created,
      updated_at: created,
    };
  });
}

interface Album {
  album: Schemas["Album"];
  items: Schemas["AlbumItem"][];
}

// The default album lists a count but is never opened, so it needs no items.
const albums: Album[] = [
  {
    album: { id: "album-1", name: "Favourites", created_at: createdAt, item_count: 2, cover: null, updated_at: createdAt },
    items: [],
  },
];

interface Fixtures {
  presets: Schemas["PresetResponse"][];
  active: Schemas["Job"][];
  finished: Schemas["Job"][];
  trashed: Schemas["Job"][];
  albums: Album[];
  tagGroups: Schemas["TagGroup"][];
  /** The marked images, newest first, as `GET /favorites` lists them; marking and unmarking change it. */
  favorites: Schemas["FavoriteItem"][];
  /** The prompt-pack modules `GET /prompt-modules` lists; none by default. */
  promptModules: Schemas["PromptModuleResponse"][];
  /**
   * What the page finds stored for the desktop Create panel: open by default, which is the form beside the gallery
   * that most specs were written for; `false` is a viewer who closed it, and "unset" one who never chose, whose panel
   * starts closed. Only a page that has stored nothing is given it, so a reload keeps what the page itself stored.
   */
  createOpen: boolean | "unset";
}

const characters: Schemas["CharacterCard"][] = [
  {
    id: "character-1",
    name: "Aoi",
    prompt_tags: "1girl, blue hair",
    seed: null,
    preset: null,
    album_id: null,
    created_at: createdAt,
    updated_at: createdAt,
  },
];

const tagGroups: Schemas["TagGroup"][] = [
  {
    id: "group-1",
    name: "Soft light",
    kind: "style",
    category: "Lighting",
    group: "Light",
    description: "",
    tags: ["soft lighting", "rim light"],
    created_at: createdAt,
    updated_at: createdAt,
  },
];

function categoryContrastGroup(
  id: string,
  name: string,
  category: string,
  group = "",
): Schemas["TagGroup"] {
  return {
    id,
    name,
    kind: "style",
    category,
    group,
    description: "",
    tags: [`tag for ${category}`],
    created_at: createdAt,
    updated_at: createdAt,
  };
}

/** One fixture for each standard and custom category color used by the tag-group UI. */
export const categoryContrastTagGroups: Schemas["TagGroup"][] = [
  categoryContrastGroup("group-1", "Soft light", "Lighting", "Light"),
  categoryContrastGroup("category-art-style", "Art style group", "Art style"),
  categoryContrastGroup("category-composition", "Composition group", "Composition"),
  categoryContrastGroup("category-quality", "Quality group", "Quality"),
  categoryContrastGroup("category-anatomy", "Anatomy group", "Anatomy"),
  categoryContrastGroup("category-general", "General group", "General"),
  categoryContrastGroup("category-scene", "Scene group", "Scene"),
  categoryContrastGroup("category-outfit", "Outfit group", "Outfit"),
  categoryContrastGroup("category-pose", "Pose group", "Pose"),
  categoryContrastGroup("category-lime", "Lime group", "Contrast 2"),
  categoryContrastGroup("category-indigo", "Indigo group", "Contrast 3"),
  categoryContrastGroup("category-violet", "Violet group", "Contrast 5"),
];

// A grey portrait SVG stands in for every generated image and thumbnail.
const placeholderImage =
  '<svg xmlns="http://www.w3.org/2000/svg" width="832" height="1216"><rect width="100%" height="100%" fill="#777"/></svg>';

/** A job as the api answers it, each image saying whether it is marked. */
function withMarks(value: Schemas["Job"], favorites: Schemas["FavoriteItem"][]): Schemas["Job"] {
  return { ...value, images: value.images.map((image) => ({ ...image, favorite: favorites.some((item) => item.job_id === value.id && item.image_index === image.index) })) };
}

/**
 * Marks or unmarks an image as the api does: a new mark is listed first, and marking a marked image
 * again keeps its place.
 */
function markFavorite(fixtures: Fixtures, jobId: string, imageIndex: number, favorite: boolean): Schemas["ImageFavorite"] {
  const others = fixtures.favorites.filter((item) => !(item.job_id === jobId && item.image_index === imageIndex));
  const listed = fixtures.favorites.find((item) => item.job_id === jobId && item.image_index === imageIndex);
  const url = `/jobs/${jobId}/images/${imageIndex}`;
  const marked = listed ?? { job_id: jobId, image_index: imageIndex, url, thumbnail_url: `${url}/thumbnail`, width: null, height: null, favorite: true, favorited_at: new Date().toISOString() };
  fixtures.favorites = favorite ? (listed ? fixtures.favorites : [marked, ...others]) : others;
  return { job_id: jobId, image_index: imageIndex, favorite };
}

function fixtureFor(
  method: string,
  path: string,
  query: URLSearchParams,
  { presets: fixturePresets, active, finished, trashed, albums, favorites, promptModules, tagGroups: fixtureTagGroups }: Fixtures,
): unknown {
  if (method !== "GET") return undefined;
  if (path === "/presets") return fixturePresets;
  // The marked images of jobs not in the trash fit one page, so a later page is empty.
  if (path === "/favorites") return query.has("before_favorited_at") ? [] : favorites;
  if (path === "/jobs") {
    if (query.get("q") === NO_MATCH) return [];
    if (query.get("trashed") === "true") return trashed.map((value) => withMarks(value, favorites));
    // The queue's restore and polls read the jobs still queued or running, as the api stores them.
    if (query.get("active") === "true") return active.filter((value) => value.state === "queued" || value.state === "running");
    // No fixture image is in an album as far as Unfiled is concerned, so it lists every image.
    if (query.get("unfiled") === "true") return finished.map((value) => ({ ...withMarks(value, favorites), unfiled_indexes: value.images.map((image) => image.index) }));
    return [...active, ...finished.map((value) => withMarks(value, favorites))];
  }
  const activeJob = active.find((candidate) => path === `/jobs/${candidate.id}`);
  if (activeJob !== undefined) return activeJob;
  if (path === "/jobs/trash/summary") return { count: trashed.length, retention_days: 30 };
  // An album tile's menu reads its job, to name how many images Move job to trash takes.
  const knownJob = [...finished, ...trashed].find((candidate) => path === `/jobs/${candidate.id}`);
  if (knownJob !== undefined) return withMarks(knownJob, favorites);
  // The image viewer lists the albums that hold the job's images; no fixture job is in one.
  if (/^\/jobs\/[^/]+\/albums$/.test(path)) return [];
  if (path === "/albums") return albums.map(({ album }) => album);
  const opened = albums.find(({ album }) => path === `/albums/${album.id}/items`);
  if (opened !== undefined) return opened.items;
  if (path === "/characters") return characters;
  if (path === "/tag-groups") return fixtureTagGroups;
  if (path === "/prompt-modules") return { modules: promptModules, errors: [], error_count: 0 };
  return undefined;
}

/**
 * Answers every api request from the fixtures above. Any request that leaves the
 * dev server's origin is aborted, and any request that is neither a dev server asset
 * nor answered by a fixture is recorded, so a spec fails instead of reaching a backend.
 */
export async function mockApi(
  page: Page,
  devServerOrigin: string,
  options: Partial<Fixtures> = {},
): Promise<string[]> {
  const fixtures: Fixtures = { presets, active: [], finished: jobs, trashed: [], albums, favorites: [], promptModules: [], tagGroups, createOpen: true, ...options };
  const { active, createOpen } = fixtures;
  if (createOpen !== "unset") {
    await page.addInitScript(({ key, value }) => {
      try {
        if (window.localStorage.getItem(key) === null) window.localStorage.setItem(key, value);
      } catch { /* storage blocked */ }
    }, { key: CREATE_OPEN_KEY, value: String(createOpen) });
  }
  const unmocked: string[] = [];
  trackRequests(page);
  await page.route("**/*", async (route: Route) => {
    const request = route.request();
    const url = new URL(request.url());
    const label = `${request.method()} ${url.origin === devServerOrigin ? "" : url.origin}${url.pathname}${url.search}`;
    if (url.origin !== devServerOrigin) {
      unmocked.push(label);
      await route.abort("blockedbyclient");
      return;
    }
    if (!isApiPath(url.pathname) && isDevServerAsset(url.pathname)) {
      await route.continue();
      return;
    }
    if (request.method() === "GET" && /^\/jobs\/[^/]+\/images\/\d+(\/thumbnail)?$/.test(url.pathname)) {
      await route.fulfill({ status: 200, contentType: "image/svg+xml", body: placeholderImage });
      return;
    }
    // A later page of the job list is never answered. The end of a full first page loads the next
    // page by itself once it comes near the bottom of the screen, and on a tall screen it is near
    // without any scrolling; left waiting, Load more stays at the end in its loading state, where an
    // answer would add tiles or take Load more away at a moment no spec controls. A spec about paging
    // answers later pages with its own route. Such a request would keep the page from ever being
    // `networkidle`, so a spec with a full first page waits with `networkSettled` instead.
    if (isLaterPage(request)) return;
    if (request.method() === "DELETE" && active.some((candidate) => url.pathname === `/jobs/${candidate.id}`)) {
      await route.fulfill({ status: 204 });
      return;
    }
    const mark = /^\/jobs\/([^/]+)\/images\/(\d+)\/favorite$/.exec(url.pathname);
    if (mark !== null && (request.method() === "PUT" || request.method() === "DELETE")) {
      await route.fulfill({ status: 200, json: markFavorite(fixtures, mark[1]!, Number(mark[2]), request.method() === "PUT") });
      return;
    }
    const body = fixtureFor(request.method(), url.pathname, url.searchParams, fixtures);
    if (body === undefined) {
      unmocked.push(label);
      await route.fulfill({ status: 404, json: { detail: "No fixture for this request" } });
      return;
    }
    await route.fulfill({ status: 200, json: body });
  });
  return unmocked;
}

/** A request for a later page of the job list, which the fixtures leave unanswered. */
function isLaterPage(request: Request): boolean {
  const url = new URL(request.url());
  return request.method() === "GET" && url.pathname === "/jobs" && url.searchParams.has("before");
}

// The requests of each page under way, other than later pages of the job list.
const inFlight = new WeakMap<Page, Set<Request>>();

function trackRequests(page: Page): void {
  if (inFlight.has(page)) return;
  const pending = new Set<Request>();
  inFlight.set(page, pending);
  page.on("request", (request) => { if (!isLaterPage(request)) pending.add(request); });
  page.on("requestfinished", (request) => pending.delete(request));
  page.on("requestfailed", (request) => pending.delete(request));
}

/**
 * Waits until no request but an unanswered later page has been under way for 500 ms, the
 * `networkidle` state with those requests left out, since one would keep the page from ever reaching it.
 */
export async function networkSettled(page: Page, timeout = 15_000): Promise<void> {
  const pending = inFlight.get(page);
  if (pending === undefined) throw new Error("networkSettled needs mockApi to have been called for the page");
  const until = Date.now() + timeout;
  let quietSince = Date.now();
  while (Date.now() < until) {
    if (pending.size > 0) quietSince = Date.now();
    else if (Date.now() - quietSince >= 500) return;
    await page.waitForTimeout(50);
  }
  throw new Error(`the network did not settle within ${timeout} ms: ${[...pending].map((request) => request.url()).join(", ")}`);
}

/** The gallery's row of views, which is where the page opens on its home, Favorites. */
export function viewTabs(page: Page) {
  return page.getByRole("navigation", { name: /^(Views|檢視)$/ });
}

/** The tab named `name` in the row of views. */
export function viewTab(page: Page, name: string) {
  return viewTabs(page).getByRole("button", { name, exact: true });
}

/** Opens All jobs from its tab: the page opens on Favorites, and most specs start from the jobs. */
export async function openAllJobs(page: Page): Promise<void> {
  await page.locator(".gallery-view-tab--all").click();
}

/** Opens the Albums page from its tab. */
export async function openAlbums(page: Page): Promise<void> {
  await page.locator(".gallery-view-tab--albums").click();
}

/** Opens the album named `name` from the Albums page. */
export async function openAlbum(page: Page, name: string): Promise<void> {
  await openAlbums(page);
  await page.locator(".gallery-album-card__open").filter({ has: page.locator(".gallery-album-card__name", { hasText: new RegExp(`^${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`) }) }).click();
}

/** Opens Trash from the menu beside the tabs. */
export async function openTrash(page: Page): Promise<void> {
  await page.locator(".gallery-view-more").click();
  await page.locator(".gallery-view-menu").getByRole("menuitem").click();
}
