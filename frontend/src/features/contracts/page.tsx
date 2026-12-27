import {
  keepPreviousData,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { useSearchParams } from "react-router";
import { Explanation, NotLoaded } from "@/components/explanation";
import { Notice } from "@/components/notice";
import { Columns, Message } from "@/components/panel";
import { When } from "@/components/when";
import { CallsChart } from "@/features/contracts/calls-chart";
import { ContractList } from "@/features/contracts/contract-list";
import { CallGrowth } from "@/features/contracts/growth";
import { ActivityStats } from "@/features/contracts/stats";
import { EntityShell } from "@/features/entity-shell";
import { useTabParam } from "@/features/entity-tabs";
import {
  isBehind,
  PERIODS,
  shareOfCalls,
  without,
} from "@/lib/contract-activity";
import { formatSpan } from "@/lib/flow/text";
import {
  indexerAvailable,
  type ActivityPeriod,
  type ContractActivity,
} from "@/lib/indexer/client";
import { KALE_CONTRACTS } from "@/lib/kale";
import {
  ACTIVE_NETWORK,
  DEFAULT_NETWORK,
  NETWORKS,
  networkUrl,
} from "@/lib/network";
import { BARS, type Art } from "@/lib/pixel-drawings";
import { contractActivityQuery, wasAskedLately } from "@/lib/queries";
import { useSeo } from "@/lib/seo";
import { useMediaQuery } from "@/lib/use-media-query";
import { useNow } from "@/lib/use-now";
import { cn } from "@/lib/utils";

const TITLE = "Contracts";
const ART: Art = { rows: BARS, className: "text-chart" };

const NAMES = Object.keys(PERIODS) as ActivityPeriod[];
const TABS = NAMES.map((name) => ({
  value: PERIODS[name].tab,
  label: PERIODS[name].title,
}));

const TWO_COLUMNS = "(min-width: 64rem)"; // where the page changes to them
const MANY_ROWS = 20;
const FEW_ROWS = 8;

// as many characters as the calls of the busiest contract need
const ROOM: Record<ActivityPeriod, string> = {
  day: "min-w-[9ch]",
  week: "min-w-[9ch]",
  month: "min-w-[10ch]",
  year: "min-w-[11ch]",
};

function Summary() {
  return (
    <p className="text-pretty text-muted-foreground">
      Programs that run on Stellar, by how often they are called.
    </p>
  );
}

const KALE_PARAM = "kale";

/** Whether the contracts of KALE are left out, which a link carries along. */
function useKaleSwitch(): [boolean, () => void] {
  const [params, setParams] = useSearchParams();
  const isOut = params.get(KALE_PARAM) === "out";

  function flip() {
    const next = new URLSearchParams(params);
    if (isOut) {
      next.delete(KALE_PARAM);
    } else {
      next.set(KALE_PARAM, "out");
    }
    setParams(next, { replace: true });
  }

  return [isOut, flip];
}

function LateCounts({ activity }: { activity: ContractActivity }) {
  const now = useNow();
  // not of the period that was asked for: that one may still be on its way
  const state = useQueryClient().getQueryState(
    contractActivityQuery(ACTIVE_NETWORK, activity.period).queryKey,
  );
  const isKnown = state !== undefined && wasAskedLately(state, now);
  return isKnown && isBehind(activity, now) ? (
    <Notice>
      Counting is running late: calls of the last{" "}
      {formatSpan(now - Date.parse(activity.to))} are missing.
    </Notice>
  ) : null;
}

function Activity({
  period,
  activity: all,
}: {
  period: ActivityPeriod;
  activity?: ContractActivity;
}) {
  const [isOut, flip] = useKaleSwitch();
  const hasRoom = useMediaQuery(`print, ${TWO_COLUMNS}`);
  if (all?.calls === 0) {
    return (
      <Message>
        Nobody called a contract in the last {PERIODS[period].length}.
      </Message>
    );
  }
  const share = all && shareOfCalls(all, KALE_CONTRACTS);
  const others = all && without(all, KALE_CONTRACTS);
  const [activity, otherwise] = isOut ? [others, all] : [all, others];
  return (
    <>
      {all === undefined ? null : <LateCounts activity={all} />}
      <ActivityStats
        activity={activity}
        kale={
          share !== undefined && otherwise
            ? { share, isOut, otherwise, onSwitch: flip }
            : undefined
        }
      />
      <Columns
        aside={
          <div className="grid gap-10 *:min-w-0 min-[45rem]:max-lg:grid-cols-2 min-[45rem]:max-lg:gap-x-12">
            <ContractList
              title="Rising"
              hint={`Contracts that got more calls than the ${period} before, the largest gain first.`}
              figure={{
                label: "More calls",
                of: ({ calls, callsBefore = 0 }) =>
                  `+${(calls - callsBefore).toLocaleString("en-US")}`,
              }}
              note={{ label: "Change", of: CallGrowth }}
              rows={activity?.rising}
              atFirst={FEW_ROWS}
              atMost={50}
              empty={
                activity?.callsBefore === undefined
                  ? `Not known: the ${period} before was not counted.`
                  : "No contract got more calls than before."
              }
            />
            <ContractList
              title="New"
              hint="Contracts that were called directly for the first time, the most called first."
              figure={{
                label: "Calls",
                of: ({ calls }) => calls.toLocaleString("en-US"),
              }}
              note={{
                label: "First call",
                of: ({ firstCalledAt }) => (
                  <>
                    first <When at={firstCalledAt} isShort />
                  </>
                ),
              }}
              rows={activity?.newcomers}
              atFirst={FEW_ROWS}
              atMost={50}
              empty="No contract was called for the first time."
            />
          </div>
        }
      >
        <CallsChart period={period} activity={activity} />
        <ContractList
          title="Most used"
          hasTrend
          hint={`The contracts that got the most calls, each with the function that was called the most, and the change on the ${period} before.`}
          figure={{
            label: "Calls",
            of: ({ calls }) => calls.toLocaleString("en-US"),
            room: ROOM[period],
          }}
          note={{ label: "Change", of: CallGrowth }}
          rows={activity?.busiest}
          atFirst={hasRoom ? MANY_ROWS : FEW_ROWS}
          atMost={100}
          empty="Nobody called another contract."
        />
      </Columns>
    </>
  );
}

function Counted() {
  const [tab] = useTabParam(TABS.map(({ value }) => value));
  const asked = NAMES.find((name) => PERIODS[name].tab === tab)!;
  const query = useQuery({
    ...contractActivityQuery(ACTIVE_NETWORK, asked),
    placeholderData: keepPreviousData,
  });
  return (
    <EntityShell title={TITLE} art={ART} summary={<Summary />} tabs={TABS}>
      {query.isError ? (
        <NotLoaded
          what="the calls of contracts"
          about="the contracts"
          source="count"
          query={query}
        />
      ) : (
        <div
          aria-busy={query.isPlaceholderData}
          className={cn(
            "flex flex-col gap-8 motion-safe:transition-opacity",
            query.isPlaceholderData && "opacity-60",
          )}
        >
          <Activity
            period={query.data?.period ?? asked}
            activity={query.data}
          />
        </div>
      )}
    </EntityShell>
  );
}

function NotCounted() {
  const { label } = NETWORKS[DEFAULT_NETWORK];
  return (
    <EntityShell title={TITLE} art={ART} summary={<Summary />}>
      <Explanation
        title={`Calls are counted on ${label} only`}
        next={
          <a
            href={networkUrl(window.location, DEFAULT_NETWORK)}
            className="text-link transition-colors hover:text-link-hover"
          >
            Open this page on {label}
          </a>
        }
      >
        <p>
          On {NETWORKS[ACTIVE_NETWORK].label} you can look up a contract by its
          address.
        </p>
      </Explanation>
    </EntityShell>
  );
}

/** Which contracts are used the most, which are rising and which are new. */
export function ContractsPage() {
  const isCounted = indexerAvailable(ACTIVE_NETWORK);
  useSeo({
    title: "Most used contracts on Stellar - Soroscan",
    description:
      "Which smart contracts on Stellar are called the most, which are rising and which are new, over 24 hours, 7 days, 30 days and a year.",
    noindex: !isCounted,
  });
  return isCounted ? <Counted /> : <NotCounted />;
}
