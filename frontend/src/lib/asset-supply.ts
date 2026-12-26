import { decimalToStroops } from "@/lib/format";
import type { AssetStatRecord } from "@/lib/horizon/client";

export type Place = "accounts" | "contracts" | "pools" | "unclaimed" | "frozen";

export interface SupplyPart {
  place: Place;
  amount: bigint;
  /** how many of them share it, when that is known */
  places?: number;
}

/** All that exists of an asset, by where it sits, the empty places left out. */
export function supplyParts(stat: AssetStatRecord): {
  total: bigint;
  parts: SupplyPart[];
} {
  const { accounts, balances } = stat;
  const stroops = (amount?: string) => decimalToStroops(amount ?? "") ?? 0n;
  const parts = [
    {
      place: "accounts" as const,
      // one that may only keep its open offers still owns what it holds
      amount:
        stroops(balances?.authorized) +
        stroops(balances?.authorized_to_maintain_liabilities),
      places:
        (accounts?.authorized ?? 0) +
        (accounts?.authorized_to_maintain_liabilities ?? 0),
    },
    {
      place: "contracts" as const,
      amount: stroops(stat.contracts_amount),
      places: stat.num_contracts,
    },
    {
      place: "pools" as const,
      amount: stroops(stat.liquidity_pools_amount),
      places: stat.num_liquidity_pools,
    },
    {
      place: "unclaimed" as const,
      amount: stroops(stat.claimable_balances_amount),
      places: stat.num_claimable_balances,
    },
    // the count would include everybody who still waits for an approval
    { place: "frozen" as const, amount: stroops(balances?.unauthorized) },
  ].filter(({ amount }) => amount > 0n);
  return { total: parts.reduce((sum, { amount }) => sum + amount, 0n), parts };
}

/** A part of a whole in percent, with one digit for the small ones. */
export function formatShareOf(part: bigint, whole: bigint): string {
  const tenths = (part * 1000n + whole / 2n) / whole;
  if (tenths === 0n) {
    return "<0.1%";
  }
  return tenths % 10n === 0n || tenths >= 100n
    ? `${(tenths + 5n) / 10n}%`
    : `${tenths / 10n}.${tenths % 10n}%`;
}
