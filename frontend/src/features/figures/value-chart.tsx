import { ChartFrame } from "@/components/chart-frame";
import { AmountsChart } from "@/components/amounts-chart";
import { Skeleton } from "@/components/ui/skeleton";
import {
  PART_COLORS,
  TOTAL_COLOR,
  WHOLE_COLOR,
} from "@/features/figures/parts";
import type { Reading } from "@/features/figures/use-reading";
import type { Divided } from "@/features/figures/use-divided";
import { nearestLine } from "@/lib/amount-lines";
import { formatMoment } from "@/lib/format";
import { cn } from "@/lib/utils";
import { aboutText, dayFormat, dollarText, type Day } from "@/lib/value";

/** When a drawing begins and ends, and two moments in between. */
function momentsOf(days: { at: number }[]): string[] {
  const [first, last] = [days[0].at, days[days.length - 1].at];
  const format = dayFormat(first, last);
  const shares = days.length > 6 ? [0, 1 / 3, 2 / 3, 1] : [0, 1];
  return shares.map((share) => format(first + (last - first) * share));
}

const TOTAL = PART_COLORS.length; // it comes after all parts

/** Names the line of the total, where its last day is. */
function TotalName({
  hasTotal,
  onTotal,
}: Pick<Divided, "hasTotal" | "onTotal">) {
  return onTotal === undefined ? (
    <span aria-hidden="true" className="text-muted-foreground">
      Total
    </span>
  ) : (
    <button
      type="button"
      onClick={() => onTotal(!hasTotal)}
      className="touchable text-link transition-colors hover:text-link-hover"
    >
      {hasTotal ? "Hide total" : "Show total"}
    </button>
  );
}

/** What lies in some contracts over time, divided where that says something. */
export function ValueChart({
  days,
  divided: { lines, order, by, hasTotal, onTotal },
  reading: { day, slot, readDay, markSlot },
  label,
  className,
}: {
  /** at least two */
  days: Day[];
  divided: Divided;
  reading: Reading;
  label: string;
  className: string;
}) {
  const isDivided = by !== undefined;
  function lineAt(index: number, y: number) {
    const near = nearestLine(
      order.map((line) => lines.spots[index][line]),
      y,
    );
    return near === undefined ? undefined : order[near];
  }
  return (
    <ChartFrame
      levels={lines.ticks.map(({ y, amount }) => ({
        y,
        label: dollarText(amount),
      }))}
      moments={momentsOf(days)}
    >
      <div className="relative min-w-0">
        <AmountsChart
          label={label}
          lines={lines}
          order={order}
          colors={isDivided ? [...PART_COLORS, TOTAL_COLOR] : [WHOLE_COLOR]}
          total={isDivided ? TOTAL : undefined}
          hasTotal={hasTotal}
          marked={isDivided ? slot : undefined}
          textOf={(index) => ({
            value: aboutText(days[index].total),
            moment: formatMoment(days[index].at),
          })}
          reading={{
            picked: day,
            onPick: (index, at) => {
              readDay(index, at);
              markSlot(
                index === undefined || at === undefined
                  ? undefined
                  : lineAt(index, at.y),
              );
            },
          }}
          className={className}
        />
        {isDivided ? (
          <div
            className="absolute end-0 -translate-y-full pb-0.5 text-xs transition-[top] duration-200 ease-[var(--ease-smooth-out)] motion-reduce:transition-none"
            style={{ top: `${lines.spots[days.length - 1][TOTAL].y * 100}%` }}
          >
            <TotalName hasTotal={hasTotal} onTotal={onTotal} />
          </div>
        ) : null}
      </div>
    </ChartFrame>
  );
}

export function ChartSkeleton({ className }: { className: string }) {
  return (
    <div className="pt-2 pb-6.5">
      <Skeleton className={cn("w-full", className)} />
    </div>
  );
}
