import { expect, test } from "vitest";
import { growthBetween } from "./growth";

test.each([
  [1_265_045, 1_770_634, "up", "+40%"],
  [71_640, 58_905, "down", "-18%"],
  [500, 500, "same", "0%"],
  // neither "+0%" nor "-0%", which would be a direction without a distance
  [10_000, 10_049, "same", "<1%"],
  [10_000, 9_951, "same", "<1%"],
  [10_000, 10_050, "up", "+1%"],
])("from %i to %i went %s by %s", (before, after, direction, text) => {
  expect(growthBetween(before, after)).toEqual({ direction, text });
});

test("a large gain is told as a multiple, not as a percentage", () => {
  expect(growthBetween(100, 999).text).toBe("+899%");
  expect(growthBetween(100, 1000).text).toBe("10x");
  expect(growthBetween(4, 14_308).text).toBe("3,577x");
});

test("only what is gone altogether lost all of it", () => {
  expect(growthBetween(1_000_000, 1).text).toBe("-99%");
  expect(growthBetween(1_000_000, 0)).toEqual({
    direction: "down",
    text: "-100%",
  });
});
