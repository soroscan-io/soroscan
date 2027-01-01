import { useState } from "react";
import { useQueries, useQueryClient } from "@tanstack/react-query";
import { useStrategies } from "@/features/figures/use-strategies";
import { failedTogether } from "@/lib/failed-together";
import { pastFiguresQuery } from "@/lib/figure-queries";
import { outcomeOf, readingsOf, type Outcome } from "@/lib/figures";
import type { Figures, FiguresDays, Vault } from "@/lib/indexer/figures";
import { ACTIVE_NETWORK } from "@/lib/network";

/** How a vault did over some days. */
export interface Course {
  /** oldest first, and the newest one at least */
  readings: Figures<Vault>[];
  outcome: Outcome;
}

/**
 * How some vaults did, by their address, and what could not be loaded of it.
 * Where they are only the first of more, all of them keep the question about
 * their strategies the same when more are shown.
 */
export function useCourses(
  vaults: Figures<Vault>[],
  days: FiguresDays,
  all = vaults,
) {
  const strategies = useStrategies(all);
  const client = useQueryClient();
  // what is there stays until the other days have come
  const [settled, setSettled] = useState(days);
  const pasts = useQueries({
    queries: vaults.map(({ contract }) => ({
      ...pastFiguresQuery(ACTIVE_NETWORK, contract, days),
      placeholderData: () =>
        client.getQueryData(
          pastFiguresQuery(ACTIVE_NETWORK, contract, settled).queryKey,
        ),
    })),
  });
  const isOther = pasts.some((past) => past.isPlaceholderData);
  if (settled !== days && pasts.every((past) => !past.isLoading) && !isOther) {
    setSettled(days);
  }
  const courses = new Map<string, Course>();
  for (const [index, vault] of vaults.entries()) {
    const { isPending, data = [] } = pasts[index];
    if (isPending || strategies.isLoading) {
      continue;
    }
    const readings = readingsOf(vault, data);
    const strategy = strategies.data?.find(
      ({ contract }) => contract === vault.strategy,
    );
    // unknown is whether traders stand against it, so a result could be too good
    const isUnsure = strategies.isError && vault.strategy !== undefined;
    courses.set(vault.contract, {
      readings,
      outcome: isUnsure
        ? { results: [], isBeforeTrades: false }
        : outcomeOf(readings, strategy),
    });
  }
  return {
    courses,
    /** whether what is shown is of another number of days */
    isOther,
    isLoading: strategies.isLoading || pasts.some((past) => past.isLoading),
    lost: failedTogether([...pasts, strategies]),
  };
}
