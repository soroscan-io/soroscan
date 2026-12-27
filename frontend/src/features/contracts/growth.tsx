import type { ReactNode } from "react";
import { Change } from "@/components/change";
import { NoValue } from "@/components/data-table";
import { ValueBar } from "@/features/entity-shell";
import { growthBetween } from "@/lib/growth";
import type { ActivityPeriod, ContractUse } from "@/lib/indexer/client";

/** What counts as a call, for the (i) beside a number of them. */
export const CALLS_HINT =
  "Every transaction that called a contract directly, also one that failed. What one contract asks of another is not counted.";

/** The same for those of a week. */
export const WEEK_HINT = `${CALLS_HINT} Only full days count, so today is not in it yet.`;

interface Growing {
  calls: number;
  callsBefore: number;
}

export function Growth({ calls, callsBefore }: Growing) {
  const { direction, text } = growthBetween(callsBefore, calls);
  return <Change direction={direction}>{text}</Change>;
}

/** How the calls of a contract moved on the same length of time before. */
export function CallGrowth({
  calls,
  callsBefore,
  firstCalledAt,
}: Pick<ContractUse, "calls" | "callsBefore" | "firstCalledAt">) {
  if (firstCalledAt !== undefined) {
    return "New";
  }
  if (callsBefore === undefined || (callsBefore === 0 && calls === 0)) {
    return <NoValue />;
  }
  return callsBefore === 0 ? (
    "none before"
  ) : (
    <Growth calls={calls} callsBefore={callsBefore} />
  );
}

/** A change and what it is measured by, side by side where there is room. */
export function Comparison({
  change = <ValueBar className="h-4 w-14" />,
  room,
  children = <ValueBar className="h-4 w-24" />,
}: {
  /** a bar stands in for it, and for the words, while they load */
  change?: ReactNode;
  /** below which width the words go on a line of their own */
  room: string;
  children?: ReactNode;
}) {
  return (
    <span className="@container block">
      <span className="flex flex-wrap gap-x-1.5">
        <span className="text-foreground">{change}</span>
        <span className={room}>{children}</span>
      </span>
    </span>
  );
}

/** The calls of a period against those of the period before. */
export function OnPeriodBefore({
  period,
  growing,
}: {
  period: ActivityPeriod;
  /** missing while it loads */
  growing?: Growing;
}) {
  // for the longest words there can be, so that a placeholder is as tall
  const room = "@max-[13rem]:basis-full";
  if (growing === undefined) {
    return <Comparison room={room} />;
  }
  const isFirst = growing.callsBefore === 0;
  return (
    <Comparison
      change={isFirst ? "after none" : <Growth {...growing} />}
      room={room}
    >
      {isFirst ? null : "on "}the {period} before
    </Comparison>
  );
}
