import { Change } from "@/components/change";
import {
  DataCell,
  DataRow,
  DataTable,
  NoValue,
  StackedWord,
} from "@/components/data-table";
import { PartNotLoaded } from "@/components/explanation";
import { Panel } from "@/components/panel";
import { ShowRest } from "@/components/show-more";
import { Sparkline } from "@/components/sparkline";
import { ValueBar } from "@/features/entity-shell";
import { ContractName } from "@/features/figures/contract-name";
import { Dollars, NotCounted } from "@/features/figures/dollars";
import { KeptAmount, TokenName } from "@/features/figures/kept-amount";
import { BeforeTrades, ResultChange } from "@/features/figures/result";
import { useCourses, type Course } from "@/features/figures/use-courses";
import { useOrder } from "@/features/figures/use-order";
import type { Tokens } from "@/features/figures/use-tokens";
import { PausedMark } from "@/features/state/paused-mark";
import { Brief } from "@/lib/brief";
import { isEmpty, resultSpots } from "@/lib/figures";
import type { Figures, Vault } from "@/lib/indexer/figures";
import type { Value } from "@/lib/indexer/value";
import { useShortList } from "@/lib/use-short-list";
import { countedIn, movedText, sinceText, type Counted } from "@/lib/value";

const TITLE = "Vaults";
const HINT =
  "A vault keeps one token for all its depositors, who own shares of it. Change is how much more or less of the token is in it, because people came or went, or because it won or lost. Result is how the value of one share changed, before what it costs to go in or out. It tells what happened, not what comes next.";
const AT_FIRST = 8;
const AT_ONCE = 20;

interface Row extends Counted {
  vault: Figures<Vault>;
  /** missing while it loads */
  course?: Course;
}

const MILLION = 1_000_000n;

function changeIn({ course }: Row): bigint | undefined {
  const [first, last] = [course?.readings[0], course?.readings.at(-1)];
  return first === undefined || last === undefined || first.total === 0n
    ? undefined
    : ((last.total - first.total) * MILLION) / first.total;
}

function resultIn({ course }: Row): bigint | undefined {
  const results = course?.outcome.results ?? [];
  return results.length < 2 ? undefined : results[results.length - 1].change;
}

/** Where nothing has a price, the amounts still tell the empty ones apart. */
function largestFirst(a: Row, b: Row): number {
  const [x, y] = [a, b].map(({ usd = -1n }) => usd);
  if (x !== y) {
    return x < y ? 1 : -1;
  }
  return Number(b.vault.total - a.vault.total > 0n) * 2 - 1;
}

/** A stacked row has no column to say that there is nothing for. */
const Nothing = () => (
  <span className="stacked:hidden">
    <NoValue />
  </span>
);

const Waiting = () => (
  <>
    <ValueBar className="ms-auto h-4 w-16 stacked:ms-0" />
    <span className="mt-1 block stacked:hidden">
      <ValueBar className="ms-auto h-4 w-20" />
    </span>
  </>
);

function VaultChange({ course }: Pick<Row, "course">) {
  if (course === undefined) {
    return <Waiting />;
  }
  const { readings } = course;
  const [first, last] = [readings[0], readings[readings.length - 1]];
  const moved =
    readings.length < 2 ? undefined : movedText(first.total, last.total);
  if (moved === undefined) {
    return <Nothing />;
  }
  return (
    <>
      <StackedWord>change </StackedWord>
      <Change direction={moved.direction}>{moved.text}</Change>
      <span className="block text-muted-foreground stacked:inline">
        {" "}
        {sinceText(Date.parse(first.takenAt), Date.parse(last.takenAt))}
      </span>
    </>
  );
}

function VaultResult({ course }: Pick<Row, "course">) {
  if (course === undefined) {
    return <Waiting />;
  }
  const { readings, outcome } = course;
  const { results, isBeforeTrades } = outcome;
  if (results.length < 2) {
    return <Nothing />;
  }
  const last = results[results.length - 1];
  const isSameSpan = results[0].takenAt === readings[0].takenAt;
  return (
    <>
      <StackedWord>result for depositors </StackedWord>
      <span className="font-mono">
        <ResultChange change={last.change} isBeforeTrades={isBeforeTrades} />
      </span>
      {isBeforeTrades || !isSameSpan ? (
        <span className="block text-muted-foreground stacked:inline">
          {" "}
          {isBeforeTrades
            ? "before traders are paid"
            : sinceText(
                Date.parse(results[0].takenAt),
                Date.parse(last.takenAt),
              )}
        </span>
      ) : (
        <span className="mt-1 flex h-[1lh] items-center justify-end stacked:hidden">
          <Sparkline
            spots={resultSpots(results).spots}
            className="h-3.5 w-20 text-chart"
          />
        </span>
      )}
    </>
  );
}

/** What each vault of a project keeps, and how its depositors did. */
export function VaultTable({
  vaults,
  newest,
  tokens,
}: {
  vaults: Figures<Vault>[];
  /** what they are worth, missing where that could not be loaded */
  newest?: Value;
  tokens: Tokens;
}) {
  const list = useShortList(TITLE, {
    total: vaults.length,
    atFirst: AT_FIRST,
    atOnce: AT_ONCE,
  });
  const countedOf = countedIn(newest);
  const largest = vaults
    .map((vault): Row => ({ vault, ...countedOf(vault.contract) }))
    .toSorted(largestFirst)
    .slice(0, list.shown);
  const isUsed = (vault: Figures<Vault>) => !isEmpty(vault);
  // each history is a request of its own, so only those that are looked at
  const { courses, lost } = useCourses(
    largest.map(({ vault }) => vault).filter(isUsed),
    30,
    vaults.filter(isUsed),
  );
  const { ordered, columnOf, body } = useOrder(
    largest.map((row) => ({ ...row, course: courses.get(row.vault.contract) })),
    list.shown < vaults.length
      ? { value: ({ usd }) => usd }
      : { value: ({ usd }) => usd, change: changeIn, result: resultIn },
    "value",
  );
  const hasBeforeTrades = [...courses.values()].some(
    ({ outcome }) => outcome.isBeforeTrades && outcome.results.length > 1,
  );
  return (
    <Panel title={TITLE} hint={HINT}>
      <Brief value>
        <DataTable
          stacks
          body={body}
          columns={[
            { label: "Vault" },
            columnOf("value", "Value"),
            columnOf("change", "Change"),
            columnOf("result", "Result for depositors"),
          ]}
        >
          {ordered.map((row, index) => {
            const { vault, usd } = row;
            return (
              <DataRow key={vault.contract} ref={list.refOf(index)}>
                <DataCell className="w-full max-w-0 stacked:max-w-none stacked:grow stacked:basis-[55%]">
                  <span className="flex items-center gap-x-1.5">
                    <ContractName value={vault.contract} />
                    <PausedMark contract={vault.contract} />
                  </span>
                </DataCell>
                <DataCell
                  numeric
                  tight
                  className="stacked:max-w-[60%] stacked:shrink-0 stacked:whitespace-normal"
                >
                  {usd === undefined ? null : <Dollars usd={usd} />}
                  <span className="flex items-center justify-end stacked:flex-wrap gap-x-1.5 text-muted-foreground">
                    <KeptAmount
                      amount={vault.total}
                      token={vault.asset}
                      tokens={tokens}
                      isShort
                    />
                    {vault.asset === undefined || !tokens.isSuccess ? null : (
                      <TokenName token={vault.asset} tokens={tokens} />
                    )}
                  </span>
                  <NotCounted {...row} />
                </DataCell>
                <DataCell
                  numeric
                  tight
                  className="stacked:ms-0 stacked:pt-1 stacked:text-left stacked:empty:hidden"
                >
                  {isUsed(vault) ? <VaultChange {...row} /> : <Nothing />}
                </DataCell>
                <DataCell
                  numeric
                  tight
                  className="stacked:ms-0 stacked:pt-1 stacked:text-left stacked:empty:hidden"
                >
                  {isUsed(vault) ? <VaultResult {...row} /> : <Nothing />}
                </DataCell>
              </DataRow>
            );
          })}
        </DataTable>
      </Brief>
      <ShowRest list={list} />
      {hasBeforeTrades ? (
        <div className="pt-3">
          <BeforeTrades />
        </div>
      ) : null}
      {lost === undefined ? null : (
        <div className="pt-3">
          <PartNotLoaded what="how all vaults did" query={lost} />
        </div>
      )}
    </Panel>
  );
}
