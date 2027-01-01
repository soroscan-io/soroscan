import type { ReactNode } from "react";
import { Stat, StatNote, StatSkeleton } from "@/components/stat";
import { TitleBar } from "@/features/entity-shell";
import { About, Moved } from "@/features/figures/dollars";
import { ResultChange } from "@/features/figures/result";
import { useCourses } from "@/features/figures/use-courses";
import type { Kept } from "@/features/project/use-kept";
import { isEmpty, mainVault, ofKind, shareText } from "@/lib/figures";
import type { Figures, Vault } from "@/lib/indexer/figures";
import { convert } from "@/lib/rate";
import { countedIn, sinceText, unprovenIn, type Prices } from "@/lib/value";

const VALUE = {
  index: 0,
  label: "Value kept",
  hint: "What the contracts of this project keep for others, at the prices of today. It goes up and down with those prices too, while nobody puts anything in or takes it out. An estimate: how it is counted stands below its drawing.",
  // the largest number of the page, with a line of its own where it is narrow
  className: "min-[18rem]:max-lg:col-span-2",
};
const SECOND = 1;

const UNPROVEN = "nothing proves what is in them";

function whyNoDollars({ newest, isUnread, unread }: Kept["value"]): string {
  if (isUnread || unread.length > 0) {
    return "not read for more than 7 days";
  }
  return newest !== undefined && unprovenIn(newest).size > 0
    ? UNPROVEN
    : "no price is known for it";
}

function ValueStat({ kept: { query, figures, value } }: { kept: Kept }) {
  const answer = (said: ReactNode, sub: ReactNode) => (
    <Stat {...VALUE} value={said} sub={sub} />
  );
  if (query.isError || value.lost !== undefined) {
    return answer("-", "could not be loaded");
  }
  const now = value.days.at(-1);
  if (now === undefined || now.total === 0n) {
    return figures.every(isEmpty)
      ? answer("None", "nothing is in them now")
      : answer("-", whyNoDollars(value));
  }
  return answer(
    <About usd={now.total} />,
    value.lostPast !== undefined ? (
      "how it was before could not be loaded"
    ) : value.days.length < 2 ? (
      "too new to tell how it changed"
    ) : (
      <Moved days={value.days} />
    ),
  );
}

function ResultStat({ vault }: { vault: Figures<Vault> }) {
  const stat = { index: SECOND, label: "Result for depositors" };
  const { courses, isLoading, lost } = useCourses([vault], 30);
  if (isLoading) {
    return <StatSkeleton {...stat} />;
  }
  const { results, isBeforeTrades } = courses.get(vault.contract)?.outcome ?? {
    results: [],
    isBeforeTrades: false,
  };
  if (results.length < 2) {
    return (
      <Stat
        {...stat}
        value="-"
        sub={lost === undefined ? "too new to tell" : "could not be loaded"}
      />
    );
  }
  const [first, last] = [results[0], results[results.length - 1]];
  return (
    <Stat
      {...stat}
      value={
        <ResultChange change={last.change} isBeforeTrades={isBeforeTrades} />
      }
      sub={
        (isBeforeTrades ? "before traders are paid, " : "") +
        sinceText(Date.parse(first.takenAt), Date.parse(last.takenAt))
      }
    />
  );
}

/** Adds up what has a price, and says nothing where nothing has one. */
function worthOf(
  kept: { asset: string; amount: bigint }[],
  prices: Prices,
): bigint | undefined {
  const priced = kept.flatMap(({ asset, amount }) => {
    const price = prices.get(asset);
    return price === undefined ? [] : [convert(amount, price)];
  });
  return priced.length === 0
    ? undefined
    : priced.reduce((sum, usd) => sum + usd, 0n);
}

/** The number to know second, which depends on what kind of money it is. */
function SecondStat({ figures, value: { newest, prices } }: Kept) {
  const countedOf = countedIn(newest);
  /** whether none of what it claims to have counts */
  const isClaim = ({ contract }: Figures) => {
    const { usd, isUnproven } = countedOf(contract);
    return isUnproven && usd === undefined;
  };
  const main = mainVault(figures);
  if (main !== undefined) {
    return <ResultStat vault={main} />;
  }
  const lending = ofKind(figures, "lending").filter(
    (pool) => pool.reserves.length > 0,
  );
  if (lending.length > 0) {
    const reserves = lending.flatMap((pool) =>
      isClaim(pool) ? [] : pool.reserves,
    );
    const [supplied, borrowed] = (["supplied", "borrowed"] as const).map(
      (key) =>
        worthOf(
          reserves.map((one) => ({ asset: one.asset, amount: one[key] })),
          prices,
        ),
    );
    return (
      <Stat
        index={SECOND}
        label="Borrowed"
        hint={
          reserves.some((one) => one.supplied > 0n && !prices.has(one.asset))
            ? "Without the tokens that no price is known for."
            : undefined
        }
        value={borrowed === undefined ? "-" : <About usd={borrowed} />}
        sub={
          borrowed === undefined || supplied === undefined
            ? reserves.length === 0
              ? UNPROVEN
              : "no price is known for it"
            : `${shareText(borrowed, supplied)} of what people put in`
        }
      />
    );
  }
  const markets = ofKind(figures, "market").filter((one) => !isEmpty(one));
  if (markets.length > 0) {
    const bets = worthOf(
      markets.map(({ asset, long, short }) => ({
        asset,
        amount: long + short,
      })),
      prices,
    );
    return (
      <Stat
        index={SECOND}
        label="Open bets"
        value={bets === undefined ? "-" : <About usd={bets} />}
        sub={bets === undefined ? "no price is known for it" : "by traders"}
      />
    );
  }
  const pools = ofKind(figures, "pool");
  const [label, all] =
    pools.length > 0
      ? ["Swap pools", pools]
      : ["Vaults", ofKind(figures, "vault")];
  const used = all.filter((one) => !isEmpty(one) && !isClaim(one)).length;
  return (
    <Stat
      index={SECOND}
      label={label}
      value={all.length}
      sub={
        <StatNote>
          {used === all.length ? "all with money in" : `${used} with money in`}
        </StatNote>
      }
    />
  );
}

/** How much money is kept, and what to know about it next. */
export function MoneyStats({ kept }: { kept: Kept }) {
  if (kept.isLoading) {
    return (
      <>
        <StatSkeleton {...VALUE} />
        <StatSkeleton index={SECOND} label={<TitleBar className="pe-24" />} />
      </>
    );
  }
  return (
    <>
      <ValueStat kept={kept} />
      {kept.query.isError ? null : <SecondStat {...kept} />}
    </>
  );
}
