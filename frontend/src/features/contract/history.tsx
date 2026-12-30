import { useRef } from "react";
import {
  keepPreviousData,
  useQuery,
  type UseQueryResult,
} from "@tanstack/react-query";
import {
  ArchiveArrowUp,
  Clock,
  FilePlusCorner,
  type LucideIcon,
} from "lucide-react";
import { Link } from "react-router";
import { Address } from "@/components/address";
import {
  DataCell,
  DataRow,
  DataTable,
  NoValue,
  SkeletonRows,
  TableSkeleton,
  type Column,
} from "@/components/data-table";
import { PartNotLoaded } from "@/components/explanation";
import { FunctionChip, OpTag } from "@/components/op-tag";
import { Skeleton } from "@/components/ui/skeleton";
import { When, WhenSwitch } from "@/components/when";
import { Reach } from "@/features/contract/reach";
import { useContractLife } from "@/features/contract/use-contract-life";
import { useHistoryFilter } from "@/features/contract/use-history-filter";
import { ValueBar } from "@/features/entity-shell";
import { TAB_PILL } from "@/features/entity-tabs";
import { PagedPanel, Pager, PagerSkeleton } from "@/features/history-table";
import {
  endOf,
  knowsAllChanges,
  lenderIn,
  makerOf,
  pathTo,
  sizesOf,
  untoldIn,
} from "@/lib/contract-history";
import { contractLife } from "@/lib/contract-life";
import { formatSpan } from "@/lib/flow/text";
import { truncateMiddle } from "@/lib/format";
import {
  INDEXER_PAGE,
  type LifeEvent,
  type LifeKind,
  type LifePage,
} from "@/lib/indexer/client";
import { ACTIVE_NETWORK } from "@/lib/network";
import type { OpTone } from "@/lib/op-colors";
import { contractLifeQuery, type ContractInstanceDetails } from "@/lib/queries";
import { useCursorPages } from "@/lib/use-cursor-pages";
import { cn } from "@/lib/utils";

interface EventProps {
  contractId: string;
  event: LifeEvent;
}

interface Look {
  words: string;
  family: OpTone;
  icon?: LucideIcon;
}

const LOOKS: Record<LifeKind, Look> = {
  created: { words: "Made", family: "contract", icon: FilePlusCorner },
  changed: { words: "Code changed", family: "change" },
  restored: { words: "Brought back", family: "other", icon: ArchiveArrowUp },
  extended: { words: "Life extended", family: "other", icon: Clock },
};

const COLUMNS: Column[] = [
  { label: "What happened", tight: true },
  { label: "By", below: true },
  { label: "Result", tight: true, below: true },
  { label: "Age", title: <WhenSwitch />, numeric: true, tight: true },
];

const WORDS = "flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-1";

/** Who did it, and what they called to do it when that was needed. */
function Doer({ contractId, event }: EventProps) {
  const { source, called, functionName } = event;
  const maker = event.what === "created" ? makerOf(event) : source;
  return (
    <span className={WORDS}>
      <Address value={maker} />
      {maker === source ? null : (
        <span className={WORDS}>
          <span className="text-muted-foreground">sent by</span>
          <Address value={source} />
        </span>
      )}
      {called === undefined ? null : (
        // stays together, so that no line ends with a lone word
        <span className={WORDS}>
          <span className="text-muted-foreground">called</span>
          {called === contractId ? null : <Address value={called} byName />}
          {functionName === undefined ? null : (
            <FunctionChip name={functionName} />
          )}
        </span>
      )}
    </span>
  );
}

/** What it led to: other code, or some more time. */
function Result({ event }: { event: LifeEvent }) {
  const { what, ledger, code, until } = event;
  if (what === "changed" && code !== undefined) {
    const lender = lenderIn(code);
    return lender === undefined ? (
      <>
        new code{" "}
        <span className="align-top font-mono text-muted-foreground">
          {truncateMiddle(code, 8)}
        </span>
      </>
    ) : (
      <>
        code of <Address value={lender} byName />
      </>
    );
  }
  const span = until === undefined ? null : contractLife(until, ledger);
  return span === null ? <NoValue /> : `active for ~${formatSpan(span)}`;
}

function EventRow({ contractId, event }: EventProps) {
  const { words, family, icon } = LOOKS[event.what];
  return (
    <DataRow>
      <DataCell tight>
        <OpTag family={family} icon={icon}>
          {event.code === "token" ? "Set up" : words}
        </OpTag>
      </DataCell>
      <DataCell below>
        <Doer contractId={contractId} event={event} />
      </DataCell>
      <DataCell tight below>
        <Result event={event} />
      </DataCell>
      <DataCell numeric tight className="stacked:pt-[13.5px]">
        <When at={event.closedAt} to={pathTo(event)} />
      </DataCell>
    </DataRow>
  );
}

/** Everything, or only what changed the code. */
function Choice({ all, ofCode }: { all?: number; ofCode?: number }) {
  const { isCodeOnly, hrefTo } = useHistoryFilter();
  const choices = [
    { label: "All", isOfCode: false, size: all },
    { label: "Code changes", isOfCode: true, size: ofCode },
  ];
  return (
    <div role="group" aria-label="What to show" className="flex gap-1">
      {choices.map(({ label, isOfCode, size }) => (
        <Link
          key={label}
          to={hrefTo(isOfCode)}
          replace
          aria-current={isOfCode === isCodeOnly ? "true" : undefined}
          data-state={isOfCode === isCodeOnly ? "active" : undefined}
          className={cn(TAB_PILL, "font-medium transition-colors")}
        >
          {label} {size?.toLocaleString("en-US")}
        </Link>
      ))}
    </div>
  );
}

/** How far the history reaches, and what of it to show. */
function Head({
  covered,
  isPending,
  sizes,
}: {
  covered?: LifePage;
  isPending: boolean;
  sizes: ReturnType<typeof sizesOf>;
}) {
  return (
    // the bar below covers what touches it, such as the ring of the focus
    <div className="mb-1 flex min-h-[2.0625rem] flex-wrap items-center justify-between gap-x-4 gap-y-2">
      {covered === undefined && isPending ? (
        <>
          <ValueBar className="h-4 w-72 max-w-full" />
          <div className="flex gap-1">
            <Skeleton className="h-[2.0625rem] w-16 rounded-lg" />
            <Skeleton className="h-[2.0625rem] w-32 rounded-lg" />
          </div>
        </>
      ) : (
        <>
          {covered === undefined ? null : (
            <Reach
              what="Complete"
              ledger={covered.lastLedger}
              closedAt={covered.lastClosedAt}
            >
              When it was made, got other code, was brought back or had its life
              extended. Whoever uses a contract can extend its life on the way,
              so that is routine. What it did when somebody called it is under
              Calls.
            </Reach>
          )}
          <Choice {...sizes} />
        </>
      )}
    </div>
  );
}

/** What happened, below what is still looked for. */
function Events({
  contractId,
  rows,
  isWaiting,
}: {
  contractId: string;
  rows: LifeEvent[];
  isWaiting: boolean;
}) {
  return rows.length === 0 && !isWaiting ? null : (
    <DataTable columns={COLUMNS} stacks>
      {isWaiting ? <SkeletonRows columns={COLUMNS} rows={1} stacks /> : null}
      {rows.map((event) => (
        <EventRow
          key={`${event.txHash} ${event.what}`}
          contractId={contractId}
          event={event}
        />
      ))}
    </DataTable>
  );
}

/** Says above the rows what they lack, or that there are none. */
function Note({
  end,
  lost,
  untold,
  isEmpty,
  isOpen,
}: {
  /** the day within which the index ends */
  end: string;
  /** what would have told what happened after that */
  lost?: UseQueryResult;
  untold?: ReturnType<typeof untoldIn>;
  isEmpty: boolean;
  /** whether there can be more than anybody knows */
  isOpen: boolean;
}) {
  if (lost) {
    return (
      <div className="pb-2">
        <PartNotLoaded what={`what happened since ${end}`} query={lost} />
      </div>
    );
  }
  if (untold === undefined && !isEmpty) {
    return null;
  }
  return (
    <p className="pb-2 text-pretty text-muted-foreground">
      {untold === "created"
        ? `It was made on or after ${end}, not known yet by whom.`
        : untold === "changed"
          ? `Its code was changed since ${end}, not known yet by whom.`
          : isOpen
            ? `No change of its code is known up to ${end}.`
            : "No change of its code is known."}
    </p>
  );
}

/** Failures that one notice stands for, so its button asks for all of them. */
function together(failures: UseQueryResult[]) {
  return {
    error: failures[0].error,
    isFetching: failures.some(({ isFetching }) => isFetching),
    refetch: () => Promise.all(failures.map(({ refetch }) => refetch())),
  };
}

/** What happened to a contract itself since it was made, a page at a time. */
export function ContractHistory({
  contractId,
  data,
}: {
  contractId: string;
  /** how the contract is now; missing while that loads */
  data?: ContractInstanceDetails;
}) {
  const { isCodeOnly } = useHistoryFilter();
  const [ofAll, ofCode] = [useCursorPages(), useCursorPages()];
  const pages = isCodeOnly ? ofCode : ofAll;
  const top = useRef<HTMLDivElement>(null);
  const { changes, now, recent, failed, isLooking } = useContractLife(
    contractId,
    data,
  );
  const page = useQuery({
    ...contractLifeQuery(ACTIVE_NETWORK, contractId, {
      what: isCodeOnly ? "changed" : undefined,
      cursor: pages.cursor,
    }),
    // from page to page the rows stay until the next ones are there
    placeholderData: pages.atStart ? undefined : keepPreviousData,
  });

  const covered = page.data ?? changes.data;
  // the index can grow between two answers, and then both have the same event
  const newer =
    covered && recent
      ? recent.events.filter(({ ledger }) => ledger > covered.lastLedger)
      : [];
  // of one that nobody wrote since the index ended nothing can be missing
  const isOpen =
    covered !== undefined &&
    data !== undefined &&
    !isLooking &&
    !knowsAllChanges(covered, recent, now);
  const lost = isOpen ? failed : undefined;
  const untold =
    isOpen && !lost && changes.data
      ? untoldIn(changes.data, recent, now)
      : undefined;
  const rows = [
    ...(pages.atStart ? newer : []).filter(
      ({ what }) => !isCodeOnly || what === "changed",
    ),
    ...(page.data?.events ?? []),
  ];
  const isWaiting =
    pages.atStart &&
    !lost &&
    (isLooking ||
      (rows.length === 0 && (changes.isPending || data === undefined)));
  return (
    <PagedPanel ref={top}>
      <Head
        covered={covered}
        isPending={page.isPending || changes.isPending}
        sizes={covered && !lost && !untold ? sizesOf(covered, newer) : {}}
      />
      {page.isPending ? (
        <>
          <PagerSkeleton />
          <TableSkeleton columns={COLUMNS} rows={6} stacks />
        </>
      ) : (
        <>
          <Pager
            pages={pages}
            records={page.data?.events.length ?? 0}
            pageSize={INDEXER_PAGE}
            lastToken={page.data?.nextCursor}
            more={page.data?.nextCursor !== undefined}
            onMove={() => top.current?.scrollIntoView({ block: "start" })}
          />
          {page.isError ? (
            <PartNotLoaded
              what={
                pages.atStart && !isCodeOnly
                  ? "the history of this contract"
                  : "this part of its history"
              }
              query={together(failed ? [page, failed] : [page])}
            />
          ) : (
            <div
              className={cn("rows-in", page.isPlaceholderData && "opacity-60")}
            >
              {covered && pages.atStart ? (
                <Note
                  end={endOf(covered)}
                  lost={lost}
                  untold={untold}
                  isEmpty={rows.length === 0 && !isWaiting}
                  isOpen={isOpen}
                />
              ) : null}
              <Events
                contractId={contractId}
                rows={rows}
                isWaiting={isWaiting}
              />
            </div>
          )}
        </>
      )}
    </PagedPanel>
  );
}
