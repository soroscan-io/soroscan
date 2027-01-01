import type { Spot } from "@/lib/curve";

/** Amounts at a moment, each for a line of its own. */
interface Moment {
  at: number;
  amounts: bigint[];
  /** whether their sum, which is not drawn now, waits at the top */
  isApart?: boolean;
}

/** Where amounts are drawn: each as high as it is itself, from nothing upwards. */
export interface AmountLines {
  /** for each moment, a spot for every amount */
  spots: Spot[][];
  /** moments that follow each other without a gap, as first and last index */
  runs: [number, number][];
  /** round amounts to read the height by, from nothing upwards */
  ticks: { y: number; amount: bigint }[];
  /** the first and the last moment */
  span: [number, number];
  /** what its whole height stands for, for the drawing alone */
  top: number;
}

const DAY = 24 * 60 * 60_000;
const LONGEST_STEP = 1.5 * DAY;
const MOST_TICKS = 5n;

/** The distance between two ticks: one, two or five of a power of ten. */
function stepFor(most: bigint, least: bigint): bigint {
  for (let power = least; ; power *= 10n) {
    for (const times of [1n, 2n, 5n]) {
      if (power * times * MOST_TICKS >= most) {
        return power * times;
      }
    }
  }
}

/** Puts amounts on a drawing that begins at nothing and ends at the largest. */
export function linesOf(moments: Moment[], unit: bigint): AmountLines {
  const most = moments
    .flatMap(({ amounts }) => amounts)
    .reduce((high, one) => (one > high ? one : high), 0n);
  const step = stepFor(most, unit);
  const top = most || step;
  const heightOf = (amount: bigint) =>
    1 - Number((amount * 100_000n) / top) / 100_000;
  const [first, last] = [moments[0].at, moments[moments.length - 1].at];

  const spots = moments.map(({ at, amounts, isApart }) => {
    const x = last === first ? 1 : (at - first) / (last - first);
    const places = amounts.map((amount) => ({ x, y: heightOf(amount) }));
    return isApart ? [...places, { x, y: 0 }] : places;
  });
  const runs: [number, number][] = [];
  for (const [index, { at }] of moments.entries()) {
    if (index > 0 && at - moments[index - 1].at <= LONGEST_STEP) {
      runs[runs.length - 1][1] = index;
    } else {
      runs.push([index, index]);
    }
  }
  const ticks = Array.from({ length: Number(top / step) + 1 }, (_, index) => {
    const amount = step * BigInt(index);
    return { y: heightOf(amount), amount };
  });
  return { spots, runs, ticks, span: [first, last], top: Number(top) };
}

const REACH = 0.12; // of the height; further away nobody means that line
const SAME = 0.02; // nobody can point at one of two that are this close

/**
 * The line that a height on a day is meant for, if one is near. Of those that
 * lie on each other it is the highest, or the last one, which is on top.
 */
export function nearestLine(spots: Spot[], y: number): number | undefined {
  const away = spots.map((spot) => Math.abs(spot.y - y));
  const least = Math.min(...away);
  if (least > REACH) {
    return undefined;
  }
  return [...spots.keys()]
    .filter((line) => away[line] <= least + SAME)
    .reduce((high, line) => (spots[line].y <= spots[high].y ? line : high));
}
