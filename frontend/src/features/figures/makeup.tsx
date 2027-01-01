import { use, useMemo } from "react";
import { RingChart } from "@/components/ring-chart";
import { Swatch } from "@/components/segmented-bar";
import { Skeleton } from "@/components/ui/skeleton";
import { KeptAmount } from "@/features/figures/kept-amount";
import { OwnNamesContext, PairsContext } from "@/features/figures/own-names";
import { PartName } from "@/features/figures/part-name";
import {
  LARGEST,
  othersText,
  PART_COLORS,
  partText,
  type Known,
} from "@/features/figures/parts";
import type { Divided } from "@/features/figures/use-divided";
import type { Reading } from "@/features/figures/use-reading";
import { shareText } from "@/lib/figures";
import { count } from "@/lib/flow/text";
import { sanitizeChainText } from "@/lib/format";
import { arcsOf } from "@/lib/ring";
import { cn } from "@/lib/utils";
import {
  aboutText,
  dayFormat,
  dollarCell,
  dollarText,
  sharesOf,
  type Day,
  type Division,
} from "@/lib/value";

const LINE = 1.8125; // of a row of the list, in rem

export function MakeupSkeleton({ rows = LARGEST + 1 }: { rows?: number }) {
  return (
    <div className="flex flex-col items-center gap-x-8 gap-y-4 @md:flex-row">
      <Skeleton className="size-44 shrink-0 rounded-full" />
      <Skeleton className="w-full" style={{ height: `${rows * LINE}rem` }} />
    </div>
  );
}

/** What a total consists of on the day that is read, or now. */
export function Makeup({
  days,
  divided: { parts, amounts, count: all },
  by,
  reading: { day, slot: marked, isHeld, markSlot },
  rows = parts.length,
  ...known
}: Known & {
  days: Day[];
  divided: Divided;
  by: Division;
  reading: Reading;
  /** how many lines to keep free, so that nothing below it moves */
  rows?: number;
}) {
  const own = use(OwnNamesContext);
  const pairs = use(PairsContext);
  const shown = days[day ?? days.length - 1];
  const worths = amounts[day ?? days.length - 1];
  const kept = useMemo(
    () =>
      new Map(
        sharesOf(shown.parts, by).map(({ key, amount }) => [key, amount]),
      ),
    [shown, by],
  );
  // as wide as on any of the days, or the columns would move with each of them
  const widest = useMemo(
    () =>
      amounts.reduce(
        (most, one) =>
          Math.max(most, ...one.map((usd) => dollarCell(usd).length)),
        0,
      ),
    [amounts],
  );
  const arcs = useMemo(() => arcsOf(worths), [worths]);
  const textOf = ({ key, count }: (typeof parts)[number]) =>
    key === undefined
      ? othersText({ slot: LARGEST, count }, by)
      : sanitizeChainText(partText(key, by, known, own, pairs));
  const one = parts.find(({ slot }) => slot === marked);
  const dayText =
    day === undefined
      ? undefined
      : dayFormat(days[0].at, days[days.length - 1].at)(shown.at);
  const [figure, word] =
    one !== undefined
      ? [shareText(worths[one.slot], shown.total), dollarText(worths[one.slot])]
      : dayText === undefined
        ? [all, `${by}${all === 1 ? "" : "s"}`]
        : [dollarText(shown.total), undefined];
  return (
    <div className="flex flex-col items-center gap-x-8 gap-y-4 @md:flex-row">
      <RingChart
        label={`What it consists of, by ${by}`}
        arcs={parts.map(({ slot }) => arcs[slot])}
        colors={parts.map(({ slot }) => PART_COLORS[slot].stroke)}
        division={by}
        picked={one && parts.indexOf(one)}
        onPick={(index, isTouch) =>
          markSlot(index === undefined ? undefined : parts[index].slot, isTouch)
        }
        textOf={(index) => {
          const part = index === undefined ? undefined : parts[index];
          return [
            ...(part === undefined
              ? [count(all, by)]
              : [
                  textOf(part),
                  aboutText(worths[part.slot]),
                  shareText(worths[part.slot], shown.total),
                ]),
            ...(dayText === undefined ? [] : [dayText]),
          ].join(", ");
        }}
      >
        <span
          className={cn(
            "font-mono font-bold",
            // the few words for next to nothing have to fit the ring too
            String(figure).length > 9 ? "text-sm" : "text-xl",
          )}
        >
          {figure}
        </span>
        {word === undefined ? null : (
          <span className="text-muted-foreground">{word}</span>
        )}
        {dayText === undefined ? null : <span>{dayText}</span>}
      </RingChart>
      <ul
        className="grid w-full min-w-0 grow auto-rows-max grid-cols-[auto_minmax(0,1fr)_auto_auto] content-start gap-x-3 @lg:grid-cols-[auto_minmax(0,1fr)_auto_auto_auto]"
        style={{ minHeight: `${rows * LINE}rem` }}
      >
        {parts.map((part) => {
          const { key, slot } = part;
          const usd = worths[slot];
          const amount = key === undefined ? undefined : (kept.get(key) ?? 0n);
          return (
            <li
              key={key ?? "others"}
              data-marked={marked === slot ? "" : undefined}
              onPointerEnter={({ pointerType }) => {
                if (pointerType === "mouse") {
                  markSlot(slot);
                }
              }}
              onPointerLeave={({ pointerType }) => {
                if (pointerType === "mouse") {
                  markSlot(undefined);
                }
              }}
              onPointerUp={({ pointerType }) => {
                if (pointerType !== "mouse") {
                  markSlot(isHeld && marked === slot ? undefined : slot, true);
                }
              }}
              onFocus={({ target }) => {
                if (target.matches(":focus-visible")) {
                  markSlot(slot);
                }
              }}
              onBlur={() => markSlot(undefined)}
              className="col-span-full -mx-2 grid h-7.25 grid-cols-subgrid items-center rounded-md px-2 transition-colors duration-150 data-marked:bg-muted motion-reduce:transition-none"
            >
              <Swatch color={PART_COLORS[slot].swatch} />
              <span className="min-w-0">
                {key === undefined ? (
                  <span className="text-muted-foreground">{textOf(part)}</span>
                ) : (
                  <PartName part={key} by={by} tokens={known.tokens} />
                )}
              </span>
              <span className="min-w-[9ch] text-end font-mono text-muted-foreground @max-lg:hidden">
                {by === "contract" || amount === undefined ? null : (
                  <KeptAmount
                    amount={amount}
                    token={key}
                    tokens={known.tokens}
                    isShort
                  />
                )}
              </span>
              <span
                className="text-end font-mono"
                style={{ minWidth: `${widest}ch` }}
              >
                {dollarCell(usd)}
              </span>
              <span className="min-w-[4ch] text-end font-mono text-muted-foreground">
                {shareText(usd, shown.total)}
              </span>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
