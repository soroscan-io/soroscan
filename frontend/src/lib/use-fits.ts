import { useCallback, useState } from "react";

/**
 * Whether something has all the room it wants. Values from the chain can be of
 * any length, so no width that is known in advance answers this.
 */
export function useFits() {
  const [fits, setFits] = useState(true);
  const watch = useCallback((place: HTMLDivElement) => {
    // both widths are rounded, each in its own direction
    const measure = () => setFits(place.scrollWidth <= place.clientWidth + 1);
    // before the first paint, or a wide table would widen the page for a blink
    measure();
    const observer = new ResizeObserver(measure);
    for (const box of [place, ...place.children]) {
      observer.observe(box);
    }
    return () => observer.disconnect();
  }, []);
  return [watch, fits] as const;
}
