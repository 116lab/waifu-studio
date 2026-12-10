import { useMediaQuery } from "@mantine/hooks";

/**
 * Where the Create form is shown: a panel docked beside the gallery from 64em, a drawer from the right between 48em and
 * 64em, the bottom drawer below 48em. The queries are the maximum widths of the two lower tiers, so a window without
 * `matchMedia` has neither and gets the panel.
 */
export type CreateTier = "panel" | "tablet" | "phone";

export const BELOW_PANEL_QUERY = "(max-width: 63.999em)";
export const BELOW_TABLET_QUERY = "(max-width: 47.999em)";

export function createTierAt(belowPanel: boolean, belowTablet: boolean): CreateTier {
  if (!belowPanel) return "panel";
  return belowTablet ? "phone" : "tablet";
}

export function useCreateTier(): CreateTier {
  const belowPanel = useMediaQuery(BELOW_PANEL_QUERY, false);
  const belowTablet = useMediaQuery(BELOW_TABLET_QUERY, false);
  return createTierAt(belowPanel, belowTablet);
}
