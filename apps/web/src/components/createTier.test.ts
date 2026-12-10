import { describe, expect, it } from "vitest";
import { BELOW_PANEL_QUERY, BELOW_TABLET_QUERY, createTierAt } from "./shell/createTier";

describe("Create tier", () => {
  it("is the panel from 64em, the right drawer from 48em to 64em and the bottom drawer below 48em", () => {
    expect(createTierAt(false, false)).toBe("panel");
    expect(createTierAt(true, false)).toBe("tablet");
    expect(createTierAt(true, true)).toBe("phone");
    // 1024 px is 64em and 768 px is 48em: each is in the wider tier, and a pixel less is in the narrower.
    expect(BELOW_PANEL_QUERY).toBe("(max-width: 63.999em)");
    expect(BELOW_TABLET_QUERY).toBe("(max-width: 47.999em)");
  });

  it("is the panel without matchMedia, as the layout always was", () => {
    // useMediaQuery reports no match for a window that cannot answer, which is neither narrower tier.
    expect(createTierAt(false, false)).toBe("panel");
  });
});
