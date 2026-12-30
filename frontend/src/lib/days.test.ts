import { afterEach, expect, test, vi } from "vitest";
import {
  ALL_DAYS,
  dayBoundIso,
  dayDate,
  daysText,
  isLimited,
  readDays,
  writeDays,
} from "./days";

afterEach(() => {
  vi.unstubAllEnvs();
});

test("a day is read only when there is one", () => {
  expect(dayDate("2017-06-05")).toEqual(new Date(2017, 5, 5));
  expect(dayDate("2020-02-29")).toEqual(new Date(2020, 1, 29));
  for (const wrong of ["", "2017-02-29", "2017-13-01", "2017-6-5", "June"]) {
    expect(dayDate(wrong)).toBeUndefined();
  }
});

test("a day runs from its first second to its last in the reader's time", () => {
  const [start, end] = [false, true].map((isEnd) =>
    Date.parse(dayBoundIso("2017-06-05", isEnd) ?? ""),
  );
  expect(start).toBe(new Date(2017, 5, 5).getTime());
  expect(end).toBe(new Date(2017, 5, 5, 23, 59, 59).getTime());
  expect(dayBoundIso("2017-06-05", true)).toMatch(/^[\d-]+T[\d:]+Z$/);
  expect(dayBoundIso("", true)).toBeUndefined();
});

test.each([
  // the clocks go back at midnight, which makes the day an hour longer
  ["America/Santiago", "2026-04-04", "T03:00:00Z", "2026-04-05T03:59:59Z"],
  ["Africa/Cairo", "2026-10-29", "T21:00:00Z", "2026-10-29T21:59:59Z"],
  // and here they go forward at midnight, so the next day begins at one
  ["America/Santiago", "2026-09-05", "T04:00:00Z", "2026-09-06T03:59:59Z"],
  // in the middle of the night
  ["Europe/Berlin", "2026-10-25", "T22:00:00Z", "2026-10-25T22:59:59Z"],
])("in %s the day of %s has all of its hours", (zone, day, start, end) => {
  vi.stubEnv("TZ", zone);
  expect(dayBoundIso(day, false)).toContain(start);
  expect(dayBoundIso(day, true)).toBe(end);
});

test("days stand in the address, beside whatever else is there", () => {
  const days = { from: "2017-06-01", to: "2017-06-30" };
  const params = writeDays(new URLSearchParams("tab=history"), days);
  expect(params.toString()).toBe("tab=history&from=2017-06-01&to=2017-06-30");
  expect(readDays(params)).toEqual(days);
  expect(writeDays(params, ALL_DAYS).toString()).toBe("tab=history");
});

test("a mistyped day is an open end", () => {
  const days = readDays(new URLSearchParams("from=yesterday&to=2017-06-30"));
  expect(days).toEqual({ from: "", to: "2017-06-30" });
  expect(isLimited(days)).toBe(true);
  expect(isLimited(readDays(new URLSearchParams("from=2017-06-31")))).toBe(
    false,
  );
});

test("days that stand the wrong way round are read the other way", () => {
  const read = (text: string) => readDays(new URLSearchParams(text));
  const june = { from: "2017-06-01", to: "2017-06-30" };
  expect(read("from=2017-06-30&to=2017-06-01")).toEqual(june);
  expect(read("from=2017-06-01&to=2017-06-30")).toEqual(june);
  expect(read("from=2017-06-30")).toEqual({ from: "2017-06-30", to: "" });
});

test.each([
  ["2017-06-05", "2017-06-05", "on Jun 5, 2017"],
  ["2017-06-01", "2017-06-30", "from Jun 1 to Jun 30, 2017"],
  ["2016-12-30", "2017-01-02", "from Dec 30, 2016 to Jan 2, 2017"],
  ["", "2017-06-30", "up to Jun 30, 2017"],
  ["2017-06-01", "", "since Jun 1, 2017"],
])("the days from %s to %s read %s", (from, to, text) => {
  expect(daysText({ from, to })).toBe(text);
});
