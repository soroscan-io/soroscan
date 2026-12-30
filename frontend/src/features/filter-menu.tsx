import { useState, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import type { LucideIcon } from "lucide-react";
import type { DateRange } from "react-day-picker";
import { PartNotLoaded } from "@/components/explanation";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import { Skeleton } from "@/components/ui/skeleton";
import { codeQuery } from "@/lib/code-query";
import { dayDate, dayString, isLimited, type Days } from "@/lib/days";
import { cn } from "@/lib/utils";

/** What limits a long list, behind a button in the bar above it. */
export function FilterMenu({
  label,
  icon: Icon,
  isActive,
  onClear,
  children,
}: {
  label: string;
  icon: LucideIcon;
  isActive: boolean;
  onClear: () => void;
  children: ReactNode;
}) {
  return (
    <Popover>
      <PopoverTrigger asChild>
        <button
          type="button"
          aria-label={label}
          className={cn(
            "flex size-9 items-center justify-center rounded-lg border transition-colors hover:bg-muted",
            isActive ? "bg-muted text-foreground" : "text-muted-foreground",
          )}
        >
          <Icon className="size-4" aria-hidden="true" />
        </button>
      </PopoverTrigger>
      <PopoverContent
        align="end"
        aria-label={label}
        className="flex w-auto flex-col gap-3"
      >
        {children}
        <button
          type="button"
          // a button that is really switched off would lose the focus
          aria-disabled={!isActive}
          className="h-9 rounded-lg border px-3 text-sm text-muted-foreground transition-colors hover:bg-muted hover:text-foreground aria-disabled:pointer-events-none aria-disabled:opacity-40"
          onClick={() => {
            if (isActive) {
              onClear();
            }
          }}
        >
          Clear
        </button>
      </PopoverContent>
    </Popover>
  );
}

const calendarQuery = codeQuery(
  "calendar",
  () => import("@/components/ui/calendar"),
);

/** Where a calendar begins that goes back for years, and where it opens. */
interface LongCalendar {
  earliest: Date;
  opensAt?: Date;
}

function DayCalendar({
  days,
  onPick,
  long,
}: {
  days: Days;
  onPick: (days: Days) => void;
  long?: LongCalendar;
}) {
  const code = useQuery(calendarQuery);
  const [today] = useState(() => new Date());
  if (code.isError) {
    return <PartNotLoaded what="the calendar" query={code} />;
  }
  if (code.data === undefined) {
    return <Skeleton className="h-65 w-53" />;
  }
  const { Calendar } = code.data;
  const range: DateRange | undefined = isLimited(days)
    ? { from: dayDate(days.from), to: dayDate(days.to) }
    : undefined;
  return (
    <Calendar
      mode="range"
      selected={range}
      onSelect={(next) =>
        onPick({
          from: next?.from === undefined ? "" : dayString(next.from),
          to: next?.to === undefined ? "" : dayString(next.to),
        })
      }
      defaultMonth={range?.to ?? range?.from ?? long?.opensAt}
      disabled={
        long === undefined
          ? { after: today }
          : [{ before: long.earliest }, { after: today }]
      }
      {...(long && {
        captionLayout: "dropdown",
        startMonth: long.earliest,
        endMonth: today,
      })}
      aria-label="Date range"
    />
  );
}

/** The part of a filter that picks some days in a row. */
export function DayRange(props: {
  days: Days;
  onPick: (days: Days) => void;
  /** adds menus for the month and the year */
  long?: LongCalendar;
}) {
  return (
    <div className="flex flex-col gap-1 text-sm">
      <span className="text-muted-foreground">Date range</span>
      <DayCalendar {...props} />
    </div>
  );
}
