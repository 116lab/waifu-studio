import { expect, test, type CDPSession, type Locator, type Page } from "@playwright/test";
import { finishedJobs, mockApi, networkSettled, trashedJobs, openAllJobs, openTrash } from "./fixtures";

interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

const desktop = { width: 1440, height: 900 };
const phone = { width: 390, height: 844 };
const OPEN = "done-24 succeeded, anime · 1girl, smile, view details";
// The newest job's image is wide and tall: at 1440×900 it fits by its width, and at 1:1 it runs
// past the canvas on every side.
const WIDE = { width: 2400, height: 1600 };
const wideImage =
  `<svg xmlns="http://www.w3.org/2000/svg" width="${WIDE.width}" height="${WIDE.height}">` +
  '<rect width="100%" height="100%" fill="#777"/><rect width="40" height="100%" fill="#c33"/></svg>';

let unmocked: string[] = [];

test.beforeEach(async ({ page, baseURL }) => {
  if (baseURL === undefined) throw new Error("The Playwright config must set baseURL");
  unmocked = await mockApi(page, new URL(baseURL).origin, { finished: finishedJobs(24), trashed: trashedJobs(3) });
  // Registered after the fixtures' route, so it answers first.
  await page.route("**/jobs/done-24/images/0", (route) => route.fulfill({ status: 200, contentType: "image/svg+xml", body: wideImage }));
  await page.goto("/");
  await openAllJobs(page);
  await expect(page.getByRole("heading", { name: "Waifu Studio" })).toBeVisible();
  await networkSettled(page);
});

test.afterEach(() => {
  expect(unmocked, "every request is a dev server asset or has a fixture").toEqual([]);
});

async function box(locator: Locator): Promise<Box> {
  const value = await locator.boundingBox();
  if (value === null) throw new Error("not rendered");
  return value;
}

function viewerParts(page: Page) {
  const viewer = page.getByRole("dialog", { name: "Image viewer" });
  return {
    viewer,
    canvas: viewer.getByRole("group", { name: "Image canvas" }),
    image: viewer.locator("img.gallery-viewer__picture"),
    header: viewer.locator(".gallery-viewer__header"),
    // The zoom button: the first of the header's buttons after the favorite heart.
    toggle: viewer.locator(".gallery-viewer__actions button:not(.gallery-viewer__favorite)").first(),
  };
}

/** The zoom the canvas is described with, such as “Zoom 39%”. */
async function zoomText(canvas: Locator): Promise<string> {
  return canvas.evaluate((element) => document.getElementById(element.getAttribute("aria-describedby") ?? "")?.textContent ?? "");
}

async function focusedName(page: Page): Promise<string | null> {
  return page.evaluate(() => document.activeElement?.getAttribute("aria-label") ?? document.activeElement?.textContent ?? null);
}

test.describe("the image viewer with a mouse at 1440x900", () => {
  test.use({ viewport: desktop });

  test("the wheel zooms about the pointer, 1:1 reaches the image's left edge, a double-click toggles and a resize returns to fit", async ({ page }) => {
    await page.getByRole("button", { name: OPEN, exact: true }).click();
    const { canvas, image, toggle } = viewerParts(page);
    await expect(image).toBeVisible();
    const canvasBox = await box(canvas);
    const fit = await box(image);
    // At fit the whole image lies inside the canvas.
    expect(fit.x).toBeGreaterThanOrEqual(canvasBox.x - 0.5);
    expect(fit.x + fit.width).toBeLessThanOrEqual(canvasBox.x + canvasBox.width + 0.5);
    expect(fit.y).toBeGreaterThanOrEqual(canvasBox.y - 0.5);
    expect(fit.y + fit.height).toBeLessThanOrEqual(canvasBox.y + canvasBox.height + 0.5);
    await expect(toggle).toHaveText("100%");
    expect(await zoomText(canvas)).toBe(`Zoom ${Math.round((fit.width / WIDE.width) * 100)}%`);

    // Three wheel notches up, 30% across and halfway down the image: that image point stays under the pointer.
    const pointer = { x: fit.x + fit.width * 0.3, y: fit.y + fit.height * 0.5 };
    await page.mouse.move(pointer.x, pointer.y);
    for (let notch = 0; notch < 3; notch += 1) await page.mouse.wheel(0, -100);
    await expect(toggle).toHaveText("Fit");
    await expect.poll(async () => (await box(image)).width).toBeCloseTo(fit.width * Math.exp(0.6), 0);
    const zoomed = await box(image);
    expect((pointer.x - zoomed.x) / zoomed.width).toBeCloseTo(0.3, 2);
    expect((pointer.y - zoomed.y) / zoomed.height).toBeCloseTo(0.5, 2);
    expect(await page.evaluate(() => window.scrollY)).toBe(0);

    // A trackpad pinch arrives as a wheel with Ctrl held: the image zooms about the pointer, at the
    // pinch's own rate, and the browser does not zoom the page.
    await page.keyboard.press("0");
    await expect(toggle).toHaveText("100%");
    const pageZoom = await page.evaluate(() => [window.devicePixelRatio, window.visualViewport?.scale ?? 1, window.innerWidth]);
    await page.keyboard.down("Control");
    await page.mouse.wheel(0, -50);
    await page.keyboard.up("Control");
    await expect.poll(async () => (await box(image)).width).toBeCloseTo(fit.width * Math.exp(0.5), 0);
    const pinched = await box(image);
    expect((pointer.x - pinched.x) / pinched.width).toBeCloseTo(0.3, 2);
    expect(await page.evaluate(() => [window.devicePixelRatio, window.visualViewport?.scale ?? 1, window.innerWidth])).toEqual(pageZoom);

    // 1:1 shows natural pixels, and a drag to the right reaches the image's left edge, which a
    // centred overflow box used to clip.
    await page.keyboard.press("0");
    await expect(toggle).toHaveText("100%");
    await toggle.click();
    await expect(toggle).toHaveText("Fit");
    await expect.poll(async () => (await box(image)).width).toBeCloseTo(WIDE.width, 0);
    expect(await zoomText(canvas)).toBe("Zoom 100%");
    const centre = { x: canvasBox.x + canvasBox.width / 2, y: canvasBox.y + canvasBox.height / 2 };
    for (let drag = 0; drag < 4; drag += 1) {
      await page.mouse.move(centre.x, centre.y);
      await page.mouse.down();
      await page.mouse.move(centre.x + 400, centre.y + 300, { steps: 8 });
      await page.mouse.up();
    }
    const left = await box(image);
    expect(left.x).toBeCloseTo(canvasBox.x, 0);
    expect(left.y).toBeCloseTo(canvasBox.y, 0);
    // The red strip at the image's left edge is what lies at the canvas's left edge.
    expect(await page.evaluate(({ x, y }) => document.elementFromPoint(x, y)?.classList.contains("gallery-viewer__picture"), { x: canvasBox.x + 2, y: centre.y })).toBe(true);
    // Its right edge can be reached too, and no further.
    for (let drag = 0; drag < 6; drag += 1) {
      await page.mouse.move(centre.x, centre.y);
      await page.mouse.down();
      await page.mouse.move(centre.x - 400, centre.y - 300, { steps: 8 });
      await page.mouse.up();
    }
    const right = await box(image);
    expect(right.x + right.width).toBeCloseTo(canvasBox.x + canvasBox.width, 0);
    expect(right.y + right.height).toBeCloseTo(canvasBox.y + canvasBox.height, 0);
    // A mouse drag never changes the image.
    await expect(page.getByText("1 / 24", { exact: true })).toBeVisible();

    // A double-click goes back to fit, and another goes to 1:1 with the clicked point at the centre.
    await page.mouse.dblclick(centre.x, centre.y);
    await expect(toggle).toHaveText("100%");
    await expect.poll(async () => (await box(image)).width).toBeCloseTo(fit.width, 0);
    const target = { x: fit.x + fit.width * 0.5, y: fit.y + fit.height * 0.5 };
    await page.mouse.dblclick(target.x, target.y);
    await expect.poll(async () => (await box(image)).width).toBeCloseTo(WIDE.width, 0);
    const actual = await box(image);
    expect((centre.x - actual.x) / actual.width).toBeCloseTo(0.5, 2);
    expect((centre.y - actual.y) / actual.height).toBeCloseTo(0.5, 2);

    // A resize of the window goes back to fit, the whole image inside the new canvas.
    await page.setViewportSize({ width: 1280, height: 800 });
    await expect(toggle).toHaveText("100%");
    const resizedCanvas = await box(canvas);
    const resized = await box(image);
    expect(resized.width).toBeLessThanOrEqual(resizedCanvas.width + 0.5);
    expect(resized.height).toBeLessThanOrEqual(resizedCanvas.height + 0.5);
    expect(resized.x).toBeGreaterThanOrEqual(resizedCanvas.x - 0.5);
  });

  test("by keyboard, + and - zoom, arrows pan when zoomed and change the image at fit, and closing gives focus back to the tile", async ({ page }) => {
    const tile = page.getByRole("button", { name: OPEN, exact: true });
    await tile.focus();
    await page.keyboard.press("Enter");
    const { viewer, image, toggle } = viewerParts(page);
    await expect(image).toBeVisible();
    // The viewer's content takes focus as it opens, so its keys act at once.
    await expect(viewer.getByLabel("Image viewer content")).toBeFocused();
    const fit = await box(image);
    await page.keyboard.press("+");
    await page.keyboard.press("+");
    await expect(toggle).toHaveText("Fit");
    await expect.poll(async () => (await box(image)).width).toBeCloseTo(fit.width * 1.5625, 0);
    const zoomed = await box(image);
    await page.keyboard.press("ArrowLeft");
    await expect.poll(async () => (await box(image)).x).toBeCloseTo(zoomed.x + 64, 0);
    await expect(viewer.getByText("1 / 24", { exact: true })).toBeVisible();
    await page.keyboard.press("-");
    await page.keyboard.press("-");
    await expect(toggle).toHaveText("100%");
    await page.keyboard.press("ArrowRight");
    await expect(viewer.getByText("2 / 24", { exact: true })).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(viewer).toBeHidden();
    await expect.poll(() => focusedName(page)).toBe(OPEN);
  });
});

/** Sends raw touch events: every finger moves from its start to its end in `steps` moves. */
async function touchGesture(cdp: CDPSession, fingers: { from: { x: number; y: number }; to: { x: number; y: number } }[], steps = 10): Promise<void> {
  const at = (step: number) => fingers.map(({ from, to }, id) => ({ id, x: from.x + ((to.x - from.x) * step) / steps, y: from.y + ((to.y - from.y) * step) / steps }));
  await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: at(0) });
  for (let step = 1; step <= steps; step += 1) await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: at(step) });
  await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
}

test.describe("the image viewer by touch at 390x844", () => {
  test.use({ viewport: phone, hasTouch: true });

  test("a sideways swipe changes the image at fit, a pinch zooms, a zoomed swipe pans, a double tap returns to fit, and Close gives focus back", async ({ page }) => {
    await page.getByRole("button", { name: "done-23 succeeded, anime · 1girl, smile, view details", exact: true }).tap();
    const { viewer, canvas, image, toggle } = viewerParts(page);
    await expect(image).toBeVisible();
    await expect(viewer.getByText("2 / 24", { exact: true })).toBeVisible();
    const cdp = await page.context().newCDPSession(page);
    const canvasBox = await box(canvas);
    const mid = { x: canvasBox.x + canvasBox.width / 2, y: canvasBox.y + canvasBox.height / 2 };
    const swipe = (dx: number, dy = 0) => touchGesture(cdp, [{ from: { x: mid.x - dx / 2, y: mid.y - dy / 2 }, to: { x: mid.x + dx / 2, y: mid.y + dy / 2 } }]);

    await swipe(-160);
    await expect(viewer.getByText("3 / 24", { exact: true })).toBeVisible();
    await swipe(160);
    await expect(viewer.getByText("2 / 24", { exact: true })).toBeVisible();
    await swipe(160, 10);
    await expect(viewer.getByText("1 / 24", { exact: true })).toBeVisible();
    // A short swipe, a steep one and a vertical one change nothing.
    await expect(image).toBeVisible();
    await swipe(-40);
    await swipe(-120, 90);
    await swipe(0, -300);
    await page.waitForTimeout(200);
    await expect(viewer.getByText("1 / 24", { exact: true })).toBeVisible();
    await expect(toggle).toHaveText("100%");

    // Two fingers moving apart zoom about their midpoint; the image stays.
    const fit = await box(image);
    await touchGesture(cdp, [
      { from: { x: mid.x - 40, y: mid.y }, to: { x: mid.x - 100, y: mid.y } },
      { from: { x: mid.x + 40, y: mid.y }, to: { x: mid.x + 100, y: mid.y } },
    ]);
    await expect(toggle).toHaveText("Fit");
    const pinched = await box(image);
    expect(pinched.width / fit.width).toBeCloseTo(2.5, 1);
    expect((mid.x - pinched.x) / pinched.width).toBeCloseTo((mid.x - fit.x) / fit.width, 2);
    await expect(viewer.getByText("1 / 24", { exact: true })).toBeVisible();

    // Zoomed, a swipe pans the image and keeps it.
    await swipe(-160);
    await expect.poll(async () => (await box(image)).x).toBeLessThan(pinched.x - 100);
    await expect(viewer.getByText("1 / 24", { exact: true })).toBeVisible();

    // A double tap goes back to fit.
    await page.touchscreen.tap(mid.x, mid.y);
    await page.touchscreen.tap(mid.x, mid.y);
    await expect(toggle).toHaveText("100%");
    await expect.poll(async () => (await box(image)).width).toBeCloseTo(fit.width, 0);
    await cdp.detach();

    // The page did not scroll or zoom with the gestures.
    expect(await page.evaluate(() => [window.scrollX, window.scrollY, window.visualViewport?.scale ?? 1])).toEqual([0, 0, 1]);

    const close = viewer.locator(".gallery-viewer__actions").getByRole("button", { name: "Close", exact: true });
    await close.tap();
    await expect(viewer).toBeHidden();
    await expect.poll(() => focusedName(page)).toBe("done-23 succeeded, anime · 1girl, smile, view details");
  });
});

for (const viewport of [phone, { width: 768, height: 1024 }, { width: 1024, height: 768 }]) {
  test.describe(`the image viewer's header at ${viewport.width}x${viewport.height}`, () => {
    test.use({ viewport });

    test("keeps its counter, job and buttons on at most two rows, none overlapping, cut off or outside the viewport", async ({ page }) => {
      await page.getByRole("button", { name: OPEN, exact: true }).click();
      const { header, toggle } = viewerParts(page);
      await expect(toggle).toBeVisible();
      for (const zoomed of [false, true]) {
        if (zoomed) {
          await toggle.click();
          await expect(toggle).toHaveText("Fit");
        }
        const parts = [
          header.locator(".gallery-viewer__position > *").nth(0),
          header.locator(".gallery-viewer__position > *").nth(1),
          ...(await header.locator(".gallery-viewer__actions button").all()),
        ];
        // The counter, the job, and the favorite heart, zoom, Info, Shortcuts and Close.
        expect(parts).toHaveLength(7);
        const boxes: Box[] = [];
        for (const part of parts) {
          const partBox = await box(part);
          expect(partBox.x).toBeGreaterThanOrEqual(0);
          expect(partBox.x + partBox.width).toBeLessThanOrEqual(viewport.width);
          boxes.push(partBox);
        }
        // No two parts overlap.
        for (let a = 0; a < boxes.length; a += 1) {
          for (let b = a + 1; b < boxes.length; b += 1) {
            const [p, q] = [boxes[a]!, boxes[b]!];
            const overlap = p.x < q.x + q.width - 0.5 && q.x < p.x + p.width - 0.5 && p.y < q.y + q.height - 0.5 && q.y < p.y + p.height - 0.5;
            expect(overlap, `${JSON.stringify(p)} and ${JSON.stringify(q)}`).toBe(false);
          }
        }
        // Parts whose centres lie within 12 px of each other share a row.
        const centres = boxes.map(({ y, height }) => y + height / 2).sort((a, b) => a - b);
        const rows = centres.filter((centre, index) => index === 0 || centre - centres[index - 1]! > 12);
        expect(rows.length, JSON.stringify(centres)).toBeLessThanOrEqual(2);
        // No button's label is cut, and the counter and the job show whole at these sizes.
        const cut = await header.evaluate((element) => Array.from(element.querySelectorAll<HTMLElement>(".mantine-Button-label, .gallery-viewer__position > *"))
          .filter((label) => label.scrollWidth > label.clientWidth + 1).map((label) => label.textContent));
        expect(cut).toEqual([]);
      }
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(viewport.width);
    });
  });
}

test.describe("the image viewer's Delete permanently confirmation in Trash at 1440x900", () => {
  test.use({ viewport: desktop });

  test("Escape closes the confirmation alone, with focus back on Delete permanently…, and sends nothing", async ({ page }) => {
    const deletes: string[] = [];
    page.on("request", (request) => { if (request.method() === "DELETE") deletes.push(request.url()); });
    await openTrash(page);
    await page.getByRole("button", { name: /^trashed-2 succeeded, anime · 1girl, smile, deleted in \d+ days?, view details$/ }).click();
    const { viewer } = viewerParts(page);
    await expect(viewer.getByText("Job trashed-2", { exact: true })).toBeVisible();
    const opener = viewer.getByRole("button", { name: "Delete permanently…", exact: true });
    await opener.click();
    const confirmation = page.getByRole("dialog", { name: "Delete 1 job permanently?" });
    await expect(confirmation.getByRole("button", { name: "Delete 1 permanently" })).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(confirmation).toBeHidden();
    await expect(viewer).toBeVisible();
    await expect(viewer.getByText("Job trashed-2", { exact: true })).toBeVisible();
    await expect(opener).toBeFocused();
    // With the confirmation gone, Escape closes the viewer.
    await page.keyboard.press("Escape");
    await expect(viewer).toBeHidden();
    expect(deletes).toEqual([]);
  });
});

test.describe("the image viewer's shortcuts by keyboard alone at 1440x900", () => {
  test.use({ viewport: desktop });

  test("? shows the shortcuts and Escape closes them alone, A focuses an album chip that keeps focus as Space files the image, Delete moves the job to the trash and its Undo inside the viewer brings it back by keyboard, R still acts, and in Trash Delete asks first", async ({ page }) => {
    const sent: string[] = [];
    page.on("request", (request) => { if (request.method() !== "GET") sent.push(`${request.method()} ${new URL(request.url()).pathname}`); });
    await page.route("**/jobs/done-24/trash", (route) => route.fulfill({ status: 200, json: { ...finishedJobs(24)[0], trashed_at: "2026-11-05T00:00:00Z" } }));
    // Undo restores through the batch route, the job's result answering as its own restore would.
    await page.route("**/jobs/batch", (route) => route.fulfill({ status: 200, json: { results: [{ id: "done-24", status: "ok", job: finishedJobs(24)[0] }] } }));
    // The album request takes a moment, as a real one does, so the chip is seen unavailable while it runs.
    await page.route("**/albums/album-1/items/done-24/0", async (route) => {
      await new Promise((resolve) => setTimeout(resolve, 400));
      await route.fulfill({ status: 204 });
    });
    const tile = page.getByRole("button", { name: OPEN, exact: true });
    await tile.focus();
    await page.keyboard.press("Enter");
    const { viewer, image } = viewerParts(page);
    const content = viewer.getByLabel("Image viewer content");
    await expect(image).toBeVisible();
    await expect(content).toBeFocused();

    await page.keyboard.press("?");
    const panel = page.getByRole("dialog", { name: "Keyboard shortcuts" });
    await expect(panel).toBeVisible();
    await expect(panel.locator(".gallery-viewer__shortcut")).toHaveCount(14);
    await expect(panel.getByText("Move to trash", { exact: true })).toBeVisible();
    // A viewer key in the panel does nothing to the viewer behind it.
    await page.keyboard.press("ArrowRight");
    await page.keyboard.press("Delete");
    await page.keyboard.press("Escape");
    await expect(panel).toBeHidden();
    await expect(viewer).toBeVisible();
    await expect(viewer.getByText("1 / 24", { exact: true })).toBeVisible();
    await expect(content).toBeFocused();

    await page.keyboard.press("a");
    const chip = viewer.getByRole("checkbox", { name: "Favourites for image 1" });
    await expect(chip).toBeFocused();
    // On the chip Delete is the chip's, and does nothing.
    await page.keyboard.press("Delete");
    await expect(viewer.getByText("Job done-24", { exact: true })).toBeVisible();
    // Space files the image; the chip keeps focus while the request runs and after it.
    await page.keyboard.press("Space");
    await expect(chip).toHaveAttribute("aria-disabled", "true");
    await expect(chip).toBeFocused();
    await expect(chip).not.toHaveAttribute("aria-disabled", "true");
    await expect(chip).toBeChecked();
    await expect(chip).toBeFocused();
    // Tab moves on to Download, a link, where Delete is the viewer's again.
    await page.keyboard.press("Tab");
    await expect(viewer.getByRole("link", { name: "Download" })).toBeFocused();
    await page.keyboard.press("Delete");
    await expect(viewer.getByText("Job done-23", { exact: true })).toBeVisible();
    await expect(viewer.getByText("1 / 23", { exact: true })).toBeVisible();
    // Undo shows inside the viewer, where the keyboard reaches it.
    const undo = viewer.locator(".undo-toast").filter({ hasText: "1 job moved to the trash" }).getByRole("button", { name: "Undo" });
    for (let step = 0; step < 30 && !(await undo.evaluate((element) => element === document.activeElement)); step += 1) await page.keyboard.press("Shift+Tab");
    await expect(undo).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(undo).toBeHidden();
    await expect(viewer.getByText("2 / 24", { exact: true })).toBeVisible();
    await expect(viewer.getByText("Job done-23", { exact: true })).toBeVisible();
    await expect(content).toBeFocused();
    await page.keyboard.press("ArrowLeft");
    await expect(viewer.getByText("Job done-24", { exact: true })).toBeVisible();
    expect(sent).toEqual(["PUT /albums/album-1/items/done-24/0", "POST /jobs/done-24/trash", "POST /jobs/batch"]);
    // R still acts: it reuses the settings and closes the viewer.
    await page.keyboard.press("r");
    await expect(viewer).toBeHidden();

    // In Trash, Delete opens the confirmation and sends nothing.
    // Trash is in the menu beside the tabs: the keyboard opens the menu and chooses its item.
    await page.locator(".gallery-view-more").focus();
    await page.keyboard.press("Enter");
    const trash = page.locator(".gallery-view-menu").getByRole("menuitem", { name: "Trash (3)" });
    await trash.focus();
    await page.keyboard.press("Enter");
    const trashed = page.getByRole("button", { name: /^trashed-2 succeeded, anime · 1girl, smile, deleted in \d+ days?, view details$/ });
    await trashed.focus();
    await page.keyboard.press("Enter");
    await expect(viewer.getByText("Job trashed-2", { exact: true })).toBeVisible();
    await expect(content).toBeFocused();
    await page.keyboard.press("Delete");
    const confirmation = page.getByRole("dialog", { name: "Delete 1 job permanently?" });
    await expect(confirmation.getByRole("button", { name: "Delete 1 permanently" })).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(confirmation).toBeHidden();
    await expect(viewer.getByText("Job trashed-2", { exact: true })).toBeVisible();
    expect(sent).toEqual(["PUT /albums/album-1/items/done-24/0", "POST /jobs/done-24/trash", "POST /jobs/batch"]);
  });
});

test.describe("the image viewer's shortcuts panel at 390x844", () => {
  test.use({ viewport: phone, hasTouch: true });

  test("opens from the header's Shortcuts button and fits the screen, every row whole", async ({ page }) => {
    await page.getByRole("button", { name: OPEN, exact: true }).tap();
    const { viewer, header } = viewerParts(page);
    const button = header.getByRole("button", { name: "Shortcuts", exact: true });
    const buttonBox = await box(button);
    expect(buttonBox.x).toBeGreaterThanOrEqual(0);
    expect(buttonBox.x + buttonBox.width).toBeLessThanOrEqual(phone.width);
    await button.tap();
    const panel = page.getByRole("dialog", { name: "Keyboard shortcuts" });
    await expect(panel).toBeVisible();
    const rows = await panel.locator(".gallery-viewer__shortcut").all();
    expect(rows).toHaveLength(14);
    for (const part of [panel, ...rows]) {
      const partBox = await box(part);
      expect(partBox.x).toBeGreaterThanOrEqual(0);
      expect(partBox.y).toBeGreaterThanOrEqual(0);
      expect(partBox.x + partBox.width).toBeLessThanOrEqual(phone.width);
      expect(partBox.y + partBox.height).toBeLessThanOrEqual(phone.height);
    }
    // No key or action is cut off, and nothing scrolls sideways.
    const cut = await panel.evaluate((element) => Array.from(element.querySelectorAll<HTMLElement>(".gallery-viewer__shortcut dt, .gallery-viewer__shortcut dd, kbd"))
      .filter((part) => part.scrollWidth > part.clientWidth + 1).map((part) => part.textContent));
    expect(cut).toEqual([]);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(phone.width);
    await panel.getByRole("button", { name: "Close" }).tap();
    await expect(panel).toBeHidden();
    await expect(viewer).toBeVisible();
  });
});

function expectSameBox(actual: Box, expected: Box): void {
  for (const key of ["x", "y", "width", "height"] as const) expect(actual[key], key).toBeCloseTo(expected[key], 0);
}

function overlaps(p: Box, q: Box): boolean {
  return p.x < q.x + q.width - 0.5 && q.x < p.x + p.width - 0.5 && p.y < q.y + q.height - 0.5 && q.y < p.y + p.height - 0.5;
}

for (const viewport of [desktop, phone]) {
  const touch = viewport === phone;
  test.describe(`the image viewer's Undo toast at ${viewport.width}x${viewport.height}`, () => {
    test.use({ viewport, hasTouch: touch });

    test("lies between Previous and Next above the canvas without moving the image, clear of the header and the sheet's handle, and its Undo brings the job back", async ({ page }) => {
      const sent: string[] = [];
      page.on("request", (request) => { if (request.method() !== "GET") sent.push(`${request.method()} ${new URL(request.url()).pathname}`); });
      // The move takes a moment, as a real one does, so the busy button is seen holding focus.
      await page.route("**/jobs/done-24/trash", async (route) => {
        await new Promise((resolve) => setTimeout(resolve, 400));
        await route.fulfill({ status: 200, json: { ...finishedJobs(24)[0], trashed_at: "2026-11-05T00:00:00Z" } });
      });
      // Undo restores through the batch route, the job's result answering as its own restore would.
      await page.route("**/jobs/batch", (route) => route.fulfill({ status: 200, json: { results: [{ id: "done-24", status: "ok", job: finishedJobs(24)[0] }] } }));
      const tile = page.getByRole("button", { name: OPEN, exact: true });
      if (touch) await tile.tap();
      else await tile.click();
      const { viewer, canvas, image, header } = viewerParts(page);
      await expect(image).toBeVisible();
      const before = await box(canvas);
      if (touch) {
        // The details are a collapsed sheet; the content has focus, so the key moves the job.
        await page.keyboard.press("Delete");
      } else {
        // Move to trash keeps focus while the move runs, and after it on the next job.
        const move = viewer.getByRole("button", { name: "Move to trash", exact: true });
        await move.focus();
        await page.keyboard.press("Enter");
        await expect(move).toHaveAttribute("aria-disabled", "true");
        await expect(move).toBeFocused();
        await expect(viewer.getByText("Job done-23", { exact: true })).toBeVisible();
        await expect(move).not.toHaveAttribute("aria-disabled", "true");
        await expect(move).toBeFocused();
      }
      await expect(viewer.getByText("Job done-23", { exact: true })).toBeVisible();
      const toast = viewer.locator(".undo-toast").filter({ hasText: "1 job moved to the trash" });
      await expect(toast).toBeVisible();
      expectSameBox(await box(canvas), before);
      const toastBox = await box(toast);
      const canvasBox = await box(canvas);
      // Between Previous and Next, above the canvas and clear of it.
      expect(toastBox.y + toastBox.height).toBeLessThanOrEqual(canvasBox.y);
      expect(overlaps(toastBox, canvasBox)).toBe(false);
      expect(overlaps(toastBox, await box(viewer.getByRole("button", { name: "Previous image" })))).toBe(false);
      expect(overlaps(toastBox, await box(viewer.getByRole("button", { name: "Next image" })))).toBe(false);
      expect(overlaps(toastBox, await box(header))).toBe(false);
      if (touch) expect(overlaps(toastBox, await box(viewer.locator(".gallery-viewer__handle")))).toBe(false);
      // No label in the toast is cut off.
      const cut = await toast.evaluate((element) => Array.from(element.querySelectorAll<HTMLElement>("p, .mantine-Button-label"))
        .filter((part) => part.scrollWidth > part.clientWidth + 1).map((part) => part.textContent));
      expect(cut).toEqual([]);
      const undo = toast.getByRole("button", { name: "Undo" });
      if (!touch) {
        // Escape in the toast neither closes the viewer nor dismisses the toast.
        await undo.focus();
        await page.keyboard.press("Escape");
        await expect(viewer).toBeVisible();
        await expect(toast).toBeVisible();
        await expect(undo).toBeFocused();
      }
      if (touch) await undo.tap();
      else await undo.click();
      await expect(toast).toBeHidden();
      await expect(viewer.getByText("2 / 24", { exact: true })).toBeVisible();
      expectSameBox(await box(canvas), before);
      expect(sent).toEqual(["POST /jobs/done-24/trash", "POST /jobs/batch"]);
    });
  });
}
