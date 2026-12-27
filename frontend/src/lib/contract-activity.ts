import type {
  ActiveContract,
  ActivityPeriod,
  ContractActivity,
} from "@/lib/indexer/client";

/** What a period is called, and what it is made of. */
interface PeriodWords {
  /** its name in the url */
  tab: string;
  title: string;
  /** goes after "in the last" */
  length: string;
  step: "hour" | "day" | "week";
}

export const PERIODS: Record<ActivityPeriod, PeriodWords> = {
  day: {
    tab: "24h",
    title: "24 hours",
    length: "24 hours",
    step: "hour",
  },
  week: {
    tab: "7d",
    title: "7 days",
    length: "7 days",
    step: "day",
  },
  month: {
    tab: "30d",
    title: "30 days",
    length: "30 days",
    step: "day",
  },
  year: {
    tab: "1y",
    title: "1 year",
    length: "year",
    step: "week",
  },
};

/** Those of some contracts that a list names, each of them once. */
function listed(
  { busiest, rising, newcomers, falling }: ContractActivity,
  contracts: ReadonlySet<string>,
): ActiveContract[] {
  const found = new Map<string, ActiveContract>();
  for (const entry of [...busiest, ...rising, ...newcomers, ...falling]) {
    if (contracts.has(entry.contract)) {
      found.set(entry.contract, entry);
    }
  }
  return [...found.values()];
}

export function sum(amounts: number[]): number {
  return amounts.reduce((total, amount) => total + amount, 0);
}

/** How much of all calls some contracts got, unless no list names any of them. */
export function shareOfCalls(
  activity: ContractActivity,
  contracts: ReadonlySet<string>,
): number | undefined {
  const found = listed(activity, contracts);
  return found.length === 0
    ? undefined
    : sum(found.map(({ calls }) => calls)) / activity.calls;
}

/** The same period as if some of the contracts did not exist. */
export function without(
  activity: ContractActivity,
  contracts: ReadonlySet<string>,
): ContractActivity {
  const gone = listed(activity, contracts);
  const stays = ({ contract }: ActiveContract) => !contracts.has(contract);
  return {
    ...activity,
    calls: activity.calls - sum(gone.map(({ calls }) => calls)),
    callsBefore:
      activity.callsBefore === undefined
        ? undefined
        : activity.callsBefore -
          sum(gone.map(({ callsBefore = 0 }) => callsBefore)),
    contracts:
      activity.contracts - gone.filter(({ calls }) => calls > 0).length,
    newContracts:
      activity.newContracts -
      gone.filter(({ firstCalledAt }) => firstCalledAt !== undefined).length,
    steps: activity.steps.map(
      (calls, index) => calls - sum(gone.map(({ steps }) => steps[index])),
    ),
    busiest: activity.busiest.filter(stays),
    rising: activity.rising.filter(stays),
    newcomers: activity.newcomers.filter(stays),
    falling: activity.falling.filter(stays),
  };
}

const HOUR = 60 * 60_000;
const DAY = 24 * HOUR;
const TOLERANCE = 2 * HOUR;

/** Whether calls are missing that should have been counted by now. */
export function isBehind(
  { period, to }: ContractActivity,
  now: number,
): boolean {
  // a period moves on once an hour, and the longer ones once a day
  const pace = period === "day" ? HOUR : DAY;
  return now - Date.parse(to) > pace + TOLERANCE;
}
