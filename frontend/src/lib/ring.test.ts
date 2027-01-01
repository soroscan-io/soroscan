import { expect, test } from "vitest";
import { arcAt, arcsOf } from "./ring";

test("arcs follow each other once around", () => {
  expect(arcsOf([75n, 25n])).toEqual([
    { start: 0, length: 0.75 },
    { start: 0.75, length: 0.25 },
  ]);
});

test("an amount too small to see has no arc that looks larger than it", () => {
  const arcs = arcsOf([10n ** 30n, 1n]);
  expect(arcs[1].length).toBe(0);
  expect(arcs[0].length).toBeCloseTo(1);
  expect(arcsOf([0n, 0n]).map(({ length }) => length)).toEqual([0, 0]);
});

test("finds the arc at a place on the way around", () => {
  const arcs = arcsOf([75n, 0n, 25n]);
  expect(arcAt(arcs, 0)).toBe(0);
  expect(arcAt(arcs, 0.74)).toBe(0);
  expect(arcAt(arcs, 0.75)).toBe(2);
  expect(arcAt(arcsOf([0n]), 0.5)).toBeUndefined();
});
