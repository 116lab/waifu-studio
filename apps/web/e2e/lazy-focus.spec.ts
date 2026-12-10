import { expect, test } from "@playwright/test";
import { finishedJobs, mockApi, networkSettled, openAllJobs } from "./fixtures";

const inpaintPreset = {
  name: "anime",
  workflow: "anime",
  model: "anime-model.safetensors",
  license: "Example licence",
  source_url: "https://example.test/anime",
  style_tags: ["masterpiece", "best quality"],
  negative_tags: ["low quality"],
  rating: {},
  params: { steps: 28, cfg: 5, width: 832, height: 1216, sampler: "euler" },
  size: {
    width: { default: 832, min: 64, max: 2048 },
    height: { default: 1216, min: 64, max: 2048 },
  },
  inpaint: { workflow: "anime-inpaint", denoise: { default: 0.65, min: 0.2, max: 0.8 }, params: { steps: 28 } },
  default: true,
};

async function openApp(page: import("@playwright/test").Page, baseURL: string | undefined, viewport: { width: number; height: number }) {
  if (baseURL === undefined) throw new Error("The Playwright config must set baseURL");
  await page.setViewportSize(viewport);
  const unmocked = await mockApi(page, new URL(baseURL).origin, {
    createOpen: false,
    finished: finishedJobs(24),
  });
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "Waifu Studio" })).toBeVisible();
  await openAllJobs(page);
  await networkSettled(page);
  return unmocked;
}

async function openCreateForm(page: import("@playwright/test").Page): Promise<void> {
  const phoneCreate = page.getByTestId("open-create-drawer");
  if (await phoneCreate.isVisible()) await phoneCreate.click();
  else await page.getByTestId("open-create-panel").click();
  await expect(page.locator("form.generate-panel__form")).toBeVisible();
}

for (const viewport of [
  { width: 1440, height: 900 },
  { width: 390, height: 844 },
]) {
  test("the Character drawer returns focus on its first and second open at " + viewport.width + "px", async ({ page, baseURL }) => {
    const unmocked = await openApp(page, baseURL, viewport);
    await openCreateForm(page);
    const opener = page.getByTestId("btn-open-character-drawer");
    const drawer = page.getByRole("dialog").filter({ has: page.getByTestId("btn-create-character") });

    const closeMethods = viewport.width < 600 ? ["Close", "Close"] : ["Escape", "Close"];
    for (const closeBy of closeMethods) {
      await opener.click();
      await expect(drawer).toBeVisible();
      if (closeBy === "Escape") {
        await page.keyboard.press("Escape");
      } else {
        await drawer.locator(".mantine-Drawer-close").click();
      }
      await expect(drawer).toBeHidden();
      if (viewport.width < 600) await expect(page.locator("form.generate-panel__form")).toBeVisible();
      await expect(opener).toBeFocused();
    }
    expect(unmocked).toEqual([]);
  });
}

test("Extend returns focus on its first and second open after Escape and Cancel", async ({ page, baseURL }) => {
  if (baseURL === undefined) throw new Error("The Playwright config must set baseURL");
  await page.setViewportSize({ width: 1440, height: 900 });
  const unmocked = await mockApi(page, new URL(baseURL).origin, {
    createOpen: false,
    finished: finishedJobs(24),
  });
  await page.route(/\/presets(?:\?.*)?$/, (route) => route.fulfill({ json: [inpaintPreset] }));
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "Waifu Studio" })).toBeVisible();
  await openAllJobs(page);
  await networkSettled(page);
  await page.locator(".gallery-grid .gallery-tile-action").first().click();
  const viewer = page.getByRole("dialog", { name: "Image viewer" });
  await expect(viewer).toBeVisible();
  await viewer.getByRole("button", { name: /Retouch/ }).click();

  // The question has Paint mask focused; the editor it opens returns focus to the form's Paint mask button.
  const question = page.getByRole("dialog", { name: "How do you want to retouch this image?" });
  await expect(question.getByRole("button", { name: "Paint mask", exact: true })).toBeFocused();
  await question.getByRole("button", { name: "Paint mask", exact: true }).click();
  const maskEditor = page.getByRole("dialog", { name: "Paint mask" });
  await expect(maskEditor).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(maskEditor).toBeHidden();
  await expect(page.getByTestId("paint-mask")).toBeFocused();
  const opener = page.getByTestId("extend-image");
  await expect(opener).toBeEnabled();
  const dialog = page.getByRole("dialog", { name: "Extend image" });

  for (const closeBy of ["Escape", "Cancel", "Escape", "Cancel"]) {
    await opener.click();
    await expect(dialog).toBeVisible();
    if (closeBy === "Escape") await page.keyboard.press("Escape");
    else await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
    await expect(dialog).toBeHidden();
    await expect(opener).toBeFocused();
  }
  expect(unmocked).toEqual([]);
});

test("phone top-bar drawers return focus to More on their first and second open", async ({ page, baseURL }) => {
  const unmocked = await openApp(page, baseURL, { width: 390, height: 844 });
  await page.route("**/status", (route) => route.fulfill({ status: 503, json: { detail: "unavailable" } }));
  await page.route("**/models", (route) => route.fulfill({ json: { helper: "reachable", busy: false, models: [] } }));
  const more = page.getByRole("button", { name: "More", exact: true });

  for (const { menuItem, title } of [
    { menuItem: "System", title: "System status" },
    { menuItem: "Models", title: "Models" },
    { menuItem: "Reverse tags", title: "Reverse tags" },
  ]) {
    for (let open = 0; open < 2; open += 1) {
      await more.click();
      await page.getByRole("menuitem", { name: menuItem, exact: true }).click();
      const drawer = page.getByRole("dialog", { name: title });
      await expect(drawer).toBeVisible();
      await page.keyboard.press("Escape");
      await expect(drawer).toBeHidden();
      await expect(more).toBeFocused();
    }
  }
  expect(unmocked).toEqual([]);
});
