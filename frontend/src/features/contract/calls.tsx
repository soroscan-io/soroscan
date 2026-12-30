import { useRef, useState } from "react";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { ListFilter } from "lucide-react";
import { Link } from "react-router";
import { PartNotLoaded } from "@/components/explanation";
import { InfoHint } from "@/components/info-hint";
import { Message } from "@/components/panel";
import { DayRange, FilterMenu } from "@/features/filter-menu";
import {
  HistoryRow,
  HistorySkeleton,
  HistoryTable,
  PagedPanel,
  Pager,
} from "@/features/history-table";
import {
  LateNotice,
  MissingCalls,
  NoCalls,
} from "@/features/contract/call-index";
import { ALL_DAYS, dayBoundIso, isLimited, type Days } from "@/lib/days";
import { formatAgo, sanitizeChainText } from "@/lib/format";
import {
  INDEXER_PAGE,
  indexerAvailable,
  type IndexStatus,
} from "@/lib/indexer/client";
import { ACTIVE_NETWORK, appPath } from "@/lib/network";
import { contractInvocationsQuery } from "@/lib/queries";
import { useCursorPages } from "@/lib/use-cursor-pages";
import { useNow } from "@/lib/use-now";
import { cn } from "@/lib/utils";

const FILTER_FIELD =
  "h-9 rounded-lg border border-border bg-background px-3 text-sm text-foreground";

function CallFilters({
  functionNames,
  functionName,
  days,
  filtered,
  onFunction,
  onDays,
  onClear,
}: {
  functionNames: string[];
  functionName: string;
  days: Days;
  filtered: boolean;
  onFunction: (value: string) => void;
  onDays: (days: Days) => void;
  onClear: () => void;
}) {
  return (
    <FilterMenu
      label="Filters"
      icon={ListFilter}
      isActive={filtered}
      onClear={onClear}
    >
      <label className="flex flex-col gap-1 text-sm">
        <span className="text-muted-foreground">Function</span>
        <select
          className={FILTER_FIELD}
          value={functionName}
          onChange={(event) => onFunction(event.target.value)}
          aria-label="Filter by function"
        >
          <option value="">All functions</option>
          {functionNames.map((name) => (
            <option key={name} value={name}>
              {sanitizeChainText(name)}
            </option>
          ))}
        </select>
      </label>
      <DayRange days={days} onPick={onDays} />
    </FilterMenu>
  );
}

/** How far the list reaches, and what is not in it. */
function Reach({ status }: { status?: IndexStatus }) {
  const now = useNow();
  return (
    <div className="flex flex-col gap-4 pb-2 text-muted-foreground">
      <LateNotice status={status} />
      <p className="flex flex-wrap items-center gap-x-1.5">
        {status === undefined ? (
          "All direct calls"
        ) : (
          <span>
            All direct calls up to ledger{" "}
            <Link
              to={appPath(`/ledger/${status.ledger}`)}
              className="font-mono text-link transition-colors hover:text-link-hover"
            >
              {status.ledger.toLocaleString("en-US")}
            </Link>
            ,
          </span>
        )}{" "}
        {/* the hint never begins a line on its own */}
        <span className="flex items-center gap-x-1.5">
          {status === undefined ? null : formatAgo(status.closedAt, now)}
          <InfoHint>
            Every transaction that called this contract directly, in its entire
            history. Calls that came from other contracts are not listed: those
            transactions are on the page of the contract they called.
          </InfoHint>
        </span>
      </p>
    </div>
  );
}

/** Every transaction that called the contract, a page at a time. */
export function Calls({
  contractId,
  functionNames,
}: {
  contractId: string;
  functionNames: string[];
}) {
  const pages = useCursorPages();
  const top = useRef<HTMLDivElement>(null);
  const [functionName, setFunctionName] = useState("");
  const [days, setDays] = useState(ALL_DAYS);
  const indexed = indexerAvailable(ACTIVE_NETWORK);
  const page = useQuery({
    ...contractInvocationsQuery(ACTIVE_NETWORK, contractId, {
      cursor: pages.cursor,
      functionName: functionName === "" ? undefined : functionName,
      from: dayBoundIso(days.from, false),
      to: dayBoundIso(days.to, true),
    }),
    enabled: indexed,
    // a filter or page change redraws in place over the previous rows;
    // dropping to a skeleton would close the filter popover mid-use
    placeholderData: keepPreviousData,
  });

  // a changed filter describes a different list, so the walked pages of
  // the old one no longer apply
  const applyFilter = (update: () => void) => {
    update();
    pages.reset();
  };
  const filtered = functionName !== "" || isLimited(days);

  if (!indexed) {
    return <Message>Calls are indexed for Mainnet only so far.</Message>;
  }
  if (page.isPending) {
    return <HistorySkeleton isOneContract />;
  }
  if (page.isError) {
    return <PartNotLoaded what="the calls of this contract" query={page} />;
  }
  const data = page.data;
  // a short page that still carries a cursor means the indexer searched
  // part of the history within its budget; the next page continues it
  const partialSearch =
    data.nextCursor !== undefined && data.indexed.length < INDEXER_PAGE;
  return (
    <PagedPanel ref={top}>
      <Reach status={data.indexStatus} />
      <Pager
        pages={pages}
        records={data.indexed.length}
        pageSize={INDEXER_PAGE}
        lastToken={data.nextCursor}
        more={data.nextCursor !== undefined}
        onMove={() => top.current?.scrollIntoView({ block: "start" })}
        trailing={
          <CallFilters
            functionNames={functionNames}
            functionName={functionName}
            days={days}
            filtered={filtered}
            onFunction={(value) => applyFilter(() => setFunctionName(value))}
            onDays={(next) => applyFilter(() => setDays(next))}
            onClear={() =>
              applyFilter(() => {
                setFunctionName("");
                setDays(ALL_DAYS);
              })
            }
          />
        }
      />
      <div className={cn("rows-in", page.isPlaceholderData && "opacity-60")}>
        {partialSearch && (
          <p className="pb-2 text-muted-foreground">
            Only part of the history has been searched so far; the next page
            continues where this one stopped.
          </p>
        )}
        <MissingCalls data={data} className="pb-2" />
        {data.entries.length > 0 ? null : data.nextCursor !== undefined ||
          filtered ? (
          <p className="text-muted-foreground">
            {data.nextCursor !== undefined
              ? "No matches in the ledgers searched so far."
              : "No calls match these filters."}
          </p>
        ) : (
          <NoCalls status={data.indexStatus} />
        )}
        {data.entries.length === 0 ? null : (
          <HistoryTable isOneContract>
            {data.entries.map((entry) => (
              <HistoryRow key={entry.hash} entry={entry} isOneContract />
            ))}
          </HistoryTable>
        )}
      </div>
    </PagedPanel>
  );
}
