export type Direction = "up" | "down" | "same";

/** How a count moved, the way a reader would say it. */
interface Growth {
  direction: Direction;
  text: string;
}

const MANY = 10; // from here on a multiple says more than a percentage

/** Compares a count with an earlier one, which cannot be zero. */
export function growthBetween(before: number, after: number): Growth {
  const ratio = after / before;
  if (ratio >= MANY) {
    const times = Math.round(ratio).toLocaleString("en-US");
    return { direction: "up", text: `${times}x` };
  }
  const rounded = Math.round(((after - before) * 100) / before);
  if (rounded === 0) {
    // too small for an arrow, but not the same as no change
    return { direction: "same", text: after === before ? "0%" : "<1%" };
  }
  // as long as any is left, not all of it is gone
  const percent = after > 0 ? Math.max(-99, rounded) : rounded;
  return percent > 0
    ? { direction: "up", text: `+${percent}%` }
    : { direction: "down", text: `${percent}%` };
}
