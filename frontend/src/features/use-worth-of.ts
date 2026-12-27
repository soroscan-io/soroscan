import { useQuery } from "@tanstack/react-query";
import type { AssetRef } from "@/lib/horizon/client";
import { labelsQuery, NO_LABELS } from "@/lib/labels";
import { hasMarket, worthQuery } from "@/lib/market-queries";
import { ACTIVE_NETWORK } from "@/lib/network";

/**
 * How to ask what the market pays someone for some of a token, which depends
 * on whether its issuer is known.
 */
export function useWorthOf(holder: string) {
  const labels = useQuery(labelsQuery(ACTIVE_NETWORK));
  const { names } = labels.data ?? NO_LABELS;
  return (asset: AssetRef, amount: bigint, isPriced: boolean) => ({
    ...worthQuery(
      ACTIVE_NETWORK,
      asset,
      amount,
      asset.issuer === undefined || names.has(asset.issuer),
      holder,
    ),
    enabled: hasMarket(ACTIVE_NETWORK) && isPriced && !labels.isPending,
  });
}
