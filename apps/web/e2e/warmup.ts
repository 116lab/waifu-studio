import { chromium, type FullConfig } from "@playwright/test";
import { mockApi } from "./fixtures";

// The first page load after a cold start waits for Vite to pre-bundle the dependencies,
// which can outlast a test's timeout. One load here, with its own longer wait, warms the
// dev server before the parallel tests begin.
export default async function warmUp(config: FullConfig): Promise<void> {
  const baseURL = config.projects[0]?.use.baseURL;
  if (baseURL === undefined) throw new Error("The Playwright config must set baseURL");
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    await mockApi(page, new URL(baseURL).origin);
    await page.goto(baseURL, { timeout: 180_000 });
    await page.getByRole("heading", { name: "Waifu Studio" }).waitFor({ timeout: 180_000 });
    await page.waitForLoadState("networkidle", { timeout: 180_000 });
  } finally {
    await browser.close();
  }
}
