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

// What each guarded folder may import from inside components: an allowlist, so a new root file or folder is let in
// by an edit here and not by its name missing from a list. `folder` itself is always allowed.
const ALLOWED: Record<string, { folders: string[]; files: string[] }> = {
  ui: { folders: [], files: [] },
  jobs: { folders: [], files: [] },
  queue: { folders: ["jobs", "ui"], files: ["requestError"] },
  // The gallery's root modules it is made of, which a later round moves into the folder, and no other feature.
  gallery: { folders: ["jobs", "ui"], files: ["AlbumNavigation", "GalleryTileAlbumPicker", "GalleryTileMenu", "galleryKeys", "requestError", "useGalleryTrashActions"] },
};

/** The imports of `folder` that its allowlist does not let in. */
function outsideAllowed(folder: string, imports: [string, string][]): [string, string][] {
  const { folders, files } = ALLOWED[folder]!;
  return imports.filter(([, target]) => ![folder, ...folders].some(allowed => inFolder(target, allowed)) && !files.includes(target));
}

describe("import direction", () => {
  it("sees the folders it guards", () => {
    expect(importsOf("jobs").length).toBeGreaterThan(5);
    expect(importsOf("queue").length).toBeGreaterThan(10);
    expect(importsOf("gallery").length).toBeGreaterThan(3);
    expect(importsOf("ui").length).toBeGreaterThan(0);
  });

  it("ui/ holds the app's shared interaction conventions and imports no feature and no file of the components folder: only its own files", () => {
    expect(outsideAllowed("ui", importsOf("ui"))).toEqual([]);
    expect(outsideAllowed("ui", [["ui/a.ts", "queue/QueueBadge"], ["ui/a.ts", "jobs/jobRecipe"], ["ui/a.ts", "requestError"]])).toHaveLength(3);
  });

  it("jobs/ reads a recorded job and imports no feature and no file of the components folder: only its own files", () => {
    expect(outsideAllowed("jobs", importsOf("jobs"))).toEqual([]);
  });

  it("queue/ imports only queue/, jobs/, ui/ and requestError from inside components, so none of the Create form, the other features, the gallery, the viewer or the shell that hosts it", () => {
    expect(outsideAllowed("queue", importsOf("queue"))).toEqual([]);
  });

  it("gallery/ imports only gallery/, jobs/, ui/ and the gallery's own root modules from inside components, so none of the Create form, the queue, the other features, the viewer or the shell", () => {
    expect(outsideAllowed("gallery", importsOf("gallery"))).toEqual([]);
    const violating: [string, string][] = [
      ["gallery/a.ts", "generate/composePrompt"], ["gallery/a.ts", "queue/rowExcerpt"], ["gallery/a.ts", "character/slots"],
      ["gallery/a.ts", "GeneratePanel"], ["gallery/a.ts", "TopBar"], ["gallery/a.ts", "CreateDrawerContext"], ["gallery/a.ts", "GalleryImageViewer"],
    ];
    expect(outsideAllowed("gallery", violating)).toEqual(violating);
    expect(outsideAllowed("gallery", [["gallery/a.ts", "gallery/b"], ["gallery/a.ts", "jobs/jobRecipe"], ["gallery/a.ts", "ui/ConfirmDialog"], ["gallery/a.ts", "galleryKeys"]])).toEqual([]);
  });

  it("the rule names every import outside the allowlist, a shell file and a lazy host and a character module as much as a feature folder", () => {
    const violating: [string, string][] = [
      ["queue/a.ts", "CreateDrawerContext"], ["queue/a.ts", "lazySurfaces"], ["queue/a.ts", "GalleryArea"],
      ["queue/a.ts", "TopBar"], ["queue/a.ts", "generate/composePrompt"], ["queue/a.ts", "character/slots"],
      ["queue/a.ts", "ModelsPanel"],
    ];
    expect(outsideAllowed("queue", violating)).toEqual(violating);
    expect(outsideAllowed("queue", [["queue/a.ts", "queue/b"], ["queue/a.ts", "jobs/jobRecipe"], ["queue/a.ts", "requestError"]])).toEqual([]);
    const jobsViolating: [string, string][] = [["jobs/a.ts", "character/promptMarker"], ["jobs/a.ts", "requestError"], ["jobs/a.ts", "queue/rowExcerpt"], ["jobs/a.ts", "tags/appendTags"]];
    expect(outsideAllowed("jobs", jobsViolating)).toEqual(jobsViolating);
  });

  it("no file imports GeneratePanel except App, and tests", () => {
    const importers = Object.entries(sources)
      .filter(([, text]) => [...text.matchAll(SPECIFIER)].some(match => /(?:^|\/)GeneratePanel$/.test(match[1]!)))
      .map(([name]) => fromSrc(name));
    expect(importers).toEqual(["App.tsx"]);
  });
});
