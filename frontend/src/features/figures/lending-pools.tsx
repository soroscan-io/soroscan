import { AssetIcon } from "@/components/asset-icon";
import { DataCell, DataRow, DataTable } from "@/components/data-table";
import { Panel } from "@/components/panel";
import { ShowRest } from "@/components/show-more";
import { ContractName } from "@/features/figures/contract-name";
import { Dollars, NotCounted } from "@/features/figures/dollars";
import { useOrder } from "@/features/figures/use-order";
import type { Tokens } from "@/features/figures/use-tokens";
import { PausedMark } from "@/features/state/paused-mark";
import { shareText } from "@/lib/figures";
import type { Figures, Lending, Reserve } from "@/lib/indexer/figures";
import type { Value } from "@/lib/indexer/value";
import { convert } from "@/lib/rate";
import { useShortList } from "@/lib/use-short-list";
import { countedIn, type Counted, type Prices } from "@/lib/value";

const TITLE = "Lending pools";
const AT_FIRST = 8;
const MOST_ICONS = 5;

interface Row extends Counted {
  pool: Figures<Lending>;
  supplied?: bigint;
  borrowed?: bigint;
}

function rowOf(pool: Figures<Lending>, prices: Prices, counted: Counted): Row {
  const addUp = (amountOf: (reserve: Reserve) => bigint) =>
    pool.reserves.reduce<bigint | undefined>((sum, reserve) => {
      // dollars would make a mere claim look like money
      const price = counted.isUnproven ? undefined : prices.get(reserve.asset);
      return price === undefined
        ? sum
        : (sum ?? 0n) + convert(amountOf(reserve), price);
    }, undefined);
  return {
    ...counted,
    pool,
    supplied: addUp(({ supplied }) => supplied),
    borrowed: addUp(({ borrowed }) => borrowed),
  };
}

/** The tokens of a pool as their logos, which are known at a glance. */
function Logos({ reserves, tokens }: { reserves: Reserve[]; tokens: Tokens }) {
  const assets = reserves.flatMap(({ asset }) => {
    const known = tokens.data?.get(asset)?.asset;
    return known === undefined ? [] : [{ ...known, asset }];
  });
  const shown = assets.slice(0, MOST_ICONS);
  const more = reserves.length - shown.length;
  return (
    <span className="flex h-[1lh] items-center gap-1">
      {shown.map(({ asset, code, issuer }) => (
        <span key={asset} title={code} className="flex shrink-0">
          <AssetIcon code={code} issuer={issuer} />
          <span className="sr-only">{code} </span>
        </span>
      ))}
      {more > 0 && !tokens.isLoading ? (
        <span className="text-muted-foreground">+{more}</span>
      ) : null}
    </span>
  );
}

/**
 * What people put into each pool of a project and took from it. How much of
 * each token that is stands on the page of the pool.
 */
export function LendingPools({
  pools,
  newest,
  prices,
  tokens,
}: {
  pools: Figures<Lending>[];
  /** what they are worth, missing where that could not be loaded */
  newest?: Value;
  prices: Prices;
  tokens: Tokens;
}) {
  const countedOf = countedIn(newest);
  const { ordered, columnOf, body } = useOrder(
    pools.map((pool) => rowOf(pool, prices, countedOf(pool.contract))),
    {
      supplied: ({ supplied }: Row) => supplied,
      borrowed: ({ borrowed }: Row) => borrowed,
    },
    "supplied",
  );
  const list = useShortList(TITLE, { total: pools.length, atFirst: AT_FIRST });
  return (
    <Panel
      title={TITLE}
      hint="Supplied is what people put in to earn interest. Borrowed is the part of it that others took and still owe, with its share below. Open a pool to see each of its tokens."
    >
      <DataTable
        body={body}
        columns={[
          { label: "Pool" },
          { label: "Tokens", className: "stacked:hidden" },
          { ...columnOf("supplied", "Supplied"), tight: true },
          { ...columnOf("borrowed", "Borrowed"), tight: true },
        ]}
      >
        {ordered.slice(0, list.shown).map((row, index) => {
          const { pool, supplied, borrowed } = row;
          return (
            <DataRow key={pool.contract} ref={list.refOf(index)}>
              <DataCell className="w-full max-w-0">
                <span className="flex items-center gap-x-1.5">
                  <ContractName value={pool.contract} />
                  <PausedMark contract={pool.contract} />
                </span>
                <span className="hidden pt-1 stacked:block">
                  <Logos reserves={pool.reserves} tokens={tokens} />
                </span>
              </DataCell>
              <DataCell className="stacked:hidden">
                <Logos reserves={pool.reserves} tokens={tokens} />
              </DataCell>
              <DataCell numeric tight>
                {row.isUnproven ? null : <Dollars usd={supplied} />}
                <NotCounted {...row} />
              </DataCell>
              <DataCell numeric tight>
                <Dollars usd={borrowed} />
                {supplied !== undefined && borrowed !== undefined ? (
                  <span className="block text-muted-foreground">
                    {shareText(borrowed, supplied)}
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
