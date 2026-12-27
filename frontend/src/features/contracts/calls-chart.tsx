import { BarChart } from "@/components/bar-chart";
import { Panel } from "@/components/panel";
import { Skeleton } from "@/components/ui/skeleton";
import { PERIODS } from "@/lib/contract-activity";
import { count } from "@/lib/flow/text";
import type { ActivityPeriod, ContractActivity } from "@/lib/indexer/client";
import { endOf, marksOf, momentOf } from "@/lib/step-times";
import { cn } from "@/lib/utils";

const HEIGHT = "h-40 sm:h-52";

/** How many calls there were at a time. */
export function CallsChart({
  period,
  activity,
}: {
  period: ActivityPeriod;
  activity?: ContractActivity;
}) {
  const { step, length } = PERIODS[period];
  return (
    <Panel
      title={`Calls per ${step}`}
      hint={
        activity &&
        `Counted up to ${endOf(activity)}. ${period === "day" ? "An hour" : "A day"} counts once it is over.`
      }
      action={
        activity && (
          <span className="text-muted-foreground">
            Peak{" "}
            <span className="font-mono text-foreground">
              {Math.max(...activity.steps).toLocaleString("en-US")}
            </span>
          </span>
        )
      }
    >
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
    </Panel>
  );
}
