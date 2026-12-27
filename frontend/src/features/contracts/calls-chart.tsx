import type { ReactNode } from "react";
import { BarChart } from "@/components/bar-chart";
import { Panel } from "@/components/panel";
import { Skeleton } from "@/components/ui/skeleton";
import { PERIODS } from "@/lib/contract-activity";
import { count } from "@/lib/flow/text";
import type { ActivityPeriod } from "@/lib/indexer/client";
import { endOf, marksOf, momentOf, type Steps } from "@/lib/step-times";
import { cn } from "@/lib/utils";

const HEIGHT = "h-40 sm:h-52";

/** A number of calls behind the word for it. */
export function Amount({ word, calls }: { word: string; calls: number }) {
  return (
    <span className="text-muted-foreground">
      {word}{" "}
      {/* two fonts in one line sit a pixel apart on some systems, and a full
          line height would make the line taller by it */}
      <span className="font-mono leading-none text-foreground">
        {calls.toLocaleString("en-US")}
      </span>
    </span>
  );
}

/** The most calls at a time, which is how high the drawing is. */
export function Peak({ steps }: Pick<Steps, "steps">) {
  return <Amount word="Peak" calls={Math.max(...steps)} />;
}

/** How many calls there were at a time. */
export function CallsChart({
  period,
  activity,
  action = activity && <Peak {...activity} />,
  instead,
  children,
}: {
  period: ActivityPeriod;
  /** missing while it loads */
  activity?: Steps;
  /** what stands at the far end of the title */
  action?: ReactNode;
  /** what to say where there is nothing to draw */
  instead?: ReactNode;
  /** goes between the title and the drawing */
  children?: ReactNode;
}) {
  const { step, length } = PERIODS[period];
  const counted = activity && `Counted up to ${endOf(activity)}. `;
  return (
    <Panel
      title={`Calls per ${step}`}
      hint={
        <>
          {counted}
          {period === "day" ? "An hour" : "A day"} counts once it is over.
        </>
      }
      action={action}
    >
      {instead ?? (
        <>
          {children}
          {activity === undefined ? (
            <div className="pb-6">
              <Skeleton className={cn("w-full", HEIGHT)} />
            </div>
          ) : (
            <BarChart
              label={`Calls per ${step} over the last ${length}`}
              amounts={activity.steps}
              marks={marksOf(activity)}
              textOf={(index) => ({
                value: count(activity.steps[index], "call"),
                moment: momentOf(activity, index),
              })}
              className={HEIGHT}
            />
          )}
        </>
      )}
    </Panel>
  );
}
