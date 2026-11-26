import { expect, test, type Locator, type Page } from "@playwright/test";
import type { components } from "../src/api/schema";
import { mockApi, networkSettled, openAllJobs } from "./fixtures";

type Schemas = components["schemas"];

const CATEGORIES = ["composition", "lighting", "outfit", "pose", "scene", "quality"];
const LONG_KEY = "framing.an_extremely_long_module_key_without_any_spaces_to_check_wrapping_at_phone_width_v2";
const LONG_LABEL = "A very long readable label that keeps going well past the width of a phone screen to check wrapping";
const LONG_GROUP = "A long group label for framing modules that also has to wrap inside the option";

function promptModule(key: string, overrides: Partial<Schemas["PromptModuleResponse"]> = {}): Schemas["PromptModuleResponse"] {
  return {
    id: `pack:sd-xl-prompt:${key}`,
    name: key,
    label: "",
    group: key.split(".")[0]!,
    group_label: "",
    description: "",
    kind: "style",
    category: "composition",
    pick: "one",
    pack: "sd-xl-prompt",
    pack_title: "SD XL prompt",
    tags: ["close-up"],
    source: "pack",
    ...overrides,
  };
}

// About as many modules as the live packs hold, and one whose key, label and group label are long.
const MODULES: Schemas["PromptModuleResponse"][] = [
  ...Array.from({ length: 1200 }, (_, index) => promptModule(`set${index % 40}.item_${index}`, {
    name: `標題 ${index}`,
    label: `Look ${index}`,
    kind: index % 5 === 0 ? "negative" : "style",
    category: CATEGORIES[index % CATEGORIES.length]!,
    pick: index % 2 === 0 ? "one" : "many",
    tags: [`tag ${index}`],
  })),
  promptModule(LONG_KEY, { name: "特寫", label: LONG_LABEL, group_label: LONG_GROUP, category: "a custom category, 32 chars long" }),
];
const LONG_ID = `pack:sd-xl-prompt:${LONG_KEY}`;

const setups = [
  { name: "1440x900 with a mouse", use: { viewport: { width: 1440, height: 900 } }, touch: false },
  { name: "390x844 by touch", use: { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true }, touch: true },
];

let unmocked: string[] = [];

async function press(locator: Locator, touch: boolean): Promise<void> {
  if (touch) await locator.tap();
  else await locator.click();
}

async function openTags(page: Page, touch: boolean): Promise<Locator> {
  if (touch) {
    await press(page.getByTestId("open-create-drawer"), touch);
    await expect(page.getByRole("dialog", { name: "Create image" })).toBeVisible();
  }
  await press(page.getByTestId("btn-toggle-tag-groups"), touch);
  const drawer = page.getByRole("dialog", { name: "Tag groups" });
  await expect(drawer).toBeVisible();
  return drawer;
}

type Box = { left: number; right: number; top: number; bottom: number; width: number; height: number };

async function box(locator: Locator): Promise<Box> {
  return locator.evaluate((element) => {
    const { left, right, top, bottom, width, height } = element.getBoundingClientRect();
    return { left, right, top, bottom, width, height };
  });
}

/** Parts of the open dropdown that reach past it, and whether it or the page scrolls sideways. */
async function dropdownOverflow(listbox: Locator): Promise<string[]> {
  return listbox.evaluate((list) => {
    const dropdown = list.closest<HTMLElement>(".mantine-Combobox-dropdown") ?? list;
    const bounds = dropdown.getBoundingClientRect();
    const problems: string[] = [];
    if (bounds.left < -0.5 || bounds.right > window.innerWidth + 0.5 || bounds.top < -0.5 || bounds.bottom > window.innerHeight + 0.5) {
      problems.push(`dropdown leaves the viewport: x ${bounds.left}–${bounds.right}, y ${bounds.top}–${bounds.bottom}`);
    }
    for (const element of [dropdown, list]) {
      if (element.scrollWidth > element.clientWidth + 0.5) problems.push(`${element.className} scrolls sideways: ${element.scrollWidth} > ${element.clientWidth}`);
    }
    for (const part of Array.from(dropdown.querySelectorAll<HTMLElement>("[role=option], [role=option] *"))) {
      const partBox = part.getBoundingClientRect();
      if (partBox.width === 0 && partBox.height === 0) continue;
      if (partBox.left < bounds.left - 0.5 || partBox.right > bounds.right + 0.5) {
        problems.push(`"${(part.textContent ?? "").slice(0, 30)}" spans ${partBox.left}–${partBox.right} in ${bounds.left}–${bounds.right}`);
      }
    }
    // A word too long for its box spills out of it without widening it, so the text itself is measured.
    const walker = document.createTreeWalker(dropdown, NodeFilter.SHOW_TEXT);
    while (walker.nextNode()) {
      const range = document.createRange();
      range.selectNodeContents(walker.currentNode);
      const textBox = range.getBoundingClientRect();
      const option = walker.currentNode.parentElement?.closest<HTMLElement>("[role=option]");
      const limit = (option ?? dropdown).getBoundingClientRect();
      if (textBox.width > 0 && (textBox.left < limit.left - 0.5 || textBox.right > limit.right + 0.5)) {
        problems.push(`text "${(walker.currentNode.textContent ?? "").slice(0, 30)}" spans ${textBox.left}–${textBox.right} in ${limit.left}–${limit.right}`);
      }
    }
    if (document.documentElement.scrollWidth > window.innerWidth) problems.push(`page scrolls sideways: ${document.documentElement.scrollWidth}`);
    return problems;
  });
}

for (const setup of setups) {
  test.describe(`tag group search at ${setup.name}`, () => {
    test.use(setup.use);

    test.beforeEach(async ({ page, baseURL }) => {
      if (baseURL === undefined) throw new Error("The Playwright config must set baseURL");
      unmocked = await mockApi(page, new URL(baseURL).origin, { promptModules: MODULES });
      await page.goto("/");
      await openAllJobs(page);
      await expect(page.getByRole("heading", { name: "Waifu Studio" })).toBeVisible();
      await networkSettled(page);
    });

    test.afterEach(() => {
      expect(unmocked, "every request is a dev server asset or has a fixture").toEqual([]);
    });

    test("the search sits above the tabs and its dropdown and long options fit the viewport", async ({ page }, testInfo) => {
      const drawer = await openTags(page, setup.touch);
      const input = drawer.getByRole("combobox", { name: "Find by key or label" });
      await expect(input).toBeVisible();
      const body = drawer.locator(".mantine-Drawer-body");
      const inputBox = await box(input);
      const bodyBox = await box(body);
      const tabBox = await box(drawer.getByTestId("tag-group-tab-style"));
      expect(inputBox.left).toBeGreaterThanOrEqual(bodyBox.left - 0.5);
      expect(inputBox.right).toBeLessThanOrEqual(bodyBox.right + 0.5);
      expect(inputBox.right).toBeLessThanOrEqual(setup.use.viewport.width);
      expect(inputBox.bottom).toBeLessThanOrEqual(tabBox.top);
      expect(inputBox.height).toBeGreaterThanOrEqual(36);

      await press(input, setup.touch);
      await input.fill("look");
      const listbox = page.getByRole("listbox");
      await expect(listbox).toBeVisible();
      await expect(listbox.getByRole("option")).toHaveCount(50);
      await expect(page.getByTestId("tag-group-search-more")).toHaveText("Showing 50 of 1,200. Type more to narrow.");
      await expect(page.getByTestId("tag-group-search-more")).toBeInViewport();
      expect(await dropdownOverflow(listbox)).toEqual([]);

      await input.fill("extremely_long");
      const long = listbox.getByRole("option");
      await expect(long).toHaveCount(1);
      await expect(long).toHaveAttribute("title", `${LONG_LABEL}\n特寫\n${LONG_KEY}\n${LONG_GROUP}`);
      // The input names the option Enter would choose.
      await expect(input).toHaveAttribute("aria-activedescendant", (await long.getAttribute("id"))!);
      expect(await dropdownOverflow(listbox)).toEqual([]);
      const optionBox = await box(long);
      // The label, the key and the group each wrap, so the option is taller than two lines.
      expect(optionBox.height).toBeGreaterThan(60);
      await page.screenshot({ path: testInfo.outputPath(`tag-group-search-${setup.name.split(" ")[0]}.png`) });

      await press(long, setup.touch);
      await expect(input).toHaveValue("");
      await expect(input).toBeFocused();
      await expect(drawer.getByTestId(`selected-prompt-entry-${LONG_ID}`)).toBeVisible();
      await expect(drawer.getByTestId("tag-group-tab-style")).toHaveAttribute("aria-selected", "true");

      // A negative option keeps the Style tab and the query is ready for the next one.
      await input.fill("look 5");
      await expect(listbox.getByRole("option").first()).toContainText("Negative");
      await press(listbox.getByRole("option").first(), setup.touch);
      await expect(input).toHaveValue("");
      await expect(input).toBeFocused();
      await expect(drawer.getByTestId("tag-group-tab-style")).toHaveAttribute("aria-selected", "true");
      await expect(drawer.getByTestId("tag-group-tab-negative")).toHaveText("Negative (240) · 1 selected");
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(setup.use.viewport.width);
      expect(await body.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
    });
  });
}
