import { Stat, StatSkeleton } from "@/components/stat";
import { CALLS_HINT, OnPeriodBefore } from "@/features/contracts/growth";
import type { TotalUse } from "@/lib/projects";

const STAT = { label: "Calls in 7 days", hint: CALLS_HINT };

/** How much some contracts are used, all of them taken together. */
export function CallsStat({
  index,
  use,
}: {
  index: number;
  /** missing while it loads */
  use?: TotalUse;
}) {
  if (use === undefined) {
    return (
      <StatSkeleton
        {...STAT}
        index={index}
        sub={<OnPeriodBefore period="week" />}
      />
    );
  }
  const { calls, callsBefore } = use;
  return (
    <Stat
      {...STAT}
      index={index}
      value={calls.toLocaleString("en-US")}
      sub={
        callsBefore === undefined ? (
          "the week before is not known"
        ) : (
          <OnPeriodBefore period="week" growing={{ calls, callsBefore }} />
        )
      }
    />
  );
}
