import type { Ref } from "react";
import {
  DataCell,
  DataRow,
  DataTable,
  GroupRow,
} from "@/components/data-table";
import { DrawnOnce } from "@/components/drawn-once";
import { Panel } from "@/components/panel";
import { SegmentedBar } from "@/components/segmented-bar";
import { ShowRest } from "@/components/show-more";
import { ContractName } from "@/features/figures/contract-name";
import { Dollars, NotCounted } from "@/features/figures/dollars";
import { KeptAmount, TokenName } from "@/features/figures/kept-amount";
import { useOrder } from "@/features/figures/use-order";
import type { Tokens } from "@/features/figures/use-tokens";
import { PausedMark } from "@/features/state/paused-mark";
import { shareText } from "@/lib/figures";
import type { Figures, Lending, Reserve } from "@/lib/indexer/figures";
import type { Value } from "@/lib/indexer/value";
import { convert } from "@/lib/rate";
import { useShortList } from "@/lib/use-short-list";
import { cn } from "@/lib/utils";
import { countedIn, type Counted, type Prices } from "@/lib/value";

const TITLE = "Supplied and borrowed";
const AT_FIRST = 12;
const AT_ONCE = 24;

const less = (amount: bigint, taken: bigint) =>
  amount > taken ? amount - taken : 0n;

interface Row extends Reserve {
  contract: string;
  left: bigint;
  price?: { n: bigint; d: bigint };
}

const worthOf = (amount: bigint, { price }: Row) =>
  price && convert(amount, price);

const addUp = (rows: Row[], amountOf: (row: Row) => bigint) =>
  rows.reduce<bigint | undefined>((sum, row) => {
    const worth = worthOf(amountOf(row), row);
    return worth === undefined ? sum : (sum ?? 0n) + worth;
  }, undefined);

const lentOf = ({ supplied, borrowed }: Reserve) =>
  supplied === 0n ? undefined : (borrowed * 1_000_000n) / supplied;

const NUMBERS = {
  supplied: ({ supplied }: Row) => supplied,
  borrowed: ({ borrowed }: Row) => borrowed,
  left: ({ left }: Row) => left,
};

type Key = keyof typeof NUMBERS | "lent";

/** By what the tokens of a pool, and the pools among each other, are ordered. */
function numberOf(rows: Row[], key: Key): bigint | undefined {
  if (key !== "lent") {
    return addUp(rows, NUMBERS[key]);
  }
  const shares = rows.map(lentOf).filter((share) => share !== undefined);
  return shares.length === 0
    ? undefined
    : shares.reduce((most, share) => (share > most ? share : most));
}

const byKey = <Value,>(of: (value: Value, key: Key) => bigint | undefined) => ({
  supplied: (value: Value) => of(value, "supplied"),
  borrowed: (value: Value) => of(value, "borrowed"),
  lent: (value: Value) => of(value, "lent"),
  left: (value: Value) => of(value, "left"),
});

const ONLY_WIDE = "stacked:hidden";
const ONLY_NARROW = "hidden stacked:flex";

/** How much of a token is lent out, as a bar and as a share. */
function LentOut({ row: { supplied, borrowed, left } }: { row: Row }) {
  return (
    <span className="flex h-[1lh] w-full min-w-32 items-center gap-2 stacked:min-w-0">
      <span className="grow">
        <DrawnOnce className="grows">
          <SegmentedBar
            className="h-1.5"
            segments={[
              { label: "lent", amount: borrowed, color: "bg-chart" },
              {
                label: "left",
                amount: left,
                color: "bg-muted-foreground/25",
              },
            ]}
          />
        </DrawnOnce>
      </span>
      <span className="min-w-[4ch] text-end font-mono">
        {shareText(borrowed, supplied)}
      </span>
      <span className="hidden stacked:@min-[21rem]:inline">lent</span>
    </span>
  );
}

function ReserveRow({
  ref,
  row,
  tokens,
  counted,
  isAlone,
  isLoading,
}: {
  ref?: Ref<HTMLTableRowElement>;
  row: Row;
  tokens: Tokens;
  /** what counts of its pool */
  counted: Counted;
  /** says the pool too, where no line above it does */
  isAlone: boolean;
  isLoading: boolean;
}) {
  const { asset, contract, supplied, borrowed, left } = row;
  const amountOf = (amount: bigint) => (
    <DataCell numeric tight>
      <Dollars usd={worthOf(amount, row)} isLoading={isLoading} />
      <span className="block text-muted-foreground">
        <KeptAmount amount={amount} token={asset} tokens={tokens} isShort />
      </span>
    </DataCell>
  );
  return (
    <DataRow ref={ref}>
      <DataCell className="w-full max-w-0">
        <TokenName token={asset} tokens={tokens} />
        {isAlone ? (
          <span className={cn("flex flex-wrap gap-x-2", ONLY_WIDE)}>
            <ContractName value={contract} />
            <NotCounted {...counted} />
          </span>
        ) : null}
        <span className={cn("text-muted-foreground", ONLY_NARROW)}>
          <LentOut row={row} />
        </span>
      </DataCell>
      {amountOf(supplied)}
      {amountOf(borrowed)}
      <DataCell numeric tight className={ONLY_WIDE}>
        <LentOut row={row} />
      </DataCell>
      {amountOf(left)}
    </DataRow>
  );
}

/** How much of each token others put in, and how much of that is lent out. */
export function LendingTable({
  pools,
  newest,
  prices,
  tokens,
  isLoading = false,
  hasNames,
}: {
  pools: Figures<Lending>[];
  /** what they are worth, missing where that could not be loaded */
  newest?: Value;
  prices: Prices;
  tokens: Tokens;
  /** whether what they are worth is still on its way */
  isLoading?: boolean;
  /** not on the page of a single one */
  hasNames: boolean;
}) {
  const countedOf = countedIn(newest);
  const groups = pools.map(({ contract, reserves }) => {
    const { isUnproven } = countedOf(contract);
    return reserves.map((reserve): Row => ({
      ...reserve,
      contract,
      left: less(reserve.supplied, reserve.borrowed),
      // dollars would make a mere claim look like money
      price: isUnproven ? undefined : prices.get(reserve.asset),
    }));
  });
  const { ordered, columnOf, sortWithin, body } = useOrder(
    groups.filter((rows) => rows.length > 0),
    byKey(numberOf),
    "supplied",
  );
  const rows = ordered.flatMap((group) =>
    sortWithin(
      group,
      byKey((row: Row, key) => numberOf([row], key)),
    ),
  );
  const list = useShortList(TITLE, {
    total: rows.length,
    atFirst: AT_FIRST,
    atOnce: AT_ONCE,
  });
  const isAlone = (contract: string) =>
    rows.filter((row) => row.contract === contract).length === 1;
  const isFirst = (index: number) =>
    rows[index].contract !== rows[index - 1]?.contract;
  return (
    <Panel
      title={TITLE}
      hint="Supplied is what people put in to earn interest. Borrowed is the part of it that others took and still owe. What is not lent out is all that can be taken out right now."
    >
      <DataTable
        body={body}
        columns={[
          { label: "Token" },
          columnOf("supplied", "Supplied"),
          columnOf("borrowed", "Borrowed"),
          { ...columnOf("lent", "Lent out"), className: ONLY_WIDE },
          {
            ...columnOf("left", "Not lent out"),
            className: "whitespace-nowrap stacked:whitespace-normal",
          },
        ]}
      >
        {rows.slice(0, list.shown).flatMap((row, index) => {
          const { contract, asset } = row;
          const isOnlyOne = isAlone(contract);
          return [
            ...(hasNames && isFirst(index)
              ? [
                  <GroupRow
                    key={contract}
                    columns={5}
                    className={
                      isOnlyOne ? "hidden stacked:table-row" : undefined
                    }
                  >
                    <span className="flex items-center gap-x-1.5">
                      <ContractName value={contract} />
                      <PausedMark contract={contract} />
                    </span>
                    <NotCounted {...countedOf(contract)} />
                  </GroupRow>,
                ]
              : []),
            <ReserveRow
              key={`${contract} ${asset}`}
              ref={list.refOf(index)}
              row={row}
              tokens={tokens}
              counted={countedOf(contract)}
              isAlone={hasNames && isOnlyOne}
              isLoading={isLoading}
            />,
          ];
        })}
      </DataTable>
      <ShowRest list={list} />
    </Panel>
  );
}
