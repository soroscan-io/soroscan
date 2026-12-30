import { useRef } from "react";
import { useQuery } from "@tanstack/react-query";
import { CalendarDays } from "lucide-react";
import { useSearchParams } from "react-router";
import { PartNotLoaded } from "@/components/explanation";
import { Message } from "@/components/panel";
import { ReachLine } from "@/features/account/reach";
import {
  IS_INDEXED,
  useHistoryPage,
  type HistoryLoad,
} from "@/features/account/use-history-page";
import { endOfIndex, useReach } from "@/features/account/use-reach";
import { DayRange, FilterMenu } from "@/features/filter-menu";
import {
  HistoryRow,
  HistoryRowsSkeleton,
  HistoryTable,
  MoreRowsSkeleton,
  PagedPanel,
  Pager,
} from "@/features/history-table";
import { PastRow } from "@/features/past-row";
import type { HistoryPage, HistoryRow as Row } from "@/lib/account-history";
import {
  ALL_DAYS,
  dayBoundIso,
  daysText,
  dayString,
  isLimited,
  readDays,
  writeDays,
  type Days,
} from "@/lib/days";
import { formatDay } from "@/lib/format";
import { HISTORY_PAGE } from "@/lib/history";
import { tokenDetailsQuery } from "@/lib/history-queries";
import { placeText } from "@/lib/ledger-place";
import { ACTIVE_NETWORK } from "@/lib/network";
import { isContractToken } from "@/lib/past";
import { useCursorPages } from "@/lib/use-cursor-pages";
import { cn } from "@/lib/utils";

/** The days that somebody picked. They stand in the address, so back returns to them. */
function useDays(): [Days, (days: Days) => void] {
  const [params, setParams] = useSearchParams();
  // where no days can be picked, those of a link would limit it unseen
  const days = IS_INDEXED ? readDays(params) : ALL_DAYS;
  return [
    days,
    (next) => setParams(writeDays(params, next), { replace: true }),
  ];
}

const NO_DETAILS = new Map<string, never>();

/** What is known of the tokens in some rows that only a contract can explain. */
function useTokens(rows: Row[]) {
  const contracts = rows
    .flatMap(({ past }) => [past?.sent?.token, past?.received?.token])
    .filter((token) => token !== undefined)
    .filter(isContractToken);
  const { data, isError } = useQuery({
    ...tokenDetailsQuery(ACTIVE_NETWORK, [...new Set(contracts)].toSorted()),
    enabled: contracts.length > 0,
  });
  return isError ? NO_DETAILS : data;
}

const COMING = 6; // rows to stand in for those that are on their way

function Rows({
  address,
  rows,
  isPending,
}: {
  address: string;
  rows: Row[];
  isPending: boolean;
}) {
  const tokens = useTokens(rows);
  // of an old transaction only the archive knows the fee
  const hasFees = rows.some(({ entry }) => entry !== undefined);
  const table = { account: address, hasNoFees: !hasFees };
  return (
    <HistoryTable {...table}>
      {rows.map(({ place, entry, past }) =>
        entry ? (
          <HistoryRow key={placeText(place)} entry={entry} account={address} />
        ) : (
          <PastRow
            key={placeText(place)}
            past={past}
            account={address}
            tokens={tokens}
            hasFee={hasFees}
          />
        ),
      )}
      {isPending ? <MoreRowsSkeleton rows={COMING} {...table} /> : null}
    </HistoryTable>
  );
}

/** Says that nothing happened on the picked days, and when something did. */
function NothingThen({
  days,
  before,
  onPick,
}: {
  days: Days;
  before?: string;
  onPick: (days: Days) => void;
}) {
  const last = before === undefined ? undefined : new Date(before);
  return (
    <>
      No transactions {daysText(days)}.{" "}
      {last === undefined ? null : (
        <>
          The last one before was on{" "}
          <button
            type="button"
            onClick={() =>
              onPick({ from: dayString(last), to: dayString(last) })
            }
            className="touchable text-link transition-colors hover:text-link-hover"
          >
            {formatDay(last.getTime())}
          </button>
          .
        </>
      )}
    </>
  );
}

const UNSEEN = "that this account only sent, paid for or signed";

/** What a page lacks when the index did not answer. */
function whatIsOlder({ next, before }: HistoryPage): string {
  const isRecentOver = next === undefined && before === undefined;
  return isRecentOver
    ? `older transactions, and those ${UNSEEN}`
    : `the transactions ${UNSEEN}`;
}

/** The rows of a page and what is not among them, or else why it has none. */
function PageRows({
  address,
  load: { page, isPending, noRecent, noOlder },
  days,
  isFirst,
  indexEnd,
  onPick,
}: {
  address: string;
  load: HistoryLoad;
  days: Days;
  isFirst: boolean;
  /** the last day that the index knows */
  indexEnd?: string;
  onPick: (days: Days) => void;
}) {
  if (page !== undefined && page.rows.length > 0) {
    const isNewest = isFirst && !isLimited(days);
    return (
      <>
        {noRecent ? (
          <div className="py-3">
            <PartNotLoaded
              what={
                isNewest
                  ? `the newest transactions, since ${indexEnd}, and some older ones`
                  : "some of the transactions"
              }
              query={noRecent}
            />
          </div>
        ) : null}
        <Rows address={address} rows={page.rows} isPending={isPending} />
        {noOlder ? (
          <div className="pt-3">
            <PartNotLoaded what={whatIsOlder(page)} query={noOlder} />
          </div>
        ) : null}
      </>
    );
  }
  if (isPending) {
    return (
      <HistoryRowsSkeleton
        account={address}
        hasNoFees={page !== undefined}
        rows={COMING}
      />
    );
  }
  const failure = noRecent ?? noOlder;
  return (
    <div className="pt-3 text-muted-foreground">
      {failure ? (
        <PartNotLoaded
          what={
            isFirst
              ? `the transactions ${daysText(days)}`
              : "older transactions"
          }
          query={failure}
        />
      ) : isFirst ? (
        <NothingThen days={days} before={page?.before} onPick={onPick} />
      ) : (
        "No activity on this page of the account's history."
      )}
    </div>
  );
}

// when the first ledger with transactions in it closed
const NETWORK_START = "2015-09-30T17:15:54Z";

/** Everything an account did or took part in, a page at a time. */
export function History({ address }: { address: string }) {
  const pages = useCursorPages();
  const top = useRef<HTMLDivElement>(null);
  const head = useRef<HTMLDivElement>(null);
  const bar = useRef<HTMLDivElement>(null);
  const [days, setDays] = useDays();
  const reach = useReach(address);
  const from = dayBoundIso(days.from, false);
  const load = useHistoryPage(
    address,
    pages.cursor === undefined
      ? { to: dayBoundIso(days.to, true) }
      : { cursor: pages.cursor },
    from,
  );
  // one page ahead is almost always wanted next, so it is asked for while the
  // reader is still on this one. It also tells whether anything is on it
  const next = load.page?.next;
  const ahead = useHistoryPage(
    address,
    next ? { cursor: next } : undefined,
    from,
  );
  const isLast =
    ahead.page?.rows.length === 0 &&
    !(ahead.isPending || ahead.noRecent || ahead.noOlder);

  const isPicked = isLimited(days);
  const newest = load.page?.rows.at(0)?.at;
  const pickDays = (picked: Days) => {
    setDays(picked);
    pages.reset();
    // the list begins anew below its bar, which stays where it is on screen
    bar.current?.scrollIntoView({ block: "nearest" });
  };
  // for the buttons that are gone once they were pressed
  const pickAndFocus = (picked: Days) => {
    pickDays(picked);
    head.current?.focus({ preventScroll: true });
  };

  if (pages.atStart && !isPicked && newest === undefined && !load.isPending) {
    const failure = load.noRecent ?? load.noOlder;
    return failure ? (
      <PartNotLoaded what="the history of this account" query={failure} />
    ) : (
      <Message>The public history has no activity of this account.</Message>
    );
  }
  return (
    <PagedPanel ref={top}>
      {IS_INDEXED ? (
        <ReachLine
          ref={head}
          reach={reach}
          days={days}
          onShowAll={() => pickAndFocus(ALL_DAYS)}
        />
      ) : null}
      <div ref={bar} />
      <Pager
        pages={pages}
        records={HISTORY_PAGE}
        pageSize={HISTORY_PAGE}
        lastToken={next}
        more={next !== undefined && !isLast}
        onMove={() => top.current?.scrollIntoView({ block: "start" })}
        trailing={
          IS_INDEXED ? (
            <FilterMenu
              label="Pick days"
              icon={CalendarDays}
              isActive={isPicked}
              onClear={() => pickDays(ALL_DAYS)}
            >
              <DayRange
                days={days}
                onPick={pickDays}
                long={{
                  earliest: new Date(reach.first?.at ?? NETWORK_START),
                  opensAt: newest === undefined ? undefined : new Date(newest),
                }}
              />
            </FilterMenu>
          ) : undefined
        }
      />
      {/* as high as the screen, or a short list would move the open calendar */}
      <div className={cn("rows-in", isPicked && "min-h-svh")}>
        <PageRows
          address={address}
          load={load}
          days={days}
          isFirst={pages.atStart}
          indexEnd={reach.index.data && endOfIndex(reach.index.data)}
          onPick={pickAndFocus}
        />
      </div>
    </PagedPanel>
  );
}
