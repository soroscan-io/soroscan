import type { PricePoint } from "@/lib/market";

const SCALE = 10n ** 30n; // prices can be as small as one stroop for billions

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
 * Spreads prices between the lowest and the highest of them. The shares are
 * for the drawing only; what a reader sees as a number is the exact price.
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
  return {
    lowest: points[values.indexOf(low)],
    highest: points[values.indexOf(high)],
    spots: points.map(({ at }, index) => ({
      // a price is the last one of its step
      x: Math.min(1, Math.max(0, (at + step - start) / (end - start))),
      y:
        high === low
          ? 0.5
          : 1 - Number(((values[index] - low) * 10_000n) / (high - low)) / 1e4,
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
