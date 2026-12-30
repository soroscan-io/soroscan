import { queryOptions, type QueryClient } from "@tanstack/react-query";
import type { ArchivedTransaction } from "@/lib/archive/ledger";
import { groupByTransaction, type HistoryEntry } from "@/lib/history";
import { isAbsence, NotFoundError } from "@/lib/horizon/client";
import { fetchTransactionLedgers } from "@/lib/indexer/client";
import { fetchArchivedLedger } from "@/lib/ledger-lake";
import { placeText, type LedgerPlace } from "@/lib/ledger-place";
import type { NetworkId } from "@/lib/network";

const KEPT_MS = 60_000; // an open ledger takes up to 20 MB

/** A whole ledger, which is read once for all that a page shows of it. */
export function archivedLedgerQuery(network: NetworkId, sequence: number) {
  return queryOptions({
    queryKey: [network, "archive", "ledger", sequence],
    queryFn: ({ signal }) => fetchArchivedLedger(network, sequence, signal),
    staleTime: Infinity, // a closed ledger is immutable
    gcTime: KEPT_MS,
  });
}

/** The transaction at a place, for whoever does not know its hash. */
export function placedTransactionQuery(network: NetworkId, where: LedgerPlace) {
  const { ledger, place } = where;
  return queryOptions({
    queryKey: [network, "archive", "ledger", ledger, "place", place],
    queryFn: async ({ client }): Promise<HistoryEntry> => {
      const opened = await client.fetchQuery(
        archivedLedgerQuery(network, ledger),
      );
      const found = opened.find(opened.hashAt(place) ?? "");
      if (found === undefined) {
        throw new NotFoundError(`${placeText(where)} in the archive`);
      }
      const [entry] = groupByTransaction(found.operations());
      return { ...entry, archivedIn: ledger };
    },
    staleTime: Infinity,
  });
}

/** Where a transaction can be, or null when the index gives no answer. */
export function transactionLedgersQuery(network: NetworkId, hash: string) {
  return queryOptions({
    queryKey: [network, "indexer", "tx", hash, "ledgers"],
    queryFn: ({ signal }) =>
      fetchTransactionLedgers(network, hash, signal).catch(() => null),
    staleTime: 60_000,
  });
}

/** Asks Horizon, and opens the archive for what it does not have. */
export async function askOrOpen<T>(
  ask: () => Promise<T>,
  open: () => Promise<T>,
): Promise<T> {
  try {
    return await ask();
  } catch (answer) {
    if (!isAbsence(answer)) {
      throw answer;
    }
    return open().catch((error: unknown) => {
      throw isAbsence(error) ? answer : error;
    });
  }
}

interface Wanted {
  network: NetworkId;
  hash: string;
  /** where it is, for whoever knows */
  ledger?: number;
}

async function* placesOf(
  client: QueryClient,
  { network, hash, ledger }: Wanted,
): AsyncGenerator<number> {
  if (ledger !== undefined) {
    yield ledger;
  }
  const index = await client.fetchQuery(transactionLedgersQuery(network, hash));
  yield* index?.ledgers ?? [];
}

/** Finds a transaction in the ledger that is named, or in those of the index. */
export async function findArchived(
  client: QueryClient,
  wanted: Wanted,
): Promise<ArchivedTransaction> {
  let failure: unknown;
  for await (const ledger of placesOf(client, wanted)) {
    try {
      const opened = await client.fetchQuery(
        archivedLedgerQuery(wanted.network, ledger),
      );
      const found = opened.find(wanted.hash);
      if (found !== undefined) {
        return found;
      }
    } catch (error) {
      failure = isAbsence(error) ? failure : error; // it can be in this one
    }
  }
  throw failure ?? new NotFoundError(`${wanted.hash} in the archive`);
}
