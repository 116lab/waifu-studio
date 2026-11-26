import { expect, test, type Page } from "@playwright/test";
import { mockApi, openAllJobs } from "./fixtures";

test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

type Rect = { left: number; right: number; top: number; bottom: number };
type Frame = { pageWidth: number; open: boolean; list: Rect | null; position: string | null };

async function sampleFrames(page: Page, count: number): Promise<Frame[]> {
  return page.evaluate((frames) => new Promise<Frame[]>((resolve) => {
    const samples: Frame[] = [];
    const step = () => {
      const input = document.activeElement as HTMLInputElement | null;
      const listbox = input?.getAttribute("aria-controls")
        ? document.getElementById(input.getAttribute("aria-controls")!)
        : null;
      const dropdown = listbox?.closest<HTMLElement>(".mantine-Popover-dropdown") ?? null;
      const shown = dropdown !== null && getComputedStyle(dropdown).display !== "none"
        && listbox!.getClientRects().length > 0 && listbox!.getBoundingClientRect().width > 0;
      const bounds = shown ? listbox!.getBoundingClientRect() : null;
      samples.push({
        pageWidth: document.documentElement.scrollWidth,
        open: shown,
        list: bounds === null ? null : { left: bounds.left, right: bounds.right, top: bounds.top, bottom: bounds.bottom },
        position: shown ? getComputedStyle(dropdown!).position : null,
      });
      if (samples.length < frames) requestAnimationFrame(step);
      else resolve(samples);
    };
    requestAnimationFrame(step);
  }), count);
}

for (const [name, label] of [["preset", "Default preset (optional)"], ["album", "Bound album (optional)"]] as const) {
  test(`phone character ${name} list stays fixed and visible over animation frames`, async ({ page, baseURL }) => {
    if (baseURL === undefined) throw new Error("The Playwright config must set baseURL");
    const unmocked = await mockApi(page, new URL(baseURL).origin);
    await page.goto("/");
    await openAllJobs(page);
    await expect(page.getByRole("heading", { name: "Waifu Studio" })).toBeVisible();
    await page.waitForLoadState("networkidle");

    await page.getByTestId("open-create-drawer").tap();
    const create = page.getByRole("dialog", { name: "Create image" });
    await expect(create).toBeVisible();
    await create.getByTestId("btn-open-character-drawer").tap();
    const characterDrawer = page.locator('[data-testid="character-drawer"] [role="dialog"]');
    await expect(characterDrawer).toBeVisible();
    await characterDrawer.getByTestId("btn-edit-character-character-1").tap();
    const editor = page.getByRole("dialog", { name: "Edit character card" });
    await expect(editor).toBeVisible();
    await expect(editor.getByTestId("moe-palette")).toBeVisible();

    const field = editor.getByRole("combobox", { name: label });
    await field.scrollIntoViewIfNeeded();
    await field.tap();
    const frames = await sampleFrames(page, 90);
    await expect(field).toHaveAttribute("aria-expanded", "true");

    const firstOpen = frames.findIndex((frame) => frame.open);
    expect(firstOpen).toBeGreaterThanOrEqual(0);
    const problems = frames.flatMap((frame, index) => {
      if (index < firstOpen) return [];
      return [
        ...(frame.pageWidth > 390 ? [`frame ${index}: page width ${frame.pageWidth}`] : []),
        ...(!frame.open ? [`frame ${index}: list hidden`] : []),
        ...(frame.position !== "fixed" ? [`frame ${index}: dropdown position ${frame.position}`] : []),
        ...(frame.list !== null && (frame.list.left < -0.5 || frame.list.right > 390.5)
          ? [`frame ${index}: list x ${frame.list.left}–${frame.list.right}`]
          : []),
      ];
    });
    expect(problems).toEqual([]);

    await page.keyboard.press("Escape");
    await expect(field).toHaveAttribute("aria-expanded", "false");
    expect(unmocked).toEqual([]);
  });
}
