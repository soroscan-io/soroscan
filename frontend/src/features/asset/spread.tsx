import { SegmentedBar, Swatch, type Segment } from "@/components/segmented-bar";
import { Panel } from "@/components/panel";
import { formatShareOf, supplyParts } from "@/lib/asset-supply";
import { count } from "@/lib/flow/text";
import { formatAmount } from "@/lib/format";
import type { AssetStatRecord } from "@/lib/horizon/client";

const PLACES = {
  accounts: { label: "In accounts", noun: "account", color: "bg-chart" },
  contracts: {
    label: "In contracts",
    noun: "contract",
    color: "bg-sky-600 dark:bg-sky-500",
  },
  pools: {
    label: "In liquidity pools",
    noun: "pool",
    color: "bg-violet-600 dark:bg-violet-500",
  },
  unclaimed: {
    label: "Waiting to be claimed",
    noun: "payment",
    color: "bg-muted-foreground/60",
  },
  frozen: {
    label: "Frozen by the issuer",
    noun: "account",
    color: "bg-destructive",
  },
};

/** Where all of a token sits right now. */
export function Spread({ stat }: { stat: AssetStatRecord }) {
  const { total, parts } = supplyParts(stat);
  const segments = parts.map(({ place, amount, places }) => ({
    ...PLACES[place],
    amount,
    places,
  })) satisfies Array<Segment & { places?: number }>;
  return total === 0n ? null : (
    <Panel
      title="Where it is"
      hint="Everything that exists of this token, by who holds it. A frozen part cannot be moved until the issuer allows it again."
    >
      <SegmentedBar segments={segments} />
      <ul className="mt-3 divide-y divide-border/60">
        {segments.map(({ label, noun, color, amount, places }) => (
          <li
            key={label}
            className="flex flex-wrap items-baseline justify-between gap-x-4 py-2.5"
          >
            <span className="flex items-baseline gap-2.5">
              <Swatch color={color} />
              <span>
                {label}{" "}
                {places === undefined ? null : (
                  <span className="text-muted-foreground">
                    {count(places, noun)}
                  </span>
                )}
              </span>
            </span>
            <span className="ms-auto font-mono">
              {formatAmount(String(amount))}{" "}
              <span className="inline-block min-w-12 text-right text-muted-foreground">
                {formatShareOf(amount, total)}
              </span>
            </span>
          </li>
        ))}
      </ul>
    </Panel>
  );
}
