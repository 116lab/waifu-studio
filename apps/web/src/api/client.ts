import type { components, paths } from "./schema";

type GetPresetsResponse =
  paths["/presets"]["get"]["responses"][200]["content"]["application/json"];
type PromptModulesResponse =
  paths["/prompt-modules"]["get"]["responses"][200]["content"]["application/json"];
type GetStatusResponse =
  paths["/status"]["get"]["responses"][200]["content"]["application/json"];
type CreateJobRequest =
  paths["/jobs"]["post"]["requestBody"]["content"]["application/json"];
type CreateJobResponse =
  paths["/jobs"]["post"]["responses"][201]["content"]["application/json"];
type GetJobResponse =
  paths["/jobs/{job_id}"]["get"]["responses"][200]["content"]["application/json"];
type ListJobsResponse =
  paths["/jobs"]["get"]["responses"][200]["content"]["application/json"];
type ListJobsParameters = NonNullable<paths["/jobs"]["get"]["parameters"]["query"]>;
type AlbumItemsParameters = NonNullable<paths["/albums/{album_id}/items"]["get"]["parameters"]["query"]>;
type DeleteJobParameters = NonNullable<paths["/jobs/{job_id}"]["delete"]["parameters"]["query"]>;
type TrashSummaryResponse = paths["/jobs/trash/summary"]["get"]["responses"][200]["content"]["application/json"];
type TrashJobResponse = paths["/jobs/{job_id}/trash"]["post"]["responses"][200]["content"]["application/json"];
type RestoreJobResponse = paths["/jobs/{job_id}/restore"]["post"]["responses"][200]["content"]["application/json"];
type CreateJobParameters = paths["/jobs"]["post"]["parameters"];
type IdempotencyKey = NonNullable<
  NonNullable<CreateJobParameters["header"]>["Idempotency-Key"]
>;

export type { CreateJobRequest };
export type MaskRequest = NonNullable<CreateJobRequest["mask"]>;
export type Job = components["schemas"]["Job"];
export type JobSettings =
  | components["schemas"]["JobSettingsV1"]
  | components["schemas"]["JobSettingsV2"];
export type TrashSummary = TrashSummaryResponse;
export type Preset = GetPresetsResponse[number];
export type StatusResponse = GetStatusResponse;
export type ModelRow = components["schemas"]["ModelRow"];
export type ModelsListResponse = components["schemas"]["ModelsListResponse"];
export type CancelResponse = components["schemas"]["CancelResponse"];
export type PromptModule = components["schemas"]["PromptModuleResponse"];
export type PromptModules = PromptModulesResponse;
export type TagAnalysis = components["schemas"]["TagAnalysisResponse"];
export type TagScore = components["schemas"]["TagScoreResponse"];

function apiUrl(path: string): string {
  const base = (import.meta.env.VITE_API_BASE ?? "").replace(/\/+$/, "");
  const suffix = path.startsWith("/") ? path : `/${path}`;
  return `${base}${suffix}`;
}

function detailErrors(payload: unknown): string[] {
  if (typeof payload !== "object" || payload === null || !("detail" in payload)) {
    return [];
  }

  const detail = payload.detail;
  if (typeof detail === "string") {
    return [detail];
  }
  if (Array.isArray(detail)) {
    return detail.flatMap((entry): string[] =>
      typeof entry === "object" && entry !== null && typeof entry.msg === "string"
        ? [entry.msg] : [],
    );
  }
  if (typeof detail !== "object" || detail === null || !("errors" in detail)) {
    return [];
  }

  const errors = detail.errors;
  if (!Array.isArray(errors)) {
    return [];
  }

  return errors.flatMap((error): string[] => {
    if (typeof error === "string") {
      return [error];
    }
    if (
      typeof error === "object" &&
      error !== null &&
      "msg" in error &&
      typeof error.msg === "string"
    ) {
      return [error.msg];
    }
    return [];
  });
}

export type ApiErrorParams = Record<string, string | number>;
export type ApiErrorCode = components["schemas"]["ErrorCode"];

function errorCode(payload: unknown): string | undefined {
  if (typeof payload !== "object" || payload === null || !("code" in payload)) {
    return undefined;
  }
  return typeof payload.code === "string" ? payload.code : undefined;
}

function errorParams(payload: unknown): ApiErrorParams | undefined {
  if (typeof payload !== "object" || payload === null || !("params" in payload)) {
    return undefined;
  }
  const params = payload.params;
  if (typeof params !== "object" || params === null || Array.isArray(params)) {
    return undefined;
  }
  return Object.fromEntries(
    Object.entries(params).filter(
      (entry): entry is [string, string | number] =>
        typeof entry[1] === "string" || typeof entry[1] === "number",
    ),
  );
}

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly errors: string[],
    readonly code?: string,
    readonly params?: ApiErrorParams,
  ) {
    super(`API request failed (${status})`);
    this.name = "ApiError";
  }
}

async function requestJson<ResponseBody>(
  path: string,
  init: RequestInit,
): Promise<ResponseBody> {
  // Fetch's default mode, `cors`, sends the page's own Origin on a write. The gateway's
  // `Referrer-Policy: no-referrer` makes a write in `same-origin` or `no-cors` mode, a native form
  // post or `sendBeacon` send `Origin: null`, which the api refuses as cross-site (intent/exposure.md).
  const response = await fetch(apiUrl(path), init);
  let payload: unknown;
  try {
    payload = await response.json();
  } catch {
    payload = undefined;
  }

  if (!response.ok) {
    const code = errorCode(payload);
    // An unhandled server error once had a plain-text body; keep showing it the same way.
    const errors = code === "internal_error" ? [] : detailErrors(payload);
    throw new ApiError(response.status, errors, code, errorParams(payload));
  }

  return payload as ResponseBody;
}

export function getPresets(): Promise<GetPresetsResponse> {
  return requestJson<GetPresetsResponse>("/presets", { method: "GET" });
}

export function getStatus(): Promise<StatusResponse> {
  return requestJson<StatusResponse>("/status", { method: "GET" });
}

export function getModels(): Promise<ModelsListResponse> {
  return requestJson<ModelsListResponse>("/models", { method: "GET" });
}

export function listPromptModules(): Promise<PromptModules> {
  return requestJson<PromptModules>("/prompt-modules", { method: "GET" });
}

/** WD14 tags of an image, sent as base64 like a source upload; the api stores nothing. */
export function analyzeTags(data: string, signal?: AbortSignal): Promise<TagAnalysis> {
  return requestJson<TagAnalysis>("/tags/analyze", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ source: { kind: "upload", data } }),
    signal,
  });
}

export const LOCAL_ORIGIN_TOKEN_ERROR =
  "The admin token is only sent to this page's own origin.";

function adminTokenHeader(path: string, adminToken: string): HeadersInit {
  const target = new URL(apiUrl(path), window.location.href);
  if (target.origin !== window.location.origin) {
    throw new ApiError(0, [LOCAL_ORIGIN_TOKEN_ERROR]);
  }
  return { "X-Admin-Token": adminToken };
}

export async function downloadModel(filename: string, adminToken: string): Promise<ModelRow> {
  const path = `/models/${encodeURIComponent(filename)}/download`;
  return requestJson<ModelRow>(path, {
    method: "POST",
    headers: adminTokenHeader(path, adminToken),
  });
}

export async function verifyModel(filename: string, adminToken: string): Promise<ModelRow> {
  const path = `/models/${encodeURIComponent(filename)}/verify`;
  return requestJson<ModelRow>(path, {
    method: "POST",
    headers: adminTokenHeader(path, adminToken),
  });
}

export async function cancelModels(discard: boolean, adminToken: string): Promise<CancelResponse> {
  const path = `/models/cancel?discard=${String(discard)}`;
  return requestJson<CancelResponse>(path, {
    method: "POST",
    headers: adminTokenHeader(path, adminToken),
  });
}

export function createJob(
  request: CreateJobRequest,
  idempotencyKey: IdempotencyKey,
): Promise<CreateJobResponse> {
  return requestJson<CreateJobResponse>("/jobs", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "Idempotency-Key": idempotencyKey,
    },
    body: JSON.stringify(request),
  });
}

/** The gallery search fields that the job list and album items both take. */
export type GalleryFilters = AlbumItemsParameters;

const GALLERY_FILTER_KEYS = [
  "q",
  "prompt",
  "negative_prompt",
  "preset",
  "created_from",
  "created_to",
  "kind",
  "rating",
] as const satisfies readonly (keyof GalleryFilters & keyof ListJobsParameters)[];

function setGalleryFilters(query: URLSearchParams, filters: GalleryFilters): void {
  for (const key of GALLERY_FILTER_KEYS) {
    const value = filters[key];
    if (value !== undefined && value !== null && value !== "") query.set(key, value);
  }
}

const LOCAL_DATE = /^(\d{4})-(\d{2})-(\d{2})$/;

function localMidnight(day: string, offsetDays: number): string {
  const match = LOCAL_DATE.exec(day);
  if (match === null) throw new RangeError(`not a date: ${day}`);
  const [year, month, date] = [Number(match[1]), Number(match[2]) - 1, Number(match[3])];
  const check = new Date(year, month, date, 12);
  // No job predates 1970, and earlier local midnights can fall before year 1 in UTC.
  if (year < 1970 || check.getFullYear() !== year || check.getMonth() !== month || check.getDate() !== date) {
    throw new RangeError(`not a date: ${day}`);
  }
  // Move to the day first, then to its start: where clocks skip midnight, the
  // day starts at the first local time that exists.
  return new Date(year, month, date + offsetDays).toISOString();
}

/**
 * Bounds for the browser's local calendar days from `from` through `to`, both
 * YYYY-MM-DD: the api takes created_from inclusive and created_to exclusive, so
 * the upper bound is the local midnight after `to`. A day that is not on the
 * calendar, such as 2026-02-30, or before 1970 throws a RangeError.
 */
export function localDayRange(from?: string, to?: string): Pick<GalleryFilters, "created_from" | "created_to"> {
  return {
    ...(from ? { created_from: localMidnight(from, 0) } : {}),
    ...(to ? { created_to: localMidnight(to, 1) } : {}),
  };
}

export function listJobs(options: ListJobsParameters = {}): Promise<Job[]> {
  const query = new URLSearchParams();
  if (options.before !== undefined && options.before !== null) query.set("before", options.before);
  if (options.limit !== undefined) query.set("limit", String(options.limit));
  if (options.trashed !== undefined) query.set("trashed", String(options.trashed));
  if (options.unfiled) query.set("unfiled", "true");
  if (options.active) query.set("active", "true");
  setGalleryFilters(query, options);
  const queryString = query.toString();
  return requestJson<ListJobsResponse>("/jobs" + (queryString ? "?" + queryString : ""), {
    method: "GET",
  });
}

export function getJob(jobId: string): Promise<GetJobResponse> {
  return requestJson<GetJobResponse>(`/jobs/${encodeURIComponent(jobId)}`, {
    method: "GET",
  });
}

export function trashJob(jobId: string): Promise<TrashJobResponse> {
  return requestJson<TrashJobResponse>(`/jobs/${encodeURIComponent(jobId)}/trash`, { method: "POST" });
}

export function restoreJob(jobId: string): Promise<RestoreJobResponse> {
  return requestJson<RestoreJobResponse>(`/jobs/${encodeURIComponent(jobId)}/restore`, { method: "POST" });
}

export function getTrashSummary(): Promise<TrashSummary> {
  return requestJson<TrashSummary>("/jobs/trash/summary", { method: "GET" });
}

export type JobBatchAction = components["schemas"]["JobBatchRequest"]["action"];
export type JobBatchItem = components["schemas"]["JobBatchItem"];
export type EmptyTrashResult = components["schemas"]["EmptyTrashResult"];

/** How many jobs one batch request names, and how many one request of Empty trash deletes. */
export const JOB_BATCH_SIZE = 100;

/** Moves to the trash, restores or permanently deletes these jobs, answering each by its own result. */
export async function batchJobs(action: JobBatchAction, ids: string[]): Promise<JobBatchItem[]> {
  const result = await requestJson<components["schemas"]["JobBatchResult"]>("/jobs/batch", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ action, ids }),
  });
  return result.results;
}

/** Permanently deletes the trash, the most recently trashed first, at most `limit` jobs when given. */
export function emptyTrash(limit?: number): Promise<EmptyTrashResult> {
  return requestJson<EmptyTrashResult>("/jobs/trash/empty" + (limit === undefined ? "" : `?limit=${limit}`), { method: "POST" });
}

export function deleteJob(
  jobId: string,
  options: { onlyIfTrashed?: DeleteJobParameters["only_if_trashed"]; onlyIfQueued?: DeleteJobParameters["only_if_queued"] } = {},
): Promise<void> {
  const query = new URLSearchParams();
  if (options.onlyIfTrashed !== undefined) query.set("only_if_trashed", String(options.onlyIfTrashed));
  if (options.onlyIfQueued !== undefined) query.set("only_if_queued", String(options.onlyIfQueued));
  const queryString = query.toString();
  const suffix = queryString ? "?" + queryString : "";
  return requestJson<void>("/jobs/" + encodeURIComponent(jobId) + suffix, {
    method: "DELETE",
  });
}

export function imageUrl(
  image: Pick<components["schemas"]["JobImage"], "index" | "url">,
): string {
  return apiUrl(image.url);
}

export function thumbnailUrl(url: string, size: 256 | 512 | 1024): string {
  return `${apiUrl(url)}?size=${size}`;
}

export function sourceUrl(jobId: string): string {
  return apiUrl(`/jobs/${encodeURIComponent(jobId)}/source`);
}

export function maskUrl(jobId: string): string {
  return apiUrl(`/jobs/${encodeURIComponent(jobId)}/mask`);
}

export type Album = components["schemas"]["Album"];
export type AlbumItem = components["schemas"]["AlbumItem"];
type AlbumNameRequest = paths["/albums"]["post"]["requestBody"]["content"]["application/json"];
type JobAlbumsResponse = paths["/jobs/{job_id}/albums"]["get"]["responses"][200]["content"]["application/json"];

export function listAlbums(): Promise<Album[]> {
  return requestJson<Album[]>("/albums", { method: "GET" });
}

export function createAlbum(request: AlbumNameRequest): Promise<Album> {
  return requestJson<Album>("/albums", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(request),
  });
}

export function renameAlbum(albumId: string, request: AlbumNameRequest): Promise<Album> {
  return requestJson<Album>(`/albums/${encodeURIComponent(albumId)}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(request),
  });
}

export function deleteAlbum(albumId: string): Promise<void> {
  return requestJson<void>(`/albums/${encodeURIComponent(albumId)}`, { method: "DELETE" });
}

export function listAlbumItems(albumId: string, filters: GalleryFilters = {}): Promise<AlbumItem[]> {
  const query = new URLSearchParams();
  setGalleryFilters(query, filters);
  const queryString = query.toString();
  return requestJson<AlbumItem[]>(
    `/albums/${encodeURIComponent(albumId)}/items` + (queryString ? "?" + queryString : ""),
    { method: "GET" },
  );
}

export function addAlbumItem(albumId: string, jobId: string, index: number): Promise<void> {
  return requestJson<void>(`/albums/${encodeURIComponent(albumId)}/items/${encodeURIComponent(jobId)}/${index}`, { method: "PUT" });
}

export function removeAlbumItem(albumId: string, jobId: string, index: number): Promise<void> {
  return requestJson<void>(`/albums/${encodeURIComponent(albumId)}/items/${encodeURIComponent(jobId)}/${index}`, { method: "DELETE" });
}

export function getJobAlbums(jobId: string): Promise<JobAlbumsResponse> {
  return requestJson<JobAlbumsResponse>(`/jobs/${encodeURIComponent(jobId)}/albums`, { method: "GET" });
}

export type FavoriteItem = components["schemas"]["FavoriteItem"];
type ImageFavorite = components["schemas"]["ImageFavorite"];
type ListFavoritesParameters = NonNullable<paths["/favorites"]["get"]["parameters"]["query"]>;

/** Marks or unmarks one image as a favorite; both are idempotent. */
export function setFavorite(jobId: string, index: number, favorite: boolean): Promise<ImageFavorite> {
  return requestJson<ImageFavorite>(`/jobs/${encodeURIComponent(jobId)}/images/${index}/favorite`, { method: favorite ? "PUT" : "DELETE" });
}

/**
 * The caller's favorites, newest favorited first. `before` is the position of the last item of
 * the page before, which stays a valid cursor after that item is unmarked.
 */
export function listFavorites(options: { limit?: ListFavoritesParameters["limit"]; before?: Pick<FavoriteItem, "favorited_at" | "job_id" | "image_index"> } = {}): Promise<FavoriteItem[]> {
  const query = new URLSearchParams();
  if (options.limit !== undefined) query.set("limit", String(options.limit));
  if (options.before !== undefined) {
    query.set("before_favorited_at", options.before.favorited_at);
    query.set("before_job_id", options.before.job_id);
    query.set("before_image_index", String(options.before.image_index));
  }
  const queryString = query.toString();
  return requestJson<FavoriteItem[]>("/favorites" + (queryString ? "?" + queryString : ""), { method: "GET" });
}

export type CharacterCard = components["schemas"]["CharacterCard"];
export type CreateCharacterRequest = components["schemas"]["CreateCharacterRequest"];
export type UpdateCharacterRequest = components["schemas"]["UpdateCharacterRequest"];

export function listCharacters(): Promise<CharacterCard[]> {
  return requestJson<CharacterCard[]>("/characters", { method: "GET" });
}

export function getCharacter(characterId: string): Promise<CharacterCard> {
  return requestJson<CharacterCard>(`/characters/${encodeURIComponent(characterId)}`, { method: "GET" });
}

export function createCharacter(request: CreateCharacterRequest): Promise<CharacterCard> {
  return requestJson<CharacterCard>("/characters", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(request),
  });
}

export function updateCharacter(
  characterId: string,
  request: UpdateCharacterRequest,
): Promise<CharacterCard> {
  return requestJson<CharacterCard>(`/characters/${encodeURIComponent(characterId)}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(request),
  });
}

export function deleteCharacter(characterId: string): Promise<void> {
  return requestJson<void>(`/characters/${encodeURIComponent(characterId)}`, { method: "DELETE" });
}

export type TagGroup = components["schemas"]["TagGroup"];
export type TagGroupKind = TagGroup["kind"];
export type CreateTagGroupRequest = components["schemas"]["CreateTagGroupRequest"];
export type UpdateTagGroupRequest = components["schemas"]["UpdateTagGroupRequest"];

export function listTagGroups(kind?: TagGroupKind): Promise<TagGroup[]> {
  const query = kind ? `?kind=${encodeURIComponent(kind)}` : "";
  return requestJson<TagGroup[]>(`/tag-groups${query}`, { method: "GET" });
}

export function getTagGroup(tagGroupId: string): Promise<TagGroup> {
  return requestJson<TagGroup>(`/tag-groups/${encodeURIComponent(tagGroupId)}`, { method: "GET" });
}

export function createTagGroup(request: CreateTagGroupRequest): Promise<TagGroup> {
  return requestJson<TagGroup>("/tag-groups", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(request),
  });
}

export function updateTagGroup(
  tagGroupId: string,
  request: UpdateTagGroupRequest,
): Promise<TagGroup> {
  return requestJson<TagGroup>(`/tag-groups/${encodeURIComponent(tagGroupId)}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(request),
  });
}

export function deleteTagGroup(tagGroupId: string): Promise<void> {
  return requestJson<void>(`/tag-groups/${encodeURIComponent(tagGroupId)}`, { method: "DELETE" });
}
