import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";
import packageJson from "../package.json";
import indexHtml from "../index.html?raw";
import { rem } from "@mantine/core";
import mainSource from "./main.tsx?raw";
import { AppProviders, surfaceTokens, theme } from "./theme";
import themeCss from "./theme.css?raw";
import themeSource from "./theme.tsx?raw";

const scriptSources = import.meta.glob<string>("./**/*.{ts,tsx}", {
  query: "?raw",
  import: "default",
  eager: true,
});
const cssSources = import.meta.glob<string>("./**/*.css", {
  query: "?raw",
  import: "default",
  eager: true,
});

Object.defineProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT", {
  configurable: true,
  value: true,
});

let root: Root | undefined;
let container: HTMLDivElement | undefined;

// Renders the providers and returns the CSS variables Mantine injected, keyed by each rule's first selector.
async function renderedCssVariables(): Promise<Record<string, Record<string, string>>> {
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  await act(async () => {
    root?.render(createElement(AppProviders, null, createElement("div", null, "Token check")));
  });
  const blocks: Record<string, Record<string, string>> = {};
  const css = [...document.querySelectorAll("style[data-mantine-styles]")]
    .map((style) => style.textContent ?? "")
    .join("\n");
  for (const [, selector, body] of css.matchAll(/([^{}]+)\{([^}]*)\}/g)) {
    const declarations = (blocks[selector.split(",")[0].trim()] ??= {});
    for (const declaration of body.split(";")) {
      const separator = declaration.indexOf(":");
      if (separator > 0) declarations[declaration.slice(0, separator).trim()] = declaration.slice(separator + 1).trim();
    }
  }
  return blocks;
}

afterEach(async () => {
  if (root !== undefined) {
    await act(async () => {
      root?.unmount();
    });
  }
  root = undefined;
  container?.remove();
  container = undefined;
});

describe("dependencies", () => {
  it("mantine is pinned exactly and no other mantine package is used", () => {
    const packageData = packageJson as {
      dependencies: Record<string, string>;
      devDependencies: Record<string, string>;
    };

    expect(packageData.dependencies["@mantine/core"]).toBe("9.7.1");
    expect(packageData.dependencies["@mantine/hooks"]).toBe("9.7.1");
    const mantinePackages = [
      ...Object.keys(packageData.dependencies),
      ...Object.keys(packageData.devDependencies),
    ].filter((name) => name.startsWith("@mantine/"));
    expect(mantinePackages.sort()).toEqual(["@mantine/core", "@mantine/hooks"]);
  });

  it("tabler icons are pinned exactly and imported by name", () => {
    const packageData = packageJson as { dependencies: Record<string, string> };

    expect(packageData.dependencies["@tabler/icons-react"]).toMatch(/^\d+\.\d+\.\d+$/);
    const tablerImports = Object.entries(scriptSources).flatMap(([path, source]) =>
      [...source.matchAll(/import\s+([^;]*?)\s+from\s+["'](@tabler\/[^"']*)["']/g)].map(
        ([, clause, specifier]) => ({ path, clause, specifier }),
      ),
    );
    expect(tablerImports.length).toBeGreaterThan(0);
    for (const { path, clause, specifier } of tablerImports) {
      expect(specifier, path).toBe("@tabler/icons-react");
      expect(clause, path).toMatch(/^\{\s*Icon\w+(\s*,\s*Icon\w+)*\s*,?\s*\}$/);
    }
  });
});

describe("theme", () => {
  it("app providers render in Mantine's dark color scheme", async () => {
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);

    await act(async () => {
      root?.render(
        createElement(
          AppProviders,
          null,
          createElement("div", null, "Theme check"),
        ),
      );
    });

    expect(
      document.documentElement.getAttribute("data-mantine-color-scheme"),
    ).toBe("dark");
  });

  it("sets dark text, anchor, violet and yellow outline, and error tokens for readable contrast", async () => {
    const variables = await renderedCssVariables();
    const dark = variables[':root[data-mantine-color-scheme="dark"]'] ?? {};

    expect({
      dimmed: dark["--mantine-color-dimmed"],
      anchor: dark["--mantine-color-anchor"],
      violetOutline: dark["--mantine-color-violet-outline"],
      yellowOutline: dark["--mantine-color-yellow-outline"],
      error: dark["--mantine-color-error"],
    }).toEqual({
      dimmed: "#a8a8a8",
      anchor: "#bca5ff",
      violetOutline: "#bca5ff",
      yellowOutline: "#ffe066",
      error: "#ff8080",
    });
    expect(themeSource).not.toContain("--mantine-color-violet-light-color");
  });

  it("uses the touch query for 36 px form, drawer, queue and viewer controls", () => {
    const layout = cssSources["./components/layout.css"] ?? "";
    const generate = cssSources["./components/generate-panel.css"] ?? "";
    const viewer = cssSources["./components/gallery-image-viewer.css"] ?? "";
    const touchQuery = /@media[^{}]*\(hover:\s*none\)[^{}]*\(pointer:\s*coarse\)/;

    expect(layout).toMatch(touchQuery);
    expect(layout).toMatch(/\.mantine-Drawer-close[\s\S]*?min-height:\s*36px/);
    expect(layout).toMatch(/\.studio-queue-popover \.mantine-Button-root[\s\S]*?min-height:\s*36px/);
    expect(generate).toMatch(touchQuery);
    expect(themeCss).toMatch(touchQuery);
    expect(themeCss).toMatch(/\.ws-touch-targets \.mantine-Button-root[\s\S]*?min-height:\s*36px/);
    expect(viewer).toMatch(touchQuery);
    expect(viewer).toMatch(/\.gallery-viewer__actions \.mantine-Button-root[\s\S]*?min-height:\s*36px/);
  });

  it("has one touch query, below 48em, without hover or on a coarse pointer, and no 28em rule left", () => {
    const one = "@media (max-width: 47.999em), (hover: none), (pointer: coarse) {";
    for (const path of ["./theme.css", "./components/layout.css", "./components/generate-panel.css", "./components/gallery-area.css", "./components/retouch/ExtendDialog.css", "./components/retouch/MaskEditor.css"]) {
      expect(cssSources[path], path).toContain(one);
    }
    for (const [path, css] of Object.entries(cssSources)) expect(css, path).not.toMatch(/max-width:\s*28em/);
    // The surfaces that were measured short carry the shared class, and nothing carries the form's old name.
    for (const path of [
      "./components/GeneratePanel.tsx", "./components/character/CharacterDrawer.tsx", "./components/tags/TagGroupSelector.tsx", "./components/tags/TagGroupCategoriesModal.tsx",
      "./components/tags/TagGroupMoveDialog.tsx", "./components/ReverseTagsDrawer.tsx", "./components/retouch/ExtendDialog.tsx", "./components/retouch/MaskEditor.tsx",
      "./components/ModelsPanel.tsx", "./components/GalleryImageViewer.tsx", "./components/galleryNotices.tsx",
    ]) expect(scriptSources[path], path).toContain("ws-touch-targets");
    for (const [path, source] of [...Object.entries(scriptSources), ...Object.entries(cssSources)]) {
      if (!path.endsWith("theme.test.ts")) expect(source, path).not.toContain("generate-panel__touch-targets");
    }
  });

  it("clamps a narrow tile's controls no lower than 32 px and gives the phone column switch 36 px choices", () => {
    const gallery = cssSources["./components/gallery-area.css"] ?? "";
    expect(gallery).toContain("--gallery-tile-control: clamp(32px, (100cqw - 13px) / 2, 36px);");
    expect(gallery).toMatch(/\.gallery-toolbar-columns\.mantine-SegmentedControl-root \.mantine-SegmentedControl-label[\s\S]*?min-height:\s*36px/);
  });

  it("uses a system font stack with Traditional Chinese fonts in order before sans-serif", () => {
    const families = (theme.fontFamily ?? "").split(",").map((family) => family.trim());
    const chinese = ['"PingFang TC"', '"Microsoft JhengHei"', '"Noto Sans CJK TC"', '"Noto Sans TC"'];

    expect(families[0]).toBe("system-ui");
    expect(families.filter((family) => chinese.includes(family))).toEqual(chinese);
    expect(families.indexOf(chinese[0])).toBeGreaterThan(families.indexOf("system-ui"));
    expect(families.at(-1)).toBe("sans-serif");
    expect(theme.headings?.fontFamily).toBe(theme.fontFamily);
  });

  it("sets the body line height token to 1.6", async () => {
    const variables = await renderedCssVariables();

    expect(variables[":root"]?.["--mantine-line-height"]).toBe("1.6");
    expect(variables[":root"]?.["--mantine-line-height-md"]).toBe("1.6");
  });

  it("loads no font from an external URL", () => {
    expect(cssSources["./theme.css"]).toContain("--ws-surface-page");
    expect(scriptSources["./main.tsx"]).toContain("AppProviders");
    const fontLoading = /@font-face|@import\s+url|\bFontFace\b/i;
    const externalFontUrl = /(https?:)?\/\/[^\s"'`)]*(font|\.woff2?\b|\.ttf\b|\.otf\b|\.eot\b)/i;
    for (const [path, source] of [["../index.html", indexHtml], ...Object.entries(cssSources)]) {
      expect(source, path).not.toMatch(/(https?:)?\/\/[a-z0-9.-]+\.[a-z]{2,}/i);
      expect(source, path).not.toMatch(fontLoading);
    }
    // Test files are left out: they name these patterns, and they are not served.
    for (const [path, source] of Object.entries(scriptSources).filter(([path]) => !/\.test\.tsx?$/.test(path))) {
      expect(source, path).not.toMatch(externalFontUrl);
      expect(source, path).not.toMatch(fontLoading);
    }
  });

  it("uses no web-font package and no external stylesheet", () => {
    const packageData = packageJson as {
      dependencies: Record<string, string>;
      devDependencies: Record<string, string>;
    };
    const fontPackage = /font|^typeface-/i;
    const packages = [...Object.keys(packageData.dependencies), ...Object.keys(packageData.devDependencies)];
    expect(packages.filter((name) => fontPackage.test(name))).toEqual([]);

    // Bare specifiers name packages; relative paths name the app's own files.
    const packageImports = (source: string) =>
      [...source.matchAll(/(?:\bfrom\s+|\bimport\s*\(?\s*|@import\s+(?:url\(\s*)?)["']([^"']+)["']/g)]
        .map(([, specifier]) => specifier)
        .filter((specifier) => !specifier.startsWith(".") && !specifier.startsWith("/"));
    const appScripts = Object.entries(scriptSources).filter(([path]) => !/\.test\.tsx?$/.test(path));
    for (const [path, source] of [...appScripts, ...Object.entries(cssSources)]) {
      expect(packageImports(source).filter((specifier) => fontPackage.test(specifier)), path).toEqual([]);
    }

    const externalHref = /\bhref\s*=\s*["']?(https?:)?\/\//i;
    const stylesheetLinks = [...indexHtml.matchAll(/<link\b[^>]*>/gi)]
      .map(([tag]) => tag)
      .filter((tag) => /\bstylesheet\b/i.test(tag));
    expect(stylesheetLinks.filter((tag) => externalHref.test(tag))).toEqual([]);
    const externalImport = /@import\s+(url\(\s*)?["']?(https?:)?\/\//i;
    for (const [path, source] of [["../index.html", indexHtml], ...Object.entries(cssSources)]) {
      expect(source, path).not.toMatch(externalImport);
    }
    for (const [path, source] of appScripts) {
      expect(source, path).not.toMatch(/(https?:)?\/\/[^\s"'`)]*\.css\b/i);
    }
  });

  it("declares the spacing, radius, font size and line height scales", () => {
    expect(theme.spacing).toEqual({ xs: rem(10), sm: rem(12), md: rem(16), lg: rem(20), xl: rem(32) });
    expect(theme.radius).toEqual({ xs: rem(2), sm: rem(4), md: rem(8), lg: rem(16), xl: rem(32) });
    expect(theme.fontSizes).toEqual({ xs: rem(12), sm: rem(14), md: rem(16), lg: rem(18), xl: rem(20) });
    expect(theme.lineHeights).toEqual({ xs: "1.4", sm: "1.5", md: "1.6", lg: "1.65", xl: "1.7" });
  });

  it("exposes page, surface and raised surface tokens and paints the body with the page token", async () => {
    const variables = await renderedCssVariables();
    const dark = variables[':root[data-mantine-color-scheme="dark"]'] ?? {};

    expect([surfaceTokens.page, surfaceTokens.surface, surfaceTokens.raised]).toEqual([
      "--ws-surface-page",
      "--ws-surface",
      "--ws-surface-raised",
    ]);
    expect([dark["--ws-surface-page"], dark["--ws-surface"], dark["--ws-surface-raised"]]).toEqual([
      "var(--mantine-color-dark-7)",
      "var(--mantine-color-dark-6)",
      "var(--mantine-color-dark-5)",
    ]);
    expect(themeCss).toMatch(/body\s*\{[^}]*background-color:\s*var\(--ws-surface-page\)/);
    const imports = [...themeSource.matchAll(/^import\s+["']([^"']+)["'];/gm)].map(([, path]) => path);
    expect(imports).toEqual(["@mantine/core/styles.css", "./theme.css"]);
  });

  it("main.tsx renders the app inside AppProviders", () => {
    const sourceWithoutComments = mainSource.replace(
      /\/\*[\s\S]*?\*\/|\/\/.*$/gm,
      "",
    );
    expect(sourceWithoutComments).toMatch(
      /import\s+\{\s*AppProviders\s*\}\s+from\s+["']\.\/theme["']/,
    );
    expect(sourceWithoutComments).toMatch(
      /<AppProviders>\s*<App\s*\/>\s*<\/AppProviders>/,
    );
  });
});
