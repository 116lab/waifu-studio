import { expect, test, type Locator, type Page } from "@playwright/test";
import type { components } from "../src/api/schema";
import { mockApi, openAllJobs } from "./fixtures";

type Schemas = components["schemas"];

// Full-width digits typed and composed through a Chinese input method in the number fields, Width and Strength,
// which a number formatter guards (intent/web.md, the full-width digits item).

const preset: Schemas["PresetResponse"] = {
  name: "anime", workflow: "anime", model: "anime-model.safetensors", license: "Example licence",
  source_url: "https://example.test/anime", style_tags: [], negative_tags: [], rating: {},
  params: { steps: 28, cfg: 5, width: 832, height: 1216 },
  size: { width: { default: 832, min: 64, max: 2048 }, height: { default: 1216, min: 64, max: 2048 } },
  inpaint: null, default: true,
  variation: { seed: { default: 0, min: 0, max: 100 }, strength: { default: 0, min: 0, max: 1 } },
};
const CREATED: Schemas["Job"] = {
  id: "created", workflow: "anime", preset: "anime", contract_version: 1, inputs: {}, settings: null, state: "succeeded",
  images: [], error: null, created_at: "2026-11-25T00:00:00Z", updated_at: "2026-11-25T00:00:00Z", trashed_at: null, purge_at: null,
};

let unmocked: string[] = [];
let posted: Schemas["CreateJobRequest"][] = [];

test.use({ viewport: { width: 1440, height: 900 }, locale: "zh-TW" });

test.beforeEach(async ({ page, baseURL }) => {
  if (baseURL === undefined) throw new Error("The Playwright config must set baseURL");
  posted = [];
  unmocked = await mockApi(page, new URL(baseURL).origin, { presets: [preset] });
  await page.route("**/jobs", async (route) => {
    const request = route.request();
    if (request.method() !== "POST" || new URL(request.url()).pathname !== "/jobs") return route.fallback();
    posted.push(request.postDataJSON() as Schemas["CreateJobRequest"]);
    await route.fulfill({ status: 201, json: CREATED });
  });
  await page.goto("/");
  await openAllJobs(page);
  await expect(page.getByRole("heading", { name: "Waifu Studio" })).toBeVisible();
});

test.afterEach(() => {
  expect(unmocked, "every request is a dev server asset or has a fixture").toEqual([]);
});

/** An input method's composition, step by step, then its commit, through Chromium's own input method events. */
async function compose(page: Page, steps: string[], committed: string): Promise<void> {
  const cdp = await page.context().newCDPSession(page);
  for (const text of steps) await cdp.send("Input.imeSetComposition", { text, selectionStart: text.length, selectionEnd: text.length });
  await cdp.send("Input.insertText", { text: committed });
}

/** The field holding `value` with the caret at `caret`, put there by a click as a user does. */
async function startWith(field: Locator, value: string, caret: number): Promise<void> {
  await field.click();
  await field.fill(value);
  await field.evaluate((input: HTMLInputElement, at) => input.setSelectionRange(at, at), caret);
}

async function width(page: Page): Promise<Locator> {
  const form = page.locator("form.generate-panel__form");
  await form.getByTestId("toggle-custom-size").click();
  return form.getByTestId("size-width");
}

async function strength(page: Page): Promise<Locator> {
  const form = page.locator("form.generate-panel__form");
  await form.getByTestId("toggle-settings").click();
  return form.locator("#variation-strength");
}

/** Leaves the field, as a user does before Generate, and presses Generate. */
async function blurAndGenerate(page: Page): Promise<void> {
  await page.locator("#prompt").click();
  await page.locator('form.generate-panel__form .generate-panel__footer button[type="submit"]').click();
}

test("寬度: １０２４ composed into an empty field is 1024, kept on leaving it and posted", async ({ page }) => {
  const field = await width(page);
  await startWith(field, "", 0);
  await compose(page, ["１", "１０", "１０２", "１０２４"], "１０２４");
  await expect(field).toHaveValue("1024");
  await blurAndGenerate(page);
  await expect(field).toHaveValue("1024");
  await expect.poll(() => posted.length).toBe(1);
  expect(posted[0]?.inputs?.["width"]).toBe(1024);
});

test("寬度: ２ composed in the middle of 104 is 1024, with the caret after it, and posted", async ({ page }) => {
  const field = await width(page);
  await startWith(field, "104", 2);
  await compose(page, ["２"], "２");
  await expect(field).toHaveValue("1024");
  expect(await field.evaluate((input: HTMLInputElement) => input.selectionStart)).toBe(3);
  await blurAndGenerate(page);
  await expect.poll(() => posted.length).toBe(1);
  expect(posted[0]?.inputs?.["width"]).toBe(1024);
});

test("寬度: ５６ composed in the middle of 1024 reads as the same digits typed in ASCII do", async ({ page }) => {
  const field = await width(page);
  await startWith(field, "1024", 2);
  await compose(page, ["５", "５６"], "５６");
  await expect(field).toHaveValue("105624");
  await startWith(field, "1024", 2);
  await compose(page, ["5", "56"], "56");
  await expect(field).toHaveValue("105624");
});

for (const [typed, steps] of [["０.５", ["０", "０.", "０.５"]], ["０．５", ["０", "０．", "０．５"]]] as const) {
  test(`變體強度: ${typed} composed is 0.5, kept on leaving it and posted`, async ({ page }) => {
    const field = await strength(page);
    await startWith(field, "", 0);
    await compose(page, [...steps], typed);
    await expect(field).toHaveValue("0.5");
    await blurAndGenerate(page);
    await expect(field).toHaveValue("0.5");
    await expect.poll(() => posted.length).toBe(1);
    expect(posted[0]?.inputs?.["variation_strength"]).toBe(0.5);
  });
}

/** Composition steps an input method shows and never commits. */
async function composeOnly(page: Page, steps: string[]): Promise<void> {
  const cdp = await page.context().newCDPSession(page);
  for (const text of steps) await cdp.send("Input.imeSetComposition", { text, selectionStart: text.length, selectionEnd: text.length });
}

const generateButton = (page: Page) => page.locator('form.generate-panel__form .generate-panel__footer button[type="submit"]');

// A composition the formatter cut off and that the field is then left in is dropped: the field keeps what it shows,
// Generate sends that, and the focus goes where the user put it.

test("變體強度: ５ composed after 0.3 and the field left for 種子 keeps 0.3, and 123 typed goes to 種子", async ({ page }) => {
  const field = await strength(page);
  await startWith(field, "0.3", 3);
  await composeOnly(page, ["５"]);
  const seed = page.locator("#seed");
  await seed.click();
  await page.keyboard.type("123");
  await expect(seed).toHaveValue("123");
  await expect(seed).toBeFocused();
  await expect(field).toHaveValue("0.3");
});

test("變體強度: ５ composed after 0.3 and cut off by pressing Generate posts 0.3, what the field shows", async ({ page }) => {
  const field = await strength(page);
  await startWith(field, "0.3", 3);
  await composeOnly(page, ["５"]);
  await generateButton(page).click();
  await expect.poll(() => posted.length).toBe(1);
  expect(posted[0]?.inputs?.["variation_strength"]).toBe(0.3);
  await expect(field).toHaveValue("0.3");
  await expect(field).not.toBeFocused();
});

test("變體強度: a composition cancelled after 0.3, then Generate, posts 0.3", async ({ page }) => {
  const field = await strength(page);
  await startWith(field, "0.3", 3);
  await composeOnly(page, ["５", ""]);
  await generateButton(page).click();
  await expect.poll(() => posted.length).toBe(1);
  expect(posted[0]?.inputs?.["variation_strength"]).toBe(0.3);
});

for (const leave of ["a click elsewhere", "Tab"] as const) {
  test(`寬度: １,１０ composed after 832 and cut off by ${leave} keeps 832`, async ({ page }) => {
    const field = await width(page);
    await startWith(field, "832", 3);
    await composeOnly(page, ["１", "１０"]);
    if (leave === "Tab") await page.keyboard.press("Tab");
    else await page.locator("#prompt").click();
    await expect(field).not.toBeFocused();
    await expect(field).toHaveValue("832");
    await blurAndGenerate(page);
    await expect.poll(() => posted.length).toBe(1);
    expect(posted[0]?.inputs?.["width"]).toBe(832);
  });
}

/** A click at the very start of the field, which puts the caret before its first character. */
async function clickAtStart(field: Locator): Promise<void> {
  const box = await field.boundingBox();
  expect(box).not.toBeNull();
  await field.click({ position: { x: 1, y: box!.height / 2 } });
  expect(await field.evaluate((input: HTMLInputElement) => [input.selectionStart, input.selectionEnd])).toEqual([0, 0]);
}

test("寬度: a composition cancelled after 832, then a click at the start and １ composed and committed, gives 1832", async ({ page }) => {
  const field = await width(page);
  await startWith(field, "832", 3);
  await composeOnly(page, ["５", ""]);
  await expect(field).toHaveValue("832");
  await clickAtStart(field);
  await compose(page, ["１"], "１");
  await expect(field).toHaveValue("1832");
  expect(await field.evaluate((input: HTMLInputElement) => input.selectionStart)).toBe(1);
});

test("寬度: a composition cut off after 832 by leaving the field, then a click back at its start and １ composed, gives 1832", async ({ page }) => {
  const field = await width(page);
  await startWith(field, "832", 3);
  await composeOnly(page, ["５"]);
  await page.locator("#prompt").click();
  await clickAtStart(field);
  await compose(page, ["１"], "１");
  await expect(field).toHaveValue("1832");
  await blurAndGenerate(page);
  await expect.poll(() => posted.length).toBe(1);
  expect(posted[0]?.inputs?.["width"]).toBe(1832);
});

// A click inside the field while the formatter has kept the `.` of `０.` leaves the composition's start where it was,
// so the commit still replaces what the formatter left.

test("變體強度: ０, ０. composed, a click inside the field, then ０.５ composed and committed, posts 0.5", async ({ page }) => {
  const field = await strength(page);
  await startWith(field, "", 0);
  await composeOnly(page, ["０", "０."]);
  await field.click();
  await compose(page, ["０.５"], "０.５");
  await expect(field).toHaveValue("0.5");
  await blurAndGenerate(page);
  await expect.poll(() => posted.length).toBe(1);
  expect(posted[0]?.inputs?.["variation_strength"]).toBe(0.5);
});

test("變體強度: ０, ０., ０.５ composed, a click inside the field, then the commit, posts 0.5", async ({ page }) => {
  const field = await strength(page);
  await startWith(field, "", 0);
  await composeOnly(page, ["０", "０.", "０.５"]);
  await field.click();
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Input.insertText", { text: "０.５" });
  await expect(field).toHaveValue("0.5");
  await blurAndGenerate(page);
  await expect.poll(() => posted.length).toBe(1);
  expect(posted[0]?.inputs?.["variation_strength"]).toBe(0.5);
});

test("變體強度: after a composition cut off by leaving the field, 0.8 typed over all of it is 0.8", async ({ page }) => {
  const field = await strength(page);
  await startWith(field, "0.3", 3);
  await composeOnly(page, ["５"]);
  await page.locator("#prompt").click();
  await expect(field).toHaveValue("0.3");
  await field.click();
  await field.press("Control+a");
  await field.pressSequentially("0.8");
  await expect(field).toHaveValue("0.8");
  await blurAndGenerate(page);
  await expect.poll(() => posted.length).toBe(1);
  expect(posted[0]?.inputs?.["variation_strength"]).toBe(0.8);
});

test("變體強度: ０。５, with the ideographic full stop of Chinese punctuation, is 0.5 and posted", async ({ page }) => {
  const field = await strength(page);
  await startWith(field, "", 0);
  await page.keyboard.insertText("０。５");
  await expect(field).toHaveValue("0.5");
  await blurAndGenerate(page);
  await expect.poll(() => posted.length).toBe(1);
  expect(posted[0]?.inputs?.["variation_strength"]).toBe(0.5);
});

test("變體強度: ０．５ typed as committed text is 0.5 and posted", async ({ page }) => {
  const field = await strength(page);
  await startWith(field, "", 0);
  await page.keyboard.insertText("０．５");
  await expect(field).toHaveValue("0.5");
  await blurAndGenerate(page);
  await expect.poll(() => posted.length).toBe(1);
  expect(posted[0]?.inputs?.["variation_strength"]).toBe(0.5);
});
