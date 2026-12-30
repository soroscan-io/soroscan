import { Link } from "react-router";
import { Tip } from "@/components/tip";
import { Tooltip, TooltipTrigger } from "@/components/ui/tooltip";
import { useExactTimes } from "@/lib/exact-times";
import {
  formatAgo,
  formatDay,
  formatMoment,
  formatTimestamp,
} from "@/lib/format";
import { useNow } from "@/lib/use-now";

const YEAR_MS = 365 * 24 * 60 * 60_000;

/** Without its year, a time of long ago would pass for a newer one. */
function shortTime(at: string, now: number): string {
  const moment = Date.parse(at);
  return now - moment < YEAR_MS ? formatMoment(moment) : formatDay(moment);
}

/**
 * When something happened: how long ago, or to the second for a reader who
 * asked for that. The other one of the two is in the tooltip.
 */
export function When({
  at,
  to,
  isShort = false,
}: {
  at: string;
  to?: string;
  /** leaves a part of the exact time to the tooltip, where room is scarce */
  isShort?: boolean;
}) {
  const now = useNow();
  const [isExact] = useExactTimes();
  const [exact, ago] = [formatTimestamp(at), formatAgo(at, now)];
  const shownExact = isShort ? shortTime(at, now) : exact;
  const time = <time dateTime={at}>{isExact ? shownExact : ago}</time>;
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        {to === undefined ? (
          time
        ) : (
          <Link
            to={to}
            className="text-link transition-colors hover:text-link-hover"
          >
            {time}
          </Link>
        )}
      </TooltipTrigger>
      <Tip>{isExact && !isShort ? ago : exact}</Tip>
    </Tooltip>
  );
}

/** The day of something, with the exact time in the tooltip. */
export function Day({ at, to }: { at: string; to: string }) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Link
          to={to}
          className="text-link transition-colors hover:text-link-hover"
        >
          <time dateTime={at}>{formatDay(Date.parse(at))}</time>
        </Link>
      </TooltipTrigger>
      <Tip>{formatTimestamp(at)}</Tip>
    </Tooltip>
  );
}

/** The title of a column of times, which switches how they are written. */
export function WhenSwitch() {
  const [isExact, toggle] = useExactTimes();
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button
          type="button"
          onClick={toggle}
          className="touchable underline decoration-dotted underline-offset-4 transition-colors hover:text-foreground"
        >
          {isExact ? "Time" : "Age"}
        </button>
      </TooltipTrigger>
      <Tip>{isExact ? "Show how long ago" : "Show the exact time"}</Tip>
    </Tooltip>
  );
}
