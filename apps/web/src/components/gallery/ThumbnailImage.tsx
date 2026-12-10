import { useEffect, useRef, useState, type ComponentPropsWithoutRef } from "react";
import { Image, type ImageProps } from "@mantine/core";
import { useMediaQuery } from "@mantine/hooks";

// How far, ahead of and behind the scrolled area, a tile starts loading: one height of it, so the margin
// follows the size of the box that scrolls.
const PRELOAD_MARGIN = "100% 0px";

/**
 * A gallery thumbnail that always has its `src` and is lazy, with the browser's own lazy loading as the
 * fallback, until the tile comes within PRELOAD_MARGIN of the gallery's scrolled area; it is then eager,
 * which starts a deferred load at once. The browser's own margin is too short for fast scrolling and cannot
 * be tuned. That area is the gallery column from 64em, where the column scrolls, and the window below it
 * (see GalleryLoadSentinel); a margin on the window does not reach past a column that clips, so the root
 * follows the query and a tile not yet near observes again when it changes. A tile that is eager never goes
 * back to lazy. Without IntersectionObserver the image is eager from the start.
 */
export default function ThumbnailImage({ src, ...props }: ImageProps & Omit<ComponentPropsWithoutRef<"img">, keyof ImageProps>) {
  const element = useRef<HTMLImageElement | null>(null);
  const [near, setNear] = useState(() => typeof IntersectionObserver !== "function");
  const columnScrolls = useMediaQuery("(min-width: 64em)", undefined, { getInitialValueInEffect: false });

  useEffect(() => {
    const target = element.current;
    if (near || target === null) return;
    const observer = new IntersectionObserver(entries => {
      if (!entries.some(entry => entry.isIntersecting)) return;
      // At a crossing of 64em the browser reports against the new layout before React has replaced this
      // observer, so a root that no longer matches the query would call every pending tile near.
      if (window.matchMedia("(min-width: 64em)").matches !== columnScrolls) return;
      observer.disconnect();
      setNear(true);
    }, { root: columnScrolls ? target.closest<HTMLElement>(".studio-gallery-column") : null, rootMargin: PRELOAD_MARGIN });
    observer.observe(target);
    return () => observer.disconnect();
  }, [near, columnScrolls]);

  return <Image {...props} ref={element} src={src} loading={near ? "eager" : "lazy"} />;
}
