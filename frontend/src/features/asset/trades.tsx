import { useQuery } from "@tanstack/react-query";
import { Address } from "@/components/address";
import { AssetLink } from "@/components/asset-link";
import {
  DataCell,
  DataRow,
  DataTable,
  TableSkeleton,
  type Column,
} from "@/components/data-table";
import { PartNotLoaded } from "@/components/explanation";
import { Panel } from "@/components/panel";
import { When, WhenSwitch } from "@/components/when";
import { Brief } from "@/lib/brief";
import { formatGlance } from "@/lib/flow/text";
import { decimalToStroops } from "@/lib/format";
import type { AssetRef } from "@/lib/horizon/client";
import { dealOf, isWellKnown, ledgerOfTrade } from "@/lib/market";
import { priceQuery, tradesQuery } from "@/lib/market-queries";
import { ACTIVE_NETWORK, appPath } from "@/lib/network";

const NEWEST = 10;

const COLUMNS: Column[] = [
  { label: "Trade" },
  { label: "Age", title: <WhenSwitch />, numeric: true, tight: true },
];

function Amount({
  value,
  asset,
  isOriginNamed = false,
}: {
  value: string;
  asset: AssetRef;
  /** the page is about this one and says who issued it */
  isOriginNamed?: boolean;
}) {
  return (
    <span className="inline-flex items-center gap-1.5">
      <span className="font-mono">
        {formatGlance(decimalToStroops(value) ?? 0n)}
      </span>
      <AssetLink
        {...asset}
        showDomain={!isOriginNamed && !isWellKnown(asset)}
      />
    </span>
  );
}

/** The newest trades, on the side where the asset is traded the most. */
export function Trades({ asset }: { asset: AssetRef }) {
  const { data: price } = useQuery(priceQuery(ACTIVE_NETWORK, asset, "week"));
  const latest = useQuery({
    ...tradesQuery(ACTIVE_NETWORK, asset, price?.counter ?? asset, NEWEST),
    enabled: price !== undefined && price.trades > 0,
  });
  if (price === undefined || price.trades === 0) {
    return null; // the price above says why
  }
  return (
    <Panel
      title="Latest trades"
      hint="Told from the side of whoever took an offer that was already there."
    >
      {latest.isPending ? (
        <TableSkeleton columns={COLUMNS} />
      ) : latest.isError ? (
        <PartNotLoaded what="the latest trades" query={latest} />
      ) : (
        <Brief value>
          <DataTable columns={COLUMNS}>
            {latest.data.map(dealOf).map((deal) => {
              const ledger = ledgerOfTrade(deal.id);
              return (
                <DataRow key={deal.id}>
                  <DataCell>
                    <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
                      {deal.who === undefined ? (
                        "Somebody"
                      ) : (
                        <Address value={deal.who} />
                      )}
                      <span className="inline-flex items-center gap-2">
                        {deal.isPurchase ? "bought" : "sold"}
                        <Amount
                          value={deal.amount}
                          asset={asset}
                          isOriginNamed
                        />
                      </span>
                      <span className="inline-flex items-center gap-2">
                        for <Amount value={deal.paid} asset={price.counter} />
                      </span>
                    </span>
                  </DataCell>
                  <DataCell numeric tight>
                    <When
                      at={deal.at}
                      to={ledger && appPath(`/ledger/${ledger}`)}
                    />
                  </DataCell>
                </DataRow>
              );
            })}
          </DataTable>
        </Brief>
      )}
    </Panel>
  );
}
