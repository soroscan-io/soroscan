import { Change } from "@/components/change";
import { NoValue } from "@/components/data-table";
import { growthBetween } from "@/lib/growth";
import type { ActiveContract } from "@/lib/indexer/client";

/** How the calls of a contract moved on the same length of time before. */
export function CallGrowth({
  calls,
  callsBefore,
  firstCalledAt,
}: Pick<ActiveContract, "calls" | "callsBefore" | "firstCalledAt">) {
  if (firstCalledAt !== undefined) {
    return "New";
  }
  if (callsBefore === undefined) {
    return <NoValue />;
  }
  if (callsBefore === 0) {
    return "none before";
  }
  const { direction, text } = growthBetween(callsBefore, calls);
  return <Change direction={direction}>{text}</Change>;
}
