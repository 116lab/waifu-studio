import { describe, expect, it } from "vitest";

// The files of src that are not tests: their source, read as text.
const sources = import.meta.glob(["../**/*.ts", "../**/*.tsx", "!../**/*.test.ts", "!../**/*.test.tsx", "!../test-setup.ts"], { query: "?raw", import: "default", eager: true }) as Record<string, string>;

// Every module a file names: `from "x"`, a side-effect `import "x"`, a dynamic `import("x")` and `require("x")`.
const SPECIFIER = /(?:\bfrom\s*|\bimport\s*\(?\s*|\brequire\s*\(\s*)["']([^"']+)["']/g;

// A statement that only names types, `import type {…} from "x"`, `import type X from "x"`, `import type * as X from "x"`,
// `export type {…} from "x"` and `export type * from "x"`: erased at build, so it is no runtime edge. The clause is matched by
// its own shape, so a type declaration before a value import cannot run on into it.
const TYPE_STATEMENT = /\b(?:import|export)\s+type\s+(?:\{[^}]*\}|\*(?:\s+as\s+[\w$]+)?|[\w$]+)\s+from\s*["']([^"']+)["']/g;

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

/** What a file's text names from inside components, as `[file, target]`. */
function edges(name: string, text: string, pattern: RegExp): [string, string][] {
  return [...text.matchAll(pattern)].flatMap(match => {
    const target = resolve(fromSrc(name), match[1]!);
    return target === null || !target.startsWith("components/") ? [] : [[fromSrc(name).replace("components/", ""), target.replace("components/", "")] as [string, string]];
  });
}

const inFolderFiles = (folder: string) => Object.entries(sources).filter(([name]) => fromSrc(name).startsWith(`components/${folder}/`));

/** What each file of `folder` (a folder of components) imports as a value from inside components, as `[file, target]`. */
function importsOf(folder: string): [string, string][] {
  return inFolderFiles(folder).flatMap(([name, text]) => edges(name, text.replace(TYPE_STATEMENT, ""), SPECIFIER));
}

/** What each file of `folder` imports as a type only from inside components. */
function typeImportsOf(folder: string): [string, string][] {
  return inFolderFiles(folder).flatMap(([name, text]) => edges(name, text, TYPE_STATEMENT));
}

const inFolder = (target: string, folder: string) => target.startsWith(`${folder}/`);

// What each guarded folder may import from inside components: an allowlist, so a new root file or folder is let in
// by an edit here and not by its name missing from a list. `folder` itself is always allowed.
// `folders` and `files` are what a value import may name; `types` are further folders it may name in an `import type` only.
const ALLOWED: Record<string, { folders: string[]; files: string[]; types: string[] }> = {
  ui: { folders: [], files: [], types: [] },
  jobs: { folders: [], files: [], types: [] },
  queue: { folders: ["jobs", "ui"], files: ["requestError"], types: [] },
  tools: { folders: ["jobs", "ui"], files: ["requestError"], types: [] },
  // The viewer opens over the gallery and names its types (`FilterValues`) without importing its code.
  viewer: { folders: ["jobs", "ui"], files: ["CreateDrawerContext", "LiveStatus", "lazySurfaces", "requestError"], types: ["gallery"] },
  // The shell hosts the features and imports the queue it shows and the contracts it shares, never the gallery, the viewer or a tool: it opens them through `lazySurfaces`.
  shell: { folders: ["queue", "ui"], files: ["CreateDrawerContext", "lazySurfaces"], types: [] },
  // The gallery names the viewer's types (`GalleryViewerEntry`) to open it, and opens it through `lazySurfaces`; the viewer's code is not its own.
  gallery: { folders: ["jobs", "ui"], files: ["LiveStatus", "lazySurfaces", "requestError", "useCoalescedRefresh"], types: ["viewer"] },
};

/** The imports of `folder` that its allowlist does not let in: values by `folders` and `files`, types also by `types`. */
function outsideAllowed(folder: string, imports: [string, string][], typeImports: [string, string][] = []): [string, string][] {
  const { folders, files, types } = ALLOWED[folder]!;
  const named = (target: string, list: string[]) => list.some(allowed => inFolder(target, allowed));
  return [
    ...imports.filter(([, target]) => !named(target, [folder, ...folders]) && !files.includes(target)),
    ...typeImports.filter(([, target]) => !named(target, [folder, ...folders, ...types]) && !files.includes(target)),
  ];
}

/** What `folder` imports, by value or as a type, that its allowlist does not let in. */
const outsideOf = (folder: string) => outsideAllowed(folder, importsOf(folder), typeImportsOf(folder));

describe("import direction", () => {
  it("sees the folders it guards", () => {
    expect(importsOf("jobs").length).toBeGreaterThan(5);
    expect(importsOf("queue").length).toBeGreaterThan(10);
    expect(importsOf("gallery").length).toBeGreaterThan(50);
    expect(typeImportsOf("gallery").length).toBeGreaterThan(1);
    expect(importsOf("ui").length).toBeGreaterThan(0);
    expect(importsOf("tools").length).toBeGreaterThan(3);
    expect(importsOf("shell").length).toBeGreaterThan(5);
    expect(importsOf("viewer").length).toBeGreaterThan(10);
  });

  it("a type-only import is told apart from a value import, and is held to the allowlist as well", () => {
    const text = 'import type { A,\n  B } from "../gallery/useGalleryFilters";\nimport { c } from "../jobs/jobRecipe";\nexport type { D } from "../viewer/x";';
    expect(edges("tools/a.ts", text, TYPE_STATEMENT)).toEqual([["tools/a.ts", "gallery/useGalleryFilters"], ["tools/a.ts", "viewer/x"]]);
    expect(edges("tools/a.ts", text.replace(TYPE_STATEMENT, ""), SPECIFIER)).toEqual([["tools/a.ts", "jobs/jobRecipe"]]);
    // A type declaration whose members end in commas does not run on into the next statement: the value import after it stays a value edge.
    const declared = 'export type Q = {\n  a: number,\n}\nimport { x } from "../gallery/galleryKeys";\nimport type R from "../viewer/x";\nexport type * from "../viewer/y";';
    expect(edges("viewer/a.ts", declared, TYPE_STATEMENT)).toEqual([["viewer/a.ts", "viewer/x"], ["viewer/a.ts", "viewer/y"]]);
    expect(edges("viewer/a.ts", declared.replace(TYPE_STATEMENT, ""), SPECIFIER)).toEqual([["viewer/a.ts", "gallery/galleryKeys"]]);
    expect(outsideAllowed("tools", [], [["tools/a.ts", "ui/ConfirmDialog"], ["tools/a.ts", "requestError"]])).toEqual([]);
    expect(outsideAllowed("tools", [], [["tools/a.ts", "gallery/galleryKeys"]])).toHaveLength(1);
  });

  it("tools/ imports only tools/, jobs/, ui/ and requestError from inside components, so none of the Create form, the queue, the gallery, the viewer, the shell or another feature", () => {
    expect(outsideOf("tools")).toEqual([]);
    const violating: [string, string][] = [
      ["tools/a.ts", "queue/rowExcerpt"], ["tools/a.ts", "generate/composePrompt"], ["tools/a.ts", "GeneratePanel"],
      ["tools/a.ts", "GalleryArea"], ["tools/a.ts", "CreateDrawerContext"], ["tools/a.ts", "lazySurfaces"], ["tools/a.ts", "Layout"],
    ];
    expect(outsideAllowed("tools", violating)).toEqual(violating);
    expect(outsideAllowed("tools", [["tools/a.ts", "tools/b"], ["tools/a.ts", "jobs/CreateRequestsContext"], ["tools/a.ts", "ui/ConfirmDialog"], ["tools/a.ts", "requestError"]])).toEqual([]);
  });

  it("ui/ holds the app's shared interaction conventions and imports no feature and no file of the components folder: only its own files", () => {
    expect(outsideOf("ui")).toEqual([]);
    expect(outsideAllowed("ui", [["ui/a.ts", "queue/QueueBadge"], ["ui/a.ts", "jobs/jobRecipe"], ["ui/a.ts", "requestError"]])).toHaveLength(3);
  });

  it("jobs/ reads a recorded job and imports no feature and no file of the components folder: only its own files", () => {
    expect(outsideOf("jobs")).toEqual([]);
  });

  it("queue/ imports only queue/, jobs/, ui/ and requestError from inside components, so none of the Create form, the other features, the gallery, the viewer or the shell that hosts it", () => {
    expect(outsideOf("queue")).toEqual([]);
  });

  it("gallery/ imports only gallery/, jobs/, ui/, LiveStatus, lazySurfaces, requestError and useCoalescedRefresh from inside components, and viewer/ only as types, so none of the Create form, the queue, the other features, the shell or the viewer's code", () => {
    expect(outsideOf("gallery")).toEqual([]);
    const violating: [string, string][] = [
      ["gallery/a.ts", "generate/composePrompt"], ["gallery/a.ts", "queue/rowExcerpt"], ["gallery/a.ts", "character/slots"],
      ["gallery/a.ts", "GeneratePanel"], ["gallery/a.ts", "shell/TopBar"], ["gallery/a.ts", "CreateDrawerContext"], ["gallery/a.ts", "viewer/GalleryImageViewer"],
      ["gallery/a.ts", "tools/ModelsPanel"],
    ];
    expect(outsideAllowed("gallery", violating)).toEqual(violating);
    // The viewer is allowed to a type and to nothing else.
    expect(outsideAllowed("gallery", [], [["gallery/a.ts", "viewer/GalleryImageViewer"]])).toEqual([]);
    expect(outsideAllowed("gallery", [], [["gallery/a.ts", "queue/rowExcerpt"]])).toHaveLength(1);
    const violatingTypes: [string, string][] = [["gallery/a.ts", "shell/TopBar"], ["gallery/a.ts", "tools/ModelsPanel"], ["gallery/a.ts", "queue/rowExcerpt"], ["gallery/a.ts", "generate/composePrompt"]];
    expect(outsideAllowed("gallery", [], violatingTypes)).toEqual(violatingTypes);
    expect(outsideAllowed("gallery", [["gallery/a.ts", "gallery/b"], ["gallery/a.ts", "jobs/jobRecipe"], ["gallery/a.ts", "ui/ConfirmDialog"], ["gallery/a.ts", "lazySurfaces"], ["gallery/a.ts", "useCoalescedRefresh"]])).toEqual([]);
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

  it("viewer/ imports only viewer/, jobs/, ui/, CreateDrawerContext, LiveStatus, lazySurfaces and requestError from inside components, and gallery/ only as types, so none of the Create form, the queue, the shell, the tools or another feature", () => {
    expect(outsideOf("viewer")).toEqual([]);
    const violating: [string, string][] = [
      ["viewer/a.ts", "queue/rowExcerpt"], ["viewer/a.ts", "shell/TopBar"], ["viewer/a.ts", "tools/ModelsPanel"], ["viewer/a.ts", "generate/composePrompt"],
      ["viewer/a.ts", "GeneratePanel"], ["viewer/a.ts", "character/slots"], ["viewer/a.ts", "useCoalescedRefresh"],
    ];
    expect(outsideAllowed("viewer", violating)).toEqual(violating);
    // The gallery is allowed to a type and to nothing else.
    expect(outsideAllowed("viewer", [["viewer/a.ts", "gallery/useGalleryFilters"], ["viewer/a.ts", "gallery/galleryKeys"]])).toHaveLength(2);
    expect(outsideAllowed("viewer", [], [["viewer/a.ts", "gallery/useGalleryFilters"]])).toEqual([]);
    const violatingTypes: [string, string][] = [["viewer/a.ts", "shell/TopBar"], ["viewer/a.ts", "tools/ModelsPanel"], ["viewer/a.ts", "queue/rowExcerpt"], ["viewer/a.ts", "generate/composePrompt"]];
    expect(outsideAllowed("viewer", [], violatingTypes)).toEqual(violatingTypes);
    expect(outsideAllowed("viewer", [["viewer/a.ts", "viewer/b"], ["viewer/a.ts", "jobs/jobRecipe"], ["viewer/a.ts", "ui/ConfirmDialog"], ["viewer/a.ts", "lazySurfaces"], ["viewer/a.ts", "LiveStatus"]])).toEqual([]);
  });

  it("shell/ imports only shell/, queue/, ui/, CreateDrawerContext and lazySurfaces from inside components, so none of the Create form, the gallery, the viewer, the tools or another feature", () => {
    expect(outsideOf("shell")).toEqual([]);
    const violating: [string, string][] = [
      ["shell/a.ts", "gallery/galleryKeys"], ["shell/a.ts", "viewer/viewerZoom"], ["shell/a.ts", "tools/ModelsPanel"], ["shell/a.ts", "jobs/jobRecipe"],
      ["shell/a.ts", "generate/composePrompt"], ["shell/a.ts", "GeneratePanel"], ["shell/a.ts", "GalleryArea"], ["shell/a.ts", "requestError"],
    ];
    expect(outsideAllowed("shell", violating)).toEqual(violating);
    expect(outsideAllowed("shell", [["shell/a.ts", "shell/b"], ["shell/a.ts", "queue/QueueBadge"], ["shell/a.ts", "ui/LazySurface"], ["shell/a.ts", "lazySurfaces"], ["shell/a.ts", "CreateDrawerContext"]])).toEqual([]);
  });

  it("only shell/ and App import shell/, and a test kit that opens the Create panel", () => {
    const importers = Object.entries(sources)
      .flatMap(([name, text]) => [...edges(name, text, SPECIFIER), ...edges(name, text, TYPE_STATEMENT)])
      .filter(([file, target]) => inFolder(target, "shell") && !inFolder(file, "shell"))
      .map(([file]) => file)
      .filter(file => file !== "createPanelTestKit.ts");
    expect(importers).toEqual(["App.tsx"]);
  });

  it("no file imports GeneratePanel except App, and tests", () => {
    const importers = Object.entries(sources)
      .filter(([, text]) => [...text.matchAll(SPECIFIER)].some(match => /(?:^|\/)GeneratePanel$/.test(match[1]!)))
      .map(([name]) => fromSrc(name));
    expect(importers).toEqual(["App.tsx"]);
  });
});
