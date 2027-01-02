import { DataCell, DataRow, DataTable } from "@/components/data-table";
import { Panel } from "@/components/panel";
import { ShowRest } from "@/components/show-more";
import { ContractName } from "@/features/figures/contract-name";
import { Dollars, NotCounted } from "@/features/figures/dollars";
import { KeptAmount, TokenName } from "@/features/figures/kept-amount";
import { useOrder } from "@/features/figures/use-order";
import type { Tokens } from "@/features/figures/use-tokens";
import { PausedMark } from "@/features/state/paused-mark";
import { isEmpty } from "@/lib/figures";
import type { Figures, Pool } from "@/lib/indexer/figures";
import type { Value } from "@/lib/indexer/value";
import { convert } from "@/lib/rate";
import { useShortList } from "@/lib/use-short-list";
import { cn } from "@/lib/utils";
import { countedIn, type Counted, type Prices } from "@/lib/value";

const TITLE = "Swap pools";
const AT_FIRST = 8;
const AT_ONCE = 20;

interface Row extends Counted {
  pool: Figures<Pool>;
  /** whether one of its tokens has no price */
  isPartial: boolean;
}

function rowOf(pool: Figures<Pool>, prices: Prices, counted: Counted): Row {
  if (counted.isUnproven) {
    return { pool, ...counted, isPartial: false };
  }
  const priced = pool.tokens.flatMap(({ asset, amount }) => {
    const price = prices.get(asset);
    return price === undefined ? [] : [convert(amount, price)];
  });
  return {
    pool,
    isUnproven: false,
    usd:
      priced.length === 0
        ? undefined
        : priced.reduce((sum, worth) => sum + worth, 0n),
    isPartial: priced.length > 0 && priced.length < pool.tokens.length,
  };
}

/** What each pool of a project has for whoever swaps in it. */
export function PoolTable({
  pools,
  newest,
  prices,
  tokens,
}: {
  pools: Figures<Pool>[];
  /** what they are worth, missing where that could not be loaded */
  newest?: Value;
  prices: Prices;
  tokens: Tokens;
}) {
  const countedOf = countedIn(newest);
  const { ordered, columnOf } = useOrder(
    // among those without a price, the empty ones go last
    pools
      .toSorted((a, b) => Number(isEmpty(a)) - Number(isEmpty(b)))
      .map((pool) => rowOf(pool, prices, countedOf(pool.contract))),
    { value: ({ usd }: Row) => usd },
    "value",
  );
  const list = useShortList(TITLE, {
    total: pools.length,
    atFirst: AT_FIRST,
    atOnce: AT_ONCE,
  });
  return (
    <Panel
      title={TITLE}
      hint="People put tokens into a pool, and others swap one for the other there. What each pool holds is what it counts as there for swaps."
    >
      <DataTable
        stacks
        columns={[
          { label: "Pool" },
          { label: "Tokens in it", numeric: true, tight: true },
          { ...columnOf("value", "Value"), tight: true },
        ]}
      >
        {ordered.slice(0, list.shown).map((row, index) => {
          const { pool, usd, isPartial, isUnproven } = row;
          return (
            <DataRow key={pool.contract} ref={list.refOf(index)}>
              <DataCell className="w-full max-w-0 stacked:max-w-none stacked:grow stacked:basis-[55%]">
                <span className="flex items-center gap-x-1.5">
                  <ContractName value={pool.contract} />
                  <PausedMark contract={pool.contract} />
                </span>
              </DataCell>
              <DataCell
                numeric
                tight
                className="stacked:order-last stacked:ms-0 stacked:basis-full stacked:pt-1"
              >
                <span className="grid grid-cols-[1fr_minmax(6rem,auto)] items-center gap-x-1.5 stacked:flex stacked:flex-wrap stacked:gap-x-4">
                  {pool.tokens.map(({ asset, amount }) => (
                    <span
                      key={asset}
                      className="contents stacked:flex stacked:items-center stacked:gap-x-1.5"
                    >
                      <span className="text-muted-foreground">
                        <KeptAmount
                          amount={amount}
                          token={asset}
                          tokens={tokens}
                          isShort
                        />
                      </span>
                      <span className="text-left">
                        <TokenName token={asset} tokens={tokens} />
                      </span>
                    </span>
                  ))}
                </span>
              </DataCell>
              <DataCell
                numeric
                tight
                className={cn(
                  "stacked:shrink-0",
                  usd === undefined && !isUnproven && "stacked:hidden",
                )}
              >
                {isUnproven && usd === undefined ? null : <Dollars usd={usd} />}
                <NotCounted {...row} />
                {isPartial ? (
                  <span className="block text-muted-foreground">
                    one has no price
                  </span>
                ) : null}
              </DataCell>
            </DataRow>
          );
        })}
      </DataTable>
      <ShowRest list={list} />
    </Panel>
  );
}
