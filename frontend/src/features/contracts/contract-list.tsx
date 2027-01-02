import type { ReactNode, Ref } from "react";
import { Address } from "@/components/address";
import {
  DataCell,
  DataRow,
  DataTable,
  NoValue,
  type Column,
} from "@/components/data-table";
import { FunctionChip } from "@/components/op-tag";
import { Panel } from "@/components/panel";
import { ShowRest } from "@/components/show-more";
import { Sparkline } from "@/components/sparkline";
import { Skeleton } from "@/components/ui/skeleton";
import { ValueBar } from "@/features/entity-shell";
import { PausedMark } from "@/features/state/paused-mark";
import { Brief } from "@/lib/brief";
import { pulseOf } from "@/lib/curve";
import type { ContractUse } from "@/lib/indexer/client";
import { useShortList } from "@/lib/use-short-list";
import { cn } from "@/lib/utils";

// what stands below something else as long as there is no room beside it
const BESIDE = "@max-2xl:hidden";
const BELOW = "@2xl:hidden";

// the longest names of functions are longer than those of contracts
const CONTRACT = "w-full max-w-0 @2xl:w-[48.5%]";
const FUNCTION = "w-[51.5%] max-w-0";

// the names are there before the functions, so where they are shown whole they
// alone decide how wide both columns are, and leave the functions enough room
const WHOLE_CONTRACT = "w-full max-w-0 @2xl:w-px @2xl:max-w-none";
const WHOLE_NAME = "min-h-[1lh] @2xl:w-max @2xl:max-w-[calc(100cqw-29rem)]";
const REST = "w-full max-w-0";
const TREND = "h-5 w-12 @sm:w-16";

/** A contract that is known before its numbers are. */
interface Uncounted {
  contract: string;
  calls?: undefined;
}

function isCounted<Entry extends ContractUse>(
  row: Entry | Uncounted | undefined,
): row is Entry {
  return row?.calls !== undefined;
}

/** What a list says about each of its contracts. */
interface Details<Entry> {
  /** not where they could not be loaded, which leaves the names alone */
  hasNumbers?: boolean;
  hasTrend?: boolean;
  /** for names that begin alike, so that only their end tells them apart */
  hasWholeNames?: boolean;
  /** the number that puts them in order, and what it is called */
  figure: {
    label: string;
    of: (entry: Entry) => ReactNode;
    /** as wide as the longest can be, so that no column moves for it */
    room?: string;
  };
  /** what is said about that number */
  note: { label: string; of: (entry: Entry) => ReactNode };
}

function ContractRow<Entry extends ContractUse>({
  ref,
  row,
  hasNumbers = true,
  hasTrend = false,
  hasWholeNames = false,
  figure,
  note,
}: Details<Entry> & {
  ref?: Ref<HTMLTableRowElement>;
  /** missing while it loads */
  row?: Entry | Uncounted;
}) {
  const entry = isCounted(row) ? row : undefined;
  const chip = (
    <span className="flex h-6 min-w-0 items-center">
      {entry === undefined ? (
        <Skeleton className="h-5 w-20" />
      ) : entry.functionName === undefined ? (
        <NoValue />
      ) : (
        <FunctionChip name={entry.functionName} />
      )}
    </span>
  );
  const shownNote =
    entry === undefined ? (
      <ValueBar className="ms-auto h-4 w-14" />
    ) : (
      note.of(entry)
    );
  return (
    <DataRow ref={ref}>
      <DataCell className={hasWholeNames ? WHOLE_CONTRACT : CONTRACT}>
        {row === undefined ? (
          <ValueBar className="h-4 w-32" />
        ) : (
          // a warning has to know how little room there is. The height is set,
          // because two fonts beside each other can make a line taller
          <div className={hasWholeNames ? WHOLE_NAME : "@container h-[1lh]"}>
            {hasWholeNames ? (
              // the sign comes later than the name, and would widen the column
              <span className="flex items-center gap-x-1.5 pe-5 has-[button]:pe-0">
                <Address value={row.contract} byName="whole" />
                <PausedMark contract={row.contract} />
              </span>
            ) : (
              <Address value={row.contract} byName />
            )}
          </div>
        )}
        {hasNumbers ? (
          <span className={cn("block pt-1", BELOW)}>{chip}</span>
        ) : null}
      </DataCell>
      {hasNumbers ? (
        <>
          <DataCell className={cn(hasWholeNames ? REST : FUNCTION, BESIDE)}>
            {chip}
          </DataCell>
          {hasTrend ? (
            <DataCell tight className="@max-xs:hidden">
              {entry === undefined ? (
                <Skeleton className={TREND} />
              ) : (
                <Sparkline
                  spots={pulseOf(entry.steps)}
                  className={cn("block text-chart", TREND)}
                />
              )}
            </DataCell>
          ) : null}
          <DataCell numeric tight className={BESIDE}>
            <span className="block min-w-20">{shownNote}</span>
          </DataCell>
          <DataCell numeric tight>
            <span className={cn("block font-mono", figure.room)}>
              {entry === undefined ? (
                <ValueBar className="ms-auto h-4 w-16" />
              ) : (
                figure.of(entry)
              )}
            </span>
            <span
              className={cn(
                "mt-1 flex h-6 items-center justify-end text-muted-foreground",
                BELOW,
              )}
            >
              <span>{shownNote}</span>
            </span>
          </DataCell>
        </>
      ) : null}
    </DataRow>
  );
}

/** Contracts below each other, with what sets them apart at the end. */
export function ContractList<Entry extends ContractUse>({
  title,
  hint,
  rows,
  atFirst,
  atMost = atFirst,
  empty,
  ...details
}: Details<Entry> & {
  title: string;
  hint: string;
  /** missing while they load */
  rows?: (Entry | Uncounted)[];
  /** how many are shown until somebody asks for more */
  atFirst: number;
  /** how many the API sends */
  atMost?: number;
  /** stands in for a list with nothing in it */
  empty?: string;
}) {
  const list = useShortList(title, { total: rows?.length ?? atMost, atFirst });
  const { hasNumbers = true, hasTrend = false, figure, note } = details;
  const columns: Column[] = [
    { label: "Contract" },
    { label: "Function", className: BESIDE },
    ...(hasTrend
      ? [{ label: "Trend", tight: true, className: "@max-xs:hidden" }]
      : []),
    { label: note.label, numeric: true, tight: true, className: BESIDE },
    { label: figure.label, numeric: true, tight: true },
  ];
  return (
    <Panel title={title} hint={hint}>
      {rows?.length === 0 ? (
        <p className="text-muted-foreground">{empty}</p>
      ) : (
        <Brief value>
          <DataTable columns={hasNumbers ? columns : columns.slice(0, 1)}>
            {rows === undefined
              ? Array.from({ length: list.shown }, (_, index) => (
                  <ContractRow key={index} {...details} />
                ))
              : rows
                  .slice(0, list.shown)
                  .map((row, index) => (
                    <ContractRow
                      key={row.contract}
                      ref={list.refOf(index)}
                      row={row}
                      {...details}
                    />
                  ))}
          </DataTable>
        </Brief>
      )}
      {rows === undefined ? (
        <Skeleton className="mt-3 h-8 w-28 rounded-lg" />
      ) : (
        <ShowRest list={list} />
      )}
    </Panel>
  );
}
