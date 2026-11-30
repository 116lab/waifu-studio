import { useCallback, useState, type RefObject } from "react";
import { NOTICES_BESIDE_TABS_REM } from "./galleryKeys";

/**
 * The sizes the gallery lays itself out by, each read through a callback ref that watches its element:
 * the selection bar's height, the band's height and narrowness, and the widths of the grid and of the
 * Generating row. They are callback refs with no effects of their own. `gridElement` is the gallery's
 * own ref to the grid, which `observeGrid` sets, since the gallery reads it to move focus.
 */
export function useGalleryMeasurements(gridElement: RefObject<HTMLDivElement | null>) {
  const [selectionBarHeight, setSelectionBarHeight] = useState<number | null>(null);

  // The gallery's bottom reserve follows the fixed bar's measured height, so a bar that wraps
  // onto more lines still leaves the end of the gallery uncovered.
  const observeSelectionBar = useCallback((element: HTMLDivElement | null) => {
    if (element === null) return;
    const measure = () => {
      const height = element.getBoundingClientRect().height;
      setSelectionBarHeight(height > 0 ? height : null);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => {
      observer.disconnect();
      setSelectionBarHeight(null);
    };
  }, []);

  // The sticky band of tabs and notices, measured so the date headings stick just below it, not under it.
  const [bandHeight, setBandHeight] = useState(0);
  // Whether the band is too narrow for the notices beside the tabs: under 52rem, read in the page's own rem.
  const [bandNarrow, setBandNarrow] = useState(false);
  const observeBand = useCallback((element: HTMLDivElement | null) => {
    if (element === null) return;
    const measure = () => {
      const box = element.getBoundingClientRect();
      setBandHeight(Math.ceil(box.height));
      const rem = parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
      setBandNarrow(box.width > 0 && box.width < NOTICES_BESIDE_TABS_REM * rem);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  // The grid's width, so a thumbnail is chosen for the width its stretched tile renders at.
  const [gridWidth, setGridWidth] = useState(0);
  const observeGrid = useCallback((element: HTMLDivElement | null) => {
    gridElement.current = element;
    if (element === null) return;
    const measure = () => setGridWidth(element.getBoundingClientRect().width);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  // The Generating row's width, so its tiles are as wide as the grid's, which spans the same width.
  const [generatingRowWidth, setGeneratingRowWidth] = useState(0);
  const observeGeneratingRow = useCallback((element: HTMLDivElement | null) => {
    if (element === null) return;
    const measure = () => setGeneratingRowWidth(element.getBoundingClientRect().width);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  return {
    selectionBarHeight, bandHeight, bandNarrow, gridWidth, generatingRowWidth,
    observeSelectionBar, observeBand, observeGrid, observeGeneratingRow,
  };
}
