import { useRef, type MouseEvent, type ReactNode, type Ref } from "react";
import { flushSync } from "react-dom";
import { Address } from "@/components/address";
import {
  DataCell,
  DataRow,
  DataTable,
  type Column,
} from "@/components/data-table";
import { FunctionChip } from "@/components/op-tag";
import { Panel } from "@/components/panel";
import { ShowMore } from "@/components/show-more";
import { Sparkline } from "@/components/sparkline";
import { Skeleton } from "@/components/ui/skeleton";
import { ValueBar } from "@/features/entity-shell";
import { Brief } from "@/lib/brief";
import { pulseOf } from "@/lib/curve";
import type { ActiveContract } from "@/lib/indexer/client";
import { useOpened } from "@/lib/use-opened";
import { cn } from "@/lib/utils";

// what stands below something else as long as there is no room beside it
const BESIDE = "@max-2xl:hidden";
const BELOW = "@2xl:hidden";

// the longest names of functions are longer than those of contracts
const CONTRACT = "w-full max-w-0 @2xl:w-[48.5%]";
const FUNCTION = "w-[51.5%] max-w-0";
const TREND = "h-5 w-12 @sm:w-16";

function ContractRow({
  ref,
  entry,
  hasTrend,
  figure,
  figureRoom,
  note,
}: {
  ref?: Ref<HTMLTableRowElement>;
  entry?: ActiveContract;
  hasTrend: boolean;
  figure?: ReactNode;
  figureRoom?: string;
  note?: ReactNode;
}) {
  const chip = (
    <span className="flex h-6 min-w-0 items-center">
      {entry === undefined ? (
        <Skeleton className="h-5 w-20" />
      ) : (
        <FunctionChip name={entry.functionName} />
      )}
    </span>
  );
  const shownNote = note ?? <ValueBar className="ms-auto h-4 w-14" />;
  return (
    <DataRow ref={ref} tabIndex={ref === undefined ? undefined : -1}>
      <DataCell className={CONTRACT}>
        {entry === undefined ? (
          <ValueBar className="h-4 w-32" />
        ) : (
          // a warning has to know how little room there is. The height is set,
          // because two fonts beside each other can make a line taller
          <div className="@container h-[1lh]">
            <Address value={entry.contract} byName />
          </div>
        )}
        <span className={cn("block pt-1", BELOW)}>{chip}</span>
      </DataCell>
      <DataCell className={cn(FUNCTION, BESIDE)}>{chip}</DataCell>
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
        <span className={cn("block font-mono", figureRoom)}>
          {figure ?? <ValueBar className="ms-auto h-4 w-16" />}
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
    </DataRow>
  );
}

/** Contracts below each other, with what sets them apart at the end. */
export function ContractList<Entry extends ActiveContract>({
  title,
  hint,
  hasTrend = false,
  figure,
  note,
  rows,
  atFirst,
  atMost,
  empty,
}: {
  title: string;
  hint: string;
  hasTrend?: boolean;
  /** the number that puts them in order, and what it is called */
  figure: {
    label: string;
    of: (entry: Entry) => ReactNode;
    /** as wide as the longest can be, so that no column moves for it */
    room?: string;
  };
  /** what is said about that number */
  note: { label: string; of: (entry: Entry) => ReactNode };
  /** missing while they load */
  rows?: Entry[];
  /** how many are shown until somebody asks for more */
  atFirst: number;
  /** how many the API sends */
  atMost: number;
  /** stands in for a list with nothing in it */
  empty: string;
}) {
  const [isOpen, setIsOpen] = useOpened(title);
  const firstHidden = useRef<HTMLTableRowElement>(null);

  // the button is far down then, and would leave the keyboard below all rows
  function open() {
    flushSync(() => setIsOpen(true));
    firstHidden.current?.focus({ preventScroll: true });
  }

  // the list ends far above then, and would leave the reader below it
  function close({ currentTarget }: MouseEvent) {
    flushSync(() => setIsOpen(false));
    currentTarget.scrollIntoView({ block: "nearest" });
  }

  const columns: Column[] = [
    { label: "Contract" },
    { label: "Function", className: BESIDE },
    ...(hasTrend
      ? [{ label: "Trend", tight: true, className: "@max-xs:hidden" }]
      : []),
    { label: note.label, numeric: true, tight: true, className: BESIDE },
    { label: figure.label, numeric: true, tight: true },
  ];
  const rest = rows === undefined ? 0 : rows.length - atFirst;
  return (
    <Panel title={title} hint={hint}>
      {rows?.length === 0 ? (
        <p className="text-muted-foreground">{empty}</p>
      ) : (
        <Brief value>
          <DataTable columns={columns}>
            {rows === undefined
              ? Array.from(
                  { length: isOpen ? atMost : atFirst },
                  (_, index) => (
                    <ContractRow
                      key={index}
                      hasTrend={hasTrend}
                      figureRoom={figure.room}
                    />
                  ),
                )
              : rows
                  .slice(0, isOpen ? rows.length : atFirst)
                  .map((entry, index) => (
                    <ContractRow
                      key={entry.contract}
                      ref={index === atFirst ? firstHidden : undefined}
                      entry={entry}
                      hasTrend={hasTrend}
                      figure={figure.of(entry)}
                      figureRoom={figure.room}
                      note={note.of(entry)}
                    />
                  ))}
          </DataTable>
        </Brief>
      )}
      {rows === undefined ? (
        <Skeleton className="mt-3 h-8 w-28 rounded-lg" />
      ) : null}
      {rest > 0 ? (
        <ShowMore onClick={isOpen ? close : open}>
          {isOpen ? "Show fewer" : `Show ${rest} more`}
        </ShowMore>
      ) : null}
    </Panel>
  );
}
