import type { PricePoint } from "@/lib/market";

const SCALE = 10n ** 30n; // prices can be as small as one stroop for billions
const LEAST_SHARE = 50n; // the height is worth a fiftieth of the price, or more

/** Where a price goes on a drawing, in shares of its width and height. */
export interface Spot {
  x: number;
  y: number;
}

/** The same place on a canvas of 100 by 100, the way a path writes it. */
export function place({ x, y }: Spot): string {
  return `${(x * 100).toFixed(3)} ${(y * 100).toFixed(3)}`;
}

export interface PriceCurve {
  spots: Spot[];
  lowest: PricePoint;
  highest: PricePoint;
}

/**
 * Spreads prices between the lowest and the highest of them. Those that hardly
 * move stay near the middle, or a token that is worth a dollar would look wild.
 * The shares are for the drawing only; what a reader sees as a number is the
 * exact price.
 */
export function curveOf(
  points: PricePoint[],
  { start, end, step }: { start: number; end: number; step: number },
): PriceCurve | undefined {
  if (points.length === 0) {
    return undefined;
  }
  const values = points.map(({ price: { n, d } }) => (n * SCALE) / d);
  const low = values.reduce((least, value) => (value < least ? value : least));
  const high = values.reduce((most, value) => (value > most ? value : most));
  const least = (low + high) / 2n / LEAST_SHARE || 1n;
  const spread = high - low > least ? high - low : least;
  return {
    lowest: points[values.indexOf(low)],
    highest: points[values.indexOf(high)],
    spots: points.map(({ at }, index) => ({
      // a price is the last one of its step
      x: Math.min(1, Math.max(0, (at + step - start) / (end - start))),
      y:
        Number(((low + high + spread - 2n * values[index]) * 5_000n) / spread) /
        1e4,
    })),
  };
}

/** The spot next to a share of the width. */
export function nearestSpot(spots: Spot[], x: number): number {
  let nearest = 0;
  for (const [index, spot] of spots.entries()) {
    if (Math.abs(spot.x - x) <= Math.abs(spots[nearest].x - x)) {
      nearest = index;
    }
  }
  return nearest;
}

/** Spreads amounts evenly in time, between nothing and the largest of them. */
export function pulseOf(amounts: number[]): Spot[] {
  const most = Math.max(1, ...amounts);
  const last = Math.max(1, amounts.length - 1);
  return amounts.map((amount, index) => ({
    x: index / last,
    y: 1 - amount / most,
  }));
}

/**
 * Spreads amounts over slots of the same width, each in the middle of its own,
 * between nothing and the largest of them.
 */
export function slotsOf(amounts: number[]): Spot[] {
  const most = Math.max(1, ...amounts);
  return amounts.map((amount, index) => ({
    x: (index + 0.5) / amounts.length,
    y: 1 - amount / most,
  }));
}
