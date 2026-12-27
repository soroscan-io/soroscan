import { Stat, StatRow, StatSkeleton } from "@/components/stat";
import {
  CALLS_HINT,
  Comparison,
  Growth,
  OnPeriodBefore,
} from "@/features/contracts/growth";
import { PERIODS } from "@/lib/contract-activity";
import { formatShare } from "@/lib/flow/text";
import type { ContractActivity } from "@/lib/indexer/client";

// shared with the placeholder, so the two cannot name a number differently
const STAT = {
  calls: { index: 0, label: "Calls", hint: CALLS_HINT },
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

const KALE_ROOM = "@max-[10rem]:basis-full";

/** How the calls moved, or the outline of that while they load. */
function CallsNote({
  activity,
  kale,
}: {
  activity?: ContractActivity;
  kale?: KaleShare;
}) {
  if (activity === undefined) {
    return (
      <>
        <OnPeriodBefore period="week" />
        <Comparison room={KALE_ROOM} />
      </>
    );
  }
  const { period, calls, callsBefore } = activity;
  if (callsBefore === undefined) {
    return `in the last ${PERIODS[period].length}`;
  }
  const { isOut, otherwise } = kale ?? {};
  return (
    <>
      <OnPeriodBefore period={period} growing={{ calls, callsBefore }} />
      {callsBefore > 0 && otherwise?.callsBefore ? (
        <Comparison
          change={
            <Growth
              calls={otherwise.calls}
              callsBefore={otherwise.callsBefore}
            />
          }
          room={KALE_ROOM}
        >
          {isOut ? "with" : "without"} KALE
        </Comparison>
      ) : null}
    </>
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
          <StatSkeleton {...STAT.calls} sub={<CallsNote />} />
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
