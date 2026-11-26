export interface LicenseFile {
  file: string;
  text: string;
}

export interface LicensedPackage {
  name: string;
  version: string;
  license: string;
  files: LicenseFile[];
}

export interface PackageFiles {
  readFileSync(path: string, encoding: "utf8"): string;
  readdirSync(path: string): string[];
}

export function collectLicenses(root?: string, files?: PackageFiles): LicensedPackage[];
export function renderLicenses(packages: LicensedPackage[]): string;
