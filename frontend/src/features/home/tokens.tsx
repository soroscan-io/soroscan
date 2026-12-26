import { use } from "react";
import { useQuery } from "@tanstack/react-query";
import { AssetLink } from "@/components/asset-link";
import {
  DataCell,
  DataRow,
  DataTable,
  NoValue,
  type Column,
} from "@/components/data-table";
import { Panel } from "@/components/panel";
import { Sparkline } from "@/components/sparkline";
import { Skeleton } from "@/components/ui/skeleton";
import { PriceChange } from "@/features/asset/price";
import { chainNow } from "@/lib/clock";
import { curveOf } from "@/lib/curve";
import { formatLarge } from "@/lib/flow/text";
import {
  changeSince,
  DAY,
  isSameAsset,
  periodOf,
  POPULAR,
  USDC,
  volumeSince,
  XLM,
  type Listing,
} from "@/lib/market";
import { priceQuery } from "@/lib/market-queries";
import { ACTIVE_NETWORK } from "@/lib/network";
import { Paused } from "@/lib/paused";
import { refreshEvery } from "@/lib/queries";
import { formatRate } from "@/lib/rate";

const REFRESH = 5 * 60_000; // Horizon allows a visitor only so many prices

// what the panel leaves out as it gets narrower
const WIDE = "@max-lg:hidden";
const WIDER = "@max-2xl:hidden";

const COLUMNS: Column[] = [
  { label: "Token" },
  {
    label: "Price in USDC",
    numeric: true,
    className: "whitespace-nowrap @max-lg:rounded-se-md",
  },
  { label: "24 hours", numeric: true, className: WIDE },
  {
    label: "7 days",
    numeric: true,
    className: `${WIDE} @max-2xl:rounded-se-md`,
  },
  { label: "Traded in 24 hours", numeric: true, className: WIDER },
];

function Token({ asset, against }: Listing) {
  const isPaused = use(Paused);
  // what USDC is traded against XLM is what XLM is traded against USDC
  const isUnit = isSameAsset(asset, USDC);
  const price = useQuery({
    ...(isUnit
      ? priceQuery(ACTIVE_NETWORK, XLM, "week")
      : priceQuery(ACTIVE_NETWORK, asset, "week", against)),
    refetchInterval: refreshEvery(REFRESH, isPaused),
  });
  const { points = [] } = price.data ?? {};
  const last = points.at(-1);
  const since = chainNow() - DAY;
  const change = isUnit ? undefined : changeSince(points, since);
  const curve = isUnit
    ? undefined
    : curveOf(points, periodOf("week", chainNow()));
  const nothing = price.isPending ? (
    <Skeleton className="ms-auto h-5 w-16" />
  ) : (
    <NoValue />
  );
  const moved =
    change === undefined ? nothing : <PriceChange change={change} />;
  return (
    <DataRow>
      <DataCell>
        <AssetLink {...asset} />
      </DataCell>
      <DataCell numeric>
        <span className="font-mono">
          {isUnit ? "1" : last === undefined ? nothing : formatRate(last.price)}
        </span>
        {change === undefined ? null : (
          <span className="block @lg:hidden">{moved}</span>
        )}
      </DataCell>
      <DataCell numeric className={WIDE}>
        {moved}
      </DataCell>
      <DataCell numeric className={WIDE}>
        {curve === undefined ? (
          nothing
        ) : (
          <Sparkline
            spots={curve.spots}
            className="ms-auto block h-5 w-24 text-muted-foreground"
          />
        )}
      </DataCell>
      <DataCell numeric className={WIDER}>
        <span className="font-mono">
          {last === undefined
            ? nothing
            : formatLarge(volumeSince(points, since))}
        </span>
      </DataCell>
    </DataRow>
  );
}

/** What the best known tokens cost. */
export function Tokens() {
  return (
    <Panel
      title="Tokens"
      hint="Tokens that many accounts hold and that the website of their issuer confirms, with what was paid for them on the exchange built into the network."
    >
      <DataTable columns={COLUMNS}>
        {POPULAR.map((listing) => (
          <Token key={listing.asset.code} {...listing} />
        ))}
      </DataTable>
    </Panel>
  );
}
