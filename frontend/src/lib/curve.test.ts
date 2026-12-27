import { expect, test } from "vitest";
import { curveOf, nearestSpot, place, pulseOf, slotsOf } from "./curve";

const HOUR = 3_600_000;
const period = { start: 0, end: 10 * HOUR, step: HOUR };
const point = (hour: number, n: bigint, d = 1n) => ({
  at: hour * HOUR,
  price: { n, d },
});

test("spreads prices between the lowest and the highest", () => {
  const curve = curveOf([point(0, 10n), point(4, 20n), point(9, 15n)], period)!;
  expect(curve.spots).toEqual([
    { x: 0.1, y: 1 },
    { x: 0.5, y: 0 },
    { x: 1, y: 0.5 },
  ]);
  expect(curve.lowest.at).toBe(0);
  expect(curve.highest.at).toBe(4 * HOUR);
});

test("prices far below what a number can tell apart still move the line", () => {
  const tiny = 10n ** 14n;
  const curve = curveOf([point(1, 3n, tiny), point(2, 4n, tiny)], period)!;
  expect(curve.spots.map(({ y }) => y)).toEqual([1, 0]);
});

test("a price that never moved is a line through the middle", () => {
  for (const price of [5n, 0n]) {
    const curve = curveOf([point(1, price), point(2, price)], period)!;
    expect(curve.spots.map(({ y }) => y)).toEqual([0.5, 0.5]);
  }
});

test("a price that hardly moves stays near the middle", () => {
  const dollar = curveOf([point(1, 9_990n), point(2, 10_010n)], period)!;
  expect(dollar.spots.map(({ y }) => y)).toEqual([0.55, 0.45]);
  // two in a hundred fill the height, and so does everything above
  const moved = curveOf([point(1, 9_900n), point(2, 10_100n)], period)!;
  expect(moved.spots.map(({ y }) => y)).toEqual([1, 0]);
});

test("the step that still runs does not leave the drawing", () => {
  const curve = curveOf([point(10, 5n)], period)!;
  expect(curve.spots[0].x).toBe(1);
  expect(curveOf([], period)).toBeUndefined();
});

test("amounts stand on the ground and reach as high as the largest", () => {
  expect(pulseOf([5, 0, 10])).toEqual([
    { x: 0, y: 0.5 },
    { x: 0.5, y: 1 },
    { x: 1, y: 0 },
  ]);
  expect(pulseOf([0, 0]).map(({ y }) => y)).toEqual([1, 1]);
  expect(pulseOf([3])).toEqual([{ x: 0, y: 0 }]);
  expect(pulseOf([])).toEqual([]);
});

test("bars stand in the middle of slots of the same width", () => {
  expect(slotsOf([5, 0, 10, 10])).toEqual([
    { x: 0.125, y: 0.5 },
    { x: 0.375, y: 1 },
    { x: 0.625, y: 0 },
    { x: 0.875, y: 0 },
  ]);
  expect(slotsOf([0, 0]).map(({ y }) => y)).toEqual([1, 1]);
});

test("a place on the canvas is written without an exponent", () => {
  expect(place({ x: 1e-9, y: 1 / 3 })).toBe("0.000 33.333");
});

test("finds the spot next to the pointer", () => {
  const spots = [0.1, 0.5, 1].map((x) => ({ x, y: 0 }));
  expect(nearestSpot(spots, 0)).toBe(0);
  expect(nearestSpot(spots, 0.4)).toBe(1);
  expect(nearestSpot(spots, 0.9)).toBe(2);
});
