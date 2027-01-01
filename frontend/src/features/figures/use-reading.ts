import { useEffect, useRef, useState, type RefObject } from "react";
import type { Pointed } from "@/components/chart-steps";

/** What a reader points at: a day, one of the parts, or both. */
export interface Reading {
  /** holds all that is read together, so that a tap elsewhere ends it */
  root: RefObject<HTMLDivElement | null>;
  /** the index of the day, missing as long as it is about now */
  day?: number;
  /** the place of the part among the colors */
  slot?: number;
  /** whether it stays after a finger is lifted */
  isHeld: boolean;
  readDay: (day?: number, at?: Pointed) => void;
  markSlot: (slot?: number, isTouch?: boolean) => void;
  end: () => void;
}

/** One reading for a drawing over time and all that says what is in it. */
export function useReading(days: { at: number }[]): Reading {
  const root = useRef<HTMLDivElement>(null);
  // a moment rather than an index, which another number of days would change
  const [at, setAt] = useState<number>();
  const [slot, setSlot] = useState<number>();
  const [isHeld, setIsHeld] = useState(false);

  function end() {
    setAt(undefined);
    setSlot(undefined);
    setIsHeld(false);
  }

  useEffect(() => {
    if (!isHeld) {
      return;
    }
    function leave({ target }: globalThis.PointerEvent) {
      if (!root.current?.contains(target as Node)) {
        end();
      }
    }
    document.addEventListener("pointerdown", leave);
    return () => document.removeEventListener("pointerdown", leave);
  }, [isHeld]);

  const day =
    at === undefined ? -1 : days.findIndex((reading) => reading.at === at);

  return {
    root,
    day: day === -1 ? undefined : day,
    slot,
    isHeld,
    readDay: (index, pointed) => {
      if (index === undefined) {
        // the focus goes before a finger is done
        if (!isHeld) {
          end();
        }
        return;
      }
      setAt(days[index].at);
      setIsHeld(pointed?.isTouch ?? false);
    },
    markSlot: (next, isTouch = false) => {
      if (next === undefined && isHeld) {
        return;
      }
      setSlot(next);
      if (isTouch) {
        setIsHeld(next !== undefined || at !== undefined);
      }
    },
    end,
  };
}
