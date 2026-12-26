import { useEffect, useState, type RefObject } from "react";

/** What reads as "somebody is busy with this", for the mouse and the keys. */
export function isInUse(place: HTMLElement | null): boolean {
  if (place === null) {
    return false;
  }
  // a finger leaves :hover behind on what it touched last
  const isPointedAt =
    matchMedia("(hover: hover)").matches && place.matches(":hover");
  return (
    isPointedAt ||
    place.querySelector(":focus-visible, [open], [aria-pressed=true]") !== null
  );
}

/**
 * A value that changes by itself, held while somebody is busy with the place
 * that shows it, so that nothing moves away from under the pointer.
 */
export function useStill<T>(value: T, place: RefObject<HTMLElement | null>): T {
  const [shown, setShown] = useState(value);
  useEffect(() => {
    if (!isInUse(place.current)) {
      setShown(value);
    }
  }, [value, place]);
  return shown;
}
