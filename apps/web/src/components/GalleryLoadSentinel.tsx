import { useEffect, useRef } from "react";
import { useMediaQuery } from "@mantine/hooks";

// How far below the bottom of the scrolled area the end of the grid starts the next page, so it
// arrives before the user reaches the end.
export const GALLERY_LOAD_MARGIN = "0px 0px 600px 0px";

/**
 * Marks the end of a paged grid and calls `onLoad` when it comes within GALLERY_LOAD_MARGIN of the
 * gallery's scrolled area while `active`: the gallery column from 64em, where that column scrolls,
 * and the window below it (see layout.css). It calls once and stops observing; it observes again
 * only when `active` turns true again, after the load it started has finished, and a target still
 * in view is then reported at once, so a tall screen fills one page at a time.
 */
export default function GalleryLoadSentinel({ active, onLoad }: { active: boolean; onLoad: () => void }) {
  const element = useRef<HTMLDivElement | null>(null);
  const onLoadRef = useRef(onLoad);
  onLoadRef.current = onLoad;
  const columnScrolls = useMediaQuery("(min-width: 64em)", undefined, { getInitialValueInEffect: false });

  useEffect(() => {
    const target = element.current;
    if (!active || target === null || typeof IntersectionObserver !== "function") return;
    const root = columnScrolls ? target.closest<HTMLElement>(".studio-gallery-column") : null;
    const observer = new IntersectionObserver(entries => {
      if (!entries.at(-1)?.isIntersecting) return;
      observer.disconnect();
      onLoadRef.current();
    }, { root, rootMargin: GALLERY_LOAD_MARGIN });
    observer.observe(target);
    return () => observer.disconnect();
  }, [active, columnScrolls]);

  return <div ref={element} className="gallery-load-sentinel" aria-hidden="true" />;
}
