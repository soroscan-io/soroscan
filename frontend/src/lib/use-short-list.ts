import { useRef, type MouseEvent, type RefObject } from "react";
import { flushSync } from "react-dom";
import { useOpened } from "@/lib/use-opened";

/** What a table that starts short shows of its rows. */
export interface ShortList {
  /** how many of them */
  shown: number;
  /** how many come next */
  next: number;
  total: number;
  /** whether there are more than the first few */
  isLong: boolean;
  /** for the row that came first when somebody asked for more */
  refOf: (index: number) => RefObject<HTMLTableRowElement | null> | undefined;
  open: () => void;
  close: (event: MouseEvent) => void;
}

/** Shows the first few rows until somebody asks for more. */
export function useShortList(
  name: string,
  {
    total,
    atFirst,
    atOnce = total - atFirst,
  }: {
    total: number;
    atFirst: number;
    /** how many come each time, where all the rest would be too much */
    atOnce?: number;
  },
): ShortList {
  const [times, setTimes] = useOpened(name);
  const newest = useRef<HTMLTableRowElement>(null);
  const shown = Math.min(atFirst + times * atOnce, total);

  // the button is far down then, and would leave the keyboard below all rows
  function open() {
    flushSync(() => setTimes(times + 1));
    newest.current?.focus({ preventScroll: true });
  }

  // the list ends far above then, and would leave the reader below it
  function close({ currentTarget }: MouseEvent) {
    flushSync(() => setTimes(0));
    currentTarget.scrollIntoView({ block: "nearest" });
  }

  return {
    shown,
    next: Math.min(atOnce, total - shown),
    total,
    isLong: total > atFirst,
    refOf: (index) =>
      times > 0 && index === atFirst + (times - 1) * atOnce
        ? newest
        : undefined,
    open,
    close,
  };
}
