import type { ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { PartNotLoaded } from "@/components/explanation";
import { InfoHint } from "@/components/info-hint";
import { Panel } from "@/components/panel";
import { ValueBar } from "@/features/entity-shell";
import { Counting } from "@/features/figures/counting";
import { About, Moved } from "@/features/figures/dollars";
import {
  KeptAmount,
  TokenName,
  TokensNotLoaded,
} from "@/features/figures/kept-amount";
import { LendingTable } from "@/features/figures/lending";
import { Makeup, MakeupSkeleton } from "@/features/figures/makeup";
import { Markets } from "@/features/figures/markets";
import { Placement } from "@/features/figures/placement";
import { BackToNow } from "@/features/figures/reading-line";
import { ResultChart } from "@/features/figures/result-chart";
import {
  BeforeTrades,
  ResultChange,
  ResultSpan,
} from "@/features/figures/result";
import { LARGEST } from "@/features/figures/parts";
import type { KnownFigures } from "@/features/figures/use-contract-figures";
import { useCourses } from "@/features/figures/use-courses";
import { useDivided } from "@/features/figures/use-divided";
import { useReading } from "@/features/figures/use-reading";
import { useTokensOf, type Tokens } from "@/features/figures/use-tokens";
import type { KnownValue } from "@/features/figures/use-value";
import { ChartSkeleton, ValueChart } from "@/features/figures/value-chart";
import { WorksWith } from "@/features/figures/works-with";
import { PeriodPicker } from "@/features/period-picker";
import { figuresQuery } from "@/lib/figure-queries";
import { hasUnknownPlace, keepsForOthers, PERIODS } from "@/lib/figures";
import type { Figures, FiguresDays, Pool, Vault } from "@/lib/indexer/figures";
import { useLabels } from "@/lib/labels";
import { ACTIVE_NETWORK } from "@/lib/network";
import {
  dayFormat,
  divisionsOf,
  sharesOf,
  unprovenIn,
  type Day,
  type Division,
} from "@/lib/value";
import { cn } from "@/lib/utils";

const HEIGHT = "h-40 sm:h-48";
const RESULT_HINT =
  "How much the value of one share of the vault changed. What it costs to go in or out is not part of it. It tells what happened, not what comes next.";
const AFTER_TRADES =
  " What traders have won and not been paid yet is taken off.";

/** A number with its name, what there is to say about it, and how it went. */
function Figure({
  label,
  hint,
  action,
  value,
  note,
  children,
}: {
  label: string;
  hint?: string;
  /** at the far end of the name */
  action?: ReactNode;
  value: ReactNode;
  note: ReactNode;
  children?: ReactNode;
}) {
  return (
    <div className="@container flex min-w-0 grow flex-col gap-1">
      <div className="flex justify-between gap-x-4 text-muted-foreground">
        <h3 className="flex items-center gap-1.5">
          {label}
          {hint === undefined ? null : <InfoHint>{hint}</InfoHint>}
        </h3>
        {action}
      </div>
      {/* no paragraph, which could not hold the bar that stands in for it */}
      <div className="min-h-[1lh] font-mono text-xl font-bold">{value}</div>
      <div className="min-h-[1lh] text-muted-foreground">{note}</div>
      {/* drawings side by side stand at the same height */}
      <div className="mt-auto flex flex-col gap-2">{children}</div>
    </div>
  );
}

const hasUnproven = ({ newest }: KnownValue) =>
  newest !== undefined && unprovenIn(newest).size > 0;

/** An amount of the token that a contract keeps. */
interface TokenAmount {
  token?: string;
  amount: bigint;
}

function InTokens({ tokens, ...kept }: TokenAmount & { tokens: Tokens }) {
  return (
    <span className="flex flex-wrap items-center gap-x-1.5">
      <KeptAmount {...kept} tokens={tokens} />
      {kept.token === undefined || !tokens.isSuccess ? null : (
        <span className="font-sans text-sm font-normal">
          <TokenName token={kept.token} tokens={tokens} hasOrigin />
        </span>
      )}
    </span>
  );
}

/** What it kept from day to day, with what that consisted of. */
function ValueDays({
  days,
  by,
  amount,
  tokens,
  children,
}: {
  days: Day[];
  by?: Division;
  /** how much it is now, where all of it is one token */
  amount?: TokenAmount;
  tokens: Tokens;
  children: ReactNode;
}) {
  const { names } = useLabels();
  const divided = useDivided(days, by);
  const reading = useReading(days);
  const shown = days[reading.day ?? days.length - 1];
  const [then] = sharesOf(shown.parts, "token");
  const kept =
    reading.day === undefined
      ? amount
      : then && { token: then.key, amount: then.amount };
  return (
    <div
      ref={reading.root}
      className="@container flex min-w-0 grow flex-col gap-6"
    >
      <Figure
        label={
          reading.day === undefined
            ? "In it now"
            : `In it on ${dayFormat(days[0].at, days[days.length - 1].at)(shown.at)}`
        }
        action={<BackToNow reading={reading} />}
        value={<About usd={shown.total} />}
        note={
          <span className="flex flex-col">
            {amount === undefined ? null : (
              <span className="min-h-[1lh]">
                {kept === undefined ? null : (
                  <InTokens {...kept} tokens={tokens} />
                )}
              </span>
            )}
            <Moved days={days} upTo={shown} />
          </span>
        }
      >
        {days.length > 1 ? (
          <ValueChart
            days={days}
            divided={divided}
            reading={reading}
            label="What it kept over time"
            className={HEIGHT}
          />
        ) : null}
        {children}
      </Figure>
      {by === undefined ? null : (
        <Makeup
          days={days}
          divided={divided}
          by={by}
          reading={reading}
          tokens={tokens}
          names={names}
        />
      )}
    </div>
  );
}

/** What it keeps in dollars, or as much as can be said without a price. */
function ValueFigure({
  figures,
  value,
  amount,
  by,
  parts = 0,
  tokens,
}: {
  figures: Figures;
  value: KnownValue;
  /** for a contract that keeps a single token */
  amount?: TokenAmount;
  /** how what it keeps divides, if it does */
  by?: Division;
  /** how many parts to expect as long as it loads */
  parts?: number;
  tokens: Tokens;
}) {
  const { days, lost, lostPast } = value;
  const usd = days.at(-1)?.total ?? 0n;
  if (value.isLoading) {
    return (
      <div className="@container flex min-w-0 grow flex-col gap-6">
        <Figure
          label="In it now"
          value={<ValueBar className="w-32" />}
          note={
            <>
              <ValueBar className="h-4 w-44 max-w-full" />
              {amount === undefined ? null : <ValueBar className="h-4 w-32" />}
            </>
          }
        >
          <ChartSkeleton className={HEIGHT} />
        </Figure>
        {parts < 2 ? null : (
          <MakeupSkeleton rows={Math.min(parts, LARGEST + 1)} />
        )}
      </div>
    );
  }
  const notLoaded = (
    <>
      {lost === undefined ? null : (
        <PartNotLoaded what="what it is worth in dollars" query={lost} />
      )}
      {lostPast === undefined ? null : (
        <PartNotLoaded what="how it was before" query={lostPast} />
      )}
    </>
  );
  if (usd > 0n) {
    return (
      <ValueDays days={days} by={by} amount={amount} tokens={tokens}>
        {notLoaded}
      </ValueDays>
    );
  }
  function whyNoDollars() {
    if (amount !== undefined && amount.token === undefined) {
      return "It does not say of which token.";
    }
    if (lost !== undefined || amount?.amount === 0n) {
      return null;
    }
    if (value.isUnread) {
      return "Not counted, because it was not read for more than 7 days.";
    }
    if (!hasUnproven(value)) {
      return "No price is known for it.";
    }
    return hasUnknownPlace(figures)
      ? "Not counted, because only the place where it put it says that it is there."
      : "Not counted, because only the contract itself says that it is there.";
  }
  return (
    <Figure
      label="In it now"
      value={
        amount === undefined ? "-" : <InTokens {...amount} tokens={tokens} />
      }
      note={whyNoDollars()}
    >
      {notLoaded}
    </Figure>
  );
}

function ResultFigure({
  vault,
  days,
}: {
  vault: Figures<Vault>;
  days: FiguresDays;
}) {
  const { courses, isLoading, lost } = useCourses([vault], days);
  const course = courses.get(vault.contract);
  const { results, isBeforeTrades } = course?.outcome ?? {
    results: [],
    isBeforeTrades: false,
  };
  const reading = useReading(
    results.map(({ takenAt }) => ({ at: Date.parse(takenAt) })),
  );
  const hasResult = results.length > 1;
  const shown = results[reading.day ?? results.length - 1];
  const hasOwed = course?.readings.some(
    ({ owedToTraders }) => owedToTraders !== undefined,
  );
  function noResult() {
    if (vault.shares === 0n) {
      return "nobody has a share in it now";
    }
    return results.length === 0
      ? "too little is in it to tell"
      : "read only once so far, so there is nothing to compare";
  }
  return (
    <div ref={reading.root} className="flex min-w-0 flex-col">
      <Figure
        label={
          hasResult && isBeforeTrades
            ? "Result before traders are paid"
            : "Result for depositors"
        }
        hint={
          hasOwed && !isBeforeTrades ? RESULT_HINT + AFTER_TRADES : RESULT_HINT
        }
        action={<BackToNow reading={reading} />}
        value={
          isLoading ? (
            <ValueBar className="w-24" />
          ) : hasResult ? (
            <ResultChange
              change={shown.change}
              isBeforeTrades={isBeforeTrades}
            />
          ) : (
            "-"
          )
        }
        note={
          isLoading ? (
            <ValueBar className="h-4 w-44 max-w-full" />
          ) : hasResult ? (
            <ResultSpan results={results} day={reading.day} />
          ) : lost === undefined ? (
            noResult()
          ) : null
        }
      >
        {isLoading ? <ChartSkeleton className={HEIGHT} /> : null}
        {hasResult ? (
          <ResultChart results={results} reading={reading} className={HEIGHT} />
        ) : null}
        {hasResult && isBeforeTrades ? <BeforeTrades /> : null}
        {lost === undefined ? null : (
          <PartNotLoaded what="how depositors did" query={lost} />
        )}
      </Figure>
    </div>
  );
}

interface PartProps<Said extends Figures> {
  figures: Said;
  value: KnownValue;
  tokens: Tokens;
  days: FiguresDays;
}

function VaultPart({
  figures,
  value,
  tokens,
  days,
}: PartProps<Figures<Vault>>) {
  return (
    <>
      <div className="grid gap-x-10 gap-y-6 @xl:grid-cols-2">
        <ValueFigure
          figures={figures}
          value={value}
          amount={{ token: figures.asset, amount: figures.total }}
          tokens={tokens}
        />
        <ResultFigure vault={figures} days={days} />
      </div>
      <WorksWith vault={figures} />
      <Placement
        vault={figures}
        counts={
          !hasUnproven(value)
            ? "all"
            : value.days.at(-1)?.total
              ? "known"
              : "none"
        }
        tokens={tokens}
      />
    </>
  );
}

function PoolPart({ figures, value, tokens }: PartProps<Figures<Pool>>) {
  const shares = sharesOf(value.days.at(-1)?.parts ?? [], "token");
  const priced = new Set(shares.map(({ key }) => key));
  const others = figures.tokens.filter(({ asset }) => !priced.has(asset));
  const canCount = value.lost === undefined && !value.isUnread;
  return (
    <>
      <ValueFigure
        figures={figures}
        value={value}
        by="token"
        parts={figures.tokens.length}
        tokens={tokens}
      />
      {others.length === 0 || value.isLoading ? null : (
        <ul className="flex flex-col gap-2">
          {others.map(({ asset, amount }) => (
            <li key={asset} className="flex flex-wrap items-center gap-x-2">
              <TokenName token={asset} tokens={tokens} hasOrigin />
              <span className="ms-auto text-muted-foreground">
                {canCount
                  ? hasUnproven(value)
                    ? "not counted"
                    : "no price known"
                  : null}
              </span>
              <KeptAmount amount={amount} token={asset} tokens={tokens} />
            </li>
          ))}
        </ul>
      )}
    </>
  );
}

function Money({
  figures,
  value,
  tokens,
  days,
  onDays,
}: Omit<PartProps<Exclude<Figures, { kind: "market" }>>, "days"> & {
  days: `${FiguresDays}`;
  onDays: (days: `${FiguresDays}`) => void;
}) {
  const props = { value, tokens, days: Number(days) as FiguresDays };
  return (
    <Panel
      title={figures.kind === "pool" ? "In the pool" : "Deposits"}
      action={<PeriodPicker periods={PERIODS} picked={days} onPick={onDays} />}
    >
      <div
        aria-busy={value.isOther}
        className={cn(
          "flex flex-col gap-6 motion-safe:transition-opacity",
          value.isOther && "opacity-60",
        )}
      >
        <TokensNotLoaded tokens={tokens} />
        {figures.kind === "vault" ? (
          <VaultPart {...props} figures={figures} />
        ) : figures.kind === "pool" ? (
          <PoolPart {...props} figures={figures} />
        ) : (
          <ValueFigure
            figures={figures}
            value={value}
            by={divisionsOf(value.days.at(-1)?.parts ?? []).find(
              (one) => one === "token",
            )}
            parts={figures.reserves.length}
            tokens={tokens}
          />
        )}
        {value.isLoading ? <ValueBar className="h-4 w-36" /> : null}
        <Counting value={value} figures={[figures]} tokens={tokens} />
      </div>
    </Panel>
  );
}

/** What a contract keeps for others, which most contracts do not. */
export function ContractFigures({
  contractId,
  known: { query, figures, value, days, setDays, isHolding },
}: {
  contractId: string;
  known: KnownFigures;
}) {
  const known = useLabels().names.get(contractId);
  const tokens = useTokensOf(figures === undefined ? [] : [figures]);
  const vault = useQuery(
    figuresQuery(
      ACTIVE_NETWORK,
      figures?.kind === "market" ? [figures.vault] : [],
    ),
  );
  if (query.isError) {
    // whether it keeps anything is not known then, so only the list can tell
    return keepsForOthers(known) ? (
      <PartNotLoaded what="what it keeps for others" query={query} />
    ) : null;
  }
  if (figures === undefined) {
    return null;
  }
  if (figures.kind === "market") {
    return (
      <Markets
        markets={[figures]}
        others={vault.data ?? []}
        prices={value.prices}
        tokens={tokens}
        hasNames={false}
      />
    );
  }
  return (
    <>
      <Money
        figures={figures}
        value={value}
        tokens={tokens}
        days={days}
        onDays={setDays}
      />
      {figures.kind === "lending" && !isHolding ? (
        <LendingTable
          pools={[figures]}
          newest={value.newest}
          isLoading={value.isLoading}
          prices={value.prices}
          tokens={tokens}
          hasNames={false}
        />
      ) : null}
    </>
  );
}
