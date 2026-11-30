import react from "@vitejs/plugin-react";
import { configDefaults, defineConfig } from "vitest/config";

export default defineConfig({
  plugins: [react()],
  // Pre-bundled at server start: the icon package is large, so bundling it on the first request is slow.
  optimizeDeps: { include: ["@tabler/icons-react"] },
  server: {
    proxy: {
      "/health": {
        target: "http://127.0.0.1:8000",
        changeOrigin: true,
      },
      "/jobs": {
        target: "http://127.0.0.1:8000",
        changeOrigin: true,
      },
      "/albums": {
        target: "http://127.0.0.1:8000",
        changeOrigin: true,
      },
      "/favorites": {
        target: "http://127.0.0.1:8000",
        changeOrigin: true,
      },
      "/characters": {
        target: "http://127.0.0.1:8000",
        changeOrigin: true,
      },
      "/tag-groups": {
        target: "http://127.0.0.1:8000",
        changeOrigin: true,
      },
      "/presets": {
        target: "http://127.0.0.1:8000",
        changeOrigin: true,
      },
      "/prompt-modules": {
        target: "http://127.0.0.1:8000",
        changeOrigin: true,
      },
      "/tags/analyze": {
        target: "http://127.0.0.1:8000",
        changeOrigin: true,
      },
      "/status": {
        target: "http://127.0.0.1:8000",
        changeOrigin: true,
      },
      "/models": {
        target: "http://127.0.0.1:8000",
        changeOrigin: true,
      },
    },
  },
  test: {
    environment: "jsdom",
    // Every test runs in one fixed time zone, a day ahead of UTC for its first eight hours, so a
    // local day, such as a gallery section's, comes out the same on any machine.
    env: { TZ: "Asia/Taipei" },
    setupFiles: ["./src/test-setup.ts"],
    // Component tests that render a whole panel spend their time on CPU, not waiting, so their
    // run time grows with machine load: the slowest already use a large share of a 5-second
    // budget in a full run on an idle machine and pass it on a busy one. A test that overruns
    // keeps running into the next test.
    testTimeout: 20_000,
    // Stylesheets stay unprocessed in tests; a raw import still returns the file text so tests can read it.
    css: { include: [/\.css\?(?:.*&)?raw(?:&|$)/] },
    exclude: [...configDefaults.exclude, "e2e/**"],
  },
});
