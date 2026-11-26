import { describe, expect, it, vi } from "vitest";
import type { MaskRequest } from "./client";

describe("retouch api client", () => {
  it("types mask uploads and builds an encoded mask URL at the configured api base", async () => {
    const upload: MaskRequest = { kind: "upload", data: "cG5n" };
    const earlier: MaskRequest = { kind: "earlier", job_id: "job /1" };
    expect(upload.kind).toBe("upload");
    expect(earlier.kind).toBe("earlier");
    vi.stubEnv("VITE_API_BASE", "https://api.example.test/v1/");
    vi.resetModules();
    const { maskUrl } = await import("./client");
    expect(maskUrl("job /1")).toBe("https://api.example.test/v1/jobs/job%20%2F1/mask");
  });
});
