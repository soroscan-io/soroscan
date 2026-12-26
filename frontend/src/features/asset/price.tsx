import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { TrendingDown, TrendingUp } from "lucide-react";
import { PartNotLoaded } from "@/components/explanation";
import { LineChart } from "@/components/line-chart";
import { Panel } from "@/components/panel";
import { Skeleton } from "@/components/ui/skeleton";
import { TAB_PILL } from "@/features/entity-tabs";
import { chainNow } from "@/lib/clock";
import { count } from "@/lib/flow/text";
import type { AssetRef } from "@/lib/horizon/client";
import {
  periodOf,
  PRICE_RANGES,
  pricedIn,
  type PriceHistory,
  type PriceRange,
} from "@/lib/market";
import { priceQuery } from "@/lib/market-queries";
import { ACTIVE_NETWORK } from "@/lib/network";
import { curveOf } from "@/lib/curve";
import { changeBetween, formatChange, formatRate } from "@/lib/rate";
import { cn } from "@/lib/utils";

const RANGES = Object.keys(PRICE_RANGES) as PriceRange[];
const HEIGHT = "h-52 sm:h-60";
const FEW_TRADES = 20;

const MOMENT: Record<PriceRange, Intl.DateTimeFormatOptions> = {
  day: { hour: "2-digit", minute: "2-digit", hour12: false },
  week: {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  },
  month: { month: "short", day: "numeric" },
  year: { month: "short", day: "numeric", year: "numeric" },
};

function momentOf(at: number, range: PriceRange): string {
  return new Intl.DateTimeFormat("en-US", MOMENT[range]).format(at);
}

/** How a price moved, told by an arrow and a sign as well as by color. */
export function PriceChange({ change }: { change: bigint }) {
  const Icon = change < 0n ? TrendingDown : TrendingUp;
  return (
    <span
      className={cn(
        "inline-flex items-baseline gap-1.5",
        change > 0n && "text-emerald-800 dark:text-emerald-400",
      )}
    >
      {change === 0n ? null : (
        <Icon className="size-4 self-center" aria-hidden="true" />
      )}
      {formatChange(change)}
    </span>
  );
}

function RangePicker({
  range,
  onPick,
}: {
  range: PriceRange;
  onPick: (range: PriceRange) => void;
}) {
  return (
    <div role="group" aria-label="Period" className="flex gap-1">
      {RANGES.map((key) => (
        <button
          key={key}
          type="button"
          aria-pressed={key === range}
          data-state={key === range ? "active" : undefined}
          onClick={() => onPick(key)}
          className={cn(TAB_PILL, "font-medium transition-colors")}
        >
          {PRICE_RANGES[key].label}
        </button>
      ))}
    </div>
  );
}

function Facts({
  range,
  history,
}: {
  range: PriceRange;
  history: PriceHistory;
}) {
  const { points, unit } = history;
  const period = periodOf(range, chainNow());
  const curve = curveOf(points, period)!;
  const { words } = PRICE_RANGES[range];
  const facts = [
    { label: "Highest", value: formatRate(curve.highest.price) },
    { label: "Lowest", value: formatRate(curve.lowest.price) },
  ];
  return (
    <>
      <p className="flex flex-wrap gap-x-5 gap-y-1 pb-3 text-muted-foreground">
        <span>
          <PriceChange
            change={changeBetween(points[0].price, points.at(-1)!.price)}
          />{" "}
          in the last {words}
        </span>
        {facts.map(({ label, value }) => (
          <span key={label}>
            {label} <span className="font-mono text-foreground">{value}</span>
          </span>
        ))}
      </p>
      <LineChart
        key={range}
        label={`Price over the last ${words}`}
        spots={curve.spots}
        textOf={(index) => ({
          value: `${formatRate(points[index].price)} ${unit.code}`,
          moment: momentOf(points[index].at, range),
        })}
        className={HEIGHT}
      />
      <p className="flex justify-between pt-2 text-xs text-muted-foreground">
        <span>{momentOf(period.start, range)}</span>
        <span>now</span>
      </p>
      <p className="pt-2 text-muted-foreground">
        {history.trades < FEW_TRADES
          ? `Only ${count(history.trades, "trade")} in the last ${words}, so this price says little.`
          : `From ${count(history.trades, "trade")} against ${history.counter.code} on the exchange built into Stellar.`}
      </p>
    </>
  );
}

/** What the asset has cost, over a period the reader picks. */
export function Price({ asset }: { asset: AssetRef }) {
  const [range, setRange] = useState<PriceRange>("week");
  const price = useQuery(priceQuery(ACTIVE_NETWORK, asset, range));
  return (
    <Panel
      title="Price"
      hint="What people paid on average on the exchange built into the network. Other exchanges can differ a little."
      action={<RangePicker range={range} onPick={setRange} />}
    >
      {price.isPending ? (
        <div className="pt-8 pb-14">
          <Skeleton className={cn("w-full", HEIGHT)} />
        </div>
      ) : price.isError ? (
        <PartNotLoaded what="the price" query={price} />
      ) : price.data.points.length === 0 ? (
        <p className="text-muted-foreground">
          Nobody traded it for {pricedIn(asset)} here in the last{" "}
          {PRICE_RANGES[range].words}.
        </p>
      ) : (
        <Facts range={range} history={price.data} />
      )}
    </Panel>
  );
}
