import { formatDate, formatHour, formatMoment } from "@/lib/format";
import type { ActivityPeriod, ContractActivity } from "@/lib/indexer/client";

// an hour is told in the reader's own time, but a counted day is one in UTC
function utc(options: Intl.DateTimeFormatOptions) {
  return new Intl.DateTimeFormat("en-US", { ...options, timeZone: "UTC" });
}

const WEEKDAY = utc({ weekday: "short" });
const DAY = utc({ month: "short", day: "numeric" });
const WEEKDAY_AND_DAY = utc({
  weekday: "short",
  month: "short",
  day: "numeric",
});
const MONTH = utc({ month: "short" });
const FULL_DATE = utc({ year: "numeric", month: "short", day: "numeric" });

/** Calls over a period, step by step. */
export type Steps = Pick<
  ContractActivity,
  "period" | "from" | "to" | "stepSeconds" | "steps"
>;

function startsOf({ from, stepSeconds, steps }: Steps): number[] {
  return steps.map((_, index) => Date.parse(from) + index * stepSeconds * 1000);
}

/** When one step of a period was. */
export function momentOf(activity: Steps, index: number): string {
  const start = startsOf(activity)[index];
  switch (activity.period) {
    case "day": {
      const end = start + activity.stepSeconds * 1000;
      return `${formatMoment(start)} to ${formatHour(end)}`;
    }
    case "week":
    case "month":
      return WEEKDAY_AND_DAY.format(start);
    case "year":
      return `7 days from ${FULL_DATE.format(start)}`;
  }
}

/** Up to when the calls of a period are counted. */
export function endOf({ period, to }: Steps): string {
  const end = Date.parse(to);
  return period === "day" ? formatMoment(end) : `${DAY.format(end)}, 00:00 UTC`;
}

const DAYS_APART = 7;

/** The steps to name below a drawing, at full hours, dates or months. */
export function marksOf(activity: Steps): {
  index: number;
  text: string;
  isMinor: boolean;
}[] {
  const starts = startsOf(activity);
  const named: Record<
    ActivityPeriod,
    (start: number, index: number) => { text: string; isMinor?: boolean } | null
  > = {
    day: (start) => {
      const hour = new Date(start).getHours();
      if (hour % 3 !== 0) {
        return null;
      }
      return {
        // where a new day begins, its date says more than midnight
        text: hour === 0 ? formatDate(start) : formatHour(start),
        isMinor: hour % 6 !== 0,
      };
    },
    week: (start) => ({ text: WEEKDAY.format(start) }),
    month: (start, index) =>
      (starts.length - 1 - index) % DAYS_APART === 0
        ? { text: DAY.format(start) }
        : null,
    year: (start, index) => {
      const month = new Date(start).getUTCMonth();
      const isFirst =
        index > 0 && new Date(starts[index - 1]).getUTCMonth() !== month;
      return isFirst
        ? { text: MONTH.format(start), isMinor: month % 3 !== 0 }
        : null;
    },
  };
  return starts.flatMap((start, index) => {
    const mark = named[activity.period](start, index);
    return mark === null ? [] : [{ index, isMinor: false, ...mark }];
  });
}
