import type { ReactNode } from "react";
import { DrawnOnce } from "@/components/drawn-once";
import { InfoHint } from "@/components/info-hint";
import { Panel } from "@/components/panel";
import { SegmentedBar, Swatch } from "@/components/segmented-bar";
import { ContractName } from "@/features/figures/contract-name";
import { Dollars } from "@/features/figures/dollars";
import { KeptAmount, TokenName } from "@/features/figures/kept-amount";
import type { Tokens } from "@/features/figures/use-tokens";
import { areOpposite, isEmpty, shareText } from "@/lib/figures";
import type { Figures, Market } from "@/lib/indexer/figures";
import { isSameAsset, USDC } from "@/lib/market";
import { convert } from "@/lib/rate";
import type { Prices } from "@/lib/value";

const RISE = "bg-part-2";
const FALL = "bg-part-1";

interface Fact {
  label: string;
  hint?: string;
  amount: bigint;
}

function factsOf(
  { longMargin, shortMargin }: Market,
  owed: bigint | undefined,
): Fact[] {
  return [
    {
      label: "Put in by traders",
      hint: "Their own money that backs these bets. The bets themselves are larger than that.",
      amount: longMargin + shortMargin,
    },
    ...(owed === undefined
      ? []
      : [
          {
            label: owed < 0n ? "Traders are behind by" : "Owed to traders",
            hint: "What would change hands if every trader closed at the last price that the market settled at. The vault pays what traders win, and gets what they lose.",
            amount: owed < 0n ? -owed : owed,
          },
        ]),
  ];
}

function MarketRow({
  market,
  vault,
  prices,
  tokens,
  hasName,
}: {
  market: Figures<Market>;
  /** what is known of the vault it names */
  vault?: Figures;
  prices: Prices;
  tokens: Tokens;
  hasName: boolean;
}) {
  const { asset, long, short } = market;
  const price = prices.get(asset);
  const token = tokens.data?.get(asset)?.asset;
  // the same number twice otherwise
  const isDollar = token !== undefined && isSameAsset(token, USDC);
  const both = (amount: bigint): ReactNode => (
    <>
      <Dollars usd={price && convert(amount, price)} />
      {isDollar && price !== undefined ? null : (
        <span className="text-muted-foreground">
          {" "}
          <KeptAmount
            amount={amount}
            token={asset}
            tokens={tokens}
            isShort={price !== undefined}
          />
        </span>
      )}
    </>
  );
  const isAgainst = areOpposite(vault, market);
  const owed =
    isAgainst && vault?.kind === "vault" ? vault.owedToTraders : undefined;
  const sides = [
    { label: "On a rising price", amount: long, color: RISE },
    { label: "On a falling price", amount: short, color: FALL },
  ];
  return (
    <li className="flex flex-col gap-3 py-4 first:pt-0 last:pb-0">
      <p className="flex flex-wrap items-baseline justify-between gap-x-6 gap-y-1">
        {hasName ? <ContractName value={market.contract} /> : null}
        <span className="flex min-w-0 flex-wrap items-baseline gap-x-2 text-muted-foreground">
          {isAgainst ? "Paid by" : "Names as its vault"}{" "}
          <ContractName value={market.vault} />
        </span>
      </p>
      {isEmpty(market) ? (
        <p className="text-muted-foreground">Nobody has a bet open here now.</p>
      ) : (
        <>
          <DrawnOnce className="grows">
            <SegmentedBar className="h-3" segments={sides} />
          </DrawnOnce>
          <dl className="grid grid-cols-1 gap-x-8 gap-y-3 @xs:grid-cols-2 @2xl:grid-cols-[repeat(4,auto)] @2xl:justify-between">
            {sides.map(({ label, amount, color }) => (
              <div key={label}>
                <dt className="flex items-center gap-2 text-muted-foreground">
                  <Swatch color={color} />
                  {label}
                  <span className="font-mono">
                    {shareText(amount, long + short)}
                  </span>
                </dt>
                <dd>{both(amount)}</dd>
              </div>
            ))}
            {factsOf(market, owed).map(({ label, hint, amount }) => (
              <div key={label}>
                <dt className="flex items-center gap-1.5 text-muted-foreground">
                  {label}
                  {hint === undefined ? null : <InfoHint>{hint}</InfoHint>}
                </dt>
                <dd>{both(amount)}</dd>
              </div>
            ))}
          </dl>
          {tokens.isSuccess ? (
            <p className="flex items-center gap-x-1.5 text-muted-foreground">
              All in <TokenName token={asset} tokens={tokens} hasOrigin />
            </p>
          ) : null}
        </>
      )}
    </li>
  );
}

/** What traders bet on a price, and who pays them. */
export function Markets({
  markets,
  others,
  prices,
  tokens,
  hasNames,
}: {
  markets: Figures<Market>[];
  /** among which their vaults are */
  others: Figures[];
  prices: Prices;
  tokens: Tokens;
  /** not on the page of a single one */
  hasNames: boolean;
}) {
  return (
    <Panel
      title="Open bets"
      hint="How much traders have bet in all on a price that goes up, and on one that goes down."
    >
      <ul className="divide-y divide-border/60">
        {markets
          .toSorted((a, b) => Number(isEmpty(a)) - Number(isEmpty(b)))
          .map((market) => (
            <MarketRow
              key={market.contract}
              market={market}
              vault={others.find(({ contract }) => contract === market.vault)}
              prices={prices}
              tokens={tokens}
              hasName={hasNames}
            />
          ))}
      </ul>
    </Panel>
  );
}
