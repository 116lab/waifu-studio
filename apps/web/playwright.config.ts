import { defineConfig, devices } from "@playwright/test";

// The web package has no Node type definitions; the config only reads environment variables.
declare const process: { env: Record<string, string | undefined> };

// WAIFU_E2E_PORT lets a run pick another port when the default is taken.
const portSetting = process.env.WAIFU_E2E_PORT ?? "5199";
if (!/^\d+$/.test(portSetting)) {
  throw new Error(`WAIFU_E2E_PORT must be a port number, got ${JSON.stringify(portSetting)}`);
}
const port = Number(portSetting);
const previewOutput = process.env.WAIFU_E2E_PREVIEW_DIR;
if (previewOutput !== undefined && !/^[a-zA-Z0-9_./-]+$/.test(previewOutput)) {
  throw new Error(`WAIFU_E2E_PREVIEW_DIR must be a simple path, got ${JSON.stringify(previewOutput)}`);
}

export default defineConfig({
  testDir: "./e2e",
  globalSetup: "./e2e/warmup.ts",
  outputDir: "./test-results",
  fullyParallel: true,
  forbidOnly: true,
  retries: 0,
  reporter: [["list"]],
  use: {
    baseURL: `http://127.0.0.1:${port}`,
    trace: "off",
  },
  projects: [
    {
      name: "chromium",
      use: { ...devices["Desktop Chrome"] },
    },
  ],
  webServer: {
    command: previewOutput === undefined
      ? `npx vite --host 127.0.0.1 --port ${port} --strictPort`
      : `npx vite preview --host 127.0.0.1 --port ${port} --strictPort --outDir ${previewOutput}`,
    url: `http://127.0.0.1:${port}`,
    // The api client must call the dev server's own paths, where every request is mocked.
    env: { VITE_API_BASE: "" },
    reuseExistingServer: false,
    timeout: 60_000,
    stdout: "ignore",
    stderr: "pipe",
  },
});
