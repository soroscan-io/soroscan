import type { ReactNode, Ref } from "react";
import { InfoHint } from "@/components/info-hint";
import { Notice } from "@/components/notice";
import { Day } from "@/components/when";
import { HORIZON_SPAN } from "@/features/account/use-history-page";
import { endOfIndex, type Reach } from "@/features/account/use-reach";
import { ValueBar } from "@/features/entity-shell";
import { daysText, isLimited, type Days } from "@/lib/days";
import { formatDay } from "@/lib/format";
import { isFromStart, reaches } from "@/lib/indexer/client";

const dayOf = (at: string) => formatDay(Date.parse(at));

/** Says which days are in neither of the two histories, if there are any. */
function MissingDays({ index: { data }, oldest }: Reach) {
  if (
    data === undefined ||
    oldest === undefined ||
    reaches(data, oldest.sequence)
  ) {
    return null;
  }
  return (
    <Notice>
      What happened between {endOfIndex(data)} and {dayOf(oldest.closed_at)} is
      missing here for now.
    </Notice>
  );
}

/** What is in the list, and what neither of the two histories has of it. */
function whatIsIn({ index: { data }, oldest }: Reach): string {
  if (data === undefined) {
    return "What is older, and what this account only sent, paid for or signed, could not be loaded just now.";
  }
  const horizon = oldest ? dayOf(oldest.closed_at) : HORIZON_SPAN;
  const own =
    data.leftOut === 0
      ? ""
      : ` (up to ${data.leftOut.toLocaleString("en-US")} of its own)`;
  return `Everything this account took part in, and what it only sent, paid for or signed for others. Some can be missing: transactions that failed or only placed an offer, if they are from before ${horizon}${own} or were for others. What it did for others since ${endOfIndex(data)} is added within a few days. Trades with an offer it had left open are not listed.`;
}

const capitalized = (text: string) => text[0].toUpperCase() + text.slice(1);

/** Where the list ends, in two parts of which the last keeps the hint beside it. */
function endOf({ index, oldest, first }: Reach): [string, ReactNode] {
  if (index.data === undefined) {
    return ["Back to", oldest ? dayOf(oldest.closed_at) : "a year ago"];
  }
  if (!isFromStart(index.data)) {
    const ledger = index.data.firstLedger.toLocaleString("en-US");
    return ["Back to ledger", ledger];
  }
  if (first === undefined) {
    return ["Back to its", "first transaction"];
  }
  return [
    "Back to its first transaction on",
    <Day key={first.path} at={first.at} to={first.path} />,
  ];
}

/** How far the list reaches, and what is not in it. */
export function ReachLine({
  reach,
  days,
  onShowAll,
  ref,
}: {
  reach: Reach;
  days: Days;
  onShowAll: () => void;
  /** what takes the focus of a button that is gone once it was pressed */
  ref?: Ref<HTMLDivElement>;
}) {
  const { index, isPending } = reach;
  const isPicked = isLimited(days);
  const [start, end] = isPicked
    ? [undefined, capitalized(daysText(days))]
    : endOf(reach);
  return (
    <div
      ref={ref}
      tabIndex={-1}
      className="flex flex-col gap-4 pb-2 text-muted-foreground outline-none"
    >
      <MissingDays {...reach} />
      {isPending && !isPicked ? (
        <ValueBar className="w-full max-w-80" />
      ) : (
        <p className="flex flex-wrap items-center gap-x-1">
          {start === undefined ? null : <span>{start}</span>}{" "}
          {/* the hint never begins a line on its own */}
          <span className="flex items-center gap-x-1.5">
            {end}
            {index.isPending ? null : <InfoHint>{whatIsIn(reach)}</InfoHint>}
          </span>{" "}
          {isPicked ? (
            <button
              type="button"
              onClick={onShowAll}
              className="touchable ms-3 text-link transition-colors hover:text-link-hover"
            >
              Show all
            </button>
          ) : null}
        </p>
      )}
    </div>
  );
}
