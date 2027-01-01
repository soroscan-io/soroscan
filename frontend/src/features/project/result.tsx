import { PartNotLoaded } from "@/components/explanation";
import { Panel } from "@/components/panel";
import { ContractName } from "@/features/figures/contract-name";
import { BackToNow, ReadingSkeleton } from "@/features/figures/reading-line";
import {
  BeforeTrades,
  ResultChange,
  ResultSpan,
} from "@/features/figures/result";
import { ResultChart } from "@/features/figures/result-chart";
import { useCourses } from "@/features/figures/use-courses";
import { useReading } from "@/features/figures/use-reading";
import { ChartSkeleton } from "@/features/figures/value-chart";
import { WorksWith } from "@/features/figures/works-with";
import { PeriodPicker } from "@/features/period-picker";
import { PERIODS } from "@/lib/figures";
import type { Figures, FiguresDays, Vault } from "@/lib/indexer/figures";
import { cn } from "@/lib/utils";

const HEIGHT = "h-40 sm:h-48";

/** How depositors did in the one vault that a project is about. */
export function MainResult({
  vault,
  days,
  onDays,
}: {
  vault: Figures<Vault>;
  days: `${FiguresDays}`;
  onDays: (days: `${FiguresDays}`) => void;
}) {
  const { courses, isLoading, isOther, lost } = useCourses(
    [vault],
    Number(days) as FiguresDays,
  );
  const { results, isBeforeTrades } = courses.get(vault.contract)?.outcome ?? {
    results: [],
    isBeforeTrades: false,
  };
  const reading = useReading(
    results.map(({ takenAt }) => ({ at: Date.parse(takenAt) })),
  );
  const hasResult = results.length > 1;
  return (
    <Panel
      title="Result for depositors"
      hint="How the value of one share of the vault changed since the first day of the drawing. What it costs to go in or out is not part of it. It tells what happened, not what comes next."
      action={
        hasResult ? (
          <PeriodPicker periods={PERIODS} picked={days} onPick={onDays} />
        ) : null
      }
    >
      <div
        aria-busy={isOther}
        className={cn(
          "flex flex-col gap-4 motion-safe:transition-opacity",
          isOther && "opacity-60",
        )}
      >
        {isLoading ? (
          <div className="flex flex-col gap-3">
            <ReadingSkeleton />
            <ChartSkeleton className={HEIGHT} />
          </div>
        ) : null}
        {hasResult ? (
          <div ref={reading.root} className="flex flex-col gap-3">
            <div className="flex flex-wrap items-baseline gap-x-4">
              <span className="min-w-26 font-mono text-xl font-bold">
                <ResultChange
                  change={results[reading.day ?? results.length - 1].change}
                  isBeforeTrades={isBeforeTrades}
                />
              </span>
              <span className="grow text-muted-foreground">
                <ResultSpan results={results} day={reading.day} />
              </span>
              <BackToNow reading={reading} />
            </div>
            <ResultChart
              results={results}
              reading={reading}
              className={HEIGHT}
            />
          </div>
        ) : null}
        {isLoading || hasResult || lost !== undefined ? null : (
          <p className="text-muted-foreground">
            There are no two days yet that can be compared.
          </p>
        )}
        {lost === undefined ? null : (
          <PartNotLoaded what="how depositors did" query={lost} />
        )}
        {hasResult && isBeforeTrades ? <BeforeTrades /> : null}
        <p className="flex flex-wrap items-baseline gap-x-3">
          <span className="text-muted-foreground">Vault</span>
          <ContractName value={vault.contract} />
        </p>
        <WorksWith vault={vault} />
      </div>
    </Panel>
  );
}
