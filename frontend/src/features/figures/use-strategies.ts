import { useQuery, type UseQueryResult } from "@tanstack/react-query";
import { figuresQuery } from "@/lib/figure-queries";
import type { Figures, Vault } from "@/lib/indexer/figures";
import { ACTIVE_NETWORK } from "@/lib/network";

/** What the contracts that some vaults work for say about themselves. */
export function useStrategies(vaults: Vault[]): UseQueryResult<Figures[]> {
  const named = vaults.flatMap(({ strategy }) => strategy ?? []);
  return useQuery(figuresQuery(ACTIVE_NETWORK, [...new Set(named)].sort()));
}
