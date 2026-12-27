import { queryOptions } from "@tanstack/react-query";
import { contractInstanceKey } from "@/lib/contract";
import {
  BeforeHistoryError,
  fetchAccount,
  fetchAssetStat,
  fetchLedger,
  fetchTransaction,
  NotFoundError,
} from "@/lib/horizon/client";
import type { NetworkId } from "@/lib/network";
import { fetchLedgerEntries } from "@/lib/rpc/client";
import type { Found } from "@/lib/search";

async function read(
  network: NetworkId,
  { type, value }: Found,
  signal: AbortSignal,
): Promise<unknown> {
  switch (type) {
    case "account":
      return fetchAccount(network, value, signal);
    case "tx":
      return fetchTransaction(network, value, signal);
    case "ledger":
      return fetchLedger(network, value, signal);
    case "asset": {
      const [code, issuer] = value.split("-");
      return fetchAssetStat(network, code, issuer, signal);
    }
    case "contract": {
      const key = await contractInstanceKey(value);
      const { entries } = await fetchLedgerEntries(network, [key], signal);
      return entries[0];
    }
  }
}

/** Whether a network has anything by this identifier. */
export function existsQuery(network: NetworkId, found: Found) {
  return queryOptions({
    queryKey: [network, "exists", found.type, found.value],
    queryFn: async ({ signal }) => {
      try {
        return (await read(network, found, signal)) !== undefined;
      } catch (error) {
        if (
          error instanceof NotFoundError ||
          error instanceof BeforeHistoryError
        ) {
          return false;
        }
        throw error;
      }
    },
    staleTime: 60_000,
    refetchInterval: false, // a help, not what the page is about
  });
}
