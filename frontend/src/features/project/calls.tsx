import { useState } from "react";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { Panel } from "@/components/panel";
import { Skeleton } from "@/components/ui/skeleton";
import { PartNotLoaded } from "@/components/explanation";
import {
  Amount,
  CALLS_HEIGHT,
  CallsChart,
  Peak,
} from "@/features/contracts/calls-chart";
import { Growth } from "@/features/contracts/growth";
import { TitleBar, ValueBar } from "@/features/entity-shell";
import { PeriodPicker } from "@/features/period-picker";
import { PERIODS } from "@/lib/contract-activity";
import type { ActivityPeriod } from "@/lib/indexer/client";
import { ACTIVE_NETWORK } from "@/lib/network";
import { addUp, type TotalUse } from "@/lib/projects";
import { contractCountsQuery } from "@/lib/queries";
import { cn } from "@/lib/utils";

const CHOICES = (Object.keys(PERIODS) as ActivityPeriod[]).map((period) => ({
  value: period,
  label: PERIODS[period].tab,
}));

const FACTS = "flex flex-wrap gap-x-5 gap-y-1 pb-4 text-muted-foreground";

function Facts({ period, use }: { period: ActivityPeriod; use: TotalUse }) {
  const { calls, callsBefore, steps } = use;
  const before = `the ${PERIODS[period].length} before`;
  return (
    <p className={FACTS}>
      <Amount word="Total" calls={calls} />
      <Peak steps={steps} />
      {callsBefore === undefined ? null : (
        <span>
          {callsBefore === 0 ? (
            `none in ${before}`
          ) : (
            <>
              <span className="text-foreground">
                <Growth calls={calls} callsBefore={callsBefore} />
              </span>{" "}
              on {before}
            </>
          )}
        </span>
      )}
    </p>
  );
}

function FactsSkeleton() {
  return (
    <div className={FACTS}>
      <ValueBar className="h-4 w-24" />
      <ValueBar className="h-4 w-20" />
      <ValueBar className="h-4 w-44" />
    </div>
  );
}

/**
 * As high as a drawing of calls, without saying that it is one: what a project
 * keeps can come first, and only the list can tell.
 */
export function FirstPartSkeleton() {
  return (
    <Panel
      title={<TitleBar className="pe-32" />}
      action={
        <div className="invisible">
          <PeriodPicker periods={CHOICES} picked="month" onPick={() => {}} />
        </div>
      }
    >
      <FactsSkeleton />
      <div className="pb-6">
        <Skeleton className={cn("w-full", CALLS_HEIGHT)} />
      </div>
    </Panel>
  );
}

/** Why there is nothing to draw. */
function NoCalls({ period, use }: { period: ActivityPeriod; use: TotalUse }) {
  const step = period === "day" ? "hour" : "day";
  return (
    <p className="text-muted-foreground">
      {use.firstCalledAt === undefined
        ? `Nobody called it directly in the last ${PERIODS[period].length}. Other contracts may still use it.`
        : `Its first ${step} is not over yet.`}
    </p>
  );
}

/** How often a project was called, over a period the reader picks. */
export function Calls({
  contracts,
}: {
  /** none as long as the list loads */
  contracts: string[];
}) {
  const [asked, setAsked] = useState<ActivityPeriod>("month");
  const counts = useQuery({
    ...contractCountsQuery(ACTIVE_NETWORK, contracts, asked),
    placeholderData: keepPreviousData,
  });
  const { data } = counts;
  const period = data?.period ?? asked;
  const use = data && addUp(contracts, data.contracts);
  return (
    <div
      aria-busy={counts.isPlaceholderData}
      className={cn(
        "motion-safe:transition-opacity",
        counts.isPlaceholderData && "opacity-60",
      )}
    >
      <CallsChart
        period={period}
        activity={data && use && { ...data, steps: use.steps }}
        action={
          <PeriodPicker periods={CHOICES} picked={asked} onPick={setAsked} />
        }
        instead={
          data === undefined && counts.isError ? (
            <PartNotLoaded what="how often it was called" query={counts} />
          ) : use?.calls === 0 ? (
            <NoCalls period={period} use={use} />
          ) : undefined
        }
      >
        {use === undefined ? (
          <FactsSkeleton />
        ) : (
          <Facts period={period} use={use} />
        )}
      </CallsChart>
    </div>
  );
}
