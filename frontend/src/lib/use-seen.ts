import { useCallback, useState } from "react";
import { isStill } from "@/lib/motion";

/** Whether something has been on the screen, for what draws itself once. */
export function useSeen<Place extends Element>() {
  const [isSeen, setIsSeen] = useState(isStill);
  const watch = useCallback((place: Place) => {
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some(({ isIntersecting }) => isIntersecting)) {
          setIsSeen(true);
          observer.disconnect();
        }
      },
      // not while only its first line looks over the edge
      { rootMargin: "0px 0px -12% 0px" },
    );
    observer.observe(place);
    return () => observer.disconnect();
  }, []);
  return [watch, isSeen] as const;
}
