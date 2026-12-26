import { expect, test } from "vitest";
import { formatGlance, formatShare, formatSpan } from "./text";

test.each([
  [400_040_000_000_000n, "40,004,000"],
  [12_345_678_900_000n, "1,234,567"],
  [9_999_999_999n, "999.99"],
  [15_000_000n, "1.5"],
  [9_999_999n, "0.9999999"],
  [1n, "0.0000001"],
])("%s stroops read as %s", (stroops, text) => {
  expect(formatGlance(stroops)).toBe(text);
});

test("a share is a whole percent, and never none", () => {
  expect(formatShare(1)).toBe("100%");
  expect(formatShare(0.625)).toBe("63%");
  expect(formatShare(0.0004)).toBe("<1%");
});

test("a span reads in minutes, then in hours", () => {
  const minute = 60_000;
  expect(formatSpan(4_000)).toBe("1 minute");
  expect(formatSpan(12 * minute)).toBe("12 minutes");
  expect(formatSpan(61 * minute)).toBe("1 hour");
  expect(formatSpan(20 * 60 * minute)).toBe("20 hours");
});
