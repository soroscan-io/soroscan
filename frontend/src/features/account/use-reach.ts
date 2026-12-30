import { useQuery, type UseQueryResult } from "@tanstack/react-query";
import { IS_INDEXED } from "@/features/account/use-history-page";
import { formatDay } from "@/lib/format";
import { firstEntryQuery, pastTransactionsQuery } from "@/lib/history-queries";
import type { LedgerRecord } from "@/lib/horizon/client";
import { reaches, type PastTransactionsPage } from "@/lib/indexer/client";
import { placeText } from "@/lib/ledger-place";
import { ACTIVE_NETWORK, appPath } from "@/lib/network";
import { oldestLedgerQuery } from "@/lib/queries";

/** How much of an account's history can be shown. */
export interface Reach {
  index: UseQueryResult<PastTransactionsPage>;
  /** where the history of Horizon begins */
  oldest?: LedgerRecord;
  /** the first thing that ever happened to the account, once it is known */
  first?: { at: string; path: string };
  isPending: boolean;
}

/** The day on which the index ends. */
export function endOfIndex({ lastClosedAt, lastLedger }: PastTransactionsPage) {
  return lastClosedAt === undefined
    ? `ledger ${lastLedger.toLocaleString("en-US")}`
    : formatDay(Date.parse(lastClosedAt));
}

export function useReach(address: string): Reach {
  const index = useQuery({
    ...pastTransactionsQuery(ACTIVE_NETWORK, address),
    enabled: IS_INDEXED,
  });
  const oldest = useQuery({
    ...oldestLedgerQuery(ACTIVE_NETWORK),
    enabled: IS_INDEXED,
  });
  const known = index.data?.first;
  // Horizon has all of an account that the index has not heard of yet
  const isYoung =
    index.data?.transactions.length === 0 &&
    oldest.data !== undefined &&
    reaches(index.data, oldest.data.sequence);
  const opening = useQuery({
    ...firstEntryQuery(ACTIVE_NETWORK, address),
    enabled: isYoung,
  });
  const at = opening.data?.operations[0].created_at;
  return {
    index,
    oldest: oldest.data,
    first: known
      ? { at: known.closedAt, path: appPath(`/tx/${placeText(known)}`) }
      : opening.data && at
        ? { at, path: appPath(`/tx/${opening.data.hash}`) }
        : undefined,
    isPending:
      index.isPending || oldest.isPending || (isYoung && opening.isPending),
  };
}
