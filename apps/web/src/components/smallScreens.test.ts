import { describe, expect, it } from "vitest";
import indexHtml from "../../index.html?raw";
import galleryCss from "./gallery/gallery-area.css?raw";
import layoutCss from "./shell/layout.css?raw";
import viewerCss from "./viewer/gallery-image-viewer.css?raw";

/** The value of `property` in the first rule whose selector is exactly `selector`, with whitespace collapsed. */
function declaration(css: string, selector: string, property: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const rule = new RegExp(`(?:^|[}\\n])\\s*${escaped}\\s*\\{([^}]*)\\}`).exec(css);
  if (rule === null) throw new Error(`No rule for ${selector}`);
  const value = new RegExp(`(?:^|[;{\\s])${property.replace(/[-]/g, "\\-")}\\s*:\\s*([^;]*);`).exec(rule[1]!);
  if (value === null) throw new Error(`No ${property} in ${selector}`);
  return value[1]!.replace(/\s+/g, " ").trim();
}

const belowPanelColumn = `.studio-gallery-column {${/@media \(max-width: 63\.999em\) \{\s*\.studio-gallery-column \{([^}]*)\}/.exec(layoutCss)?.[1] ?? ""}}`;
const bottomInset = "env(safe-area-inset-bottom, 0px)";

describe("small screens", () => {
  it("leaves a job tile's prompt line out of a tile narrower than 100 px, as with 4 columns on a phone", () => {
    expect(declaration(galleryCss, ".gallery-tile", "container-type")).toBe("inline-size");
    const rule = /@container \(max-width: 99\.98px\) \{\s*([^{}]*)\{([^}]*)\}\s*\}/.exec(galleryCss);
    expect(rule?.[1]?.trim()).toBe(".gallery-tile .gallery-tile-prompt");
    expect(rule?.[2]?.replace(/\s+/g, " ").trim()).toBe("display: none;");
  });

  it("lets the page reach the screen's edges and keeps the bottom controls above the bottom safe area", () => {
    const viewport = /<meta name="viewport" content="([^"]*)"/.exec(indexHtml)?.[1] ?? "";
    expect(viewport.split(",").map(part => part.trim())).toContain("viewport-fit=cover");
    expect(declaration(layoutCss, ".studio-create-button.mantine-Button-root", "bottom")).toBe(`calc(var(--mantine-spacing-md) + ${bottomInset})`);
    expect(declaration(layoutCss, ".studio-create-button.mantine-Button-root", "right")).toBe("calc(var(--mantine-spacing-md) + env(safe-area-inset-right, 0px))");
    expect(declaration(layoutCss, ".studio-create-drawer .mantine-Drawer-body", "padding-bottom")).toBe(`calc(var(--mantine-spacing-md) + ${bottomInset})`);
    expect(declaration(belowPanelColumn, ".studio-gallery-column", "padding-bottom")).toBe(`calc(5rem + ${bottomInset})`);
    expect(declaration(galleryCss, ".gallery-selection-bar", "bottom")).toBe("var(--gallery-selection-bar-bottom)");
    expect(declaration(galleryCss, ".gallery-area", "--gallery-selection-bar-bottom")).toBe(
      `calc( var(--mantine-spacing-md) + ${bottomInset} + var(--studio-bottom-controls-space, 0px) )`,
    );
    expect(declaration(viewerCss, ".gallery-viewer__sheet", "padding-bottom")).toBe(bottomInset);
    // The top bar and the viewer's header stay below the top safe area, and the page inside the side ones.
    expect(declaration(layoutCss, ".studio-topbar.mantine-Group-root", "padding-top")).toBe("env(safe-area-inset-top, 0px)");
    expect(declaration(layoutCss, ".studio-shell", "padding-left")).toBe("env(safe-area-inset-left, 0px)");
    expect(declaration(layoutCss, ".studio-shell", "padding-right")).toBe("env(safe-area-inset-right, 0px)");
    expect(declaration(viewerCss, ".gallery-viewer .mantine-Modal-content", "padding-top")).toBe("env(safe-area-inset-top, 0px)");
  });

  it("in the gallery-first layout puts the selection bar above the Create button by the button's height and a gap", () => {
    expect(declaration(layoutCss, ".studio-shell", "--studio-create-button-height")).toBe("2.625rem");
    expect(declaration(layoutCss, ".studio-create-button.mantine-Button-root", "height")).toBe("var(--studio-create-button-height)");
    expect(declaration(belowPanelColumn, ".studio-gallery-column", "--studio-bottom-controls-space")).toBe(
      "calc(var(--studio-create-button-height) + var(--mantine-spacing-xs))",
    );
    // Only the gallery column below 64em sets the space; from 64em, where the column scrolls beside the panel, it is not set.
    expect(layoutCss.match(/--studio-bottom-controls-space\s*:/g)).toHaveLength(1);
  });

  it("sticks the views band to the top of what scrolls the gallery, below a notch where the window scrolls, with the date headings stuck under it", () => {
    expect(declaration(galleryCss, ".gallery-views", "position")).toBe("sticky");
    expect(declaration(galleryCss, ".gallery-views", "top")).toBe("var(--gallery-views-top)");
    // The top is the top safe-area inset where the window scrolls, and 0 from 64em, inside the gallery column.
    expect(declaration(galleryCss, ".gallery-views", "--gallery-views-top")).toBe("env(safe-area-inset-top, 0px)");
    const columnTop = /@media \(min-width: 64em\) \{\s*\.gallery-views \{([^}]*)\}\s*\}/.exec(galleryCss)?.[1] ?? "";
    expect(declaration(`.gallery-views {${columnTop}}`, ".gallery-views", "--gallery-views-top")).toBe("0px");
    // The band is opaque, above the headings, and never a scroll anchor.
    expect(declaration(galleryCss, ".gallery-views", "background")).toBe("var(--ws-surface-page)");
    expect(Number(declaration(galleryCss, ".gallery-views", "z-index"))).toBeGreaterThan(Number(declaration(galleryCss, ".gallery-section-title.mantine-Title-root", "z-index")));
    expect(declaration(galleryCss, ".gallery-views", "overflow-anchor")).toBe("none");
    // The headings stick just under the band's measured height, and keyboard focus clears both.
    expect(declaration(galleryCss, ".gallery-section-title.mantine-Title-root", "top")).toBe("calc(var(--gallery-section-top) + var(--gallery-band-height, 0px))");
    expect(declaration(galleryCss, ".gallery-section > .gallery-tile > *", "scroll-margin-top")).toContain("var(--gallery-band-height, 0px)");
    // 100cqw is the gallery column's width where it scrolls, from 64em, which the selection bar's cap reads.
    const desktop = /@media \(min-width: 64em\) \{([\s\S]*?)\n\}/.exec(layoutCss)?.[1] ?? "";
    expect(declaration(desktop, ".studio-gallery-column", "container-type")).toBe("size");
    expect(declaration(desktop, ".studio-gallery-column", "overflow-y")).toBe("auto");
  });

  it("scrolls the tabs sideways inside their own row, keeps the menu beside them, fades only the edge where tabs are out of sight, and has no album row or column left", () => {
    expect(declaration(galleryCss, ".gallery-view-tabs__scroller", "overflow-x")).toBe("auto");
    expect(declaration(galleryCss, ".gallery-view-tabs__scroller", "min-width")).toBe("0");
    expect(declaration(galleryCss, ".gallery-view-tab,\n.gallery-view-more", "flex")).toBe("none");
    // The fade is a mask on the row, drawn only where the row reports hidden tabs, so it takes no taps and a row that fits has none.
    expect(declaration(galleryCss, ".gallery-view-tabs__scroller[data-fade-end]", "mask-image")).toContain("transparent");
    expect(declaration(galleryCss, ".gallery-view-tabs__scroller[data-fade-start]", "mask-image")).toContain("transparent");
    expect(() => declaration(galleryCss, ".gallery-view-tabs__scroller", "mask-image")).toThrow();
    // On a phone the tabs' padding is 10 px a side: the empty run between two labels, two paddings and the 4 px gap, is 24 px,
    // under the 28 px (1.75rem) fade, so a label always lies under the fade wherever the row's edge falls.
    const phone = /@media \(max-width: 47\.999em\) \{\s*\.gallery-view-tab\.mantine-Button-root \{([^}]*)\}/.exec(galleryCss)?.[1] ?? "";
    expect(declaration(`.tab {${phone}}`, ".tab", "padding-inline")).toBe("var(--mantine-spacing-xs)");
    expect(declaration(galleryCss, ".gallery-view-tabs__scroller", "gap")).toBe("0.25rem");
    // A tab scrolled into view stops after the row's end padding, so the last one is clear of the fade and its focus ring is whole.
    expect(declaration(galleryCss, ".gallery-view-tabs__scroller", "scroll-padding-inline")).toBe(declaration(galleryCss, ".gallery-view-tabs__scroller", "padding"));
    expect(galleryCss).not.toContain("gallery-sidebar");
    expect(galleryCss).not.toContain("gallery-album-sidebar");
    expect(galleryCss).not.toContain("gallery-row-fade");
    expect(galleryCss).not.toContain("--gallery-notices-space");
    expect(galleryCss).not.toContain("--gallery-workspace-offset");
  });

  it("puts the notices in the views band: beside the tabs where it is 52rem wide, in a row of their own under them where it is not, and fixed at the foot of a phone's screen, never over the tabs", () => {
    const shared = '.gallery-notices:is([data-place="band"], [data-place="row"])';
    // Beside the tabs and in the row everything in the lane shares one cell, so a progress line and a toast never stack and make the band taller.
    expect(declaration(galleryCss, shared, "display")).toBe("grid");
    expect(declaration(galleryCss, shared + " > *", "grid-area")).toBe("1 / 1");
    expect(declaration(galleryCss, shared + ":has(> .gallery-notice) > :not(.gallery-notice)", "visibility")).toBe("hidden");
    // The row is as wide as the band and wraps under the tabs, and is kept at its height whether or not a notice is in it, so the grid does not move as one comes or goes.
    expect(declaration(galleryCss, ".gallery-views", "flex-wrap")).toBe("wrap");
    expect(declaration(galleryCss, '.gallery-notices[data-place="row"]', "flex")).toBe("1 0 100%");
    expect(declaration(galleryCss, '.gallery-notices[data-place="row"]', "min-height")).toBe("2.5rem");
    expect(galleryCss).not.toContain('[data-place="row"]:not(:empty)');
    // The band is no container, which would make a fixed element inside it stand in the band, and nothing covers or hides the tabs.
    expect(galleryCss).not.toContain("container-type: inline-size;\n  /* The band");
    expect(galleryCss).not.toContain("@container (max-width: 51.999rem)");
    expect(galleryCss).not.toContain("data-notices");
    expect(galleryCss).not.toMatch(/\.gallery-view-tabs\s*\{[^}]*visibility/);
    expect(galleryCss).not.toMatch(/\.gallery-notices:is\(\[data-place="band"\], \[data-place="row"\]\)\s*\{[^}]*position:\s*(fixed|absolute)/);
    // On a phone it is fixed above the page's bottom controls and above the selection bar while that shows, as wide as the screen.
    expect(declaration(galleryCss, '.gallery-notices[data-place="foot"]', "position")).toBe("fixed");
    expect(declaration(galleryCss, '.gallery-notices[data-place="foot"]', "bottom")).toBe("var(--gallery-selection-bar-bottom)");
    expect(declaration(galleryCss, '.gallery-area[data-selection-bar="true"] .gallery-notices[data-place="foot"]', "bottom")).toBe("var(--gallery-selection-bar-space)");
    expect(declaration(galleryCss, '.gallery-notices[data-place="foot"]', "left")).toContain("env(safe-area-inset-left, 0px)");
    // The selection bar is still fixed to the bottom, with the room it needs below the gallery.
    expect(declaration(galleryCss, ".gallery-selection-bar", "position")).toBe("fixed");
    expect(declaration(galleryCss, '.gallery-area[data-selection-bar="true"]', "padding-bottom")).toBe("var(--gallery-selection-bar-space)");
  });

  it("lays the album cards out two to a row below 48em and as many as fit, at least 11rem each, from it", () => {
    expect(declaration(galleryCss, ".gallery-album-cards", "grid-template-columns")).toBe("repeat(auto-fill, minmax(min(100%, 11rem), 1fr))");
    const phone = /@media \(max-width: 47\.999em\) \{\s*\.gallery-album-cards \{([^}]*)\}\s*\}/.exec(galleryCss)?.[1] ?? "";
    expect(declaration(`.gallery-album-cards {${phone}}`, ".gallery-album-cards", "grid-template-columns")).toBe("repeat(2, minmax(0, 1fr))");
    // A long name ends in an ellipsis inside its card instead of widening it.
    expect(declaration(galleryCss, ".gallery-album-card", "min-width")).toBe("0");
    expect(declaration(galleryCss, ".gallery-album-card > .gallery-album-card__open", "min-width")).toBe("0");
    // The padding and the New album card's border name the card as well, to win over Mantine's button reset, which loads later.
    expect(declaration(galleryCss, ".gallery-album-card > .gallery-album-card__open", "padding")).toBe("var(--mantine-spacing-xs)");
    expect(declaration(galleryCss, ".gallery-album-card.gallery-album-card--new", "padding")).toBe("var(--mantine-spacing-xs)");
    expect(declaration(galleryCss, ".gallery-album-card.gallery-album-card--new", "border")).toBe("1px dashed var(--mantine-color-default-border)");
  });

  it("from 64em, in a gallery under 54rem wide, draws no heading and no slider caption, and lets the search box and the slider shrink, so the toolbar is one line down to about 36rem", () => {
    const narrow = /@media \(min-width: 64em\) \{\s*@container \(max-width: 54rem\) \{([\s\S]*?)\n  \}\n\}/.exec(galleryCss)?.[1] ?? "";
    expect(narrow).not.toBe("");
    // Both stay in the page for a screen reader: clipped to a pixel, not removed or hidden.
    const hidden = ".gallery-toolbar-title.mantine-Title-root,\n    .gallery-toolbar-size__label";
    expect(declaration(narrow, hidden, "position")).toBe("absolute");
    expect(declaration(narrow, hidden, "clip-path")).toBe("inset(50%)");
    expect(narrow).not.toMatch(/display:\s*none/);
    expect(narrow).not.toMatch(/visibility:\s*hidden/);
    expect(declaration(narrow, ".gallery-toolbar-controls.mantine-Group-root", "--group-gap")).toBe("var(--mantine-spacing-xs)");
    expect(declaration(narrow, ".gallery-toolbar-search", "flex-basis")).toBe("7rem");
    expect(declaration(narrow, ".gallery-toolbar-size.mantine-Group-root", "flex-basis")).toBe("9rem");
    // Above that width the smallest widths are the ones before.
    expect(declaration(galleryCss, ".gallery-toolbar-search", "flex")).toBe("1 1 9rem");
    expect(declaration(galleryCss, ".gallery-toolbar-size.mantine-Group-root", "flex")).toBe("1 1 11rem");
  });

  it("below 48em wraps the gallery toolbar's controls as its own items, so they take at most two rows", () => {
    const phone = /@media \(max-width: 47\.999em\) \{([\s\S]*)\}\s*$/.exec(galleryCss)?.[1] ?? "";
    expect(declaration(phone, ".gallery-toolbar-controls.mantine-Group-root", "display")).toBe("contents");
    expect(declaration(phone, ".gallery-toolbar.mantine-Group-root", "gap")).toBe("var(--mantine-spacing-xs)");
  });

  it("below 48em makes the search box, Filters and Select a second row of their own, where the search box shrinks", () => {
    const phone = /@media \(max-width: 47\.999em\) \{([\s\S]*)\}\s*$/.exec(galleryCss)?.[1] ?? "";
    expect(declaration(phone, ".gallery-toolbar-row.mantine-Group-root", "flex")).toBe("1 1 100%");
    expect(declaration(phone, ".gallery-toolbar-row .gallery-toolbar-search", "flex")).toBe("1 1 0");
    expect(declaration(phone, ".gallery-toolbar-row .gallery-toolbar-search", "min-width")).toBe("0");
  });
});
