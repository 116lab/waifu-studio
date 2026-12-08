import { describe, expect, it } from "vitest";

// The files of src that are not tests: their source, read as text.
const sources = import.meta.glob(["../**/*.ts", "../**/*.tsx", "!../**/*.test.ts", "!../**/*.test.tsx", "!../test-setup.ts"], { query: "?raw", import: "default", eager: true }) as Record<string, string>;

// Every module a file names: `from "x"`, a side-effect `import "x"`, a dynamic `import("x")` and `require("x")`.
const SPECIFIER = /(?:\bfrom\s*|\bimport\s*\(?\s*|\brequire\s*\(\s*)["']([^"']+)["']/g;

/** A glob key, which is relative to this folder, as a path from src: `components/jobs/jobRecipe.ts`, `App.tsx`. */
function fromSrc(key: string): string {
  return normalize(["components", ...key.split("/")]);
}

function normalize(segments: string[]): string {
  const parts: string[] = [];
  for (const part of segments) {
    if (part === "..") parts.pop();
    else if (part !== ".") parts.push(part);
  }
  return parts.join("/");
}

/** The path a relative specifier names from a file (as `fromSrc` gives it), as `components/jobs/jobRecipe`, without an extension. */
function resolve(from: string, specifier: string): string | null {
  if (!specifier.startsWith(".")) return null;
  return normalize([...from.split("/").slice(0, -1), ...specifier.split("/")]).replace(/\.tsx?$/, "");
}

/** What each file of `folder` (a folder of components) imports from inside components, as `[file, target]`. */
function importsOf(folder: string): [string, string][] {
  return Object.entries(sources)
    .filter(([name]) => fromSrc(name).startsWith(`components/${folder}/`))
    .flatMap(([name, text]) => [...text.matchAll(SPECIFIER)].flatMap(match => {
      const target = resolve(fromSrc(name), match[1]!);
      return target === null || !target.startsWith("components/") ? [] : [[fromSrc(name).replace("components/", ""), target.replace("components/", "")] as [string, string]];
    }));
}

const inFolder = (target: string, folder: string) => target.startsWith(`${folder}/`);

// The files of the gallery and the viewer, which still sit in the components folder itself.
const GALLERY_OR_VIEWER = /^(?:use)?(?:gallery|album|viewer|undoToast|recentImages|favorite|infoSheet)|^imageAlbums|^thumbnailImage/i;

describe("import direction", () => {
  it("sees the folders it guards", () => {
    expect(importsOf("jobs").length).toBeGreaterThan(5);
    expect(importsOf("queue").length).toBeGreaterThan(10);
  });

  it("jobs/ reads a recorded job and imports no feature: only its own files and the two pure character modules that name the characters marker and the unsaved character", () => {
    // jobRecipe reads a job's prompt as the form wrote it, so it shares the marker and the label with character/;
    // both are pure and import nothing of the app but each other and a tags type.
    const SHARED_WITH_CHARACTER = new Set(["character/promptMarker", "character/slots"]);
    const outside = importsOf("jobs").filter(([, target]) => !inFolder(target, "jobs") && !SHARED_WITH_CHARACTER.has(target));
    expect(outside).toEqual([]);
  });

  it("queue/ does not import the Create form or its blocks, the gallery or the viewer, or the shell that hosts it", () => {
    const forbidden = importsOf("queue").filter(([, target]) =>
      ["generate", "character", "tags", "palette", "retouch", "detail"].some(folder => inFolder(target, folder))
      || (!target.includes("/") && (GALLERY_OR_VIEWER.test(target) || ["GeneratePanel", "Layout", "TopBar"].includes(target))));
    expect(forbidden).toEqual([]);
  });

  it("no file imports GeneratePanel except App and Layout, and tests", () => {
    const importers = Object.entries(sources)
      .filter(([, text]) => [...text.matchAll(SPECIFIER)].some(match => /(?:^|\/)GeneratePanel$/.test(match[1]!)))
      .map(([name]) => fromSrc(name));
    expect(importers).toContain("App.tsx");
    expect(importers.filter(name => name !== "App.tsx" && name !== "components/Layout.tsx")).toEqual([]);
  });
});
