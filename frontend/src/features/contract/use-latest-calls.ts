import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { byFunction } from "@/lib/contract-calls";
import { presentEntry } from "@/lib/history";
import { indexerAvailable } from "@/lib/indexer/client";
import { ACTIVE_NETWORK } from "@/lib/network";
import { contractInvocationsQuery } from "@/lib/queries";

/** The newest calls of a contract, told apart by the function they called. */
export function useLatestCalls(contractId: string) {
  const query = useQuery({
    ...contractInvocationsQuery(ACTIVE_NETWORK, contractId, {}),
    enabled: indexerAvailable(ACTIVE_NETWORK),
  });
  const entries = query.data?.entries;
  const calls = useMemo(
    () => byFunction((entries ?? []).map(presentEntry)),
    [entries],
  );
  return { calls, query };
}
