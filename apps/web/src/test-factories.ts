import type { components } from "./api/schema";

export type Job = components["schemas"]["Job"];
export type JobImage = components["schemas"]["JobImage"];
export type AlbumItem = components["schemas"]["AlbumItem"];

export function makeJob(overrides: Partial<Job> = {}): Job {
  return {
    contract_version: 1,
    created_at: "2026-01-01T00:00:00Z",
    error: null,
    id: "job-1",
    images: [],
    inputs: {},
    preset: null,
    purge_at: null,
    state: "succeeded",
    settings: null,
    trashed_at: null,
    updated_at: "2026-01-01T00:00:00Z",
    workflow: "txt2img",
    ...overrides,
  };
}

export function makeJobImage(index = 0, overrides: Partial<JobImage> = {}): JobImage {
  const url = overrides.url ?? "/jobs/job-1/images/" + index;
  return {
    index,
    url,
    thumbnail_url: url + "/thumbnail",
    width: null,
    height: null,
    favorite: false,
    ...overrides,
  };
}

export function makeAlbumItem(overrides: Partial<AlbumItem> = {}): AlbumItem {
  const index = overrides.image_index ?? 0;
  const jobId = overrides.job_id ?? "old";
  const url = overrides.url ?? `/jobs/${jobId}/images/${index}`;
  return {
    added_at: "2026-01-01",
    image_index: index,
    job_id: jobId,
    url,
    thumbnail_url: url + "/thumbnail",
    width: null,
    height: null,
    favorite: false,
    ...overrides,
  };
}
