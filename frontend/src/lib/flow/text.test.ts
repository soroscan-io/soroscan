import { expect, test } from "vitest";
import {
  emptyText,
  movedText,
  formatGlance,
  formatLarge,
  formatShare,
  formatSpan,
} from "./text";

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

test("a share is not all of it as long as anything is missing", () => {
  expect(formatShare(0.994)).toBe("99%");
  expect(formatShare(0.9996)).toBe(">99%");
});

test("a span reads in minutes, then in hours, days and years", () => {
  const minute = 60_000;
  expect(formatSpan(4_000)).toBe("1 minute");
  expect(formatSpan(12 * minute)).toBe("12 minutes");
  expect(formatSpan(61 * minute)).toBe("1 hour");
  expect(formatSpan(20 * 60 * minute)).toBe("20 hours");
  expect(formatSpan(47 * 60 * minute)).toBe("47 hours");
  expect(formatSpan(11 * 24 * 60 * minute)).toBe("11 days");
  expect(formatSpan(729 * 24 * 60 * minute)).toBe("729 days");
  expect(formatSpan(5 * 365.25 * 24 * 60 * minute)).toBe("5 years");
});

test("writes a large amount in words", () => {
  const one = 10_000_000n;
  expect(formatLarge(999_999n * one)).toBe("999,999");
  expect(formatLarge(286_497_628n * one)).toBe("286.5 million");
  expect(formatLarge(105_443_902_087n * one)).toBe("105.4 billion");
  // more than a number can hold
  expect(formatLarge(9_223_372_036_854_775_807n * one)).toBe(
    "9,223,372 trillion",
  );
});

test("what did not happen is only said of the days that are known", () => {
  const known = {
    since: "2026-12-21T12:00:00Z",
    until: "2026-12-25T12:00:00Z",
  };
  const all = { until: known.until };
  expect(emptyText("in", "EURC-GA", true, known, false)).toBe(
    "No EURC reached this account from Dec 21, 2026 up to Dec 25, 2026.",
  );
  expect(emptyText("out", "XLM", true, all, false)).toBe(
    "No XLM left this account up to Dec 25, 2026.",
  );
  expect(emptyText("out", "XLM", false, known, false)).toBe(
    "No XLM has left this account since the money arrived, up to Dec 25, 2026.",
  );
  expect(emptyText("in", "XLM", false, known, false)).toMatch(
    /back to Dec 21, 2026\.$/,
  );
  expect(emptyText("out", "XLM", false, known, true)).toMatch(
    /but there are more\.$/,
  );
  expect(emptyText("out", "XLM", false, undefined, true)).toBe(
    "No XLM has left this account since the money arrived.",
  );
});

test("money that was not followed is not said to have stayed", () => {
  const until = "2026-12-25T12:00:00Z";
  expect(movedText(0, true, until)).toMatch(/^No later payment or trade/);
  expect(movedText(0, false, until)).toBe(
    "From there it was not followed further.",
  );
  expect(movedText(1, true, until)).toContain("1 later payment or trade,");
});
