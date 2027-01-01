import { expect, test } from "vitest";
import { spotsBetween } from "./spots";

const FLAT = [
  { x: 0, y: 1 },
  { x: 1, y: 1 },
];
const BENT = [
  { x: 0, y: 0 },
  { x: 0.5, y: 1 },
  { x: 1, y: 0 },
];

test("a line turns into one with more spots, and back", () => {
  expect(spotsBetween(FLAT, BENT)(0)).toEqual([
    { x: 0, y: 1 },
    { x: 0.5, y: 1 },
    { x: 1, y: 1 },
  ]);
  expect(spotsBetween(FLAT, BENT)(0.5).map(({ y }) => y)).toEqual([
    0.5, 1, 0.5,
  ]);
  expect(spotsBetween(BENT, FLAT)(1)).toBe(FLAT);
});

test("a line that begins later is held at its ends", () => {
  const late = [{ x: 1, y: 0.2 }];
  expect(spotsBetween(late, FLAT)(0).map(({ y }) => y)).toEqual([0.2, 0.2]);
});
