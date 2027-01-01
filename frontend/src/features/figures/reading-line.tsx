import { Skeleton } from "@/components/ui/skeleton";
import { ValueBar } from "@/features/entity-shell";
import { About, Moved } from "@/features/figures/dollars";
import type { Reading } from "@/features/figures/use-reading";
import { cn } from "@/lib/utils";
import { dayFormat, type Day } from "@/lib/value";

/** Ends what a finger left standing; it keeps its place while there is none. */
export function BackToNow({
  reading: { day, isHeld, end },
}: {
  reading: Reading;
}) {
  return (
    <button
      type="button"
      onClick={end}
      className={cn(
        "touchable text-link transition-colors hover:text-link-hover",
        !(isHeld && day !== undefined) && "invisible",
      )}
    >
      Back to now
    </button>
  );
}

/** The day that is read, what was there then, and how far it had moved. */
export function ReadingLine({
  days,
  reading,
}: {
  days: Day[];
  reading: Reading;
}) {
  const { day } = reading;
  const shown = days[day ?? days.length - 1];
  const [first, last] = [days[0], days[days.length - 1]];
  return (
    // each has a place of its own, because numbers of any length come and go
    <div className="grid grid-cols-[minmax(0,1fr)_auto] items-baseline gap-x-6 @lg:grid-cols-[10.5rem_6rem_minmax(0,1fr)_auto]">
      <span className="font-mono text-xl font-bold">
        <About usd={shown.total} />
      </span>
      <span
        className={cn(
          "text-end @lg:text-start",
          day === undefined ? "text-muted-foreground" : "font-medium",
        )}
      >
        {day === undefined ? "Now" : dayFormat(first.at, last.at)(shown.at)}
      </span>
      <span className="min-h-[1lh] text-muted-foreground">
        <Moved days={days} upTo={shown} />
      </span>
      <BackToNow reading={reading} />
    </div>
  );
}

/** The reading line on its way, as high as it will be. */
export function ReadingSkeleton() {
  return (
    <div className="flex flex-wrap items-center gap-x-6 @lg:h-7">
      <span className="flex h-7 items-center">
        <Skeleton className="h-6 w-32" />
      </span>
      <ValueBar className="h-4 w-44 @max-lg:w-full" />
    </div>
  );
}
