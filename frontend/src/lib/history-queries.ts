import { queryOptions } from "@tanstack/react-query";
import type { HistoryStart } from "@/lib/account-history";
import { placedTransactionQuery } from "@/lib/archive-queries";
import { UpstreamError } from "@/lib/failover";
import { groupByTransaction } from "@/lib/history";
import {
  fetchFirstOperations,
  fetchLatestLedgers,
  isLedger,
  type LedgerRecord,
} from "@/lib/horizon/client";
import {
  fetchAccountTransactions,
  type PastTransactionsQuery,
} from "@/lib/indexer/client";
import { fetchTokenDetails } from "@/lib/holdings";
import { findLastSign } from "@/lib/last-sign";
import { ledgerToken, placeText } from "@/lib/ledger-place";
import { lastLedgerAt, type ClosedLedger } from "@/lib/ledger-search";
import type { NetworkId } from "@/lib/network";
import { LEDGER_CLOSE_MS, ledgerQuery, oldestLedgerQuery } from "@/lib/queries";
import { fetchRecent } from "@/lib/recent-history";

/** A page of what Horizon has of an account, the newest one without a cursor. */
export function recentTransactionsQuery(
  network: NetworkId,
  address: string,
  cursor?: string,
) {
  return queryOptions({
    queryKey: [network, "horizon", "account", address, "history", cursor],
    queryFn: ({ signal }) => fetchRecent(network, address, cursor, signal),
    staleTime: LEDGER_CLOSE_MS,
  });
}

/** What the index has of an account, from the newest on unless it is told where. */
export function pastTransactionsQuery(
  network: NetworkId,
  address: string,
  where: PastTransactionsQuery = {},
) {
  return queryOptions({
    queryKey: [network, "indexer", "account", address, "transactions", where],
    queryFn: ({ signal }) =>
      fetchAccountTransactions(network, address, where, signal),
    staleTime: 60_000, // the index grows at its end only
  });
}

/** What some tokens say about themselves, by the contracts that keep them. */
export function tokenDetailsQuery(network: NetworkId, contracts: string[]) {
  return queryOptions({
    queryKey: [network, "rpc", "tokens", contracts],
    queryFn: ({ signal }) => fetchTokenDetails(network, contracts, signal),
    staleTime: Infinity, // no token changes how many decimals it has
  });
}

/** The end of an account that is not there any more, or null without any sign. */
export function lastSignQuery(network: NetworkId, address: string) {
  return queryOptions({
    queryKey: [network, "indexer", "account", address, "last-sign"],
    queryFn: async ({ client }) => {
      const { transactions } = await client.fetchQuery(
        pastTransactionsQuery(network, address),
      );
      return findLastSign(address, transactions, async (transaction) => {
        const { operations } = await client.fetchQuery(
          placedTransactionQuery(network, transaction),
        );
        return operations.some(
          ({ type, source_account: source }) =>
            type === "account_merge" && source === address,
        );
      });
    },
    staleTime: 60_000,
  });
}

/** The oldest transaction that Horizon knows of an account, or null. */
export function firstEntryQuery(network: NetworkId, address: string) {
  return queryOptions({
    queryKey: [network, "horizon", "account", address, "first-transaction"],
    queryFn: async ({ signal }) => {
      const page = await fetchFirstOperations(network, address, signal);
      return groupByTransaction(page._embedded.records).at(0) ?? null;
    },
    staleTime: Infinity,
  });
}

async function fetchNewestLedger(
  network: NetworkId,
  signal: AbortSignal,
): Promise<LedgerRecord> {
  const page = await fetchLatestLedgers(network, 1, signal);
  const newest = page._embedded.records.at(0);
  if (!isLedger(newest)) {
    throw new UpstreamError("newest ledger: malformed response body");
  }
  return newest;
}

function closeOf({ sequence, closed_at }: LedgerRecord): ClosedLedger {
  return { sequence, closedAt: Date.parse(closed_at) };
}

/**
 * Where the history up to a moment begins for Horizon, which does not look for
 * a time but for a ledger, so the last one that had closed by then is searched
 * for. It is a place where Horizon has nothing from so long ago.
 */
export function historyStartQuery(network: NetworkId, to: string) {
  return queryOptions({
    queryKey: [network, "horizon", "history-start", to],
    queryFn: async ({ client, signal }): Promise<HistoryStart> => {
      const moment = Date.parse(to);
      const oldest = closeOf(
        await client.fetchQuery(oldestLedgerQuery(network)),
      );
      if (moment < oldest.closedAt) {
        return { cursor: placeText({ ledger: oldest.sequence, place: 0 }) };
      }
      const newest = closeOf(await fetchNewestLedger(network, signal));
      if (moment >= newest.closedAt) {
        return {};
      }
      const last = await lastLedgerAt(
        moment,
        oldest,
        newest,
        async (sequence) => {
          const query = ledgerQuery(network, String(sequence));
          return closeOf(await client.fetchQuery(query)).closedAt;
        },
      );
      return { cursor: ledgerToken(last + 1) };
    },
    staleTime: 60_000, // the last of the days can still be going on
  });
}
