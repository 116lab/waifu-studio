import { useRef, useState } from "react";

/**
 * The state a drawer that loads its code on first use needs: whether it is open, whether its code has been asked for
 * (the host renders only then), and the control that opened it, which focus returns to.
 */
export function useLazyDrawer(initialLoaded = false) {
  const [opened, setOpened] = useState(false);
  const [loaded, setLoaded] = useState(initialLoaded);
  const opener = useRef<HTMLElement | null>(null);
  return {
    opened,
    loaded,
    opener,
    /** Opens it from `from`, asking for its code if that has not been. */
    open(from: HTMLElement) {
      opener.current = from;
      setLoaded(true);
      setOpened(true);
    },
    close: () => setOpened(false),
    /** The code did not load: the drawer is dropped, so that the next press asks for it again. */
    fail() {
      setOpened(false);
      setLoaded(false);
    },
    /** Asks for the code without opening it. */
    load: () => setLoaded(true),
  };
}
