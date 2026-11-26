// Writes dist/THIRD_PARTY_LICENSES.txt: the licence texts of the web package's production
// dependencies, read from the installed packages. The minified bundle carries no copyright
// notices, so the notices travel beside it. The list comes from package-lock.json (every package
// not marked dev), which includes every package bundled into the build.
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const LICENSE_FILE = /^(?:licen[cs]e|copying)(?:[-._].*)?$/i;

const MIT_TEXT = `Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.`;

function authorName(author) {
  const text = typeof author === "string" ? author : author?.name;
  return typeof text === "string" ? text.replace(/\s*[<(].*$/, "").trim() : "";
}

const packageRoot = join(dirname(fileURLToPath(import.meta.url)), "..");

// `files` is a seam for tests: they read a made-up node_modules from memory.
export function collectLicenses(root = packageRoot, files = { readFileSync, readdirSync }) {
  const lock = JSON.parse(files.readFileSync(join(root, "package-lock.json"), "utf8"));
  const packages = [];
  for (const [path, entry] of Object.entries(lock.packages)) {
    if (path === "" || entry.dev || entry.link) continue;
    const name = path.slice(path.lastIndexOf("node_modules/") + "node_modules/".length);
    const directory = join(root, path);
    const manifest = JSON.parse(files.readFileSync(join(directory, "package.json"), "utf8"));
    if (manifest.version !== entry.version) {
      throw new Error(`${path} is ${manifest.version} but package-lock.json says ${entry.version}`);
    }
    const licenseFiles = files
      .readdirSync(directory)
      .filter((file) => LICENSE_FILE.test(file))
      .sort()
      .map((file) => ({ file, text: files.readFileSync(join(directory, file), "utf8").trim() }))
      .filter(({ text }) => text !== "");
    const license = entry.license ?? manifest.license;
    if (licenseFiles.length === 0) {
      // A package that declares MIT but ships no file: write MIT with the author as holder.
      const holder = authorName(manifest.author);
      if (license !== "MIT" || holder === "") {
        throw new Error(`${name}@${entry.version} has no licence file and no MIT declaration with an author`);
      }
      licenseFiles.push({
        file: "(declared in package.json; the package ships no licence file)",
        text: `MIT License\n\nCopyright (c) ${holder}\n\n${MIT_TEXT}`,
      });
    }
    packages.push({ name, version: entry.version, license, files: licenseFiles });
  }
  return packages.sort((a, b) => a.name.localeCompare(b.name) || a.version.localeCompare(b.version));
}

export function renderLicenses(packages) {
  const rule = "=".repeat(78);
  const blocks = packages.map(({ name, version, license, files }) =>
    [
      rule,
      `${name}@${version}`,
      `License: ${license}`,
      ...files.flatMap(({ file, text }) => ["", `--- ${file} ---`, text]),
    ].join("\n"),
  );
  return [
    "Third-party licences",
    "",
    "The scripts in this directory are minified and carry no copyright notices of their own.",
    "They contain code from the npm packages listed below, which are the web package's",
    "production dependencies. Each entry gives the package's own licence text. Waifu Studio's",
    "own source is not covered by this file.",
    "",
    ...blocks.flatMap((block) => [block, ""]),
  ].join("\n");
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const packages = collectLicenses();
  writeFileSync(join(packageRoot, "dist", "THIRD_PARTY_LICENSES.txt"), renderLicenses(packages));
  console.log(`THIRD_PARTY_LICENSES.txt lists ${packages.length} packages`);
}
