import { queryOptions } from "@tanstack/react-query";
import { indexerAvailable } from "@/lib/indexer/client";
import {
  fetchFigures,
  fetchPastFigures,
  type FiguresDays,
} from "@/lib/indexer/figures";
import { fetchValue } from "@/lib/indexer/value";
import type { NetworkId } from "@/lib/network";
import { refreshEvery } from "@/lib/queries";

const PACE_MS = 10 * 60_000; // the index reads every contract once an hour
const LIFE = {
  refetchInterval: refreshEvery(PACE_MS, false),
  staleTime: 60_000,
};

/** What some contracts keep now, as far as they say so. */
export function figuresQuery(network: NetworkId, contracts: string[]) {
  return queryOptions({
    queryKey: [network, "indexer", "figures", contracts],
    queryFn: ({ signal }) => fetchFigures(network, contracts, signal),
    enabled: contracts.length > 0 && indexerAvailable(network),
    ...LIFE,
  });
}

/** What a contract kept within the last days. */
export function pastFiguresQuery(
  network: NetworkId,
  contract: string,
  days: FiguresDays,
) {
  return queryOptions({
    queryKey: [network, "indexer", "contract", contract, "figures", days],
    queryFn: ({ signal }) => fetchPastFigures(network, contract, days, signal),
    ...LIFE,
  });
}

/** What some contracts keep in dollars, now or on each of the last days. */
export function valueQuery(
  network: NetworkId,
  contracts: string[],
  days?: FiguresDays,
) {
  return queryOptions({
    queryKey: [network, "indexer", "value", contracts, days],
    queryFn: ({ signal }) => fetchValue(network, { contracts, days }, signal),
    enabled: contracts.length > 0 && indexerAvailable(network),
    ...LIFE,
  });
}

/** The same for every contract that anybody reads, now. */
export function allValueQuery(network: NetworkId) {
  return queryOptions({
    queryKey: [network, "indexer", "value"],
    queryFn: ({ signal }) => fetchValue(network, {}, signal),
    enabled: indexerAvailable(network),
    ...LIFE,
  });
}
