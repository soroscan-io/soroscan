import { expect, test } from "vitest";
import type { ActivityPeriod } from "@/lib/indexer/client";
import { endOf, marksOf, momentOf } from "./step-times";

const HOUR = 3600;
const DAY = 24 * HOUR;

const SHAPES: Record<ActivityPeriod, { count: number; stepSeconds: number }> = {
  day: { count: 24, stepSeconds: HOUR },
  week: { count: 7, stepSeconds: DAY },
  month: { count: 30, stepSeconds: DAY },
  year: { count: 52, stepSeconds: 7 * DAY },
};

/** A period of nothing that ends at a moment. */
function periodUpTo(period: ActivityPeriod, to: string) {
  const { count, stepSeconds } = SHAPES[period];
  const start = Date.parse(to) - count * stepSeconds * 1000;
  return {
    period,
    from: new Date(start).toISOString(),
    to,
    stepSeconds,
    steps: Array<number>(count).fill(0),
  };
}

const DAY_UP_TO = periodUpTo("day", "2026-12-26T19:00:00Z");
const WEEK_UP_TO = periodUpTo("week", "2026-12-26T00:00:00Z");
const MONTH_UP_TO = periodUpTo("month", "2026-12-26T00:00:00Z");
const YEAR_UP_TO = periodUpTo("year", "2026-12-26T00:00:00Z");

test("a step says when it was, as exactly as it is long", () => {
  expect(momentOf(DAY_UP_TO, 0)).toBe("Dec 25, 19:00 to 20:00");
  expect(momentOf(DAY_UP_TO, 4)).toBe("Dec 25, 23:00 to 00:00");
  expect(momentOf(DAY_UP_TO, 23)).toBe("Dec 26, 18:00 to 19:00");
  // the last day that is over, not the one it is over with
  expect(momentOf(WEEK_UP_TO, 6)).toBe("Fri, Dec 25");
  expect(momentOf(MONTH_UP_TO, 0)).toBe("Thu, Nov 26");
  expect(momentOf(YEAR_UP_TO, 0)).toBe("7 days from Dec 27, 2025");
  expect(momentOf(YEAR_UP_TO, 51)).toBe("7 days from Dec 19, 2026");
});

test("says up to when calls are counted", () => {
  expect(endOf(DAY_UP_TO)).toBe("Dec 26, 19:00");
  expect(endOf(WEEK_UP_TO)).toBe("Dec 26, 00:00 UTC");
});

test("hours are named at round ones, and midnight by its date", () => {
  const marks = marksOf(DAY_UP_TO);
  expect(marks.map(({ text }) => text)).toEqual([
    "21:00",
    "Dec 26",
    "03:00",
    "06:00",
    "09:00",
    "12:00",
    "15:00",
    "18:00",
  ]);
  expect(marks[1]).toEqual({ index: 5, text: "Dec 26", isMinor: false });
  // every six hours remain where there is little room
  expect(
    marks.filter(({ isMinor }) => !isMinor).map(({ text }) => text),
  ).toEqual(["Dec 26", "06:00", "12:00", "18:00"]);
});

test("each day of a week has its name, a month one date a week", () => {
  expect(marksOf(WEEK_UP_TO).map(({ text }) => text)).toEqual([
    "Sat",
    "Sun",
    "Mon",
    "Tue",
    "Wed",
    "Thu",
    "Fri",
  ]);
  expect(
    marksOf(MONTH_UP_TO).map(({ index, text }) => `${index} ${text}`),
  ).toEqual(["1 Nov 27", "8 Dec 4", "15 Dec 11", "22 Dec 18", "29 Dec 25"]);
});

test("a year names every month once, where it begins", () => {
  const marks = marksOf(YEAR_UP_TO);
  expect(marks.map(({ text }) => text).join(" ")).toBe(
    "Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec",
  );
  expect(marks[0].index).toBe(1);
  expect(
    marks.filter(({ isMinor }) => !isMinor).map(({ text }) => text),
  ).toEqual(["Jan", "Apr", "Jul", "Oct"]);
});
