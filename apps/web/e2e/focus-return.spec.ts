import { expect, test } from "@playwright/test";
import { mockApi, openAllJobs } from "./fixtures";

// Mantine returns focus to a surface's opener a moment after the surface has left the page, so these checks wait
// for it; a read taken in the same frame sees `body` and reported the focus as lost.
for (const run of [
  { name: "1440x900 with a mouse", viewport: { width: 1440, height: 900 }, touch: false },
  { name: "390x844 by touch", viewport: { width: 390, height: 844 }, touch: true },
]) {
  test.describe(`focus after leaving a Create surface at ${run.name}`, () => {
    test.use({ viewport: run.viewport, hasTouch: run.touch, isMobile: run.touch });

    test("returns to the control that opened the draft editor, the character drawer and the tag-group drawer", async ({ page, baseURL }) => {
      if (baseURL === undefined) throw new Error("The Playwright config must set baseURL");
      const unmocked = await mockApi(page, new URL(baseURL).origin);
      await page.goto("/");
      await openAllJobs(page);
      await expect(page.getByRole("heading", { name: "Waifu Studio" })).toBeVisible();
      await page.waitForLoadState("networkidle");
      const press = (locator: ReturnType<typeof page.locator>) => run.touch ? locator.tap() : locator.click();

      if (run.touch) await press(page.getByTestId("open-create-drawer"));
      const form = run.touch ? page.getByRole("dialog", { name: "Create image" }) : page;
      const add = form.getByTestId("btn-open-character-drawer");
      await press(add);
      const drawer = page.locator('[data-testid="character-drawer"] [role="dialog"]');
      await expect(drawer).toBeVisible();

      // Done on a draft added from the drawer.
      const addDraft = drawer.getByTestId("btn-add-draft-character");
      await press(addDraft);
      await press(page.getByTestId("btn-apply-draft"));
      await expect(page.getByTestId("btn-apply-draft")).toBeHidden();
      await expect(addDraft).toBeFocused();

      // Closing the character drawer.
      await press(drawer.getByRole("button", { name: "Close", exact: true }).first());
      await expect(drawer).toBeHidden();
      await expect(add).toBeFocused();

      // Done on a draft opened from its slot, with the drawer closed.
      const slot = form.getByTestId("character-draft-edit-A");
      await press(slot);
      await press(page.getByTestId("btn-apply-draft"));
      await expect(page.getByTestId("btn-apply-draft")).toBeHidden();
      await expect(slot).toBeFocused();

      // Closing the tag-group drawer.
      const tags = form.getByRole("button", { name: "Tag groups", exact: true });
      await press(tags);
      const tagsDrawer = page.getByRole("dialog").filter({ has: page.getByTestId("tag-group-selector") }).first();
      await expect(tagsDrawer).toBeVisible();
      await press(tagsDrawer.getByRole("button", { name: "Close", exact: true }).first());
      await expect(tagsDrawer).toBeHidden();
      await expect(tags).toBeFocused();
      expect(unmocked).toEqual([]);
    });
  });
}
