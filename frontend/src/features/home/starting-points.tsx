import { Address } from "@/components/address";
import { AssetLink } from "@/components/asset-link";
import { useLabels } from "@/lib/labels";
import { USDC, XLM } from "@/lib/market";
import { hasMarket } from "@/lib/market-queries";
import { ACTIVE_NETWORK } from "@/lib/network";

const ADDRESSES = [
  "GA5XIGA5C7QTPTWXQHY6MCJRMTRZDOSHR6EFIBNDQTCQHG262N4GGKTM", // Kraken
  "CAG5LRYQ5JVEUI5TEID72EYOVX44TTUJT5BQR2J6J77FH65PCCFAJDDH", // Soroswap
];

/** For a visitor who has nothing to paste into the search yet. */
export function StartingPoints() {
  const { names } = useLabels();
  if (!hasMarket(ACTIVE_NETWORK)) {
    return null;
  }
  return (
    <p className="flex flex-wrap items-center gap-x-4 gap-y-2">
      <span className="text-muted-foreground">Take a look at</span>
      {[XLM, USDC].map((token) => (
        <AssetLink key={token.code} {...token} showDomain={false} />
      ))}
      {ADDRESSES.filter((address) => names.has(address)).map((address) => (
        <Address key={address} value={address} byName />
      ))}
    </p>
  );
}
