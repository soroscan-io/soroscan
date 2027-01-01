import { expect, test } from "vitest";
import { linesOf, nearestLine } from "./amount-lines";

const DAY = 24 * 60 * 60_000;
const on = (day: number, ...amounts: bigint[]) => ({ at: day * DAY, amounts });

test("each amount is as high as it is itself, whatever the others are", () => {
  const { spots, ticks } = linesOf(
    [on(0, 20n, 60n, 80n), on(1, 40n, 0n, 40n)],
    1n,
  );
  expect(spots).toEqual([
    [
      { x: 0, y: 0.75 },
      { x: 0, y: 0.25 },
      { x: 0, y: 0 },
    ],
    [
      { x: 1, y: 0.5 },
      { x: 1, y: 1 },
      { x: 1, y: 0.5 },
    ],
  ]);
  expect(ticks.map(({ amount }) => amount)).toEqual([0n, 20n, 40n, 60n, 80n]);
  // the same amount stands at the same height as the tick beside it
  for (const { amount, y } of ticks) {
    const alone = linesOf([on(0, amount, 80n)], 1n).spots[0][0];
    expect(alone.y).toBe(y);
  }
});

test("the highest day reaches the top, and no tick goes above it", () => {
  const { spots, ticks } = linesOf([on(0, 108n), on(1, 54n)], 1n);
  expect(spots.map(([{ y }]) => y)).toEqual([0, 0.5]);
  expect(ticks.map(({ amount }) => amount)).toEqual([0n, 50n, 100n]);
  expect(ticks.every(({ y }) => y >= 0)).toBe(true);
});

test("a day that nobody knows is a gap", () => {
  const moments = [0, 1, 4, 5, 6, 9].map((day) => on(day, 1n));
  expect(linesOf(moments, 1n).runs).toEqual([
    [0, 1],
    [2, 4],
    [5, 5],
  ]);
});

test("stands on its feet with nothing, one moment, or too much", () => {
  expect(linesOf([on(0, 0n)], 10n)).toEqual({
    spots: [[{ x: 1, y: 1 }]],
    runs: [[0, 0]],
    ticks: [
      { y: 1, amount: 0n },
      { y: 0, amount: 10n },
    ],
    span: [0, 0],
    top: 10,
  });
  const { spots, ticks } = linesOf([on(0, 2n ** 127n)], 1n);
  expect(spots[0][0].y).toBeGreaterThanOrEqual(0);
  expect(ticks.length).toBeLessThanOrEqual(5);
});

test("a sum that is not drawn leaves the whole height to its parts", () => {
  const { spots, top } = linesOf([{ ...on(0, 10n, 5n), isApart: true }], 1n);
  expect(top).toBe(10);
  expect(spots[0].map(({ y }) => y)).toEqual([0, 0.5, 0]);
});

test("a height is meant for the nearest line, or for none", () => {
  const day = [0.2, 0.6, 0.99, 1].map((y) => ({ x: 0, y }));
  expect(nearestLine(day, 0.25)).toBe(0);
  expect(nearestLine(day, 0.55)).toBe(1);
  expect(nearestLine(day, 0.4)).toBeUndefined();
  // the highest of those that nobody can tell apart
  expect(nearestLine(day, 1)).toBe(2);
  expect(nearestLine([day[1], day[1]], 0.6)).toBe(1);
});
