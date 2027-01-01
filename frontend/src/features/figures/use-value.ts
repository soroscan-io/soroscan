import { useMemo } from "react";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { valueQuery } from "@/lib/figure-queries";
import type { FiguresDays } from "@/lib/indexer/figures";
import type { Value } from "@/lib/indexer/value";
import { chainNow } from "@/lib/clock";
import { ACTIVE_NETWORK } from "@/lib/network";
import { historyOf, isRecent, pricesIn } from "@/lib/value";

const dayOf = ({ at }: Value) => at.slice(0, 10);

function without(value: Value, contracts: string[]): Value {
  const isAsked = ({ contract }: { contract: string }) =>
    contracts.includes(contract);
  return {
    ...value,
    parts: value.parts.filter(isAsked),
    unpriced: value.unpriced.filter(isAsked),
  };
}

/** What some contracts keep in dollars, now and on the days before. */
export function useValue(
  contracts: string[],
  days: FiguresDays,
  /** whether the contracts that they name are left out */
  { isAlone = false } = {},
) {
  const latest = useQuery(valueQuery(ACTIVE_NETWORK, contracts));
  const past = useQuery({
    ...valueQuery(ACTIVE_NETWORK, contracts, days),
    placeholderData: keepPreviousData,
  });
  const values = useMemo(() => {
    const newest = latest.data?.at(-1);
    const before = past.data ?? [];
    const all =
      newest === undefined
        ? before
        : [...before.filter((one) => dayOf(one) < dayOf(newest)), newest];
    const last = all.at(-1);
    if (last === undefined || !isRecent(last.at, chainNow())) {
      return []; // the last of them would pass for what is there now
    }
    return isAlone ? all.map((value) => without(value, contracts)) : all;
  }, [latest.data, past.data, isAlone, contracts]);
  const history = useMemo(() => historyOf(values), [values]);
  const newest = values.at(-1);
  const prices = useMemo(
    () => (newest === undefined ? new Map() : pricesIn(newest)),
    [newest],
  );
  return {
    ...history,
    newest,
    prices,
    /** whether what is shown is of another number of days */
    isOther: past.isPlaceholderData,
    isLoading: latest.isLoading || past.isLoading,
    /** without any answer, there is nothing to say in dollars */
    lost:
      newest === undefined
        ? [latest, past].find(({ isError }) => isError)
        : undefined,
    /** whether none of them was read for too long to say what is there now */
    isUnread: newest === undefined && latest.data?.length === 0,
    lostPast:
      newest !== undefined && past.isError && past.data === undefined
        ? past
        : undefined,
  };
}

export type KnownValue = ReturnType<typeof useValue>;
