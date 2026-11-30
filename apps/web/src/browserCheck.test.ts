import { describe, expect, it } from "vitest";
import * as ts from "typescript";
import packageJson from "../package.json";
import warmupSource from "../e2e/warmup.ts?raw";
import playwrightConfigSource from "../playwright.config.ts?raw";
import viteConfig from "../vite.config";

const packageData = packageJson as {
  dependencies: Record<string, string>;
  devDependencies: Record<string, string>;
  scripts: Record<string, string>;
};

const sourceModules = import.meta.glob("./**/*.{ts,tsx}", {
  eager: true,
  query: "?raw",
  import: "default",
}) as Record<string, string>;

function normalizeSourcePath(path: string): string {
  const parts: string[] = [];
  for (const part of path.split("/")) {
    if (part === "" || part === ".") continue;
    if (part === "..") parts.pop();
    else parts.push(part);
  }
  return "./" + parts.join("/");
}

function directoryOf(path: string): string {
  return path.slice(0, path.lastIndexOf("/"));
}

function resolveSourcePath(importer: string, specifier: string): string | null {
  if (!specifier.startsWith(".")) return null;
  const base = normalizeSourcePath(directoryOf(importer) + "/" + specifier);
  const extensionless = base.replace(/\.(?:mjs|cjs|js|jsx|ts|tsx)$/, "");
  const candidates = [
    base,
    extensionless + ".ts",
    extensionless + ".tsx",
    extensionless + ".js",
    extensionless + ".jsx",
    extensionless + "/index.ts",
    extensionless + "/index.tsx",
    extensionless + "/index.js",
    extensionless + "/index.jsx",
  ];
  return candidates.find((candidate) => sourceModules[candidate] !== undefined) ?? null;
}

function parseSource(path: string): ts.SourceFile {
  const source = sourceModules[path];
  if (source === undefined) throw new Error("Missing source module " + path);
  return ts.createSourceFile(
    path,
    source,
    ts.ScriptTarget.Latest,
    true,
    path.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
  );
}

function staticModuleSpecifiers(source: ts.SourceFile): string[] {
  const specifiers: string[] = [];
  function visit(node: ts.Node): void {
    if (ts.isImportDeclaration(node) && ts.isStringLiteralLike(node.moduleSpecifier)) {
      if (node.importClause?.isTypeOnly !== true) specifiers.push(node.moduleSpecifier.text);
    } else if (
      ts.isExportDeclaration(node)
      && !node.isTypeOnly
      && node.moduleSpecifier !== undefined
      && ts.isStringLiteralLike(node.moduleSpecifier)
    ) {
      specifiers.push(node.moduleSpecifier.text);
    }
    ts.forEachChild(node, visit);
  }
  visit(source);
  return specifiers;
}

function dynamicImportTargets(path: string): Set<string> {
  const targets = new Set<string>();
  function visit(node: ts.Node): void {
    if (
      ts.isCallExpression(node)
      && node.expression.kind === ts.SyntaxKind.ImportKeyword
      && node.arguments.length === 1
      && ts.isStringLiteralLike(node.arguments[0]!)
    ) {
      const target = resolveSourcePath(path, node.arguments[0]!.text);
      if (target !== null) targets.add(target);
    }
    ts.forEachChild(node, visit);
  }
  visit(parseSource(path));
  return targets;
}

function exportedLazyNames(path: string): Set<string> {
  const names = new Set<string>();
  for (const statement of parseSource(path).statements) {
    if (!ts.isVariableStatement(statement)
      || !statement.modifiers?.some((modifier) => modifier.kind === ts.SyntaxKind.ExportKeyword)) continue;
    for (const declaration of statement.declarationList.declarations) {
      if (ts.isIdentifier(declaration.name) && declaration.name.text.startsWith("Lazy")) {
        names.add(declaration.name.text);
      }
    }
  }
  return names;
}

function localLazyNames(path: string, lazyNames: Set<string>): Set<string> {
  const source = parseSource(path);
  const aliases = new Set<string>();
  for (const statement of source.statements) {
    if (!ts.isImportDeclaration(statement)
      || !ts.isStringLiteralLike(statement.moduleSpecifier)
      || resolveSourcePath(path, statement.moduleSpecifier.text) !== "./components/lazySurfaces.ts") continue;
    const bindings = statement.importClause?.namedBindings;
    if (!bindings || !ts.isNamedImports(bindings)) continue;
    for (const element of bindings.elements) {
      const imported = element.propertyName?.text ?? element.name.text;
      if (lazyNames.has(imported)) aliases.add(element.name.text);
    }
  }

  let changed = true;
  while (changed) {
    changed = false;
    function visit(node: ts.Node): void {
      if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name)
        && node.initializer !== undefined && ts.isIdentifier(node.initializer)
        && aliases.has(node.initializer.text) && !aliases.has(node.name.text)) {
        aliases.add(node.name.text);
        changed = true;
      }
      ts.forEachChild(node, visit);
    }
    visit(source);
  }
  return aliases;
}

function jsxName(node: ts.JsxTagNameExpression): string | null {
  return ts.isIdentifier(node) ? node.text : null;
}

describe("browser layout check", () => {
  it("keeps every lazy surface out of the app entry's static import graph", () => {
    const entry = "./main.tsx";
    const lazyModules = new Set([
      ...dynamicImportTargets("./components/lazySurfaces.ts"),
      "./components/palette/MoePalette.tsx",
    ]);
    const parents = new Map<string, string | null>([[entry, null]]);
    const pending = [entry];

    for (let position = 0; position < pending.length; position += 1) {
      const current = pending[position]!;
      for (const specifier of staticModuleSpecifiers(parseSource(current))) {
        const imported = resolveSourcePath(current, specifier);
        if (imported === null || parents.has(imported)) continue;
        parents.set(imported, current);
        pending.push(imported);
      }
    }

    const chains = Array.from(lazyModules)
      .filter((path) => parents.has(path))
      .map((path) => {
        const chain = [path];
        let parent = parents.get(path);
        while (parent !== null && parent !== undefined) {
          chain.unshift(parent);
          parent = parents.get(parent);
        }
        return chain.join(" -> ");
      });
    expect(chains).toEqual([]);
  });

  it("wraps every lazy component use in LazySurface", () => {
    const lazyNames = exportedLazyNames("./components/lazySurfaces.ts");
    const failures: string[] = [];

    for (const path of Object.keys(sourceModules)) {
      if (!path.endsWith(".tsx")) continue;
      const localNames = localLazyNames(path, lazyNames);
      function visit(node: ts.Node, surfaceDepth: number): void {
        let insideSurface = surfaceDepth;
        if (ts.isJsxElement(node)) {
          const tag = jsxName(node.openingElement.tagName);
          if (tag === "LazySurface") insideSurface += 1;
          if (tag !== null && localNames.has(tag) && surfaceDepth === 0) {
            failures.push(path + ": <" + tag + "> is outside <LazySurface>");
          }
        } else if (ts.isJsxSelfClosingElement(node)) {
          const tag = jsxName(node.tagName);
          if (tag !== null && localNames.has(tag) && surfaceDepth === 0) {
            failures.push(path + ": <" + tag + " /> is outside <LazySurface>");
          }
        }
        ts.forEachChild(node, (child) => visit(child, insideSurface));
      }
      visit(parseSource(path), 0);
    }

    expect(failures).toEqual([]);
  });

  it("does not namespace-import lazySurfaces", () => {
    const namespaces: string[] = [];
    for (const path of Object.keys(sourceModules)) {
      const source = parseSource(path);
      for (const statement of source.statements) {
        if (!ts.isImportDeclaration(statement)
          || !ts.isStringLiteralLike(statement.moduleSpecifier)
          || resolveSourcePath(path, statement.moduleSpecifier.text) !== "./components/lazySurfaces.ts") continue;
        const bindings = statement.importClause?.namedBindings;
        if (bindings !== undefined && ts.isNamespaceImport(bindings)) {
          namespaces.push(path + ": namespace import from lazySurfaces");
        }
      }
    }
    expect(namespaces).toEqual([]);
  });

  it("pins @playwright/test exactly as a dev dependency", () => {
    expect(packageData.dependencies["@playwright/test"]).toBeUndefined();
    expect(packageData.devDependencies["@playwright/test"]).toMatch(/^\d+\.\d+\.\d+$/);
    expect(
      Object.keys({ ...packageData.dependencies, ...packageData.devDependencies })
        .filter((name) => name === "playwright" || name.startsWith("@playwright/")),
    ).toEqual(["@playwright/test"]);
  });

  it("runs only Chromium through its own script", () => {
    expect(packageData.scripts["e2e:layout"]).toBe("playwright test --project=chromium");
    const devices = [...playwrightConfigSource.matchAll(/devices\["([^"]+)"\]/g)].map((match) => match[1]);
    expect(devices).toEqual(["Desktop Chrome"]);
    expect(playwrightConfigSource).not.toMatch(/firefox|webkit|safari/i);
  });

  it("warms the dev server by loading the app once before the tests and pre-bundles the icon package at start", () => {
    expect(playwrightConfigSource).toMatch(/globalSetup:\s*"\.\/e2e\/warmup\.ts"/);
    expect(viteConfig.optimizeDeps?.include).toContain("@tabler/icons-react");
    const warmup = warmupSource.replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, "");
    expect(warmup).toMatch(/export\s+default\s+async\s+function\s+\w+\(config:\s*FullConfig\)/);
    expect(warmup).toMatch(/await\s+page\.goto\(\s*baseURL\b/);
    expect(warmup).toMatch(
      /await\s+page\.getByRole\(\s*"heading",\s*\{\s*name:\s*"Waifu Studio"\s*\}\s*\)\.waitFor\(/,
    );
  });

  it("keeps Playwright specs out of vitest", () => {
    expect(viteConfig.test?.exclude).toContain("e2e/**");
    expect(viteConfig.test?.exclude).toContain("**/node_modules/**");
  });
});
