import { useMemo } from "react";
import { ChartFrame } from "@/components/chart-frame";
import { LineChart } from "@/components/line-chart";
import type { Reading } from "@/features/figures/use-reading";
import { resultSpots, resultText, type Result } from "@/lib/figures";
import { formatDate, formatMoment } from "@/lib/format";

/** How the value of one share of a vault moved. */
export function ResultChart({
  results,
  reading: { day, readDay },
  className,
}: {
  /** at least two */
  results: Result[];
  reading: Reading;
  className: string;
}) {
  const { spots, zero, ends } = useMemo(() => resultSpots(results), [results]);
  const momentOf = ({ takenAt }: Result) => Date.parse(takenAt);
  return (
    <ChartFrame
      levels={[
        { y: zero, label: "0%" },
        ...ends.map(({ y, change }) => ({ y, label: resultText(change) })),
      ]}
      moments={[results[0], results[results.length - 1]].map((one) =>
        formatDate(momentOf(one)),
      )}
    >
      <LineChart
        label="How the value of one share changed"
        spots={spots}
        zero={zero}
        moves
        reading={{ picked: day, onPick: readDay }}
        textOf={(index) => ({
          value: resultText(results[index].change),
          moment: formatMoment(momentOf(results[index])),
        })}
        className={className}
      />
    </ChartFrame>
  );
}
