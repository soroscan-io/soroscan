import { useState } from "react";
import { PartNotLoaded } from "@/components/explanation";
import { TokensNotLoaded } from "@/features/figures/kept-amount";
import { LendingPools } from "@/features/figures/lending-pools";
import { LendingTable } from "@/features/figures/lending";
import { Markets } from "@/features/figures/markets";
import { OldFigures } from "@/features/figures/old-figures";
import { OwnNamesContext, PairsContext } from "@/features/figures/own-names";
import { PoolTable } from "@/features/figures/pools";
import { useTokensOf } from "@/features/figures/use-tokens";
import { ValuePanel, ValuePanelSkeleton } from "@/features/figures/value-panel";
import { VaultTable } from "@/features/figures/vaults";
import { MainResult } from "@/features/project/result";
import type { Kept } from "@/features/project/use-kept";
import { mainVault, ofKind } from "@/lib/figures";
import type { FiguresDays } from "@/lib/indexer/figures";
import type { Labels } from "@/lib/labels";
import { pairsIn } from "@/lib/own-names";

/** What the contracts of a project keep for others, if any of them does. */
export function Keeps({
  kept: { query, figures, contracts, own, value, isLoading, hasMoney },
  names,
}: {
  kept: Kept;
  names: Labels["names"];
}) {
  const [days, setDays] = useState<`${FiguresDays}`>("30");
  const tokens = useTokensOf(figures);
  if (!hasMoney) {
    return null;
  }
  if (isLoading) {
    return <ValuePanelSkeleton />;
  }
  if (query.isError) {
    return <PartNotLoaded what="what its contracts keep" query={query} />;
  }
  const main = mainVault(figures);
  const vaults = ofKind(figures, "vault");
  const lending = ofKind(figures, "lending");
  const pools = ofKind(figures, "pool");
  const markets = ofKind(figures, "market");
  const known = { prices: value.prices, tokens };
  const period = { days, onDays: setDays };
  const pairs = pairsIn(pools, (token) => {
    const code = tokens.data?.get(token)?.asset?.code;
    return code ?? names.get(token)?.name.replace(/ token$/, "");
  });
  return (
    <PairsContext value={pairs}>
      <OwnNamesContext value={own}>
        <TokensNotLoaded tokens={tokens} />
        <OldFigures figures={figures} newest={value.newest} />
        <ValuePanel
          contracts={contracts}
          figures={figures}
          tokens={tokens}
          names={names}
          {...period}
        />
        {main === undefined ? null : <MainResult vault={main} {...period} />}
        {main !== undefined || vaults.length === 0 ? null : (
          <VaultTable vaults={vaults} newest={value.newest} tokens={tokens} />
        )}
        {lending.length > 1 ? (
          <LendingPools pools={lending} newest={value.newest} {...known} />
        ) : lending.length === 0 ? null : (
          <LendingTable
            hasNames
            pools={lending}
            newest={value.newest}
            {...known}
          />
        )}
        {pools.length === 0 ? null : (
          <PoolTable pools={pools} newest={value.newest} {...known} />
        )}
        {markets.length === 0 ? null : (
          <Markets markets={markets} others={figures} hasNames {...known} />
        )}
      </OwnNamesContext>
    </PairsContext>
  );
}
