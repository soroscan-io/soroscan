import { Change } from "@/components/change";
import { NoValue } from "@/components/data-table";
import { ValueBar } from "@/features/entity-shell";
import type { Counted } from "@/lib/value";
import {
  dollarCell,
  dollarText,
  movedText,
  sinceText,
  type Day,
} from "@/lib/value";

/** An estimate in dollars that says that it is one. */
export function About({ usd }: { usd: bigint }) {
  const text = dollarText(usd);
  return (
    <>
      {text.startsWith("$") ? (
        <span className="font-sans text-sm font-normal text-muted-foreground">
          about{" "}
        </span>
      ) : null}
      {text}
    </>
  );
}

/** Dollars in a table, where the head of the page said that they are estimates. */
export function Dollars({
  usd,
  isLoading = false,
}: {
  /** missing where no price is known */
  usd?: bigint;
  isLoading?: boolean;
}) {
  if (isLoading) {
    return <ValueBar className="ms-auto h-4 w-14 stacked:ms-0" />;
  }
  return usd === undefined ? (
    <NoValue />
  ) : (
    <span className="font-mono font-medium">{dollarCell(usd)}</span>
  );
}

/** Says so where a contract claims more than what counts of it. */
export function NotCounted({ usd, isUnproven }: Counted) {
  return isUnproven ? (
    <span className="block text-muted-foreground">
      {usd === undefined ? "not counted" : "partly counted"}
    </span>
  ) : null;
}

/** How a total moved from the first of some days to the last, or to another. */
export function Moved({
  days,
  upTo = days[days.length - 1],
}: {
  days: Day[];
  upTo?: Day;
}) {
  const [first, last] = [days[0], days[days.length - 1]];
  const moved =
    days.length < 2 ? undefined : movedText(first.total, upTo.total);
  return moved === undefined ? null : (
    <span className="flex flex-wrap gap-x-1.5">
      <span className="text-foreground">
        <Change direction={moved.direction}>{moved.text}</Change>
      </span>
      {sinceText(first.at, last.at)}
    </span>
  );
}
