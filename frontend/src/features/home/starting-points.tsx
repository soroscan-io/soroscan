import { Link } from "react-router";
import { Address } from "@/components/address";
import { AssetLink } from "@/components/asset-link";
import { PlaceIcon } from "@/components/place-icon";
import { indexerAvailable } from "@/lib/indexer/client";
import { useHasProjects, useLabels } from "@/lib/labels";
import { USDC, XLM } from "@/lib/market";
import { hasMarket } from "@/lib/market-queries";
import { ACTIVE_NETWORK, appPath } from "@/lib/network";

const ADDRESSES = [
  "GA5XIGA5C7QTPTWXQHY6MCJRMTRZDOSHR6EFIBNDQTCQHG262N4GGKTM", // Kraken
  "CAG5LRYQ5JVEUI5TEID72EYOVX44TTUJT5BQR2J6J77FH65PCCFAJDDH", // Soroswap
];

/** Wider screens have it in the header. */
function PhoneLink({
  to,
  place,
  children,
}: {
  to: string;
  place: "contract" | "project";
  children: string;
}) {
  return (
    <Link
      to={appPath(to)}
      className="flex items-center gap-1.5 text-link transition-colors hover:text-link-hover sm:hidden"
    >
      <PlaceIcon place={place} className="size-3.5" />
      {children}
    </Link>
  );
}

/** For a visitor who has nothing to paste into the search yet. */
export function StartingPoints() {
  const { names } = useLabels();
  const hasProjects = useHasProjects();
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
      {indexerAvailable(ACTIVE_NETWORK) ? (
        <PhoneLink to="/contracts" place="contract">
          Contracts
        </PhoneLink>
      ) : null}
      {hasProjects ? (
        <PhoneLink to="/projects" place="project">
          Projects
        </PhoneLink>
      ) : null}
    </p>
  );
}
