import { Change } from "@/components/change";
import { resultText, type Result } from "@/lib/figures";
import { dayFormat, sinceText } from "@/lib/value";

/** What became of a deposit, told by an arrow and a sign as well as by color. */
export function ResultChange({
  change,
  isBeforeTrades,
}: {
  change: bigint;
  isBeforeTrades: boolean;
}) {
  const text = resultText(change);
  if (isBeforeTrades) {
    const direction = change === 0n ? "same" : change > 0n ? "up" : "down";
    return (
      <Change direction={direction} className="text-muted-foreground">
        {text}
      </Change>
    );
  }
  if (change === 0n) {
    return <Change direction="same">{text}</Change>;
  }
  return change > 0n ? (
    <Change direction="up" className="text-emerald-800 dark:text-emerald-400">
      {text}
    </Change>
  ) : (
    <Change direction="down">{text}</Change>
  );
}

/** From when to when a result is, up to now unless another day is read. */
export function ResultSpan({
  results,
  day,
}: {
  results: Result[];
  day?: number;
}) {
  const [first, last] = [results[0], results[results.length - 1]].map(
    ({ takenAt }) => Date.parse(takenAt),
  );
  return day === undefined ? (
    `value of one share ${sinceText(first, last)}`
  ) : (
    <>
      value of one share from {dayFormat(first, last)(first)} to{" "}
      <span className="font-medium text-foreground">
        {dayFormat(first, last)(Date.parse(results[day].takenAt))}
      </span>
    </>
  );
}

/** Why the result of a vault that stands against traders is not the whole of it. */
export function BeforeTrades() {
  return (
    <p className="text-pretty">
      What traders have won and not been paid yet is not counted here. It lowers
      what depositors get.
    </p>
  );
}
