import { expect, test, type Locator, type Page } from "@playwright/test";
import { finishedJobs, mockApi, networkSettled, openAllJobs } from "./fixtures";

interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

// A job id as long as the header's first row can be made to carry: the row cuts it short.
const LONG_JOB = "0a1b2c3d-4e5f-6789-abcd-ef0123456789-long-job-identifier-with-extra-text";
const languages = [
  { locale: "en-US", name: "English", zoom: ["100%", "Fit"] },
  { locale: "zh-TW", name: "Traditional Chinese", zoom: ["100%", "符合視窗"] },
] as const;
const phones = [{ width: 320, height: 568 }, { width: 360, height: 640 }, { width: 390, height: 844 }];

let unmocked: string[] = [];

test.beforeEach(async ({ page, baseURL }) => {
  if (baseURL === undefined) throw new Error("The Playwright config must set baseURL");
  const finished = finishedJobs(24).map((job, index) => (index === 0 ? { ...job, id: LONG_JOB } : job));
  unmocked = await mockApi(page, new URL(baseURL).origin, { finished, trashed: [] });
  await page.goto("/");
  await openAllJobs(page);
  await expect(page.getByRole("heading", { name: "Waifu Studio" })).toBeVisible();
  await networkSettled(page);
});

test.afterEach(() => {
  expect(unmocked, "every request is a dev server asset or has a fixture").toEqual([]);
});

async function openViewer(page: Page) {
  await page.getByRole("button", { name: new RegExp(LONG_JOB) }).first().click();
  const viewer = page.locator(".gallery-viewer");
  await expect(viewer.locator(".gallery-viewer__header")).toBeVisible();
  return {
    header: viewer.locator(".gallery-viewer__header"),
    canvas: viewer.locator(".gallery-viewer__canvas"),
    // The favorite heart, zoom, Info, Shortcuts and Close, then the modal's own close button above them.
    buttons: viewer.locator(".gallery-viewer__actions button, .mantine-Modal-close"),
    zoom: viewer.locator(".gallery-viewer__zoom"),
    close: viewer.locator(".gallery-viewer__actions button").last(),
  };
}

async function box(locator: Locator): Promise<Box> {
  const value = await locator.boundingBox();
  if (value === null) throw new Error("not rendered");
  return value;
}

/** Every button's rect, rounded, and whether the element at its centre is the button. */
async function measure(buttons: Locator) {
  return buttons.evaluateAll((elements) => elements.map((element) => {
    const rect = element.getBoundingClientRect();
    const hit = document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2);
    return {
      name: element.getAttribute("aria-label") ?? element.textContent ?? "",
      x: Math.round(rect.x), y: Math.round(rect.y), width: Math.round(rect.width), height: Math.round(rect.height),
      pressable: hit !== null && element.contains(hit),
    };
  }));
}

/**
 * Draws the header's Chinese labels as a CJK font does, each glyph 1em wide: this machine has no
 * Chinese font and its fallback glyphs are about 0.6em, so a width that holds here could fail on a phone.
 * Each label gets the letter-spacing that brings its text to its glyphs' count in ems.
 */
async function drawCjkAsEm(header: Locator) {
  await header.evaluate((element) => {
    for (const label of Array.from(element.querySelectorAll<HTMLElement>(".mantine-Button-label"))) {
      const glyphs = Array.from(label.textContent ?? "").filter((glyph) => /[\u3000-\u9fff]/.test(glyph));
      if (glyphs.length === 0) continue;
      label.style.letterSpacing = "0px";
      const width = label.getBoundingClientRect().width;
      const cjkWidth = parseFloat(getComputedStyle(label).fontSize) * glyphs.length;
      const latinWidth = Array.from(label.textContent ?? "").length - glyphs.length;
      // Only labels that are all CJK glyphs are measured whole; a label with Latin text keeps its own.
      if (latinWidth === 0) label.style.letterSpacing = `${(cjkWidth - width) / glyphs.length}px`;
    }
  });
}

for (const { locale, name, zoom } of languages) {
  for (const viewport of phones) {
    test.describe(`the image viewer's header at ${viewport.width}x${viewport.height} in ${name}`, () => {
      test.use({ viewport, locale, hasTouch: true });

      test("keeps every control on screen and pressable at 36 px or more, on two rows that zooming does not change", async ({ page }) => {
        const { header, canvas, buttons, zoom: zoomButton, close: closeButton } = await openViewer(page);
        await expect(zoomButton).toHaveText(zoom[0]);
        // With a CJK font each Chinese glyph is 1em wide, wider than this machine's fallback.
        if (locale === "zh-TW") await drawCjkAsEm(header);
        const before = { header: await box(header), canvas: await box(canvas), zoom: (await box(zoomButton)).width };
        for (const zoomed of [false, true]) {
          if (zoomed) {
            await zoomButton.click();
            await expect(zoomButton).toHaveText(zoom[1]);
            if (locale === "zh-TW") await drawCjkAsEm(header);
          }
          const measured = await measure(buttons);
          // The favorite heart, zoom, Info, Shortcuts and Close, and the modal's close button.
          expect(measured).toHaveLength(6);
          for (const button of measured) {
            const where = JSON.stringify(button);
            expect(button.x, where).toBeGreaterThanOrEqual(0);
            expect(button.y, where).toBeGreaterThanOrEqual(0);
            expect(button.x + button.width, where).toBeLessThanOrEqual(viewport.width);
            expect(button.y + button.height, where).toBeLessThanOrEqual(viewport.height);
            expect(button.width, where).toBeGreaterThanOrEqual(36);
            expect(button.height, where).toBeGreaterThanOrEqual(36);
            expect(button.pressable, where).toBe(true);
          }
          // The five buttons lie on one row below the counter and the job, inside the header's own box.
          const headerBox = await box(header);
          const row = measured.filter((button) => button.y > headerBox.y);
          expect(row).toHaveLength(5);
          expect(new Set(row.map((button) => button.y)).size, JSON.stringify(measured)).toBe(1);
          for (const button of row) {
            expect(button.x, JSON.stringify(button)).toBeGreaterThanOrEqual(headerBox.x);
            expect(button.x + button.width, JSON.stringify(button)).toBeLessThanOrEqual(headerBox.x + headerBox.width);
          }
          // Two rows, 26 + 6 + 36 px, and a canvas that did not move or change size with the zoom label.
          expect(Math.abs(headerBox.height - 68)).toBeLessThan(1);
          expect(headerBox).toEqual(before.header);
          // The zoom button is as wide for either label, so a label never moves the buttons beside it onto another row.
          expect((await box(zoomButton)).width).toBe(before.zoom);
          expect(await box(canvas)).toEqual(before.canvas);
          expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(viewport.width);
          // The job's text is cut short on its own row, whole in its title.
          const job = header.locator(".gallery-viewer__position > *").nth(1);
          await expect(job).toHaveAttribute("title", LONG_JOB);
        }
        // Close is pressed where it lies.
        await closeButton.click();
        await expect(page.locator(".gallery-viewer")).toBeHidden();
      });
    });
  }
}

// From 48em the header is as it was: buttons at their mouse size, 30 px tall and 10 px apart with 14 px of
// padding, at the header's right edge, on the counter's row where it fits and on a row of their own where
// it does not. Only rules are held, no width or place measured in one machine's fonts.
const desktops = [
  { viewport: { width: 1440, height: 900 }, ownRow: false, headerHeight: 30 },
  { viewport: { width: 768, height: 1024 }, ownRow: true, headerHeight: 62 },
] as const;
for (const { locale, name } of languages) {
  for (const { viewport, ownRow, headerHeight } of desktops) {
    test.describe(`the image viewer's header at ${viewport.width}x${viewport.height} in ${name}`, () => {
      test.use({ viewport, locale });

      test("keeps the buttons' size, spacing and place it had", async ({ page }) => {
        const { header, buttons } = await openViewer(page);
        const headerBox = await box(header);
        expect(Math.abs(headerBox.height - headerHeight)).toBeLessThan(1);
        const measured = (await measure(buttons)).filter((button) => button.y >= headerBox.y - 1);
        expect(measured).toHaveLength(5);
        expect(measured.every((button) => button.pressable)).toBe(true);
        // Mouse size: 30 px tall, with the padding Mantine's xs button has.
        expect(measured.map((button) => button.height)).toEqual([30, 30, 30, 30, 30]);
        const style = await header.evaluate((element) => Array.from(element.querySelectorAll<HTMLElement>(".gallery-viewer__actions button"))
          .map((button) => [getComputedStyle(button).paddingLeft, getComputedStyle(button).paddingRight, getComputedStyle(button).minWidth].join(" ")));
        expect(style).toEqual(Array(5).fill("14px 14px auto"));
        // One row, 10 px apart, the last button at the header's right edge.
        expect(new Set(measured.map((button) => button.y)).size).toBe(1);
        const gaps = measured.slice(1).map((button, index) => button.x - (measured[index]!.x + measured[index]!.width));
        expect(gaps.every((gap) => Math.abs(gap - 10) <= 1), JSON.stringify(gaps)).toBe(true);
        const last = measured[4]!;
        expect(Math.abs(last.x + last.width - (headerBox.x + headerBox.width))).toBeLessThanOrEqual(1);
        // Beside the counter's row at 1440 px, below it, 6 px under, at 768 px.
        const counter = await box(header.locator(".gallery-viewer__position"));
        if (ownRow) {
          expect(Math.abs(last.y - (counter.y + counter.height + 6))).toBeLessThanOrEqual(1);
        } else {
          expect(Math.abs(last.y + last.height / 2 - (counter.y + counter.height / 2))).toBeLessThanOrEqual(1);
        }
      });
    });
  }
}
