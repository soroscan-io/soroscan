import {
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
  type Ref,
  type RefObject,
} from "react";
import { ChevronLeft, ChevronRight, FileCodeCorner } from "lucide-react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "react-router";
import { ActionSummary } from "@/components/action-summary";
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
import { OpTag } from "@/components/op-tag";
import { Panel } from "@/components/panel";
import { Skeleton } from "@/components/ui/skeleton";
import { ValueBar } from "@/features/entity-shell";
import { AuthTraceNote, CallTree } from "@/components/call-tree";
import { Difference, NetChangeLine } from "@/components/net-changes";
import { StepGroup } from "@/components/step-group";
import { StateChanges, StorageLifetimes } from "@/components/trace-changes";
import { CallSignature } from "@/components/scval-view";
import { UntrustedText } from "@/components/untrusted-text";
import { When, WhenSwitch } from "@/components/when";
import {
  movementsFor,
  movementsOf,
  netBalanceChanges,
  type Movement,
} from "@/lib/balance-changes";
import { Brief } from "@/lib/brief";
import { formatGlance, formatMinute } from "@/lib/flow/text";
import {
  isContractInvocation,
  presentOperation,
  type OpFamily,
  type PrimaryOp,
} from "@/lib/activity";
import { formatXlmDisplay, truncateMiddle } from "@/lib/format";
import type { OperationRecord } from "@/lib/horizon/client";
import { presentEntry, sizeOf, type HistoryEntry } from "@/lib/history";
import { ACTIVE_NETWORK, appPath } from "@/lib/network";
import {
  MAX_TX_EFFECTS,
  txEffectsQuery,
  txOperationsQuery,
  txQuery,
  txSorobanQuery,
} from "@/lib/queries";
import { decodeScSymbol, decodeScVal } from "@/lib/scval";
import type { CursorPages } from "@/lib/use-cursor-pages";
import { cn } from "@/lib/utils";

interface HistoryProps {
  /** a few rows among other things: a line each, without the fee */
  isBrief?: boolean;
  /** the account the list is about, which adds what each row brought it */
  account?: string;
  /** all rows are calls of one contract, so each says which function it was */
  isOneContract?: boolean;
  /** none of the rows knows its fee */
  hasNoFees?: boolean;
}

// the first column to go where the others need its room
const FEE = "@max-[56rem]:hidden";

function columnsOf({
  isBrief,
  account,
  isOneContract,
  hasNoFees,
}: HistoryProps): Column[] {
  return [
    {
      label: isOneContract ? "Function" : "Type",
      tight: true,
      // the widest tag of a list that changes by itself would move the rest
      className: isBrief && !isOneContract ? "min-w-40" : undefined,
    },
    { label: "Transaction", below: true },
    ...(account === undefined
      ? []
      : [{ label: "In or out", numeric: true, tight: true, below: true }]),
    ...(isBrief || hasNoFees
      ? []
      : [{ label: "Fee", numeric: true, tight: true, className: FEE }]),
    { label: "Age", title: <WhenSwitch />, numeric: true, tight: true },
  ];
}

/** The way to its page. An old one takes along where it can be found. */
function pathOf({ hash, archivedIn }: HistoryEntry): string {
  const place = archivedIn === undefined ? "" : `?ledger=${archivedIn}`;
  return appPath(`/tx/${hash}${place}`);
}

/** One transaction per row, or one below the other where rows do not fit. */
export function HistoryTable({
  children,
  ...props
}: HistoryProps & { children: ReactNode }) {
  return (
    <DataTable columns={columnsOf(props)} stacks>
      {children}
    </DataTable>
  );
}

export function HistoryRowsSkeleton({
  rows,
  ...props
}: HistoryProps & { rows: number }) {
  return <TableSkeleton columns={columnsOf(props)} rows={rows} stacks />;
}

/** The rest of a table, for as long as it is on its way. */
export function MoreRowsSkeleton({
  rows,
  ...props
}: HistoryProps & { rows: number }) {
  return <SkeletonRows columns={columnsOf(props)} rows={rows} stacks />;
}

// the header of the table comes to rest under the pager: the site header
// plus the row of controls
const PAGED = { "--table-sticky-top": "6.75rem" } as CSSProperties;

/** A long list on a panel, with the controls for its pages on top. */
export function PagedPanel({
  ref,
  children,
}: {
  ref?: RefObject<HTMLDivElement | null>;
  children: ReactNode;
}) {
  return (
    <Panel className="@container/paged">
      <div ref={ref} style={PAGED}>
        {children}
      </div>
    </Panel>
  );
}

export function HistorySkeleton(props: HistoryProps) {
  return (
    <PagedPanel>
      <PagerSkeleton />
      <HistoryRowsSkeleton {...props} rows={6} />
    </PagedPanel>
  );
}

const PAGER_BUTTON =
  "flex h-9 items-center justify-center rounded-lg border px-3 transition-colors hover:bg-muted disabled:pointer-events-none disabled:opacity-40";

/**
 * The page controls sit above the rows and stay there while the reader
 * scrolls, so moving to the next page never means scrolling back up. Its
 * height is fixed because the table header parks directly underneath it.
 */
export function Pager({
  pages,
  records,
  pageSize,
  lastToken,
  more,
  onMove,
  trailing,
}: {
  pages: CursorPages;
  records: number;
  pageSize: number;
  lastToken?: string;
  /** providers that state whether more exists pass it; the rest are guessed */
  more?: boolean;
  /** a new page starts at its own beginning, not where the last one ended */
  onMove: () => void;
  /** extra controls rendered at the far end of the bar */
  trailing?: React.ReactNode;
}) {
  // without an explicit answer, a full page is the only hint that another
  // one exists: the provider does not say how much is left
  const hasMore = more ?? (records === pageSize && lastToken !== undefined);
  return (
    // the table bleeds three units past this container on both sides, so the
    // bar bleeds with it or rows show through at the edges while scrolling
    <div className="sticky top-14 z-20 -mx-3 flex h-[3.25rem] items-center gap-2 bg-background px-3">
      <button
        type="button"
        onClick={() => {
          pages.reset();
          onMove();
        }}
        disabled={pages.atStart}
        className={PAGER_BUTTON}
      >
        First
      </button>
      <button
        type="button"
        onClick={() => {
          pages.back();
          onMove();
        }}
        disabled={pages.atStart}
        aria-label="Previous page"
        className={cn(PAGER_BUTTON, "px-2.5")}
      >
        <ChevronLeft className="size-4" aria-hidden="true" />
      </button>
      {/* the current page is a label, not a control: there is no page list
          to jump around in, because the provider pages by cursor */}
      <span
        aria-label={`Page ${pages.depth + 1}`}
        className="flex h-9 min-w-9 items-center justify-center rounded-lg bg-muted px-2.5 font-medium"
      >
        {pages.depth + 1}
      </span>
      <button
        type="button"
        onClick={() => {
          if (lastToken === undefined) {
            return;
          }
          pages.next(lastToken);
          onMove();
        }}
        disabled={!hasMore}
        aria-label="Next page"
        className={cn(PAGER_BUTTON, "px-2.5")}
      >
        <ChevronRight className="size-4" aria-hidden="true" />
      </button>
      {trailing !== undefined && <div className="ms-auto">{trailing}</div>}
    </div>
  );
}

/**
 * A contract call the way the call tree writes it: who called, what they
 * called it on, and the function with its decoded arguments. The value it
 * returned lives in the transaction meta, so it appears once the row is
 * open and the trace has been fetched. Among calls of one contract, only
 * who called and with what is left to say.
 */
export function CallLine({
  record,
  op,
  isOneContract,
  className,
}: {
  record: OperationRecord;
  op: PrimaryOp;
  isOneContract?: boolean;
  /** says how many lines of it are shown */
  className: string;
}) {
  const params = record.parameters ?? [];
  const name = decodeScSymbol(params[1]?.value ?? "");
  if (name === undefined) {
    return <ActionSummary op={op} />;
  }
  const args = params.slice(2).map((param) => decodeScVal(param.value));
  return (
    // the padding is for the mark around an address at either end. All of it
    // shows while the keyboard is in it, which also stops at what is hidden
    <span
      className={cn(
        "-mx-1 min-w-0 px-1 [word-spacing:0.25rem] has-focus-visible:line-clamp-none",
        className,
      )}
    >
      <Address value={record.source_account} />{" "}
      <span className="text-muted-foreground">
        {!isOneContract
          ? op.failed
            ? "tried to call"
            : "called"
          : args.length > 0
            ? "with"
            : "without arguments"}
      </span>{" "}
      {isOneContract ? (
        args.length > 0 ? (
          <CallSignature args={args} />
        ) : null
      ) : (
        <>
          {op.to ? <Address value={op.to} /> : null}{" "}
          <CallSignature name={name} args={args} />
        </>
      )}
    </span>
  );
}

/**
 * What the transaction moved, from the effects Horizon keeps for good. It is
 * the part of a transaction that survives the execution meta ageing out, so
 * an old contract call still says what changed hands. Grouped the same way
 * the storage steps above it are, so every section under the tree reads
 * consistently rather than this one alone sitting in a bare, lineless list.
 */
function BalanceMoves({ entry }: { entry: HistoryEntry }) {
  const effects = useQuery(
    txEffectsQuery(ACTIVE_NETWORK, entry.hash, entry.archivedIn),
  );
  if (!effects.isSuccess) {
    return null;
  }
  const changes = netBalanceChanges(effects.data);
  return (
    <StepGroup
      label={
        effects.data.length < MAX_TX_EFFECTS
          ? "Net change"
          : `Net change in the first ${MAX_TX_EFFECTS} effects`
      }
    >
      {changes.map((change, index) => (
        <NetChangeLine key={index} change={change} />
      ))}
    </StepGroup>
  );
}

function Steps({ entry }: { entry: HistoryEntry }) {
  const { hash, archivedIn } = entry;
  const [record] = entry.operations;
  const invokes = isContractInvocation(record);
  // the meta ages out of RPC retention in about a week, and after that the
  // only trace left is the one rebuilt from the envelope's authorization
  // entries. That is what the transaction page does, so this asks for the
  // envelope too rather than showing less for the same transaction
  const detail = useQuery({
    ...txQuery(ACTIVE_NETWORK, hash, archivedIn),
    enabled: invokes,
  });
  const soroban = useQuery({
    ...txSorobanQuery(ACTIVE_NETWORK, hash, {
      envelopeXdr: detail.data?.envelope_xdr,
      ledger: detail.data?.ledger,
    }),
    // the envelope improves the answer rather than gating it: if it cannot
    // be fetched, the meta alone is still worth asking for
    enabled: invokes && !detail.isPending,
  });
  const operations = useQuery({
    ...txOperationsQuery(ACTIVE_NETWORK, hash, archivedIn),
    enabled: !invokes,
  });
  const pending = invokes
    ? detail.isPending || soroban.isPending
    : operations.isPending;
  if (pending) {
    return (
      <div className="py-2">
        <ValueBar className="w-full max-w-[24rem]" />
      </div>
    );
  }
  if (invokes) {
    const trace = soroban.data?.trace ?? null;
    // a leaf call has no sub-calls or events for the tree to draw, but it
    // can still have written to storage; only once that is empty too is
    // there truly nothing this call did beyond what the row above said
    const hasSubActivity =
      trace !== null &&
      trace.calls.some(
        (call) => call.calls.length > 0 || call.events.length > 0,
      );
    const hasStorage =
      trace !== null &&
      (trace.stateChanges.length > 0 || trace.ttlExtensions.length > 0);
    const hasNothing = trace !== null && !hasSubActivity && !hasStorage;
    return (
      <div className="pt-1">
        {soroban.isError ? (
          <div className="pb-2">
            <PartNotLoaded what="the call trace" query={soroban} />
          </div>
        ) : trace === null ? (
          <p className="pb-2 text-muted-foreground">
            No call trace is available for this transaction.
          </p>
        ) : hasNothing ? (
          <p className="pb-2 text-muted-foreground">
            This call did not make any further calls, emit events, or change
            storage.
          </p>
        ) : (
          <>
            {/* a tree rebuilt from authorization data is not the execution,
                and saying so belongs wherever the tree is shown */}
            {trace.source === "auth" ? <AuthTraceNote /> : null}
            <CallTree
              calls={trace.calls}
              invoker={record.source_account}
              continuation
            />
            <StateChanges label="State changes" changes={trace.stateChanges} />
            <StorageLifetimes
              label="Storage lifetime"
              extensions={trace.ttlExtensions}
            />
          </>
        )}
        <BalanceMoves entry={entry} />
      </div>
    );
  }
  if (operations.data === undefined) {
    return (
      <div className="py-2">
        <PartNotLoaded what="what this transaction did" query={operations} />
      </div>
    );
  }
  const records = operations.data._embedded.records;
  return (
    <>
      {/* the same lines the call tree draws, so a transaction reads the way
          a contract call does: the row above is the parent, these are its
          steps */}
      <StepGroup>
        {records.map((record) => {
          const step = presentOperation(record);
          return (
            <span key={record.id} className="flex flex-wrap items-center gap-2">
              <OpTag family={step.family}>{step.label}</OpTag>
              <ActionSummary op={step} />
            </span>
          );
        })}
      </StepGroup>
      <BalanceMoves entry={entry} />
    </>
  );
}

/** What an open row shows of its transaction, and the way to the rest. */
export function EntryDetail({
  entry,
  withFee,
}: {
  entry: HistoryEntry;
  /** for a table without a column for it */
  withFee?: boolean;
}) {
  return (
    <>
      <Steps entry={entry} />
      {/* the row answers what happened; everything else about the
          transaction, resources and fee split included, lives on
          its own page, and this is the way there */}
      <p className="mt-3 flex flex-wrap items-center gap-x-6 gap-y-1 text-muted-foreground">
        <Link
          to={pathOf(entry)}
          className="inline-flex items-center gap-2 transition-colors hover:text-foreground"
        >
          Open transaction
          <span className="font-mono text-link">
            {truncateMiddle(entry.hash, 8)}
          </span>
        </Link>
        {withFee ? (
          <span>
            Fee{" "}
            <span className="font-mono">
              <Fee record={entry.operations[0]} />
            </span>
          </span>
        ) : null}
      </p>
    </>
  );
}

const MOST_SHOWN = 2;

function Movements({ movements }: { movements: Movement[] }) {
  if (movements.length === 0) {
    return <NoValue />;
  }
  return (
    <span className="ms-auto flex w-max max-w-72 flex-col items-end gap-1">
      {movements.slice(0, MOST_SHOWN).map((movement) => {
        const { stroops, assetCode, assetIssuer } = movement;
        const size = formatGlance(stroops < 0n ? -stroops : stroops);
        return (
          <Difference
            key={`${assetCode}-${assetIssuer}`}
            change={{ ...movement, amount: stroops < 0n ? `-${size}` : size }}
          />
        );
      })}
      {movements.length > MOST_SHOWN ? (
        <span className="text-muted-foreground">
          and {movements.length - MOST_SHOWN} more
        </span>
      ) : null}
    </span>
  );
}

/** What a transaction brought the account or took from it, at a glance. */
export function InOrOutCell({
  movements,
  className,
  children,
}: {
  movements?: Movement[];
  className?: string;
  /** stands there as long as it is not known */
  children: ReactNode;
}) {
  return (
    <DataCell
      numeric
      tight
      below
      className={cn(className, movements?.length === 0 && "stacked:hidden")}
    >
      {movements === undefined ? children : <Movements movements={movements} />}
    </DataCell>
  );
}

/** Stands for what moved, where a row has to be open to know it. */
export function OpenToSee({
  at,
  onOpen,
  summary,
}: {
  at: string;
  onOpen: () => void;
  /** closes the row again, and has the focus once this button is gone */
  summary: RefObject<HTMLElement | null>;
}) {
  return (
    <button
      type="button"
      aria-label={`open to see what moved on ${formatMinute(at)}`}
      onClick={() => {
        onOpen();
        summary.current?.focus({ preventScroll: true });
      }}
      className="touchable text-muted-foreground transition-colors hover:text-foreground"
    >
      open to see
    </button>
  );
}

function toldBy(entry: HistoryEntry, account: string): Movement[] | undefined {
  return entry.isCut || entry.isUntold
    ? undefined
    : (entry.moved ?? movementsOf(entry.operations, account));
}

/** The same for one whose records are there, or else its effects. */
export function InOrOut({
  entry,
  account,
  className,
}: {
  entry: HistoryEntry;
  account: string;
  className?: string;
}) {
  const told = toldBy(entry, account);
  const effects = useQuery({
    ...txEffectsQuery(ACTIVE_NETWORK, entry.hash, entry.archivedIn),
    enabled: told === undefined,
  });
  // a total of only some effects would be a wrong one
  const all =
    effects.data !== undefined && effects.data.length < MAX_TX_EFFECTS
      ? effects.data
      : undefined;
  return (
    <InOrOutCell
      movements={told ?? (all && movementsFor(all, account))}
      className={className}
    >
      {effects.isPending ? (
        <ValueBar className="ms-auto w-28" />
      ) : (
        <span className="text-muted-foreground">not known</span>
      )}
    </InOrOutCell>
  );
}

/** What kind of transaction a row is, or which function of one contract. */
export function TypeTag({
  op,
  failed,
  isOneContract,
  family = "other",
}: {
  op: PrimaryOp;
  failed: boolean;
  isOneContract?: boolean;
  family?: OpFamily;
}) {
  return isOneContract && op.detail !== undefined ? (
    <OpTag
      family={failed ? "failed" : family}
      icon={failed ? undefined : FileCodeCorner}
    >
      <UntrustedText value={op.detail} maxLength={32} />
      {failed ? " failed" : ""}
    </OpTag>
  ) : (
    <OpTag family={failed ? "failed" : op.family}>
      {op.label}
      {failed ? " failed" : ""}
    </OpTag>
  );
}

// a tag is taller than the line of text beside it, which begins that much
// lower to be on one height with the words in the tag
export const BESIDE_TAG = "pt-[13.5px] align-top";

interface RowProps extends Omit<HistoryProps, "isBrief"> {
  entry: HistoryEntry;
  /** the color that a list gives to this function */
  family?: OpFamily;
}

/** One transaction on one line, for a list that is only there to look at. */
export function BriefRow({ entry, account, isOneContract, family }: RowProps) {
  const record = entry.operations[0];
  const { op, failed } = presentEntry(entry);
  return (
    <Brief value>
      <DataRow>
        <DataCell tight>
          <TypeTag
            op={op}
            failed={failed}
            isOneContract={isOneContract}
            family={family}
          />
        </DataCell>
        <DataCell below>
          {isOneContract && isContractInvocation(record) ? (
            <CallLine
              record={record}
              op={op}
              isOneContract
              className="line-clamp-1"
            />
          ) : (
            <ActionSummary op={op} opCount={sizeOf(entry)} />
          )}
        </DataCell>
        {account === undefined ? null : (
          <InOrOut entry={entry} account={account} />
        )}
        <DataCell numeric tight>
          <Age entry={entry} />
        </DataCell>
      </DataRow>
    </Brief>
  );
}

/** When it happened, which is also the way to its page. */
function Age({ entry }: { entry: HistoryEntry }) {
  const created = entry.operations[0].created_at;
  return created === undefined ? (
    <NoValue />
  ) : (
    <When at={created} to={pathOf(entry)} />
  );
}

/**
 * What one transaction did, closed, which opens into what is behind it. The
 * sentence beside the tag starts where the steps below it hang from.
 */
export function OpeningRow({
  tag,
  inOrOut,
  fee,
  age,
  detail,
  isOpen,
  onToggle,
  onPointerEnter,
  summary,
  children,
}: {
  /** what kind of thing it was, in a column of its own so the tags line up */
  tag: ReactNode;
  /** a cell, in a list about one account */
  inOrOut: ReactNode;
  /** left out in a table without a column for it */
  fee?: ReactNode;
  age: ReactNode;
  detail: ReactNode;
  isOpen: boolean;
  onToggle: (isOpen: boolean) => void;
  onPointerEnter?: () => void;
  /** the part that opens and closes it */
  summary?: Ref<HTMLElement>;
  /** what it did in one sentence */
  children: ReactNode;
}) {
  return (
    <DataRow>
      <DataCell tight className="align-top" onPointerEnter={onPointerEnter}>
        {tag}
      </DataCell>
      <DataCell below className={BESIDE_TAG} onPointerEnter={onPointerEnter}>
        <details
          className="group"
          open={isOpen}
          onToggle={(event) => onToggle(event.currentTarget.open)}
        >
          <summary
            ref={summary}
            className="flex cursor-pointer list-none items-start gap-2"
          >
            <ChevronRight
              className="mt-1 size-3.5 shrink-0 text-muted-foreground transition-transform group-open:rotate-90"
              aria-hidden="true"
            />
            {children}
          </summary>
          {/* the disclosure marker holds a column of its own in the summary
              above, so the body starts under the label rather than under the
              marker: one chevron plus the gap after it */}
          <div className="ps-[1.375rem]">{isOpen ? detail : null}</div>
        </details>
      </DataCell>
      {inOrOut}
      {fee === undefined ? null : (
        <DataCell
          numeric
          tight
          className={cn(BESIDE_TAG, FEE, "font-mono text-muted-foreground")}
        >
          {fee}
        </DataCell>
      )}
      <DataCell numeric tight className={BESIDE_TAG}>
        {age}
      </DataCell>
    </DataRow>
  );
}

/** Charged once for a transaction, which each of its records comes with. */
export function Fee({ record }: { record?: OperationRecord }) {
  const fee = record?.transaction?.fee_charged;
  return fee === undefined ? (
    // like the ones in the other columns, which are not among digits
    <span className="font-sans">
      <NoValue />
    </span>
  ) : (
    `${formatXlmDisplay(fee)} XLM`
  );
}

/**
 * A contract call reads as the call itself, the way the call tree opens on
 * the transaction page; a classic transaction reads as a sentence. The detail
 * is the only part that needs requests of its own, so they are made when the
 * reader asks for it and not before. Shared between the account page's history
 * and the contract page's invocations, since both are one transaction per row
 * either way.
 */
export function HistoryRow({
  entry,
  account,
  isOneContract,
  family,
}: RowProps) {
  const [isOpen, setIsOpen] = useState(false);
  const [wasOpen, setWasOpen] = useState(false);
  const summary = useRef<HTMLElement>(null);
  const client = useQueryClient();
  const record = entry.operations[0];
  const { op, failed } = presentEntry(entry);
  const invokes = isContractInvocation(record);
  // pointing at a row is the reader saying they might open it, and the two
  // cheap requests behind it are worth making then rather than on the click.
  // The trace is not among them: for an old transaction it pulls a whole
  // ledger from the archive, which is too much to spend on a maybe
  const warm = () => {
    const { hash, archivedIn } = entry;
    void client.prefetchQuery(txQuery(ACTIVE_NETWORK, hash, archivedIn));
    void client.prefetchQuery(txEffectsQuery(ACTIVE_NETWORK, hash, archivedIn));
    if (!invokes) {
      void client.prefetchQuery(
        txOperationsQuery(ACTIVE_NETWORK, hash, archivedIn),
      );
    }
  };

  return (
    <OpeningRow
      tag={
        <TypeTag
          op={op}
          failed={failed}
          isOneContract={isOneContract}
          family={family}
        />
      }
      inOrOut={
        account === undefined ? null : entry.isUntold && !wasOpen ? (
          <InOrOutCell className={cn(BESIDE_TAG, "stacked:hidden")}>
            <OpenToSee
              at={record.created_at ?? ""}
              onOpen={() => setIsOpen(true)}
              summary={summary}
            />
          </InOrOutCell>
        ) : (
          <InOrOut
            entry={entry}
            account={account}
            // an open row says it again below the steps
            className={cn(BESIDE_TAG, isOpen && "stacked:hidden")}
          />
        )
      }
      fee={<Fee record={record} />}
      age={<Age entry={entry} />}
      detail={<EntryDetail entry={entry} />}
      isOpen={isOpen}
      onToggle={(isOpen) => {
        setIsOpen(isOpen);
        setWasOpen(true);
      }}
      onPointerEnter={warm}
      summary={summary}
    >
      {invokes ? (
        // arguments can run on for many lines, so a closed row shows
        // their start
        <CallLine
          record={record}
          op={op}
          isOneContract={isOneContract}
          className="line-clamp-2 group-open:line-clamp-none"
        />
      ) : (
        <ActionSummary op={op} opCount={sizeOf(entry)} />
      )}
    </OpeningRow>
  );
}

/** The band above the rows while a page loads, holding the pager's own height so nothing shifts on arrival. */
export function PagerSkeleton() {
  return (
    <div className="flex h-[3.25rem] items-center gap-2" aria-hidden="true">
      <Skeleton className="h-9 w-16 rounded-lg" />
      <Skeleton className="h-9 w-10 rounded-lg" />
      <Skeleton className="h-9 w-9 rounded-lg" />
      <Skeleton className="h-9 w-10 rounded-lg" />
    </div>
  );
}
