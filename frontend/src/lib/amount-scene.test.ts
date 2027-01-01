import { expect, test } from "vitest";
import { linesOf } from "./amount-lines";
import {
  linePath,
  sceneOf,
  surfacePath,
  wayBetween,
  zoomOf,
} from "./amount-scene";

const DAY = 24 * 60 * 60_000;
const sceneFor = (...piles: [day: number, ...amounts: bigint[]][]) =>
  sceneOf(
    linesOf(
      piles.map(([day, ...amounts]) => ({ at: day * DAY, amounts })),
      1n,
    ),
  );

test("the same days move from one height to the other", () => {
  const from = sceneFor([0, 10n, 0n, 10n], [1, 10n, 0n, 10n]);
  const to = sceneFor([0, 5n, 5n, 10n], [1, 5n, 5n, 10n]);
  const way = wayBetween(from, to);
  expect(way(0.5).spots[0].map(({ y }) => y)).toEqual([0.25, 0.75, 0]);
  expect(way(1)).toBe(to);
});

test("another range is looked at from closer, without a day in between", () => {
  const long = sceneFor([0, 10n], [1, 20n], [2, 10n], [3, 10n], [4, 10n]);
  const short = sceneFor([2, 10n], [3, 10n], [4, 10n]);
  for (const way of [wayBetween(long, short), wayBetween(short, long)]) {
    expect(way(0.5).spots).toBe(long.spots);
    expect(way(0.5).view.span).toEqual([DAY, 4 * DAY]);
  }
  expect(zoomOf(long)).toBe("matrix(1 0 0 1 0 0)");
  expect(zoomOf(wayBetween(long, short)(0.999_999))).toMatch(/^matrix\(1\.99/);
});

test("a way that was left in the middle goes on from there", () => {
  const one = sceneFor([0, 10n, 0n, 10n], [1, 10n, 0n, 10n]);
  const other = sceneFor([0, 5n, 5n, 10n], [1, 5n, 5n, 10n]);
  const middle = wayBetween(one, other)(0.5);
  expect(wayBetween(middle, one)(0).spots[0][0].y).toBe(0.25);
});

test("a gap stays a gap", () => {
  const scene = sceneFor([0, 1n], [1, 1n], [4, 1n], [5, 1n]);
  expect(surfacePath(scene, 0).match(/M/g)).toHaveLength(2);
  expect(linePath(scene, 0).match(/M/g)).toHaveLength(2);
});

test("a line and its surface know nothing of the other amounts", () => {
  const scene = sceneFor([0, 75n, 25n, 100n], [1, 50n, 50n, 100n]);
  expect(linePath(scene, 1)).toBe("M0.000 75.000L100.000 50.000");
  expect(surfacePath(scene, 1)).toBe(
    "M0.000 75.000L100.000 50.000L100.000 100.000L0.000 100.000Z",
  );
});
