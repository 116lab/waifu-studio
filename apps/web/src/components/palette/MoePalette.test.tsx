import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AppProviders } from "../../theme";
import { MoePalette, countActiveMoeAttributes } from "./MoePalette";
import {
  allMoeTags,
  categoryTags,
  cleanTagToken,
  isTagActive,
  MOE_CATEGORIES,
  MOE_GROUPS,
  parsePromptTags,
  toggleMoeTag,
} from "./moeAttributes";

Object.defineProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT", {
  configurable: true,
  value: true,
});

let root: Root;
let target: HTMLDivElement;

beforeEach(() => {
  target = document.createElement("div");
  document.body.appendChild(target);
  root = createRoot(target);
});

afterEach(() => {
  act(() => root.unmount());
  target.remove();
});

function renderPalette(prompt: string, onChange: (value: string) => void = vi.fn()) {
  act(() => {
    root.render(
      <AppProviders>
        <MoePalette prompt={prompt} onChange={onChange} />
      </AppProviders>,
    );
  });
}

async function clickId(testId: string) {
  await act(async () => {
    target.querySelector<HTMLElement>(`[data-testid="${testId}"]`)?.click();
  });
}

async function setFilter(value: string) {
  await act(async () => {
    const input = target.querySelector<HTMLInputElement>('[aria-label="Filter tags"]');
    if (!input) throw new Error("Filter input is missing");
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
    setter?.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

describe("MoePalette unit logic", () => {
  it("parses prompt tags and filters empty tokens", () => {
    expect(parsePromptTags("")).toEqual([]);
    expect(parsePromptTags("  1girl , , white hair,  twintails ")).toEqual([
      "1girl", "white hair", "twintails",
    ]);
  });

  it("treats a bracketed group in the prompt as one tag and leaves it whole", () => {
    const prompt = "1girl, (red hair, long hair, blush:1.2)";
    expect(parsePromptTags(prompt)).toEqual(["1girl", "(red hair, long hair, blush:1.2)"]);
    expect(isTagActive(prompt, "long hair")).toBe(false);
    const longHair = { tag: "long hair", labelKey: "palette.tag.long hair" } as const;
    expect(toggleMoeTag(prompt, longHair, [])).toBe(`${prompt}, long hair`);
    expect(toggleMoeTag(`${prompt}, long hair`, longHair, [])).toBe(prompt);
  });

  it("cleans weighted and parenthesized tags", () => {
    expect(cleanTagToken("(white hair:1.2)")).toBe("white hair");
    expect(cleanTagToken("((blush))")).toBe("blush");
    expect(cleanTagToken("[white shirt:0.9]")).toBe("white shirt");
  });

  it("checks tag active status case-insensitively and through weight wrappers", () => {
    const prompt = "1girl, (Silver Hair:1.2), [blue eyes]";
    expect(isTagActive(prompt, "silver hair")).toBe(true);
    expect(isTagActive(prompt, "SILVER HAIR")).toBe(true);
    expect(isTagActive(prompt, "blue eyes")).toBe(true);
    expect(isTagActive(prompt, "pink hair")).toBe(false);
  });

  it("toggles non-exclusive tags and removes all exact duplicate occurrences", () => {
    const tag = { tag: "cat ears", labelKey: "palette.tag.cat ears" } as const;
    expect(toggleMoeTag("1girl, white hair", tag)).toBe("1girl, white hair, cat ears");
    expect(toggleMoeTag("cat ears, 1girl, cat ears", tag)).toBe("1girl");
  });

  it("replaces exclusive tags in place while retaining unrelated prompt tokens", () => {
    const pinkHair = allMoeTags(MOE_CATEGORIES).find((tag) => tag.tag === "pink hair")!;
    expect(toggleMoeTag("1girl, (white hair:1.2), (custom detail:1.1), smile", pinkHair))
      .toBe("1girl, pink hair, (custom detail:1.1), smile");
  });

  it("declares the three groups and eight ordered categories with ordered sections", () => {
    expect(MOE_GROUPS.map(({ id }) => id)).toEqual(["hair", "face", "character"]);
    expect(MOE_CATEGORIES.map(({ id }) => id)).toEqual([
      "hair_color", "hair_length", "hair_style", "eye_color", "eye_shape",
      "personality", "traits", "body",
    ]);
    expect(MOE_CATEGORIES.map(({ id, group }) => `${group}:${id}`)).toEqual([
      "hair:hair_color", "hair:hair_length", "hair:hair_style", "face:eye_color", "face:eye_shape",
      "character:personality", "character:traits", "character:body",
    ]);
    const personality = MOE_CATEGORIES.find(({ id }) => id === "personality")!;
    expect(personality.noteKey).toBe("palette.categoryNote.personality");
    expect(personality.sections.map(({ id }) => id)).toEqual(["personality_types"]);
    const bodyTags = categoryTags(MOE_CATEGORIES.find(({ id }) => id === "body")!).map(({ tag }) => tag);
    expect(bodyTags).toContain("tall female");
    expect(bodyTags).toContain("skinny");
    const sectionIds = (id: string) => MOE_CATEGORIES.find((category) => category.id === id)!.sections.map((section) => section.id);
    expect(sectionIds("body")).toEqual(["body_proportions", "body_build", "body_bust", "body_breast_shape", "body_skin"]);
    expect(sectionIds("traits")).toContain("traits_makeup");
    for (const tag of ["perky breasts", "pointy breasts", "gigantic breasts", "lipstick", "nail polish", "hair down",
      "hair flaps", "animal ear fluff", "bat wings", "dragon tail", "sharp teeth", "hair scrunchie"]) {
      expect(allMoeTags(MOE_CATEGORIES).map(({ tag: name }) => name)).toContain(tag);
    }
    expect(categoryTags(MOE_CATEGORIES[0]!).map(({ tag }) => tag)).toContain("white hair");
    expect(allMoeTags(MOE_CATEGORIES).length).toBeGreaterThanOrEqual(180);
  });

  it("replaces each exclusive attribute in place", () => {
    const cases = [
      { prompt: "typed, short twintails, low twintails, end", tag: "twintails", expected: "typed, twintails, low twintails, end" },
      { prompt: "typed, short ponytail, high ponytail, end", tag: "ponytail", expected: "typed, ponytail, high ponytail, end" },
      { prompt: "typed, tareme, end", tag: "tsurime", expected: "typed, tsurime, end" },
      { prompt: "typed, white hair, end", tag: "pink hair", expected: "typed, pink hair, end" },
      { prompt: "typed, short hair, end", tag: "long hair", expected: "typed, long hair, end" },
      { prompt: "typed, small breasts, end", tag: "large breasts", expected: "typed, large breasts, end" },
      { prompt: "typed, pale skin, end", tag: "tan", expected: "typed, tan, end" },
      { prompt: "typed, perky breasts, pointy breasts, end", tag: "sagging breasts", expected: "typed, sagging breasts, pointy breasts, end" },
      { prompt: "typed, two side up, end", tag: "one side up", expected: "typed, one side up, end" },
      { prompt: "typed, silver hair, end", tag: "light blue hair", expected: "typed, light blue hair, end" },
      { prompt: "typed, light brown hair, end", tag: "brown hair", expected: "typed, brown hair, end" },
      { prompt: "typed, blue skin, colored skin, end", tag: "grey skin", expected: "typed, grey skin, colored skin, end" },
      { prompt: "typed, dark skin, end", tag: "very dark skin", expected: "typed, very dark skin, end" },
      { prompt: "typed, blue skin, end", tag: "colored skin", expected: "typed, blue skin, end, colored skin" },
    ];
    for (const testCase of cases) {
      const targetTag = allMoeTags(MOE_CATEGORIES).find((tag) => tag.tag === testCase.tag)!;
      expect(toggleMoeTag(testCase.prompt, targetTag)).toBe(testCase.expected);
    }
  });

  it("allows two eye colours only while Heterochromia is active", () => {
    const redEyes = allMoeTags(MOE_CATEGORIES).find((tag) => tag.tag === "red eyes")!;
    expect(toggleMoeTag("blue eyes", redEyes)).toBe("red eyes");
    expect(toggleMoeTag("blue eyes, heterochromia", redEyes)).toBe("blue eyes, heterochromia, red eyes");
  });

  it("matches exact cleaned tokens so tail never matches cat tail", () => {
    const tail = allMoeTags(MOE_CATEGORIES).find((tag) => tag.tag === "tail")!;
    expect(isTagActive("cat tail", "tail")).toBe(false);
    expect(toggleMoeTag("cat tail", tail)).toBe("cat tail, tail");
    expect(toggleMoeTag("[tail:1.2], cat tail", tail)).toBe("cat tail");
  });

  it("counts active palette tags once across all categories", () => {
    expect(countActiveMoeAttributes("1girl, (white hair:1.2), white hair, short twintails, custom"))
      .toBe(2);
  });
});

describe("MoePalette component", () => {
  it("shows only the active group's categories and switches to that group's first tab", async () => {
    renderPalette("1girl");
    await clickId("moe-palette-toggle");
    expect([...target.querySelectorAll<HTMLElement>('[role="tab"]')].map((tab) => tab.textContent?.trim()))
      .toEqual(["Hair Color", "Hair Length", "Hair Style"]);
    expect(target.querySelector('[data-testid="tab-eyes"]')).toBeNull();
    await clickId("group-face");
    await vi.waitFor(() => expect(target.querySelector('[data-testid="tab-eye_color"]')).not.toBeNull());
    expect([...target.querySelectorAll<HTMLElement>('[role="tab"]')].map((tab) => tab.textContent?.trim()))
      .toEqual(["Eye Color", "Eye Shape"]);
    expect(target.querySelector<HTMLElement>('[data-testid="tab-eye_color"]')?.getAttribute("aria-selected"))
      .toBe("true");
  });

  it("toggles the palette panel with its accessible controls and active count", async () => {
    renderPalette("1girl, (white hair:1.2), twintails");
    const toggle = target.querySelector<HTMLButtonElement>('[data-testid="moe-palette-toggle"]');
    expect(toggle?.getAttribute("aria-expanded")).toBe("false");
    expect(target.querySelector('[data-testid="active-tags-count"]')?.textContent).toContain("Selected: 2");
    await clickId("moe-palette-toggle");
    await vi.waitFor(() => expect(toggle?.getAttribute("aria-expanded")).toBe("true"));
    expect(document.getElementById(toggle?.getAttribute("aria-controls") ?? "")).not.toBeNull();
  });

  it("appends a clicked tag and notifies onChange", async () => {
    const onChange = vi.fn();
    renderPalette("1girl", onChange);
    await clickId("moe-palette-toggle");
    await clickId("tag-btn-white-hair");
    expect(onChange).toHaveBeenCalledWith("1girl, white hair");
  });

  it("opens the first and active sections, displays counts, remembers toggles, and expands or collapses all", async () => {
    renderPalette("1girl, short twintails");
    await clickId("moe-palette-toggle");
    await clickId("tab-hair_style");
    const expanded = (id: string) => target.querySelector(`[data-testid="section-toggle-${id}"]`)
      ?.getAttribute("aria-expanded");
    expect(expanded("hair_front")).toBe("true");
    expect(expanded("hair_twintails")).toBe("true");
    expect(target.querySelector('[data-testid="section-toggle-hair_twintails"]')?.textContent).toContain("(1)");
    expect(expanded("hair_ponytails")).toBe("false");

    await clickId("section-toggle-hair_front");
    await vi.waitFor(() => expect(expanded("hair_front")).toBe("false"));
    await clickId("tab-hair_color");
    await clickId("tab-hair_style");
    expect(expanded("hair_front")).toBe("false");

    await clickId("expand-all");
    const activeTab = target.querySelector<HTMLElement>('[data-testid="tab-hair_style"]');
    const activePanel = document.getElementById(activeTab?.getAttribute("aria-controls") ?? "");
    await vi.waitFor(() => expect([...activePanel?.querySelectorAll<HTMLElement>('[data-testid^="section-toggle-"]') ?? []]
      .every((button) => button.getAttribute("aria-expanded") === "true")).toBe(true));
    await clickId("collapse-all");
    await vi.waitFor(() => expect([...activePanel?.querySelectorAll<HTMLElement>('[data-testid^="section-toggle-"]') ?? []]
      .every((button) => button.getAttribute("aria-expanded") === "false")).toBe(true));
  });

  it("keeps a section open after clicking away its last active tag", async () => {
    let prompt = "1girl, short twintails";
    const onChange = vi.fn((value: string) => { prompt = value; });
    renderPalette(prompt, onChange);
    await clickId("moe-palette-toggle");
    await clickId("tab-hair_style");
    const expanded = () => target.querySelector('[data-testid="section-toggle-hair_twintails"]')
      ?.getAttribute("aria-expanded");
    expect(expanded()).toBe("true");
    await clickId("tag-btn-short-twintails");
    expect(onChange).toHaveBeenLastCalledWith("1girl");
    renderPalette(prompt, onChange);
    await vi.waitFor(() => expect(expanded()).toBe("true"));
  });

  it("clears a section or category while preserving unrelated prompt text", async () => {
    let prompt = "typed, (short twintails:1.2), low twintails, ponytail, cat ears, white hair";
    const onChange = vi.fn((value: string) => { prompt = value; });
    const render = () => renderPalette(prompt, onChange);
    render();
    await clickId("moe-palette-toggle");
    await clickId("tab-hair_style");
    await clickId("clear-section-hair_twintails");
    expect(onChange).toHaveBeenLastCalledWith("typed, ponytail, cat ears, white hair");
    render();
    await clickId("clear-hair_style");
    expect(onChange).toHaveBeenLastCalledWith("typed, cat ears, white hair");
  });

  it("clears a section without cutting into a bracketed group that holds one of its tags", async () => {
    let prompt = "typed, (low twintails, ponytail, smile:1.2), low twintails, cat ears";
    const onChange = vi.fn((value: string) => { prompt = value; });
    renderPalette(prompt, onChange);
    await clickId("moe-palette-toggle");
    await clickId("tab-hair_style");
    await clickId("clear-section-hair_twintails");
    expect(onChange).toHaveBeenLastCalledWith("typed, (low twintails, ponytail, smile:1.2), cat ears");
  });

  it("filters across groups, shows an empty message, and restores the previous tab and section state", async () => {
    renderPalette("1girl");
    await clickId("moe-palette-toggle");
    await clickId("group-face");
    await clickId("tab-eye_shape");
    await clickId("section-toggle-eye_shape");
    await vi.waitFor(() => expect(target.querySelector('[data-testid="section-toggle-eye_shape"]')
      ?.getAttribute("aria-expanded")).toBe("false"));

    await setFilter("not a real tag");
    await vi.waitFor(() => expect(target.querySelector('[data-testid="moe-no-results"]')?.textContent)
      .toBe("No tags match."));
    expect(target.querySelector('[data-testid="tab-eye_shape"]')).toBeNull();

    await setFilter("tear mole");
    await vi.waitFor(() => expect(target.querySelector('[data-testid="moe-search-results"]')?.textContent)
      .toContain("Moe Traits › Face details"));
    expect(target.querySelector('[data-testid="tag-btn-mole-under-eye"]')).not.toBeNull();

    await setFilter("mole under e");
    await vi.waitFor(() => expect(target.querySelector('[data-testid="tag-btn-mole-under-eye"]')).not.toBeNull());

    await clickId("clear-tag-filter");
    await vi.waitFor(() => expect(target.querySelector('[data-testid="tab-eye_shape"]')).not.toBeNull());
    expect(target.querySelector<HTMLElement>('[data-testid="tab-eye_shape"]')?.getAttribute("aria-selected"))
      .toBe("true");
    expect(target.querySelector('[data-testid="section-toggle-eye_shape"]')?.getAttribute("aria-expanded"))
      .toBe("false");
  });

  it("lists selected chips in prompt order and removes a weighted tag when its chip is clicked", async () => {
    let prompt = "1girl, (short twintails:1.2), white hair";
    const onChange = vi.fn((value: string) => { prompt = value; });
    const render = () => renderPalette(prompt, onChange);
    render();
    await clickId("moe-palette-toggle");
    expect([...target.querySelectorAll<HTMLElement>('[data-testid^="selected-"]')]
      .map((button) => button.getAttribute("aria-label")))
      .toEqual(["short twintails, remove", "white hair, remove"]);
    expect([...target.querySelectorAll<HTMLElement>('[data-testid^="selected-"]')]
      .map((button) => button.textContent))
      .toEqual(["short twintails", "white hair"]);
    expect(target.querySelector<HTMLInputElement>('[aria-label="Filter tags"]')?.placeholder).toBe("Filter tags");
    await clickId("selected-short-twintails");
    expect(onChange).toHaveBeenLastCalledWith("1girl, white hair");
    render();
    expect(target.querySelector('[data-testid="selected-short-twintails"]')).toBeNull();
  });

  it("shows a category note only on its category", async () => {
    renderPalette("1girl");
    await clickId("moe-palette-toggle");
    expect(target.querySelector('[data-testid="category-note-hair_color"]')).toBeNull();
    await clickId("group-character");
    await clickId("tab-personality");
    expect(target.querySelector('[data-testid="category-note-personality"]')?.textContent)
      .toBe("These character types change the picture less than an expression does.");
    await clickId("tab-traits");
    expect(target.querySelector('[data-testid="category-note-traits"]')).toBeNull();
  });
});

describe("MoePalette section notes", () => {
  // Each note sits inside its section, next to the chips it is about, on the tab where the section is.
  const NOTES: { group: string; tab: string; section: string; text: string }[] = [
    { group: "hair", tab: "hair_color", section: "hair_color", text: "Colours marked (legacy) are old tags that have since been merged into Grey, Blue, Purple, Blonde and Brown hair." },
    { group: "hair", tab: "hair_style", section: "hair_braids_buns", text: "There is no Very long braid option: pick Braid here and Very Long on the Hair Length tab instead." },
    { group: "hair", tab: "hair_style", section: "hair_texture", text: "The effect of Pixie Cut is unverified." },
    { group: "character", tab: "personality", section: "personality_types", text: "The effect of Kuudere and Dandere is weak." },
    { group: "character", tab: "traits", section: "traits_jewelry", text: "Wedding Ring suggests a married story in every picture; use it only if the character is married by design." },
    { group: "character", tab: "traits", section: "traits_face", text: "Facial Scar and Scar Across Eye are fixed design marks of the character, not fresh wounds." },
    { group: "character", tab: "body", section: "body_proportions", text: "The effect of Broad Shoulders is unverified." },
    { group: "character", tab: "body", section: "body_breast_shape", text: "The effect of Pointy is unverified." },
    { group: "character", tab: "body", section: "body_skin", text: "Dark-Skinned Female is the main tag for a woman's dark skin and Dark is the general one: prefer Dark-Skinned Female for a woman and Dark otherwise. They replace each other and are never combined." },
  ];

  it("shows each correction and caution note inside its section, beside its tags", async () => {
    renderPalette("1girl");
    await clickId("moe-palette-toggle");
    for (const { group, tab, section, text } of NOTES) {
      await clickId(`group-${group}`);
      await clickId(`tab-${tab}`);
      await clickId("expand-all");
      const note = target.querySelector(`[data-testid="section-note-${section}"]`);
      expect(note?.textContent, section).toContain(text);
      const body = note?.closest(`#section-body-${section}`);
      expect(body?.querySelector('[data-testid^="tag-btn-"]'), section).not.toBeNull();
    }
  });

  it("shows a found tag's chip in the search results without its section's note", async () => {
    renderPalette("1girl");
    await clickId("moe-palette-toggle");
    await setFilter("dandere");
    expect(target.querySelector('[data-testid="tag-btn-dandere"]')).not.toBeNull();
    expect(target.querySelector('[data-testid="section-note-personality_types"]')).toBeNull();
    await setFilter("");
    await clickId("group-character");
    await clickId("tab-personality");
    expect(target.querySelector('[data-testid="section-note-personality_types"]')?.textContent)
      .toBe("The effect of Kuudere and Dandere is weak.");
  });

  it("shows no note on a section that needs none", async () => {
    renderPalette("1girl");
    await clickId("moe-palette-toggle");
    await clickId("group-hair");
    await clickId("tab-hair_style");
    await clickId("expand-all");
    expect(target.querySelector('[data-testid="section-note-hair_front"]')).toBeNull();
    expect(target.querySelector('[data-testid="section-note-hair_side_up"]')).toBeNull();
  });

  it("opens the new sections with their tags and writes the tag, never a label", async () => {
    const onChange = vi.fn();
    renderPalette("1girl, two side up", onChange);
    await clickId("moe-palette-toggle");
    await clickId("group-hair");
    await clickId("tab-hair_style");
    await clickId("section-toggle-hair_side_up");
    expect(target.querySelector('[data-testid="tag-btn-one-side-up"]')?.textContent).toBe("One Side Up");
    await clickId("tag-btn-one-side-up");
    expect(onChange).toHaveBeenLastCalledWith("1girl, one side up");
    await clickId("group-character");
    await clickId("tab-traits");
    await clickId("expand-all");
    for (const id of ["traits_species", "traits_jewelry"]) {
      expect(target.querySelector(`[data-testid="section-toggle-${id}"]`), id).not.toBeNull();
    }
    await clickId("tag-btn-cat-girl");
    expect(onChange).toHaveBeenLastCalledWith("1girl, two side up, cat girl");
    await clickId("tab-body");
    await clickId("expand-all");
    await clickId("tag-btn-blue-skin");
    expect(onChange).toHaveBeenLastCalledWith("1girl, two side up, blue skin");
  });
});
