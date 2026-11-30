import { describe, expect, it } from "vitest";

// The files of src that are not tests: their source, read as text.
const sources = import.meta.glob(["../**/*.ts", "../**/*.tsx", "!../**/*.test.ts", "!../**/*.test.tsx", "!../test-setup.ts"], { query: "?raw", import: "default", eager: true }) as Record<string, string>;

describe("test kits", () => {
  it("are imported by tests only: no file of the app imports a *TestKit, which pulls in the test runner's act", () => {
    const names = Object.keys(sources).filter(name => /TestKit\.tsx?$/.test(name));
    // The kits themselves are not the app, and may import each other.
    const app = Object.entries(sources).filter(([name]) => !names.includes(name));
    expect(app.length).toBeGreaterThan(50);
    expect(names.length).toBeGreaterThan(3);
    // Every way to import: `from "x"`, a side-effect `import "x"`, a dynamic `import("x")` and `require("x")`.
    const importers = app.filter(([, text]) => /(?:\bfrom\s*|\bimport\s*\(?\s*|\brequire\s*\(\s*)["'][^"']*TestKit["']/.test(text)).map(([name]) => name);
    expect(importers).toEqual([]);
  });
});
