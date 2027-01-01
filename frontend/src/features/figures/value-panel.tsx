import { useState } from "react";
import { PartNotLoaded } from "@/components/explanation";
import { Panel } from "@/components/panel";
import { ValueBar } from "@/features/entity-shell";
import { ContractName } from "@/features/figures/contract-name";
import { Counting } from "@/features/figures/counting";
import { KeptAmount, TokenName } from "@/features/figures/kept-amount";
import { Makeup, MakeupSkeleton } from "@/features/figures/makeup";
import { LARGEST, type Known } from "@/features/figures/parts";
import { ReadingLine, ReadingSkeleton } from "@/features/figures/reading-line";
import { useDivided } from "@/features/figures/use-divided";
import { useReading } from "@/features/figures/use-reading";
import { useValue } from "@/features/figures/use-value";
import { ChartSkeleton, ValueChart } from "@/features/figures/value-chart";
import { WhichContracts } from "@/features/figures/which-contracts";
import { PeriodPicker } from "@/features/period-picker";
import { PERIODS } from "@/lib/figures";
import type { Figures, FiguresDays } from "@/lib/indexer/figures";
import { cn } from "@/lib/utils";
import { divisionsOf, sharesOf, type Day, type Division } from "@/lib/value";

const TITLE = "Value over time";
const HEIGHT = "h-52 sm:h-64";

const DIVISIONS: { value: Division; label: string }[] = [
  { value: "token", label: "By token" },
  { value: "contract", label: "By contract" },
];

/** Where a value is, or was on another day, that lies in one place or nearly. */
function Whole({
  day,
  isNow,
  tokens,
}: {
  day: Day;
  isNow: boolean;
  tokens: Known["tokens"];
}) {
  const [largest, ...others] = sharesOf(day.parts, "contract");
  if (largest === undefined) {
    return <p className="min-h-[1lh]" />;
  }
  const contract = largest.key;
  const own = day.parts.filter((part) => part.contract === contract);
  const [{ key: token, amount, usd }, ...otherTokens] = sharesOf(own, "token");
  const isAll = others.length + otherTokens.length === 0;
  const isNearlyAll = usd * 10n >= day.total * 9n;
  return (
    <div className="flex flex-wrap items-center gap-x-1.5 text-muted-foreground">
      {isAll ? "All" : isNearlyAll ? "Nearly all" : "The largest part"} of it{" "}
      {isNow ? "is" : "was"}{" "}
      <span className="text-foreground">
        <KeptAmount amount={amount} token={token} tokens={tokens} />
      </span>{" "}
      <TokenName token={token} tokens={tokens} /> in{" "}
      <ContractName value={contract} />
    </div>
  );
}

/** A value from day to day with what it consists of, all about the same day. */
function Days({
  days,
  divisions,
  by,
  ...known
}: Known & { days: Day[]; divisions: Division[]; by?: Division }) {
  const divided = useDivided(days, by);
  const reading = useReading(days);
  const now = days[days.length - 1];
  const hasLine = days.length > 1;
  return (
    <div ref={reading.root} className="flex flex-col gap-5">
      {hasLine ? (
        <div className="flex flex-col gap-3">
          <ReadingLine days={days} reading={reading} />
          <ValueChart
            days={days}
            divided={divided}
            reading={reading}
            label="What its contracts kept over time"
            className={HEIGHT}
          />
        </div>
      ) : null}
      {by === undefined ? (
        <Whole
          day={days[reading.day ?? days.length - 1]}
          isNow={reading.day === undefined}
          tokens={known.tokens}
        />
      ) : (
        <Makeup
          days={days}
          divided={divided}
          by={by}
          reading={reading}
          rows={Math.max(
            ...divisions.map((one) =>
              Math.min(sharesOf(now.parts, one).length, LARGEST + 1),
            ),
          )}
          {...known}
        />
      )}
    </div>
  );
}

/** What the contracts of a project keep in dollars, how that went, and what it is. */
export function ValuePanel({
  contracts,
  figures,
  days,
  onDays,
  ...known
}: Known & {
  contracts: string[];
  figures: Figures[];
  days: `${FiguresDays}`;
  onDays: (days: `${FiguresDays}`) => void;
}) {
  const value = useValue(contracts, Number(days) as FiguresDays);
  const [asked, setAsked] = useState<Division>();
  const now = value.days.at(-1);
  if (value.lost !== undefined) {
    return (
      <Panel title={TITLE}>
        <PartNotLoaded what="what it is worth in dollars" query={value.lost} />
      </Panel>
    );
  }
  if (now === undefined || now.total === 0n) {
    return null;
  }
  const divisions = divisionsOf(now.parts);
  const by = divisions.find((one) => one === asked) ?? divisions[0];
  const hasLine = value.days.length > 1;
  return (
    <Panel
      title={hasLine ? TITLE : "What it consists of"}
      action={
        <div className="flex flex-wrap gap-x-4 gap-y-1">
          {divisions.length < 2 ? null : (
            <PeriodPicker
              label="Divided"
              periods={DIVISIONS}
              picked={by}
              onPick={setAsked}
            />
          )}
          {hasLine || value.isOther ? (
            <PeriodPicker periods={PERIODS} picked={days} onPick={onDays} />
          ) : null}
        </div>
      }
    >
      <div
        aria-busy={value.isOther}
        className={cn(
          "flex flex-col gap-5 motion-safe:transition-opacity",
          value.isOther && "opacity-60",
        )}
      >
        <Days days={value.days} divisions={divisions} by={by} {...known} />
        {value.lostPast === undefined ? null : (
          <PartNotLoaded what="how it was before" query={value.lostPast} />
        )}
        <Counting value={value} figures={figures} tokens={known.tokens}>
          <WhichContracts figures={figures} />
        </Counting>
      </div>
    </Panel>
  );
}

export function ValuePanelSkeleton() {
  return (
    <Panel
      title={TITLE}
      // the picks below the title take a line of their own on a phone
      action={<span className="block h-8 @max-md:w-full" />}
    >
      <div className="flex flex-col gap-3">
        <ReadingSkeleton />
        <ChartSkeleton className={HEIGHT} />
      </div>
      <div className="pt-5">
        <MakeupSkeleton />
      </div>
      <ValueBar className="mt-5 h-4 w-36" />
    </Panel>
  );
}
