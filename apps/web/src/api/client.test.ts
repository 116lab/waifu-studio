import { afterEach, describe, expect, it, vi } from "vitest";

type FetchMock = (
  input: RequestInfo | URL,
  init?: RequestInit,
) => Promise<Response>;

function jsonResponse(body: unknown, status = 200): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  } as Response;
}

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.resetModules();
});

describe("api client", () => {
  it("listJobs works without URLSearchParams size in older browsers", async () => {
    const descriptor = Object.getOwnPropertyDescriptor(URLSearchParams.prototype, "size")!;
    Reflect.deleteProperty(URLSearchParams.prototype, "size");
    try {
      const fetchMock = vi.fn<FetchMock>().mockResolvedValue(jsonResponse([]));
      vi.stubGlobal("fetch", fetchMock);
      const { listJobs } = await import("./client");
      await listJobs({ before: "old", limit: 24 });
      await listJobs();
      expect(fetchMock.mock.calls.map(([path]) => path)).toEqual(["/jobs?before=old&limit=24", "/jobs"]);
    } finally {
      Object.defineProperty(URLSearchParams.prototype, "size", descriptor);
    }
  });
  it("listJobs encodes cursor and limit at the configured base", async () => {
    vi.stubEnv("VITE_API_BASE", "https://api.example.test/base");
    const fetchMock = vi.fn<FetchMock>().mockResolvedValue(jsonResponse([]));
    vi.stubGlobal("fetch", fetchMock);
    const { listJobs } = await import("./client");
    await listJobs({ before: "job /?", limit: 24 });
    expect(fetchMock).toHaveBeenCalledWith("https://api.example.test/base/jobs?before=job+%2F%3F&limit=24", { method: "GET" });
  });
  it("listJobs encodes the trash filter with the generated query fields", async () => {
    const fetchMock = vi.fn<FetchMock>().mockResolvedValue(jsonResponse([]));
    vi.stubGlobal("fetch", fetchMock);
    const { listJobs } = await import("./client");
    await listJobs({ trashed: true, before: "job-2", limit: 24 });
    expect(fetchMock).toHaveBeenCalledWith("/jobs?before=job-2&limit=24&trashed=true", { method: "GET" });
  });
  it("listJobs and listAlbumItems send the gallery filters and leave out empty ones", async () => {
    const fetchMock = vi.fn<FetchMock>().mockResolvedValue(jsonResponse([]));
    vi.stubGlobal("fetch", fetchMock);
    const { listAlbumItems, listJobs } = await import("./client");
    const filters = {
      q: "100% witch_",
      prompt: "",
      negative_prompt: "blurry",
      preset: null,
      created_from: "2026-11-01",
      created_to: "2026-11-02T00:00:00+08:00",
      kind: "retouch",
      rating: "none",
    } as const;
    await listJobs({ trashed: true, limit: 24, ...filters });
    await listAlbumItems("album /1", filters);
    await listAlbumItems("album /1");
    const query =
      "q=100%25+witch_&negative_prompt=blurry&created_from=2026-11-01"
      + "&created_to=2026-11-02T00%3A00%3A00%2B08%3A00&kind=retouch&rating=none";
    expect(fetchMock.mock.calls.map(([path]) => path)).toEqual([
      "/jobs?limit=24&trashed=true&" + query,
      "/albums/album%20%2F1/items?" + query,
      "/albums/album%20%2F1/items",
    ]);
  });
  it("listJobs asks for unfiled images only when unfiled is true", async () => {
    const fetchMock = vi.fn<FetchMock>().mockResolvedValue(jsonResponse([]));
    vi.stubGlobal("fetch", fetchMock);
    const { listJobs } = await import("./client");
    await listJobs({ unfiled: true, before: "job-2", limit: 24, q: "witch" });
    await listJobs({ unfiled: false });
    expect(fetchMock.mock.calls.map(([path]) => path)).toEqual([
      "/jobs?before=job-2&limit=24&unfiled=true&q=witch",
      "/jobs",
    ]);
  });
  it("localDayRange bounds local days from the first midnight to the midnight after the last", async () => {
    const { localDayRange } = await import("./client");
    expect(localDayRange("2026-11-01", "2026-11-02")).toEqual({
      created_from: new Date(2026, 10, 1).toISOString(),
      created_to: new Date(2026, 10, 3).toISOString(),
    });
    expect(localDayRange("2026-12-31", "2026-12-31").created_to).toBe(new Date(2027, 0, 1).toISOString());
    expect(localDayRange(undefined, "")).toEqual({});
    expect(() => localDayRange("11/01/2026")).toThrow(RangeError);
  });
  it("localDayRange rejects days that are not on the calendar or before 1970", async () => {
    const { localDayRange } = await import("./client");
    const invalid = ["2026-02-30", "2026-13-01", "2026-00-10", "2025-02-29", "0000-01-01", "0001-01-01", "0099-03-01", "1969-12-31"];
    for (const day of invalid) {
      expect(() => localDayRange(day), day).toThrow(RangeError);
      expect(() => localDayRange(undefined, day), day).toThrow(RangeError);
    }
    expect(new Date(localDayRange("2024-02-29").created_from!).getDate()).toBe(29);
    expect(localDayRange("1970-01-01", "1970-01-01")).toEqual({
      created_from: new Date(1970, 0, 1).toISOString(),
      created_to: new Date(1970, 0, 2).toISOString(),
    });
  });
  it("localDayRange starts a day at its first local time where clocks skip midnight", async () => {
    const { localDayRange } = await import("./client");
    // Chile moves its clocks from 00:00 to 01:00 on 2026-09-06, so that day has no midnight.
    // Node applies a changed TZ at once; afterEach restores it.
    vi.stubEnv("TZ", "America/Santiago");
    expect(new Date(2026, 8, 6).toISOString()).toBe("2026-09-06T04:00:00.000Z");
    expect(localDayRange("2026-09-06", "2026-09-06")).toEqual({
      created_from: "2026-09-06T04:00:00.000Z",
      created_to: "2026-09-07T03:00:00.000Z",
    });
    expect(localDayRange(undefined, "2026-09-05").created_to).toBe("2026-09-06T04:00:00.000Z");
  });
  it("requests go only to the configured api base", async () => {
    const apiBase = "https://api.example.test/v1/";
    vi.stubEnv("VITE_API_BASE", apiBase);
    vi.resetModules();

    const fetchMock = vi.fn<FetchMock>();
    fetchMock
      .mockResolvedValueOnce(jsonResponse({ id: "job-1" }, 201))
      .mockResolvedValueOnce(jsonResponse({ id: "job-1" }))
      .mockResolvedValueOnce(jsonResponse(undefined, 204))
      .mockResolvedValueOnce(jsonResponse([]))
      .mockResolvedValueOnce(
        jsonResponse({ detail: { errors: ["prompt is required"] } }, 422),
      );
    vi.stubGlobal("fetch", fetchMock);

    const { createJob, deleteJob, getJob, imageUrl, listJobs } =
      await import("./client");
    await createJob({ workflow: "txt2img", inputs: {} }, "random-key");
    await getJob("job /1");
    await deleteJob("job /1");
    await listJobs();
    const image = { index: 0, url: "/jobs/job-1/images/0" };

    await expect(
      createJob({ workflow: "txt2img", inputs: {} }, "another-key"),
    ).rejects.toMatchObject({
      status: 422,
      errors: ["prompt is required"],
    });

    const requestUrls = fetchMock.mock.calls.map(([input]) => String(input));
    expect(requestUrls).toEqual([
      "https://api.example.test/v1/jobs",
      "https://api.example.test/v1/jobs/job%20%2F1",
      "https://api.example.test/v1/jobs/job%20%2F1",
      "https://api.example.test/v1/jobs",
      "https://api.example.test/v1/jobs",
    ]);
    expect(requestUrls.every((url) => url.startsWith(apiBase.slice(0, -1)))).toBe(
      true,
    );
    expect(
      new Headers(fetchMock.mock.calls[0]?.[1]?.headers).get("Idempotency-Key"),
    ).toBe("random-key");
    expect(fetchMock.mock.calls[2]?.[1]?.method).toBe("DELETE");
    expect(fetchMock.mock.calls[3]?.[1]?.method).toBe("GET");
    expect(imageUrl(image)).toBe(
      "https://api.example.test/v1/jobs/job-1/images/0",
    );
  });

  it("getPresets sends GET to the configured api base", async () => {
    vi.stubEnv("VITE_API_BASE", "https://api.example.test/v1/");
    vi.resetModules();

    const presets = [{ name: "base-preset", workflow: "txt2img" }];
    const fetchMock = vi.fn<FetchMock>();
    fetchMock.mockResolvedValueOnce(jsonResponse(presets));
    vi.stubGlobal("fetch", fetchMock);

    const { getPresets } = await import("./client");
    await expect(getPresets()).resolves.toEqual(presets);

    expect(fetchMock).toHaveBeenCalledWith(
      "https://api.example.test/v1/presets",
      { method: "GET" },
    );
  });

  it("getStatus sends GET to the configured api base and parses the status response", async () => {
    const apiBase = "https://api.example.test/v1";
    vi.stubEnv("VITE_API_BASE", apiBase);
    const status = {
      backend: {
        backend_version: "0.3.0",
        devices: [],
        pytorch_version: "2.6.0",
        queue: null,
        reachable: true,
      },
      deployment: { default: "base-preset", presets: [] },
    };
    const fetchMock = vi.fn<FetchMock>().mockResolvedValueOnce(jsonResponse(status));
    vi.stubGlobal("fetch", fetchMock);

    const { getStatus } = await import("./client");
    await expect(getStatus()).resolves.toEqual(status);

    expect(fetchMock).toHaveBeenCalledWith(apiBase + "/status", { method: "GET" });
  });

  it("getStatus maps api errors to ApiError", async () => {
    const fetchMock = vi.fn<FetchMock>().mockResolvedValueOnce(
      jsonResponse({ detail: "status is unavailable" }, 503),
    );
    vi.stubGlobal("fetch", fetchMock);

    const { ApiError, getStatus } = await import("./client");
    const request = getStatus();
    await expect(request).rejects.toBeInstanceOf(ApiError);
    await expect(request).rejects.toMatchObject({
      status: 503,
      errors: ["status is unavailable"],
    });
  });

  it("model functions pin methods, encoded paths, token header and cancel query", async () => {
    vi.stubEnv("VITE_API_BASE", `${window.location.origin}/api`);
    const fetchMock = vi.fn<FetchMock>().mockResolvedValue(jsonResponse({}));
    vi.stubGlobal("fetch", fetchMock);
    const { cancelModels, downloadModel, getModels, verifyModel } = await import("./client");

    await getModels();
    await downloadModel("style-preset /xl.safetensors", "x".repeat(24));
    await verifyModel("style-preset /xl.safetensors", "x".repeat(24));
    await cancelModels(false, "x".repeat(24));
    await cancelModels(true, "x".repeat(24));

    expect(fetchMock.mock.calls.map(([url, init]) => [String(url), init?.method])).toEqual([
      [`${window.location.origin}/api/models`, "GET"],
      [`${window.location.origin}/api/models/style-preset%20%2Fxl.safetensors/download`, "POST"],
      [`${window.location.origin}/api/models/style-preset%20%2Fxl.safetensors/verify`, "POST"],
      [`${window.location.origin}/api/models/cancel?discard=false`, "POST"],
      [`${window.location.origin}/api/models/cancel?discard=true`, "POST"],
    ]);
    expect(new Headers(fetchMock.mock.calls[1]?.[1]?.headers).get("X-Admin-Token")).toBe("x".repeat(24));
    expect(fetchMock.mock.calls[0]?.[1]?.headers).toBeUndefined();
  });

  it("does not send a model action token to another origin", async () => {
    vi.stubEnv("VITE_API_BASE", "https://api.example.test/base");
    const fetchMock = vi.fn<FetchMock>().mockResolvedValue(jsonResponse({}));
    vi.stubGlobal("fetch", fetchMock);
    const { ApiError, downloadModel } = await import("./client");

    const request = downloadModel("style-preset.safetensors", "secret-token-should-not-leak");
    await expect(request).rejects.toBeInstanceOf(ApiError);
    await expect(request).rejects.toMatchObject({
      status: 0,
      errors: ["The admin token is only sent to this page's own origin."],
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("sourceUrl encodes the job id and uses the configured api base", async () => {
    vi.stubEnv("VITE_API_BASE", "https://api.example.test/v1/");
    vi.resetModules();
    const { sourceUrl } = await import("./client");
    expect(sourceUrl("job /1")).toBe("https://api.example.test/v1/jobs/job%20%2F1/source");
  });

  it("listJobs sends GET to the configured api base", async () => {
    const apiBase = "https://api.example.test/v2";
    vi.stubEnv("VITE_API_BASE", apiBase);
    vi.resetModules();

    const fetchMock = vi.fn<FetchMock>().mockResolvedValueOnce(jsonResponse([]));
    vi.stubGlobal("fetch", fetchMock);

    const { listJobs } = await import("./client");
    await expect(listJobs()).resolves.toEqual([]);

    expect(fetchMock).toHaveBeenCalledWith(apiBase + "/jobs", {
      method: "GET",
    });
  });

  it("deleteJob sends DELETE to the configured api base", async () => {
    vi.stubEnv("VITE_API_BASE", "https://api.example.test/v1/");
    vi.resetModules();

    const fetchMock = vi.fn<FetchMock>();
    fetchMock.mockResolvedValueOnce(jsonResponse(undefined, 204));
    vi.stubGlobal("fetch", fetchMock);

    const { deleteJob } = await import("./client");
    await expect(deleteJob("job /1")).resolves.toBeUndefined();

    expect(fetchMock).toHaveBeenCalledWith(
      "https://api.example.test/v1/jobs/job%20%2F1",
      { method: "DELETE" },
    );
  });

  it("a queued-only cancel sends only_if_queued", async () => {
    vi.stubEnv("VITE_API_BASE", "https://api.example.test/v1/");
    vi.resetModules();
    const fetchMock = vi.fn<FetchMock>().mockResolvedValue(jsonResponse(undefined, 204));
    vi.stubGlobal("fetch", fetchMock);
    const { deleteJob } = await import("./client");
    await deleteJob("job /1", { onlyIfQueued: true });
    expect(fetchMock.mock.calls.map(([url, init]) => [String(url), init?.method])).toEqual([
      ["https://api.example.test/v1/jobs/job%20%2F1?only_if_queued=true", "DELETE"],
    ]);
  });

  it("trash helpers use generated routes and only-if-trashed permanent delete", async () => {
    vi.stubEnv("VITE_API_BASE", "https://api.example.test/v1/");
    vi.resetModules();
    const fetchMock = vi.fn<FetchMock>()
      .mockResolvedValueOnce(jsonResponse({ id: "job /1" }))
      .mockResolvedValueOnce(jsonResponse({ id: "job /1" }))
      .mockResolvedValueOnce(jsonResponse({ count: 3, retention_days: 30 }))
      .mockResolvedValueOnce(jsonResponse(undefined, 204));
    vi.stubGlobal("fetch", fetchMock);
    const { trashJob, restoreJob, getTrashSummary, deleteJob } = await import("./client");
    await trashJob("job /1"); await restoreJob("job /1");
    await expect(getTrashSummary()).resolves.toEqual({ count: 3, retention_days: 30 });
    await deleteJob("job /1", { onlyIfTrashed: true });
    expect(fetchMock.mock.calls.map(([url, init]) => [String(url), init?.method])).toEqual([
      ["https://api.example.test/v1/jobs/job%20%2F1/trash", "POST"],
      ["https://api.example.test/v1/jobs/job%20%2F1/restore", "POST"],
      ["https://api.example.test/v1/jobs/trash/summary", "GET"],
      ["https://api.example.test/v1/jobs/job%20%2F1?only_if_trashed=true", "DELETE"],
    ]);
  });

  it("the batch and empty trash helpers post to their routes", async () => {
    vi.stubEnv("VITE_API_BASE", "https://api.example.test/v1/");
    vi.resetModules();
    const results = [{ id: "j1", status: "ok" }, { id: "j2", status: "job_not_found" }];
    const emptied = { deleted: 2, ids: ["j3", "j4"], remaining: 5 };
    const fetchMock = vi.fn<FetchMock>()
      .mockResolvedValueOnce(jsonResponse({ results }))
      .mockResolvedValueOnce(jsonResponse(emptied))
      .mockResolvedValueOnce(jsonResponse({ ...emptied, remaining: 0 }));
    vi.stubGlobal("fetch", fetchMock);
    const { batchJobs, emptyTrash, JOB_BATCH_SIZE } = await import("./client");
    await expect(batchJobs("delete", ["j1", "j2"])).resolves.toEqual(results);
    await expect(emptyTrash(JOB_BATCH_SIZE)).resolves.toEqual(emptied);
    await emptyTrash();
    expect(JOB_BATCH_SIZE).toBe(100);
    expect(fetchMock.mock.calls.map(([url, init]) => [String(url), init?.method, init?.body])).toEqual([
      ["https://api.example.test/v1/jobs/batch", "POST", JSON.stringify({ action: "delete", ids: ["j1", "j2"] })],
      ["https://api.example.test/v1/jobs/trash/empty?limit=100", "POST", undefined],
      ["https://api.example.test/v1/jobs/trash/empty", "POST", undefined],
    ]);
  });

  it("keeps the active trash conflict identifiable to callers", async () => {
    const fetchMock = vi.fn<FetchMock>().mockResolvedValue(jsonResponse({ detail: "active", code: "job_active" }, 409));
    vi.stubGlobal("fetch", fetchMock);
    const { ApiError, trashJob } = await import("./client");
    await expect(trashJob("running-job")).rejects.toMatchObject({ status: 409, errors: ["active"], code: "job_active" });
    expect(ApiError).toBeDefined();
  });

  it("plain-string and structured error details become messages", async () => {
    vi.resetModules();

    const fetchMock = vi.fn<FetchMock>();
    fetchMock
      .mockResolvedValueOnce(jsonResponse({ detail: "some message" }, 409))
      .mockResolvedValueOnce(
        jsonResponse({ detail: { errors: ["first error", "second error"] } }, 422),
      );
    vi.stubGlobal("fetch", fetchMock);

    const { ApiError, createJob } = await import("./client");
    const plainStringError = createJob(
      { workflow: "txt2img", inputs: {} },
      "plain-string-key",
    );
    await expect(plainStringError).rejects.toBeInstanceOf(ApiError);
    await expect(plainStringError).rejects.toMatchObject({
      errors: ["some message"],
    });

    const structuredError = createJob(
      { workflow: "txt2img", inputs: {} },
      "structured-key",
    );
    await expect(structuredError).rejects.toBeInstanceOf(ApiError);
    await expect(structuredError).rejects.toMatchObject({
      errors: ["first error", "second error"],
    });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("requests use the page origin when no api base is configured", async () => {
    vi.stubEnv("VITE_API_BASE", undefined);
    vi.resetModules();

    const fetchMock = vi.fn<FetchMock>();
    fetchMock
      .mockResolvedValueOnce(jsonResponse({ id: "job-1" }, 201))
      .mockResolvedValueOnce(jsonResponse({ id: "job-1" }));
    vi.stubGlobal("fetch", fetchMock);

    const { createJob, getJob, imageUrl, sourceUrl } = await import("./client");
    await createJob({ workflow: "txt2img", inputs: {} }, "random-key");
    await getJob("job-1");

    expect(fetchMock.mock.calls.map(([input]) => String(input))).toEqual([
      "/jobs",
      "/jobs/job-1",
    ]);
    expect(imageUrl({ index: 0, url: "/jobs/job-1/images/0" })).toBe(
      "/jobs/job-1/images/0",
    );
    expect(sourceUrl("job-1")).toBe("/jobs/job-1/source");
  });

  it("album functions pin methods paths bodies and configured base", async () => {
    vi.stubEnv("VITE_API_BASE", "https://api.example.test/v1/");
    const fetchMock = vi.fn<FetchMock>().mockResolvedValue(jsonResponse([]));
    vi.stubGlobal("fetch", fetchMock);
    const api = await import("./client");
    await api.listAlbums();
    await api.createAlbum({ name: "new" });
    await api.renameAlbum("album /1", { name: "renamed" });
    await api.deleteAlbum("album /1");
    await api.listAlbumItems("album /1");
    await api.addAlbumItem("album /1", "job /2", 3);
    await api.removeAlbumItem("album /1", "job /2", 3);
    await api.getJobAlbums("job /2");
    expect(fetchMock.mock.calls.map(([url, init]) => [url, init?.method])).toEqual([
      ["https://api.example.test/v1/albums", "GET"],
      ["https://api.example.test/v1/albums", "POST"],
      ["https://api.example.test/v1/albums/album%20%2F1", "PATCH"],
      ["https://api.example.test/v1/albums/album%20%2F1", "DELETE"],
      ["https://api.example.test/v1/albums/album%20%2F1/items", "GET"],
      ["https://api.example.test/v1/albums/album%20%2F1/items/job%20%2F2/3", "PUT"],
      ["https://api.example.test/v1/albums/album%20%2F1/items/job%20%2F2/3", "DELETE"],
      ["https://api.example.test/v1/jobs/job%20%2F2/albums", "GET"],
    ]);
    for (const [index, name] of [[1, "new"], [2, "renamed"]] as const) {
      expect(fetchMock.mock.calls[index]?.[1]?.body).toBe(JSON.stringify({ name }));
      expect(new Headers(fetchMock.mock.calls[index]?.[1]?.headers).get("Content-Type")).toBe("application/json");
    }
    fetchMock.mockResolvedValue({ ok: true, status: 204, json: async () => { throw new SyntaxError(); } } as unknown as Response);
    await expect(api.deleteAlbum("one")).resolves.toBeUndefined();
    await expect(api.addAlbumItem("one", "job", 0)).resolves.toBeUndefined();
    await expect(api.removeAlbumItem("one", "job", 0)).resolves.toBeUndefined();
    fetchMock.mockResolvedValue(jsonResponse({ detail: "album not found" }, 404));
    await expect(api.listAlbumItems("missing")).rejects.toMatchObject({ status: 404, errors: ["album not found"] });
  });

  it("api errors expose the error code and params beside the detail messages", async () => {
    vi.stubGlobal("fetch", vi.fn<FetchMock>()
      .mockResolvedValueOnce(jsonResponse({
        detail: { errors: ["unknown or disabled preset: nope"] },
        code: "unknown_preset",
        params: { preset: "nope", count: 2, ignored: null },
      }, 422))
      .mockResolvedValueOnce(jsonResponse({ detail: "job not found", code: "job_not_found" }, 404)));
    const { ApiError, createJob, getJob } = await import("./client");

    const coded = createJob({ workflow: "txt2img", inputs: {}, preset: "nope" }, "coded-key");
    await expect(coded).rejects.toBeInstanceOf(ApiError);
    await expect(coded).rejects.toMatchObject({
      status: 422,
      errors: ["unknown or disabled preset: nope"],
      code: "unknown_preset",
    });
    const codedError = await coded.catch((error: unknown) => error);
    expect((codedError as InstanceType<typeof ApiError>).params).toStrictEqual({
      preset: "nope",
      count: 2,
    });
    const withoutParams = getJob("missing");
    await expect(withoutParams).rejects.toMatchObject({
      status: 404, errors: ["job not found"], code: "job_not_found", params: undefined,
    });
  });

  it("api errors without a code keep code and params undefined", async () => {
    vi.stubGlobal("fetch", vi.fn<FetchMock>()
      .mockResolvedValueOnce(jsonResponse({ detail: "some message" }, 409))
      .mockResolvedValueOnce({
        ok: false, status: 502, json: async () => { throw new SyntaxError("proxy error page"); },
      } as unknown as Response)
      .mockResolvedValueOnce(jsonResponse({ detail: "odd", code: 7, params: ["x"] }, 400)));
    const { getJob } = await import("./client");

    await expect(getJob("legacy")).rejects.toMatchObject({
      status: 409, errors: ["some message"], code: undefined, params: undefined,
    });
    await expect(getJob("proxy")).rejects.toMatchObject({
      status: 502, errors: [], code: undefined, params: undefined,
    });
    await expect(getJob("malformed")).rejects.toMatchObject({
      status: 400, errors: ["odd"], code: undefined, params: undefined,
    });
  });

  it("an internal_error 500 reads like the earlier plain-text 500", async () => {
    vi.stubGlobal("fetch", vi.fn<FetchMock>()
      .mockResolvedValueOnce({
        ok: false, status: 500, json: async () => { throw new SyntaxError("Internal Server Error"); },
      } as unknown as Response)
      .mockResolvedValueOnce(jsonResponse({
        detail: "Internal Server Error", code: "internal_error",
      }, 500)));
    const { ApiError, getJob } = await import("./client");

    const plainText = await getJob("plain").catch((error: unknown) => error);
    const coded = await getJob("coded").catch((error: unknown) => error);
    expect(plainText).toBeInstanceOf(ApiError);
    expect(coded).toBeInstanceOf(ApiError);
    const before = plainText as InstanceType<typeof ApiError>;
    const after = coded as InstanceType<typeof ApiError>;
    expect([after.status, after.errors, after.message])
      .toStrictEqual([before.status, before.errors, before.message]);
    expect(after.errors).toStrictEqual([]);
    expect(after.code).toBe("internal_error");
    expect(before.code).toBeUndefined();
  });

  it("list-shaped validation details collect message strings", async () => {
    vi.stubGlobal("fetch", vi.fn<FetchMock>().mockResolvedValue(jsonResponse({ detail: [
      { msg: "first validation error", loc: ["body", "name"] },
      { msg: "second validation error" }, { msg: 12 }, null, "ignored",
    ] }, 422)));
    const { createAlbum } = await import("./client");
    await expect(createAlbum({ name: "bad" })).rejects.toMatchObject({ status: 422, errors: ["first validation error", "second validation error"] });
  });

  it("no ComfyUI address appears in the web source", () => {
    const sourceFiles = import.meta.glob("../**/*.{ts,tsx}", {
      eager: true,
      query: "?raw",
      import: "default",
    }) as Record<string, string>;
    const htmlFiles = import.meta.glob("../../index.html", {
      eager: true,
      query: "?raw",
      import: "default",
    }) as Record<string, string>;
    const viteFiles = import.meta.glob("../../vite.config.ts", {
      eager: true,
      query: "?raw",
      import: "default",
    }) as Record<string, string>;
    const productSources = [
      ...Object.entries(sourceFiles).filter(
        ([path]) => !path.includes(".test."),
      ),
      ...Object.entries(htmlFiles),
      ...Object.entries(viteFiles),
    ];
    const sourcePaths = productSources.map(([path]) => path);
    expect(sourcePaths.some((path) => path.endsWith("index.html"))).toBe(true);
    expect(sourcePaths.some((path) => path.endsWith("vite.config.ts"))).toBe(true);

    const containsForbiddenAddress = (source: string) =>
      /https?:\/\/[^\s"'`]*comfyui|:\s*8188\b/i.test(source);
    const offenders = productSources
      .filter(([, source]) => containsForbiddenAddress(source))
      .map(([path]) => path);

    expect(offenders).toEqual([]);
    expect(containsForbiddenAddress("http://comfyui:8188")).toBe(true);
  });
});
