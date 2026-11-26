import { afterEach, describe, expect, it, vi } from "vitest";
import { createJob, emptyTrash, trashJob } from "./client";

// Every source file but the tests, as text.
const sources = import.meta.glob(["../**/*.{ts,tsx}", "!../**/*.test.{ts,tsx}", "!../test-*.{ts,tsx}"], {
  eager: true,
  query: "?raw",
  import: "default",
}) as Record<string, string>;

afterEach(() => {
  vi.unstubAllGlobals();
});

// The gateway sends `Referrer-Policy: no-referrer`, under which a write in any mode but fetch's default
// `cors` carries `Origin: null`, and the api refuses a write with a foreign Origin as cross-site.
describe("api requests keep the page's own Origin", () => {
  it("are made by one fetch call, in the api client, and nothing in the app sets a request mode or posts another way", () => {
    expect(Object.keys(sources).length).toBeGreaterThan(20);
    const fetchCalls = Object.entries(sources).flatMap(([path, text]) =>
      (text.match(/\bfetch\s*\(/g) ?? []).map(() => path));
    expect(fetchCalls).toEqual(["./client.ts"]);
    for (const [path, text] of Object.entries(sources)) {
      expect(text, path).not.toMatch(/\bmode\s*:\s*["'`](?:same-origin|no-cors|navigate|cors)["'`]/);
      expect(text, path).not.toMatch(/\bsendBeacon\s*\(|\bnew\s+XMLHttpRequest\b/);
      expect(text, path).not.toMatch(/<form\b[^>]*\baction\s*=/);
    }
  });

  it("send writes without a mode, so the browser uses the default", async () => {
    const fetchMock = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) =>
      ({ ok: true, status: 200, json: async () => ({ deleted: 0, ids: [], failed: [], remaining: 0 }) }) as Response);
    vi.stubGlobal("fetch", fetchMock);
    await createJob({ workflow: "create-flow", inputs: {} }, "key-1").catch(() => undefined);
    await trashJob("job-1").catch(() => undefined);
    await emptyTrash().catch(() => undefined);
    expect(fetchMock).toHaveBeenCalledTimes(3);
    for (const [, init] of fetchMock.mock.calls) {
      expect(init?.method).toBe("POST");
      expect(init && "mode" in init).toBe(false);
    }
  });
});
