import { useQuery } from "@tanstack/react-query";
import { Stat, StatSkeleton, type StatName } from "@/components/stat";
import { PriceChange } from "@/features/asset/price";
import { supplyParts } from "@/lib/asset-supply";
import { chainNow } from "@/lib/clock";
import { count, formatLarge } from "@/lib/flow/text";
import { decimalToStroops, formatXlmDisplay } from "@/lib/format";
import {
  fetchLatestLedgers,
  type AssetRef,
  type AssetStatRecord,
} from "@/lib/horizon/client";
import { changeSince, DAY, pricedIn, PRICE_RANGES } from "@/lib/market";
import { destroyedXlmQuery, hasMarket, priceQuery } from "@/lib/market-queries";
import { ACTIVE_NETWORK } from "@/lib/network";
import { formatRate } from "@/lib/rate";
import { holdersOf } from "@/lib/same-code";

// shared with the placeholder, so the two cannot name a number differently
const STAT = {
  price: {
    index: 0,
    label: "Price",
    hint: "What people paid on average in the last hour in which it was traded, on the exchange built into the network.",
  },
  traded: {
    index: 1,
    label: `Traded in ${PRICE_RANGES.week.words}`,
    hint: "What changed hands on the exchange built into the network, against the coin it is traded for the most, XLM or USDC. Other pairs and other exchanges are not in it.",
  },
  holders: {
    index: 2,
    label: "Holders",
    hint: "Accounts that agreed to hold this token, also those with nothing left of it. Contracts are counted on their own.",
  },
  supply: {
    index: 3,
    label: "Supply",
    hint: "Everything that exists right now, in accounts, contracts, pools and payments nobody claimed yet. The issuer may make more.",
  },
};

/** The last price of an asset and how it moved within a day. */
export function LastPrice({
  asset,
  name,
}: {
  asset: AssetRef;
  name: StatName;
}) {
  const price = useQuery(priceQuery(ACTIVE_NETWORK, asset, "week"));
  if (price.isPending) {
    return <StatSkeleton {...name} />;
  }
  const { points = [], unit } = price.data ?? {};
  const last = points.at(-1);
  if (last === undefined || unit === undefined) {
    return (
      <Stat
        {...name}
        value="-"
        sub={
          price.isError
            ? "could not be loaded"
            : `nobody traded it for ${pricedIn(asset)}`
        }
      />
    );
  }
  const change = changeSince(points, chainNow() - DAY);
  return (
    <Stat
      {...name}
      value={`${formatRate(last.price)} ${unit.code}`}
      sub={
        change === undefined ? (
          "no price from a day ago"
        ) : (
          <>
            <PriceChange change={change} /> in 24 hours
          </>
        )
      }
    />
  );
}

function Traded({ asset }: { asset: AssetRef }) {
  const price = useQuery(priceQuery(ACTIVE_NETWORK, asset, "week"));
  if (price.isPending) {
    return <StatSkeleton {...STAT.traded} />;
  }
  if (price.data === undefined) {
    return <Stat {...STAT.traded} value="-" sub="could not be loaded" />;
  }
  const { trades, volume, unit, counter } = price.data;
  return trades === 0 ? (
    <Stat {...STAT.traded} value="0" sub={`for ${pricedIn(asset)}`} />
  ) : (
    <Stat
      {...STAT.traded}
      value={`${formatLarge(volume)} ${unit.code}`}
      sub={`in ${count(trades, "trade")} against ${counter.code}`}
    />
  );
}

function PriceStats({ asset }: { asset: AssetRef }) {
  return (
    <>
      <LastPrice asset={asset} name={STAT.price} />
      <Traded asset={asset} />
    </>
  );
}

/** The numbers to know first about a token somebody issues. */
export function TokenStats({
  asset,
  stat,
  reported,
}: {
  asset: AssetRef;
  stat?: AssetStatRecord;
  /** no price then: whoever sells a fake can also trade with themselves */
  reported?: "issuer" | "website";
}) {
  const { total } = supplyParts(stat ?? ({} as AssetStatRecord));
  const [supply, exactly] = [
    formatLarge(total),
    formatXlmDisplay(String(total)),
  ];
  return (
    <>
      {!hasMarket(ACTIVE_NETWORK) ? null : reported ? (
        <Stat
          {...STAT.price}
          value="Not shown"
          sub={`because its ${reported} was reported`}
        />
      ) : (
        <PriceStats asset={asset} />
      )}
      {stat === undefined ? (
        <>
          <StatSkeleton {...STAT.holders} />
          <StatSkeleton {...STAT.supply} />
        </>
      ) : (
        <>
          <Stat
            {...STAT.holders}
            value={holdersOf(stat).toLocaleString("en-US")}
            sub="accounts"
          />
          <Stat
            {...STAT.supply}
            value={supply}
            sub={exactly === supply ? undefined : exactly}
          />
        </>
      )}
    </>
  );
}

export function XlmStats({ asset }: { asset: AssetRef }) {
  const ledgers = useQuery({
    queryKey: ["latest-ledger-supply", ACTIVE_NETWORK],
    queryFn: ({ signal }) => fetchLatestLedgers(ACTIVE_NETWORK, 1, signal),
    staleTime: 60 * 1000,
  });
  const { data: destroyed, isPending } = useQuery(
    destroyedXlmQuery(ACTIVE_NETWORK),
  );
  const { total_coins: coins = "", fee_pool: pool = "" } =
    ledgers.data?._embedded.records[0] ?? {};
  const counted = decimalToStroops(coins);
  const supply = {
    ...STAT.supply,
    hint: hasMarket(ACTIVE_NETWORK)
      ? "Every XLM there is, without what Stellar's foundation destroyed in 2019. No more of it is made."
      : "Every XLM there is. No more of it is made.",
  };
  const fees = {
    index: 2,
    label: "Paid in fees so far",
    hint: "Fees go into a pool nobody can spend from, so this XLM is out of circulation.",
  };
  return (
    <>
      {hasMarket(ACTIVE_NETWORK) ? <PriceStats asset={asset} /> : null}
      {ledgers.isPending || isPending ? (
        <>
          <StatSkeleton {...fees} />
          <StatSkeleton {...supply} />
        </>
      ) : (
        [
          { stat: fees, amount: decimalToStroops(pool) },
          {
            stat: supply,
            amount:
              counted === undefined || destroyed === undefined
                ? undefined
                : counted - destroyed,
          },
        ].map(({ stat, amount }) =>
          amount === undefined ? (
            <Stat key={stat.label} {...stat} value="-" />
          ) : (
            <Stat
              key={stat.label}
              {...stat}
              value={formatLarge(amount)}
              sub={`${formatXlmDisplay(String(amount))} XLM`}
            />
          ),
        )
      )}
    </>
  );
}
