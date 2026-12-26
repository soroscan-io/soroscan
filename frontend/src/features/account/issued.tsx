import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { AssetLogo } from "@/components/asset-icon";
import { AssetLink } from "@/components/asset-link";
import { Panel } from "@/components/panel";
import { ShowMore } from "@/components/show-more";
import { count } from "@/lib/flow/text";
import { formatDecimalDisplay } from "@/lib/format";
import { ASSETS_PAGE } from "@/lib/horizon/client";
import { issuedAssetsQuery } from "@/lib/market-queries";
import { ACTIVE_NETWORK } from "@/lib/network";
import { holdersOf } from "@/lib/same-code";

const AT_FIRST = 5;

/** The tokens this account made, when it made any. */
export function Issued({ address }: { address: string }) {
  const [isOpen, setIsOpen] = useState(false);
  const { data: assets = [] } = useQuery(
    issuedAssetsQuery(ACTIVE_NETWORK, address),
  );
  if (assets.length === 0) {
    return null;
  }
  return (
    <Panel
      title="Tokens it issued"
      hint="Any account can make a token and give it any name, also the name of a well known one."
    >
      <ul className="divide-y divide-border/60">
        {assets.slice(0, isOpen ? undefined : AT_FIRST).map((asset) => (
          <li
            key={asset.asset_code}
            className="flex items-center gap-3 py-3 last:pb-0"
          >
            <AssetLogo
              code={asset.asset_code}
              issuer={asset.asset_issuer}
              size={32}
            />
            <span className="flex min-w-0 flex-1 flex-wrap items-center gap-x-4">
              <AssetLink
                code={asset.asset_code}
                issuer={asset.asset_issuer}
                showDomain={false}
                bare
                className="grow font-medium"
              />
              <span className="ms-auto text-right">
                <span className="block">
                  {count(holdersOf(asset), "holder")}
                </span>
                <span className="block text-muted-foreground">
                  {formatDecimalDisplay(asset.balances?.authorized ?? "0", 0)}{" "}
                  held
                </span>
              </span>
            </span>
          </li>
        ))}
      </ul>
      {assets.length > AT_FIRST && !isOpen ? (
        <ShowMore onClick={() => setIsOpen(true)}>
          {assets.length < ASSETS_PAGE
            ? `Show all ${assets.length}`
            : `Show ${assets.length} of them`}
        </ShowMore>
      ) : null}
    </Panel>
  );
}
