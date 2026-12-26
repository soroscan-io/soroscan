import { useRef, useState } from "react";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { ListFilter } from "lucide-react";
import type { DateRange } from "react-day-picker";
import { Link } from "react-router";
import { PartNotLoaded } from "@/components/explanation";
import { InfoHint } from "@/components/info-hint";
import { Message } from "@/components/panel";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import { Skeleton } from "@/components/ui/skeleton";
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
import { codeQuery } from "@/lib/code-query";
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

function dayString(date: Date): string {
  return [
    date.getFullYear(),
    String(date.getMonth() + 1).padStart(2, "0"),
    String(date.getDate()).padStart(2, "0"),
  ].join("-");
}

function dayDate(value: string): Date | undefined {
  if (value === "") {
    return undefined;
  }
  const [year, month, day] = value.split("-").map(Number);
  return new Date(year, month - 1, day);
}

// the rows show close times in the reader's own zone, so the picked days
// bound whole local days, converted to instants for the indexer
function dayBoundIso(value: string, end: boolean): string | undefined {
  const date = dayDate(value);
  if (date === undefined) {
    return undefined;
  }
  if (end) {
    date.setHours(23, 59, 59);
  }
  return date.toISOString().replace(/\.\d{3}Z$/, "Z");
}

const calendarQuery = codeQuery(
  "calendar",
  () => import("@/components/ui/calendar"),
);

function DateRangePicker({
  fromDate,
  toDate,
  onRange,
}: {
  fromDate: string;
  toDate: string;
  onRange: (from: string, to: string) => void;
}) {
  const code = useQuery(calendarQuery);
  if (code.isError) {
    return <PartNotLoaded what="the calendar" query={code} />;
  }
  if (code.data === undefined) {
    return <Skeleton className="h-65 w-53" />;
  }
  const { Calendar } = code.data;
  const range: DateRange | undefined =
    fromDate === "" && toDate === ""
      ? undefined
      : { from: dayDate(fromDate), to: dayDate(toDate) };
  return (
    <Calendar
      mode="range"
      selected={range}
      onSelect={(next) =>
        onRange(
          next?.from === undefined ? "" : dayString(next.from),
          next?.to === undefined ? "" : dayString(next.to),
        )
      }
      defaultMonth={range?.to ?? range?.from}
      disabled={{ after: new Date() }}
      aria-label="Date range"
    />
  );
}

function CallFilters({
  functionNames,
  functionName,
  fromDate,
  toDate,
  filtered,
  onFunction,
  onRange,
  onClear,
}: {
  functionNames: string[];
  functionName: string;
  fromDate: string;
  toDate: string;
  filtered: boolean;
  onFunction: (value: string) => void;
  onRange: (from: string, to: string) => void;
  onClear: () => void;
}) {
  return (
    <Popover>
      <PopoverTrigger asChild>
        <button
          type="button"
          aria-label="Filters"
          className={cn(
            "flex size-9 items-center justify-center rounded-lg border transition-colors hover:bg-muted",
            filtered ? "bg-muted text-foreground" : "text-muted-foreground",
          )}
        >
          <ListFilter className="size-4" aria-hidden="true" />
        </button>
      </PopoverTrigger>
      <PopoverContent align="end" className="flex w-auto flex-col gap-3">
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
        <div className="flex flex-col gap-1 text-sm">
          <span className="text-muted-foreground">Date range</span>
          <DateRangePicker
            fromDate={fromDate}
            toDate={toDate}
            onRange={onRange}
          />
        </div>
        <button
          type="button"
          disabled={!filtered}
          className="h-9 rounded-lg border px-3 text-sm text-muted-foreground transition-colors hover:bg-muted hover:text-foreground disabled:pointer-events-none disabled:opacity-40"
          onClick={onClear}
        >
          Clear
        </button>
      </PopoverContent>
    </Popover>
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
  const [fromDate, setFromDate] = useState("");
  const [toDate, setToDate] = useState("");
  const indexed = indexerAvailable(ACTIVE_NETWORK);
  const page = useQuery({
    ...contractInvocationsQuery(ACTIVE_NETWORK, contractId, {
      cursor: pages.cursor,
      functionName: functionName === "" ? undefined : functionName,
      from: dayBoundIso(fromDate, false),
      to: dayBoundIso(toDate, true),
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
  const filtered = functionName !== "" || fromDate !== "" || toDate !== "";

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
            fromDate={fromDate}
            toDate={toDate}
            filtered={filtered}
            onFunction={(value) => applyFilter(() => setFunctionName(value))}
            onRange={(from, to) =>
              applyFilter(() => {
                setFromDate(from);
                setToDate(to);
              })
            }
            onClear={() =>
              applyFilter(() => {
                setFunctionName("");
                setFromDate("");
                setToDate("");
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
