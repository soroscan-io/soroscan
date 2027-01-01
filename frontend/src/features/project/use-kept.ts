import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { useValue } from "@/features/figures/use-value";
import { figuresQuery } from "@/lib/figure-queries";
import { keepsForOthers } from "@/lib/figures";
import type { Figures } from "@/lib/indexer/figures";
import type { Labels, Tag } from "@/lib/labels";
import { ACTIVE_NETWORK } from "@/lib/network";
import { ownNamesIn } from "@/lib/own-names";
import { useHold } from "@/lib/use-hold";

const NOTHING: Figures[] = [];
const NONE: string[] = [];

/** What the contracts of a project keep for others, and what it is worth. */
export function useKept(contracts: string[], names: Labels["names"]) {
  const query = useQuery(figuresQuery(ACTIVE_NETWORK, contracts));
  const { data: figures = NOTHING } = query;
  // the ones on the list bring those that they name along
  const asked = figures.length === 0 ? NONE : contracts;
  const value = useValue(asked, 30);
  const own = useMemo(
    () => ownNamesIn([...figures, ...(value.newest?.parts ?? [])]),
    [figures, value.newest],
  );
  // only the list can tell what to expect before there is an answer
  const hasTag = (tag: Tag) =>
    contracts.some((contract) => names.get(contract)?.tags?.includes(tag));
  const isExpected =
    contracts.some((contract) => keepsForOthers(names.get(contract))) ||
    // an exchange can have made all of its pools itself
    (hasTag("router") && hasTag("factory"));
  const isLoading = query.isLoading || value.isLoading;
  return {
    query,
    figures,
    contracts: asked,
    /** what those that are not on the list call themselves */
    own,
    value,
    isLoading,
    /** whether the rest of the page waits for it */
    isHolding: useHold(isExpected && isLoading),
    /** whether there is money to speak of, or probably */
    hasMoney: query.isSuccess ? figures.length > 0 : isExpected,
  };
}

export type Kept = ReturnType<typeof useKept>;
