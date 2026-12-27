import type { ReactNode } from "react";
import { Change } from "@/components/change";
import { Stat, StatRow, StatSkeleton } from "@/components/stat";
import { ValueBar } from "@/features/entity-shell";
import { PERIODS } from "@/lib/contract-activity";
import { formatShare } from "@/lib/flow/text";
import { growthBetween } from "@/lib/growth";
import type { ContractActivity } from "@/lib/indexer/client";

// shared with the placeholder, so the two cannot name a number differently
const STAT = {
  calls: {
    index: 0,
    label: "Calls",
    hint: "Every transaction that called a contract directly, also one that failed. What one contract asks of another is not counted.",
  },
  contracts: { index: 1, label: "Contracts called" },
  newcomers: {
    index: 2,
    label: "New contracts",
    hint: "A contract is new when it was called directly for the first time. It may have been used through other contracts before.",
  },
  kale: {
    index: 3,
    label: "KALE farming",
    hint: "KALE is a token that people farm: their programs call the farm and its helper contracts around the clock. Leave it out to see everybody else.",
  },
};

/** A change and what it is measured by, side by side where there is room. */
function Comparison({
  change,
  room,
  children,
}: {
  change: ReactNode;
  /** below which width the words go on a line of their own */
  room: string;
  children: ReactNode;
}) {
  return (
    <span className="flex flex-wrap gap-x-1.5">
      <span className="text-foreground">{change}</span>
      <span className={room}>{children}</span>
    </span>
  );
}

// for the longest words there can be, so that the placeholder is as tall
const ROOM = {
  before: "@max-[13rem]:basis-full",
  otherwise: "@max-[10rem]:basis-full",
};

function growthOf(calls: number, callsBefore: number): ReactNode {
  const { direction, text } = growthBetween(callsBefore, calls);
  return <Change direction={direction}>{text}</Change>;
}

function CallsNote({
  activity: { period, calls, callsBefore },
  kale,
}: {
  activity: ContractActivity;
  kale?: KaleShare;
}) {
  if (callsBefore === undefined) {
    return `in the last ${PERIODS[period].length}`;
  }
  const { isOut, otherwise } = kale ?? {};
  return (
    <span className="@container block">
      <Comparison
        change={callsBefore === 0 ? "after none" : growthOf(calls, callsBefore)}
        room={ROOM.before}
      >
        {callsBefore === 0 ? null : "on "}the {period} before
      </Comparison>
      {callsBefore > 0 && otherwise?.callsBefore ? (
        <Comparison
          change={growthOf(otherwise.calls, otherwise.callsBefore)}
          room={ROOM.otherwise}
        >
          {isOut ? "with" : "without"} KALE
        </Comparison>
      ) : null}
    </span>
  );
}

function CallsNoteSkeleton() {
  return (
    <span className="@container block">
      {Object.values(ROOM).map((room) => (
        <Comparison
          key={room}
          change={<ValueBar className="h-4 w-14" />}
          room={room}
        >
          <ValueBar className="h-4 w-24" />
        </Comparison>
      ))}
    </span>
  );
}

/** What KALE has to do with it, and the switch that leaves it out. */
interface KaleShare {
  share: number;
  isOut: boolean;
  /** the numbers when the switch is the other way round */
  otherwise: ContractActivity;
  onSwitch: () => void;
}

function KaleStat({ share, isOut, onSwitch }: KaleShare) {
  const part = share === 0 ? "0%" : formatShare(share);
  return (
    <Stat
      {...STAT.kale}
      value={isOut ? "Left out" : part}
      sub={
        <>
          <span className="block">
            {isOut ? `${part} of all calls` : "of all calls"}
          </span>
          <button
            type="button"
            onClick={onSwitch}
            className="touchable text-link transition-colors hover:text-link-hover"
          >
            {isOut ? "Show it again" : "Leave it out"}
            <span className="sr-only"> (KALE farming)</span>
          </button>
        </>
      }
    />
  );
}

/** The numbers to know first about a period. */
export function ActivityStats({
  activity,
  kale,
}: {
  activity?: ContractActivity;
  /** missing where no list names a contract of KALE */
  kale?: KaleShare;
}) {
  return (
    <StatRow className="sm:auto-cols-fr sm:grid-flow-col sm:grid-cols-none">
      {activity === undefined ? (
        <>
          <StatSkeleton {...STAT.calls} sub={<CallsNoteSkeleton />} />
          <StatSkeleton {...STAT.contracts} />
          <StatSkeleton {...STAT.newcomers} />
          <StatSkeleton {...STAT.kale} lines={2} />
        </>
      ) : (
        <>
          <Stat
            {...STAT.calls}
            value={activity.calls.toLocaleString("en-US")}
            sub={<CallsNote activity={activity} kale={kale} />}
          />
          <Stat
            {...STAT.contracts}
            value={activity.contracts.toLocaleString("en-US")}
            sub="each at least once"
          />
          <Stat
            {...STAT.newcomers}
            value={activity.newContracts.toLocaleString("en-US")}
            sub="called for the first time"
          />
          {kale === undefined ? null : <KaleStat {...kale} />}
        </>
      )}
    </StatRow>
  );
}
