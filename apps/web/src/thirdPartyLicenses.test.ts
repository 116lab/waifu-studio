import { describe, expect, it } from "vitest";
import dockerfile from "../Dockerfile?raw";
import lock from "../package-lock.json";
import packageJson from "../package.json";
import { collectLicenses, renderLicenses, type PackageFiles } from "../scripts/notices.mjs";

// The packages bundled into the production build, as docs/THIRD_PARTY_NOTICES.md lists them.
const BUNDLED = [
  "@floating-ui/core",
  "@floating-ui/dom",
  "@floating-ui/react",
  "@floating-ui/react-dom",
  "@floating-ui/utils",
  "@mantine/core",
  "@mantine/hooks",
  "@tabler/icons-react",
  "clsx",
  "get-nonce",
  "react",
  "react-dom",
  "react-number-format",
  "react-remove-scroll",
  "react-remove-scroll-bar",
  "react-style-singleton",
  "scheduler",
  "tslib",
  "use-callback-ref",
  "use-sidecar",
];

const lockedPackages = lock.packages as Record<string, { version: string; dev?: boolean }>;

// A made-up node_modules held in memory: one locked package, its package.json and its other files.
function fixture(
  manifest: Record<string, unknown>,
  otherFiles: Record<string, string> = {},
  lockedVersion = "1.0.0",
): PackageFiles {
  const directory = "/fixture/node_modules/pkg";
  const contents: Record<string, string> = {
    "/fixture/package-lock.json": JSON.stringify({
      packages: { "": {}, "node_modules/pkg": { version: lockedVersion } },
    }),
    [`${directory}/package.json`]: JSON.stringify({ name: "pkg", version: "1.0.0", ...manifest }),
    ...Object.fromEntries(Object.entries(otherFiles).map(([name, text]) => [`${directory}/${name}`, text])),
  };
  return {
    readFileSync: (path) => {
      const text = contents[path];
      if (text === undefined) throw new Error(`ENOENT ${path}`);
      return text;
    },
    readdirSync: (path) =>
      Object.keys(contents)
        .filter((file) => file.startsWith(`${path}/`) && !file.slice(path.length + 1).includes("/"))
        .map((file) => file.slice(path.length + 1)),
  };
}

describe("third-party licence texts", () => {
  it("lists every bundled package and every production package in the lock, each with licence text", () => {
    const packages = collectLicenses();
    const text = renderLicenses(packages);

    for (const name of BUNDLED) {
      const version = lockedPackages[`node_modules/${name}`]?.version;
      expect(version, name).toBeDefined();
      expect(text, name).toContain(`\n${name}@${version}\n`);
    }
    for (const [path, entry] of Object.entries(lockedPackages)) {
      if (path === "" || entry.dev) continue;
      const name = path.slice(path.lastIndexOf("node_modules/") + "node_modules/".length);
      expect(text, path).toContain(`\n${name}@${entry.version}\n`);
    }
    expect(packages.length).toBeGreaterThanOrEqual(BUNDLED.length);
    for (const licensed of packages) {
      expect(licensed.files.length, licensed.name).toBeGreaterThan(0);
      for (const { text: licenceText } of licensed.files) {
        expect(licenceText.length, licensed.name).toBeGreaterThan(200);
      }
    }
  });

  it("writes MIT with the declared author for a package that ships no licence file", () => {
    const text = renderLicenses(collectLicenses());
    const block = text.slice(text.indexOf("\nreact-remove-scroll-bar@"));
    expect(block.slice(0, block.indexOf("\n====="))).toContain(
      "Copyright (c) Anton Korzunov",
    );
  });

  it("fails the build for a package without a licence file unless it declares MIT with an author", () => {
    const noFile = (manifest: Record<string, unknown>) => collectLicenses("/fixture", fixture(manifest));

    expect(() => noFile({ license: "Apache-2.0", author: "Someone" })).toThrow(/pkg@1.0.0 has no licence file/);
    expect(() => noFile({ license: "MIT" })).toThrow(/pkg@1.0.0 has no licence file/);
    expect(() => noFile({ license: "MIT", author: "<nobody@example.test>" })).toThrow(/no licence file/);

    const [declared] = noFile({ license: "MIT", author: "Someone <someone@example.test>" });
    expect(declared.files[0].text).toContain("Copyright (c) Someone\n");

    const [shipped] = collectLicenses(
      "/fixture",
      fixture({ license: "Apache-2.0" }, { "LICENSE-APACHE": "Apache licence text", NOTICE: "not a licence" }),
    );
    expect(shipped.files).toEqual([{ file: "LICENSE-APACHE", text: "Apache licence text" }]);
  });

  it("fails the build when the installed package is not the locked version", () => {
    expect(() =>
      collectLicenses("/fixture", fixture({ license: "MIT" }, { LICENSE: "MIT text" }, "2.0.0")),
    ).toThrow(/pkg is 1.0.0 but package-lock.json says 2.0.0/);
  });

  it("runs the licence script after vite build, and the image copies dist whole", () => {
    const scripts = (packageJson as { scripts: Record<string, string> }).scripts;
    expect(scripts.build.indexOf("vite build")).toBeGreaterThan(-1);
    expect(scripts.build.endsWith("&& node scripts/notices.mjs")).toBe(true);
    expect(dockerfile).toContain("RUN npm run build");
    expect(dockerfile).toContain("COPY --from=build /app/dist/ /usr/share/nginx/html/");
  });
});
