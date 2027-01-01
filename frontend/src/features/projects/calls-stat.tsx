import type { ReactNode } from "react";
import { Stat, StatNote, StatSkeleton } from "@/components/stat";
import { OnPeriodBefore, WEEK_HINT } from "@/features/contracts/growth";
import type { TotalUse } from "@/lib/projects";

const STAT = { label: "Calls in 7 days", hint: WEEK_HINT };

/** How much some contracts are used, all of them taken together. */
export function CallsStat({
  index,
  use,
  isFailed = false,
}: {
  index: number;
  /** missing while it loads */
  use?: TotalUse;
  isFailed?: boolean;
}) {
  const answer = (value: string, sub: ReactNode) => (
    <Stat {...STAT} index={index} value={value} sub={sub} />
  );
  if (isFailed) {
    return answer("-", <StatNote>could not be loaded</StatNote>);
  }
  if (use === undefined) {
    return (
      <StatSkeleton
        {...STAT}
        index={index}
        sub={<OnPeriodBefore period="week" />}
      />
    );
  }
  const { calls, callsBefore, firstCalledAt } = use;
  if (calls === 0 && firstCalledAt !== undefined) {
    return answer("-", <StatNote>its first day is not over yet</StatNote>);
  }
  if (calls === 0 && !callsBefore) {
    return answer(
      "None",
      <StatNote>directly, other contracts may still use it</StatNote>,
    );
  }
  return answer(
    calls.toLocaleString("en-US"),
    callsBefore === undefined ? (
      <StatNote>the week before is not known</StatNote>
    ) : (
      <OnPeriodBefore period="week" growing={{ calls, callsBefore }} />
    ),
  );
}
