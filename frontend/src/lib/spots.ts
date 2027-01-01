import type { Spot } from "@/lib/curve";
import { between } from "@/lib/motion";

/** How high a line is at a place between its spots. */
function heightAt(spots: Spot[], x: number): number {
  const after = spots.findIndex((spot) => spot.x >= x);
  if (after <= 0) {
    return spots[after === 0 ? 0 : spots.length - 1].y;
  }
  const [left, right] = [spots[after - 1], spots[after]];
  return between(left.y, right.y, (x - left.x) / (right.x - left.x));
}

/**
 * The way from one line to another, which can have more spots or fewer. It is
 * for the eye alone: no reading is ever taken from it.
 */
export function spotsBetween(
  from: Spot[],
  to: Spot[],
): (share: number) => Spot[] {
  const across = [...new Set([...from, ...to].map(({ x }) => x))].sort(
    (a, b) => a - b,
  );
  const ways = across.map((x) => [heightAt(from, x), heightAt(to, x)]);
  return (share) =>
    share === 1
      ? to
      : across.map((x, index) => ({
          x,
          y: between(ways[index][0], ways[index][1], share),
        }));
}
