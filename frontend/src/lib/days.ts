import { formatDate, formatDay } from "@/lib/format";

/**
 * Some days in a row, written like 2017-06-30 and in the reader's own time.
 * An end that is open is empty.
 */
export interface Days {
  from: string;
  to: string;
}

export const ALL_DAYS: Days = { from: "", to: "" };

export function isLimited({ from, to }: Days): boolean {
  return from !== "" || to !== "";
}

export function dayString(date: Date): string {
  return [
    date.getFullYear(),
    String(date.getMonth() + 1).padStart(2, "0"),
    String(date.getDate()).padStart(2, "0"),
  ].join("-");
}

/** The beginning of a day. Undefined for an open end and for no real day. */
export function dayDate(value: string): Date | undefined {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    return undefined;
  }
  const [year, month, day] = value.split("-").map(Number);
  const date = new Date(year, month - 1, day);
  return dayString(date) === value ? date : undefined;
}

// the rows show close times in the reader's own zone, so the picked days
// bound whole local days, converted to instants for whoever is asked
export function dayBoundIso(value: string, end: boolean): string | undefined {
  const date = dayDate(value);
  if (date === undefined) {
    return undefined;
  }
  if (end) {
    // counted back from the next day, since where the clocks go back at
    // midnight the last hour of a day comes twice
    date.setDate(date.getDate() + 1);
    date.setTime(date.getTime() - 1_000);
  }
  return date.toISOString().replace(/\.\d{3}Z$/, "Z");
}

/**
 * Whatever is mistyped in an address counts as an open end, and days that
 * stand the wrong way round are read the other way.
 */
export function readDays(params: URLSearchParams): Days {
  const read = (name: keyof Days) => {
    const value = params.get(name) ?? "";
    return dayDate(value) === undefined ? "" : value;
  };
  const [from, to] = [read("from"), read("to")];
  return to !== "" && from > to ? { from: to, to: from } : { from, to };
}

/** The address with these days in place of those it had. */
export function writeDays(params: URLSearchParams, days: Days) {
  const next = new URLSearchParams(params);
  for (const name of ["from", "to"] as const) {
    if (days[name] === "") {
      next.delete(name);
    } else {
      next.set(name, days[name]);
    }
  }
  return next;
}

/** The days as they stand in a sentence, for example "on Jun 5, 2017". */
export function daysText({ from, to }: Days): string {
  const [first, last] = [dayDate(from), dayDate(to)];
  const text = (day: Date) => formatDay(day.getTime());
  if (first === undefined) {
    return last === undefined ? "at any time" : `up to ${text(last)}`;
  }
  if (last === undefined) {
    return `since ${text(first)}`;
  }
  if (from === to) {
    return `on ${text(first)}`;
  }
  // the year once, where both days are in the same one
  const start =
    first.getFullYear() === last.getFullYear()
      ? formatDate(first.getTime())
      : text(first);
  return `from ${start} to ${text(last)}`;
}
