import { use, useState, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { Pause, Play } from "lucide-react";
import { useNavigate } from "react-router";
import { AssetLogo } from "@/components/asset-icon";
import { PartNotLoaded } from "@/components/explanation";
import { LedgerPulse } from "@/components/ledger-pulse";
import { LineChart } from "@/components/line-chart";
import { PopNumber } from "@/components/pop-number";
import { Stat, StatSkeleton } from "@/components/stat";
import { Skeleton } from "@/components/ui/skeleton";
import { Tip } from "@/components/tip";
import { Tooltip, TooltipTrigger } from "@/components/ui/tooltip";
import { LastPrice } from "@/features/asset/stats";
import { assetPath } from "@/lib/asset-meta";
import { chainNow } from "@/lib/clock";
import { curveOf, pulseOf } from "@/lib/curve";
import { count, formatMinute } from "@/lib/flow/text";
import { formatAgo } from "@/lib/format";
import type { LedgerRecord } from "@/lib/horizon/client";
import { averageCloseSeconds, transactionRate } from "@/lib/live";
import { periodOf, XLM } from "@/lib/market";
import { priceQuery } from "@/lib/market-queries";
import { ACTIVE_NETWORK, appPath } from "@/lib/network";
import { Paused } from "@/lib/paused";
import { healthQuery, refreshEvery } from "@/lib/queries";
import { formatRate } from "@/lib/rate";
import { useNow } from "@/lib/use-now";

const MINUTE = 60_000;
const USUAL_SECONDS = 5.5;
const LATE = 4; // times as long as usual
const CHART = "h-24";

const PRICE = {
  index: 0,
  label: "XLM price",
  hint: "What was paid last on the exchange built into the network.",
};

const LATEST = {
  index: 1,
  label: "Latest ledger",
  hint: "A ledger is Stellar's block: every few seconds the network agrees on a batch of transactions and seals it. The ring starts again with every new ledger, and the line shows how many transactions each of the last ones held.",
};

/** A number with its line below it, behind something round. */
function Track({
  round,
  number,
  action,
  from,
  children,
}: {
  round: ReactNode;
  number: ReactNode;
  action?: ReactNode;
  /** how far back the line goes */
  from: string;
  children: ReactNode;
}) {
  return (
    <div className="flex min-w-0 flex-col gap-4">
      <div className="relative flex items-start gap-3">
        <span className="shrink-0">{round}</span>
        <dl className="min-w-0 flex-1">{number}</dl>
        {action}
      </div>
      <div>
        {children}
        <p className="flex justify-between pt-1.5 text-xs text-muted-foreground">
          <span>{from}</span>
          <span>now</span>
        </p>
      </div>
    </div>
  );
}

/** What XLM costs, and the way it went. */
export function XlmTrack() {
  const navigate = useNavigate();
  const isPaused = use(Paused);
  const price = useQuery({
    ...priceQuery(ACTIVE_NETWORK, XLM, "week"),
    refetchInterval: refreshEvery(MINUTE, isPaused),
  });
  const { data } = price;
  const curve = data && curveOf(data.points, periodOf("week", chainNow()));
  return (
    <Track
      round={<AssetLogo code="XLM" size={44} />}
      number={<LastPrice asset={XLM} name={PRICE} />}
      from="7 days ago"
    >
      {data === undefined || curve === undefined ? (
        price.isError ? (
          <div className={CHART}>
            <PartNotLoaded what="the price" query={price} />
          </div>
        ) : (
          <Skeleton className={CHART} />
        )
      ) : (
        <LineChart
          label="Price of XLM over the last 7 days"
          spots={curve.spots}
          textOf={(index) => ({
            value: `${formatRate(data.points[index].price)} ${data.unit.code}`,
            moment: formatMinute(new Date(data.points[index].at).toISOString()),
          })}
          onOpen={() => void navigate(assetPath(XLM.code))}
          className={CHART}
        />
      )}
    </Track>
  );
}

/** The newest ledger that either provider knows. */
function useHead(ledgers: LedgerRecord[]): number | undefined {
  const isPaused = use(Paused);
  const { data: health } = useQuery({
    ...healthQuery(ACTIVE_NETWORK),
    enabled: !isPaused,
  });
  // rpc knows a new ledger a few seconds before the stream brings it
  const known = [health?.latestLedger, ledgers[0]?.sequence].filter(
    (sequence) => sequence !== undefined,
  );
  return known.length === 0 ? undefined : Math.max(...known);
}

/** One switch for all that moves by itself, for whoever wants to read. */
function PauseSwitch({ onSwitch }: { onSwitch: () => void }) {
  const isPaused = use(Paused);
  const Icon = isPaused ? Play : Pause;
  const name = isPaused ? "Continue" : "Pause";
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button
          type="button"
          aria-label={name}
          onClick={onSwitch}
          className="absolute -end-2 -top-1.5 grid size-8 place-items-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
        >
          <Icon className="size-4" fill="currentColor" aria-hidden="true" />
        </button>
      </TooltipTrigger>
      <Tip>{name} the live updates</Tip>
    </Tooltip>
  );
}

/** The ring counts from the moment a ledger got here, not since it closed. */
export function LedgerTrack({
  ledgers,
  isCutOff,
  onPause,
}: {
  /** newest first */
  ledgers: LedgerRecord[];
  /** no new ones arrive for now */
  isCutOff: boolean;
  onPause: () => void;
}) {
  const navigate = useNavigate();
  const now = useNow();
  const isPaused = use(Paused);
  const head = useHead(ledgers);
  const seconds = averageCloseSeconds(ledgers.slice(0, 6)) ?? USUAL_SECONDS;
  const [arrival, setArrival] = useState<{
    sequence: number;
    at: number;
    fromProgress: number;
  }>();
  if (
    !isPaused &&
    head !== undefined &&
    (arrival === undefined || head > arrival.sequence)
  ) {
    // render-phase adjust: the ring restarts at the arrival instant; a
    // provider reporting an older height never rewinds it
    const at = chainNow();
    setArrival({
      sequence: head,
      at,
      fromProgress: arrival
        ? Math.min(1, (at - arrival.at) / 1000 / seconds)
        : 0,
    });
  }
  const isLate =
    arrival !== undefined && now - arrival.at > LATE * seconds * 1000;
  const rate = transactionRate(ledgers);
  let note =
    rate === undefined ? undefined : `${rate.count} transactions a ${rate.per}`;
  if (isPaused) {
    note = "paused";
  } else if (isLate) {
    note = isCutOff ? "connection lost, trying again" : "the next one is late";
  }
  const oldestFirst = ledgers.toReversed();
  const counts = oldestFirst.map(
    ({
      successful_transaction_count: passed,
      failed_transaction_count: failed,
    }) => ({ all: passed + failed, failed }),
  );
  return (
    <Track
      round={
        arrival === undefined ? (
          <Skeleton className="size-11 rounded-full" />
        ) : isPaused ? (
          <span className="grid size-11 place-items-center rounded-full border-3 border-border text-muted-foreground">
            <Pause className="size-4" fill="currentColor" aria-hidden="true" />
          </span>
        ) : (
          <LedgerPulse
            key={arrival.at}
            startedAtMs={arrival.at}
            now={now}
            seconds={seconds}
            fromProgress={arrival.fromProgress}
          />
        )
      }
      number={
        arrival === undefined ? (
          <StatSkeleton {...LATEST} />
        ) : (
          <Stat
            {...LATEST}
            value={
              <PopNumber value={arrival.sequence.toLocaleString("en-US")} />
            }
            sub={
              note ?? (
                <span className="flex h-[1lh] items-center">
                  <Skeleton className="h-4 w-36" />
                </span>
              )
            }
          />
        )
      }
      action={<PauseSwitch onSwitch={onPause} />}
      from={
        oldestFirst.length === 0 ? "" : formatAgo(oldestFirst[0].closed_at, now)
      }
    >
      {oldestFirst.length < 2 ? (
        <Skeleton className={CHART} />
      ) : (
        <LineChart
          label="Transactions in each of the latest ledgers"
          spots={pulseOf(counts.map(({ all }) => all))}
          textOf={(index) => {
            const { sequence, closed_at: closedAt } = oldestFirst[index];
            const { all, failed } = counts[index];
            return {
              value: `${count(all, "transaction")}, ${failed.toLocaleString("en-US")} failed`,
              moment: `Ledger ${sequence.toLocaleString("en-US")}, ${formatAgo(closedAt, now)}`,
            };
          }}
          onOpen={(index) =>
            void navigate(appPath(`/ledger/${oldestFirst[index].sequence}`))
          }
          className={CHART}
        />
      )}
    </Track>
  );
}
