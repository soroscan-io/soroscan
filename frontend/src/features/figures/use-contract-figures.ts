import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useValue } from "@/features/figures/use-value";
import { figuresQuery } from "@/lib/figure-queries";
import { keepsForOthers } from "@/lib/figures";
import type { FiguresDays } from "@/lib/indexer/figures";
import { useLabels } from "@/lib/labels";
import { ACTIVE_NETWORK } from "@/lib/network";
import { useHold } from "@/lib/use-hold";

/** What a contract keeps for others, with all that has to be known for it. */
export function useContractFigures(id: string) {
  const [days, setDays] = useState<`${FiguresDays}`>("30");
  const query = useQuery(figuresQuery(ACTIVE_NETWORK, [id]));
  const figures = query.data?.find(({ contract }) => contract === id);
  // a market keeps no deposits, but its vault tells what its token is worth
  const keeper = figures?.kind === "market" ? figures.vault : figures?.contract;
  const contracts = useMemo(
    () => (keeper === undefined ? [] : [keeper]),
    [keeper],
  );
  const value = useValue(contracts, Number(days) as FiguresDays, {
    isAlone: true,
  });
  // only the list can tell what to expect before there is an answer
  const isExpected = keepsForOthers(useLabels().names.get(id));
  return {
    query,
    figures,
    value,
    days,
    setDays,
    isExpected,
    /** whether what goes below it waits for it */
    isHolding: useHold(isExpected && (query.isLoading || value.isLoading)),
  };
}

export type KnownFigures = ReturnType<typeof useContractFigures>;
