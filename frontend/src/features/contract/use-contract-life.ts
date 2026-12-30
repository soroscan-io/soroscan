import { useQuery } from "@tanstack/react-query";
import { gapAfter, nowOf } from "@/lib/contract-history";
import { indexerAvailable } from "@/lib/indexer/client";
import { ACTIVE_NETWORK } from "@/lib/network";
import {
  contractLifeQuery,
  recentLifeQuery,
  type ContractInstanceDetails,
} from "@/lib/queries";

const NO_GAP = { lastWritten: 0, indexedTo: 0 };

/**
 * How a contract began and what changed its code. The index knows most of it,
 * and the archive is read for what the index does not have yet.
 */
export function useContractLife(
  contractId: string,
  /** how the contract is now; missing while that loads */
  data?: ContractInstanceDetails,
) {
  const changes = useQuery({
    ...contractLifeQuery(ACTIVE_NETWORK, contractId, { what: "changed" }),
    enabled: indexerAvailable(ACTIVE_NETWORK),
  });
  const now = nowOf(data);
  const gap = changes.data && gapAfter(changes.data, now);
  const recent = useQuery({
    ...recentLifeQuery(ACTIVE_NETWORK, contractId, gap ?? NO_GAP),
    enabled: gap !== undefined,
  });
  const newer = gap && recent.data;
  const made =
    changes.data?.made ?? newer?.events.find(({ what }) => what === "created");
  return {
    changes,
    now,
    /** what the archive adds, once it was read */
    recent: newer,
    /** what could not be loaded, of the index or else of the archive */
    failed: changes.isError
      ? changes
      : gap && recent.isError
        ? recent
        : undefined,
    /** whether something that the index misses is still looked for */
    isLooking:
      (gap !== undefined && recent.isPending) ||
      // how it is now can lead to what the index misses
      (data === undefined && changes.isSuccess && made === undefined),
    made,
  };
}
