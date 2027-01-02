import type { ReactNode } from "react";
import { useQuery, type UseQueryResult } from "@tanstack/react-query";
import {
  FileCodeCorner,
  KeyRound,
  ListOrdered,
  ReceiptText,
  StickyNote,
  Wallet,
} from "lucide-react";
import { Link, useParams, useSearchParams } from "react-router";
import { Address } from "@/components/address";
import { questionsAbout } from "@/lib/ai/questions";
import { useSeo } from "@/lib/seo";
import { FunctionChip, OpTag } from "@/components/op-tag";
import { CopyButton } from "@/components/copy-button";
import { Skeleton } from "@/components/ui/skeleton";
import {
  DataCell,
  DataRow,
  DataTable,
  NoValue,
  TableSkeleton,
  type Column,
} from "@/components/data-table";
import {
  AuthTraceNote,
  CallTree,
  EventSignature,
} from "@/components/call-tree";
import { JsonTree, JsonTreeSkeleton } from "@/components/json-tree";
import { CallSignature } from "@/components/scval-view";
import { SignatureTag } from "@/components/signature-tag";
import { StepGroup } from "@/components/step-group";
import { StateChanges, StorageLifetimes } from "@/components/trace-changes";
import { ActionSummary } from "@/components/action-summary";
import { Difference, NetChanges } from "@/components/net-changes";
import { NotLoaded, PartNotLoaded } from "@/components/explanation";
import { Columns, Message, Panel } from "@/components/panel";
import { Stat, StatRow, StatSkeleton } from "@/components/stat";
import { WebsiteNotice, WithWarning } from "@/components/website";
import {
  EntityShell,
  Row,
  TabLink,
  ValueBar,
  type EntityTab,
} from "@/features/entity-shell";
import { InvalidEntity } from "@/features/invalid-entity";
import { Missing } from "@/features/missing";
import { FailureBanner, OperationOutcome } from "@/features/tx/failure";
import { PlacedTransaction } from "@/features/tx/place";
import {
  isContractInvocation,
  presentOperation,
  type PrimaryOp,
} from "@/lib/activity";
import { transactionLedgersQuery } from "@/lib/archive-queries";
import {
  formatAgo,
  formatAmount,
  formatTimestamp,
  formatXlmDisplay,
  sanitizeChainText,
  truncateMiddle,
} from "@/lib/format";
import {
  NotFoundError,
  type HorizonPage,
  type OperationRecord,
  type TxDetailRecord,
} from "@/lib/horizon/client";
import { followPath } from "@/lib/flow/link";
import { formatMinute } from "@/lib/flow/text";
import {
  indexerAvailable,
  isFromStart,
  reaches,
  signaturesAvailable,
} from "@/lib/indexer/client";
import { useLabels } from "@/lib/labels";
import { readPlace } from "@/lib/ledger-place";
import { ACTIVE_NETWORK, appPath, IS_LASTING } from "@/lib/network";
import { transactionText } from "@/lib/page-texts";
import { CHECK, CROSS, UNKNOWN, WAITING, type Art } from "@/lib/pixel-drawings";
import { isBeforeProtocol } from "@/lib/protocol";
import {
  txEffectsQuery,
  txFailureQuery,
  txOperationsQuery,
  givenSignaturesQuery,
  oldestLedgerQuery,
  txQuery,
  txDecodedXdrQuery,
  txSorobanQuery,
  type SorobanDetails,
} from "@/lib/queries";
import { reportedWebsiteIn } from "@/lib/reported-websites";
import { decodeScSymbol, decodeScVal, type ScDisplay } from "@/lib/scval";
import { addressHint, extractSignatureHints } from "@/lib/signatures";
import { isPostQuantumKind } from "@/lib/signature-kinds";
import type { TxFailure } from "@/lib/tx-failure";
import { countTraceCalls, type TraceFees } from "@/lib/tx-trace";
import { movementsIn } from "@/lib/balance-changes";
import { readId } from "@/lib/search";
import { cn } from "@/lib/utils";
import { useKeptLedger } from "@/lib/use-kept-ledger";
import { useNow } from "@/lib/use-now";

// the arguments come from the operation, the answer from the transaction meta
function FunctionCall({
  record,
  answer,
}: {
  record: OperationRecord;
  answer?: ScDisplay | null;
}) {
  const params = record.parameters ?? [];
  const name = decodeScSymbol(params[1]?.value ?? "");
  if (name === undefined) {
    return null;
  }
  const args = params.slice(2).map((param) => decodeScVal(param.value));
  return (
    <Panel
      title="Function call"
      hint="What the contract was asked to do, what it was given for that, and what it answered."
    >
      <CallSignature
        standalone
        name={name}
        args={args}
        result={answer == null || answer.type === "void" ? undefined : answer}
      />
    </Panel>
  );
}

const RESOURCE_ROWS: Array<{ key: string; label: string; bytes?: boolean }> = [
  { key: "read_entry", label: "Entries read" },
  { key: "write_entry", label: "Entries written" },
  { key: "ledger_read_byte", label: "Ledger read", bytes: true },
  { key: "ledger_write_byte", label: "Ledger written", bytes: true },
  { key: "read_key_byte", label: "Keys read", bytes: true },
  { key: "write_key_byte", label: "Keys written", bytes: true },
  { key: "read_data_byte", label: "Data read", bytes: true },
  { key: "write_data_byte", label: "Data written", bytes: true },
  { key: "read_code_byte", label: "Code read", bytes: true },
  { key: "write_code_byte", label: "Code written", bytes: true },
  { key: "cpu_insn", label: "Instructions" },
  { key: "mem_byte", label: "Memory used", bytes: true },
];

function formatNanosAsMs(raw: string): string {
  if (!/^\d+$/.test(raw)) {
    return sanitizeChainText(raw);
  }
  const hundredthsOfMs = BigInt(raw) / 10_000n;
  const whole = (hundredthsOfMs / 100n).toString();
  const fraction = (hundredthsOfMs % 100n).toString().padStart(2, "0");
  return `${formatAmount(whole, 0)}.${fraction} ms`;
}

function ResourceCell({ label, value }: { label: string; value: ReactNode }) {
  return (
    <div className="flex items-baseline justify-between gap-3">
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="font-mono">{value}</dd>
    </div>
  );
}

// the host measures what an invocation actually consumed and reports it
// through core_metrics diagnostic events; the fee split comes from the meta
function ResourcesSection({
  metrics,
  fees,
}: {
  metrics: Record<string, string>;
  fees?: TraceFees;
}) {
  const rows = RESOURCE_ROWS.filter((row) => metrics[row.key] !== undefined);
  const eventCount = metrics["emit_event"];
  const eventBytes = metrics["emit_event_byte"];
  const invokeNs = metrics["invoke_time_nsecs"];
  if (rows.length === 0 && eventCount === undefined && fees === undefined) {
    return null;
  }
  return (
    <Panel title="Resources">
      <dl className="grid grid-cols-1 gap-x-10 gap-y-1.5 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
        {rows.map((row) => (
          <ResourceCell
            key={row.key}
            label={row.label}
            value={formatAmount(metrics[row.key], 0) + (row.bytes ? " B" : "")}
          />
        ))}
        {eventCount !== undefined ? (
          <ResourceCell
            label="Events emitted"
            value={
              formatAmount(eventCount, 0) +
              (eventBytes !== undefined
                ? ` (${formatAmount(eventBytes, 0)} B)`
                : "")
            }
          />
        ) : null}
        {invokeNs !== undefined ? (
          <ResourceCell label="Invoke time" value={formatNanosAsMs(invokeNs)} />
        ) : null}
        {fees ? (
          <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1 sm:col-span-full">
            <dt className="text-muted-foreground">Resource fees</dt>
            <dd className="font-mono">
              {formatAmount(fees.nonRefundable, 0)}
              <span className="text-muted-foreground"> non-refundable + </span>
              {formatAmount(fees.refundable, 0)}
              <span className="text-muted-foreground"> refundable + </span>
              {formatAmount(fees.rent, 0)}
              <span className="text-muted-foreground"> rent stroops</span>
            </dd>
          </div>
        ) : null}
      </dl>
    </Panel>
  );
}

/**
 * Whether the operations of a transaction that was found are still to come. A
 * server that knows of none has not written them down yet.
 */
function isUnderWay({
  isPending,
  error,
}: UseQueryResult<HorizonPage<OperationRecord>>): boolean {
  return isPending || error instanceof NotFoundError;
}

const CALL_TREE = "Call tree";

function Trace({
  soroban,
  invoker,
  operations,
  invokes,
}: {
  soroban: UseQueryResult<SorobanDetails>;
  invoker: string;
  /** they tell whether this is a contract call */
  operations: UseQueryResult<HorizonPage<OperationRecord>>;
  invokes: boolean;
}) {
  if (isUnderWay(operations) || (invokes && soroban.isPending)) {
    return <TabSkeleton tab="trace" />;
  }
  if (operations.isError) {
    return (
      <PartNotLoaded what="what this transaction did" query={operations} />
    );
  }
  if (!invokes) {
    return (
      <Message>
        This transaction did not call a contract, so it has no call trace.
      </Message>
    );
  }
  if (soroban.isError) {
    return <PartNotLoaded what="the call trace" query={soroban} />;
  }
  const trace = soroban.data?.trace ?? null;
  if (trace === null) {
    return <Message>No call trace is available for this transaction.</Message>;
  }
  return (
    <>
      {trace.truncated ? (
        <Message>
          This trace is unusually large; only its first entries are shown.
        </Message>
      ) : null}
      {trace.calls.length > 0 ? (
        <Panel title={CALL_TREE}>
          {trace.source === "auth" ? <AuthTraceNote /> : null}
          <CallTree calls={trace.calls} invoker={invoker} />
        </Panel>
      ) : null}
      {trace.events.length > 0 ? (
        <Panel
          title="Events"
          hint="What contracts announced during this transaction. The public servers no longer know which call announced what."
        >
          <StepGroup>
            {trace.events.map((event, index) => (
              <span key={index}>
                {event.contract ? <Address value={event.contract} /> : null}{" "}
                <EventSignature event={event} />
              </span>
            ))}
          </StepGroup>
        </Panel>
      ) : null}
      {trace.stateChanges.length > 0 ? (
        <Panel title="State changes">
          <StateChanges changes={trace.stateChanges} />
        </Panel>
      ) : null}
      {trace.ttlExtensions.length > 0 ? (
        <Panel title="Storage lifetime">
          <StorageLifetimes extensions={trace.ttlExtensions} />
        </Panel>
      ) : null}
      <ResourcesSection metrics={trace.metrics} fees={trace.fees} />
    </>
  );
}

// a hint is the last 4 bytes of the signer's public key; matching it
// against the accounts this page already knows names the signer without
// fetching anything extra
function SignatureRows({ tx }: { tx: TxDetailRecord }) {
  const own = tx.fee_bump_transaction?.signatures ?? tx.signatures ?? [];
  const inner = tx.inner_transaction?.signatures ?? [];
  const signatures = [...own, ...inner];
  const decorated =
    tx.envelope_xdr === undefined
      ? undefined
      : extractSignatureHints(tx.envelope_xdr, own, inner);
  const signerByHint = new Map<string, string>();
  for (const account of [tx.source_account, tx.fee_account]) {
    const hint = account === undefined ? undefined : addressHint(account);
    if (hint !== undefined && account !== undefined) {
      signerByHint.set(hint, account);
    }
  }
  // with those that contracts asked for, which are not on the envelope
  const { data: given = [] } = useQuery({
    ...givenSignaturesQuery(ACTIVE_NETWORK, tx.hash, tx.envelope_xdr),
    enabled:
      tx.envelope_xdr !== undefined && signaturesAvailable(ACTIVE_NETWORK),
  });
  return (
    <Row
      icon={KeyRound}
      label="Signatures"
      hint="Who agreed to this transaction, and with which kind of signature. An account signs with Ed25519. A smart account can use another kind, such as ML-DSA, which is designed to resist quantum computers. A hint is the end of a key that belongs to none of the accounts named here."
    >
      {signatures.length + given.length === 0 ? (
        "0"
      ) : (
        <ol className="flex flex-col gap-1.5">
          {signatures.map((signature, index) => {
            const { hint, kind } = decorated?.[index] ?? {};
            const signer =
              hint === undefined ? undefined : signerByHint.get(hint);
            return (
              <li
                key={index}
                className="flex flex-wrap items-center gap-x-2 gap-y-1"
              >
                {signer !== undefined ? (
                  <Address value={signer} />
                ) : hint !== undefined ? (
                  <span className="font-mono text-muted-foreground">
                    hint {hint}
                  </span>
                ) : null}
                {kind === undefined ? null : <SignatureTag kind={kind} />}
                <bdi className="font-mono text-muted-foreground">
                  {truncateMiddle(sanitizeChainText(signature), 12)}
                </bdi>
                <CopyButton value={signature} label="Copy signature" />
              </li>
            );
          })}
          {given.map(({ signer, kind }, index) => (
            <li
              key={`given-${index}`}
              className="flex flex-wrap items-center gap-x-2 gap-y-1"
            >
              {signer === undefined ? null : <Address value={signer} />}
              <SignatureTag kind={kind} />
              {isPostQuantumKind(kind) && indexerAvailable(ACTIVE_NETWORK) ? (
                <Link
                  to={appPath("/contracts/post-quantum")}
                  className="text-link transition-colors hover:text-link-hover"
                >
                  See all post-quantum signatures
                </Link>
              ) : null}
            </li>
          ))}
        </ol>
      )}
    </Row>
  );
}

const TABS = [
  { value: "details", label: "Details" },
  { value: "trace", label: "Trace" },
  { value: "balance-changes", label: "Balance changes" },
  { value: "operations", label: "Operations" },
  { value: "xdr", label: "XDR" },
  { value: "decoded", label: "Decoded" },
];

const STROOP = "A stroop is the smallest part of an XLM.";

// shared with the placeholder, so the two cannot name a number differently
const STAT = {
  when: {
    index: 0,
    label: "When",
    hint: "When the ledger holding this transaction closed, as reported by the network.",
  },
  fee: {
    index: 1,
    label: "Fee",
    hint: `It goes into a pool that nobody can spend from, not to a miner. ${STROOP}`,
  },
  ledger: {
    index: 2,
    label: "Ledger",
    hint: "The ledger this transaction was sealed in. A ledger is Stellar's block, and what is in one stays there for good.",
  },
  operations: {
    index: 3,
    label: "Operations",
    hint: "The single steps of this transaction. Either all of them take effect, or none does.",
  },
};

function DetailsSkeleton() {
  return (
    <>
      <Panel>
        <StatRow>
          {Object.values(STAT).map((stat) => (
            <StatSkeleton key={stat.label} {...stat} />
          ))}
        </StatRow>
      </Panel>
      <Columns
        aside={
          <Panel title={ABOUT}>
            {["w-40", "w-28", "w-52"].map((width) => (
              <div key={width} className="py-2">
                <ValueBar className="w-20" />
                <ValueBar className={width} />
              </div>
            ))}
          </Panel>
        }
      >
        <Panel title={CHANGED.title}>
          <div className="flex flex-col gap-3">
            <ValueBar className="w-full max-w-[28rem]" />
            <ValueBar className="w-full max-w-[28rem]" />
          </div>
        </Panel>
      </Columns>
    </>
  );
}

function XdrSkeleton() {
  return (
    <div aria-hidden="true">
      {["h-24", "h-16", "h-32"].map((height) => (
        <div key={height} className="py-3">
          <div className="flex items-center gap-2">
            <ValueBar className="w-24" />
            <ValueBar className="w-20" />
          </div>
          <div className="mt-0.5">
            <ValueBar className="w-full max-w-[32rem]" />
          </div>
          <Skeleton className={cn("mt-1 w-full rounded-lg", height)} />
        </div>
      ))}
    </div>
  );
}

function TabSkeleton({ tab }: { tab: string }) {
  switch (tab) {
    case "trace":
      return (
        <Panel title={CALL_TREE}>
          <div className="flex flex-col gap-4 py-2">
            <ValueBar className="w-full max-w-xl" />
            <ValueBar className="w-full max-w-lg" />
          </div>
        </Panel>
      );
    case "balance-changes":
      return (
        <Panel>
          <TableSkeleton columns={BALANCE_COLUMNS} stacks />
        </Panel>
      );
    case "operations":
      return (
        <Panel>
          <TableSkeleton columns={OPERATION_COLUMNS} rows={2} stacks />
        </Panel>
      );
    case "xdr":
      return (
        <Panel>
          <XdrSkeleton />
        </Panel>
      );
    case "decoded":
      return (
        <Panel>
          <div className="rounded-lg bg-muted/60 p-3 font-mono text-xs">
            <JsonTreeSkeleton />
          </div>
        </Panel>
      );
    default:
      return <DetailsSkeleton />;
  }
}

const PENDING_TABS: EntityTab[] = TABS.map((tab) => ({
  ...tab,
  content: <TabSkeleton tab={tab.value} />,
}));

function TxStats({
  tx,
  operations,
}: {
  tx: TxDetailRecord;
  operations: OperationRecord[];
}) {
  const now = useNow();
  const kinds = [
    ...new Set(operations.map((record) => presentOperation(record).label)),
  ];
  return (
    <StatRow>
      <Stat
        {...STAT.when}
        value={formatAgo(tx.created_at, now)}
        sub={formatTimestamp(tx.created_at)}
      />
      <Stat
        {...STAT.fee}
        hint={
          isBeforeProtocol(12, tx.ledger)
            ? `It went into a pool that the network shared out among accounts once a week, not to a miner. ${STROOP}`
            : STAT.fee.hint
        }
        value={`${formatXlmDisplay(tx.fee_charged)} XLM`}
        sub={`${formatAmount(tx.fee_charged, 0)} stroops`}
      />
      <Stat
        {...STAT.ledger}
        value={
          Number.isFinite(tx.ledger) ? (
            <Link
              to={appPath(`/ledger/${tx.ledger}`)}
              className="text-link transition-colors hover:text-link-hover"
            >
              {Number(tx.ledger).toLocaleString("en-US")}
            </Link>
          ) : (
            "-"
          )
        }
        sub="cannot be undone"
      />
      <Stat
        {...STAT.operations}
        value={tx.operation_count.toLocaleString("en-US")}
        sub={
          kinds.length > 2
            ? `${kinds[0]} and ${kinds.length - 1} other kinds`
            : kinds.join(" and ")
        }
      />
    </StatRow>
  );
}

function Memo({ text }: { text: string }) {
  const website = reportedWebsiteIn(useLabels(), text);
  const shown = <bdi className="wrap-anywhere">{sanitizeChainText(text)}</bdi>;
  return website === undefined ? shown : <WithWarning>{shown}</WithWarning>;
}

const ABOUT = "About this transaction";

/** Who sent and paid for a transaction, and what else it carries. */
function About({ tx, contract }: { tx: TxDetailRecord; contract?: string }) {
  const isFeeBump =
    tx.fee_account !== undefined &&
    tx.fee_account !== "" &&
    tx.fee_account !== tx.source_account;
  return (
    <Panel title={ABOUT}>
      <dl>
        <Row
          icon={Wallet}
          label="From"
          hint="The account that made this transaction."
        >
          <Address value={tx.source_account} />
        </Row>
        {contract === undefined ? null : (
          <Row
            icon={FileCodeCorner}
            label="Interacted with"
            hint="The contract that the first operation called."
          >
            <Address value={contract} />
          </Row>
        )}
        {isFeeBump ? (
          <Row
            icon={ReceiptText}
            label="Fee paid by"
            hint="Another account paid the fee of this transaction. That is called a fee bump."
          >
            <Address value={tx.fee_account ?? ""} />
          </Row>
        ) : null}
        {tx.memo_type === "none" ? null : (
          <Row
            icon={StickyNote}
            label="Memo"
            hint="A note from the sender. Exchanges use it to see whose deposit it is. Anyone can write anything here, so do not trust it."
          >
            <Memo text={tx.memo ?? ""} />{" "}
            <span className="text-muted-foreground">
              ({sanitizeChainText(tx.memo_type)})
            </span>
          </Row>
        )}
        <Row
          icon={ReceiptText}
          label="Highest fee"
          hint={
            isBeforeProtocol(11, tx.ledger)
              ? "The most the sender was willing to pay. Back then the network always took all of it."
              : "The most the sender was willing to pay. The fee is lower when the network is not busy."
          }
        >
          <span className="font-mono">{formatXlmDisplay(tx.max_fee)} XLM</span>
        </Row>
        <Row
          icon={ListOrdered}
          label="Sequence"
          hint="The number of this transaction in the account that made it. Every number is used once, in order."
        >
          <bdi className="font-mono">
            {sanitizeChainText(tx.source_account_sequence)}
          </bdi>
        </Row>
        <SignatureRows tx={tx} />
      </dl>
    </Panel>
  );
}

const CHANGED = {
  title: "What changed",
  hint: "How much more or less every account and contract had afterwards, with all steps of the transaction added up. The fee is not part of it, and neither is what a liquidity pool gained or lost, or a token that only a contract keeps count of.",
};

function isCallOf(operations: OperationRecord[]): boolean {
  return operations.some(({ type }) => type === "invoke_host_function");
}

function WhatChanged({
  hash,
  ledger,
  isCall,
  moneyFlow,
}: {
  hash: string;
  ledger: number;
  isCall: boolean;
  /** where the money of a payment can be followed */
  moneyFlow?: string;
}) {
  const effects = useQuery(txEffectsQuery(ACTIVE_NETWORK, hash, ledger));
  return (
    <Panel
      {...CHANGED}
      action={
        moneyFlow === undefined ? null : (
          <Link
            to={appPath(moneyFlow)}
            className="touchable text-link transition-colors hover:text-link-hover"
          >
            Follow this money
          </Link>
        )
      }
    >
      {effects.isPending ? (
        <div className="flex flex-col gap-3">
          <ValueBar className="w-full max-w-[28rem]" />
          <ValueBar className="w-full max-w-[28rem]" />
        </div>
      ) : effects.isError ? (
        <PartNotLoaded what="what it changed" query={effects} />
      ) : (
        <NetChanges effects={effects.data} isCall={isCall} />
      )}
    </Panel>
  );
}

const FIRST_STEPS = 5;
const STEPS = { done: "Step by step", tried: "What it tried to do" };

/** The operations as sentences, for a transaction with more than one. */
function Steps({
  title,
  operations,
}: {
  title: string;
  operations: OperationRecord[];
}) {
  return (
    <Panel
      title={title}
      action={
        operations.length > FIRST_STEPS ? (
          <TabLink tab="operations">All {operations.length} steps</TabLink>
        ) : null
      }
    >
      <ol className="divide-y divide-border/60">
        {operations.slice(0, FIRST_STEPS).map((record) => {
          const op = presentOperation(record);
          return (
            <li
              key={record.id}
              className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2.5 first:pt-0 last:pb-0"
            >
              <OpTag family={op.family}>{op.label}</OpTag>
              <ActionSummary op={op} />
            </li>
          );
        })}
      </ol>
    </Panel>
  );
}

const OPERATION_COLUMNS: Column[] = [
  { label: "Type", tight: true },
  { label: "Operation", below: true },
];

const FAILED_OPERATION_COLUMNS: Column[] = [
  ...OPERATION_COLUMNS,
  { label: "What happened", below: true },
];

function OperationsTable({
  rows,
  failure,
}: {
  rows: Array<{ id: string; op: PrimaryOp }>;
  /** set when the transaction failed and the network's reasons are known */
  failure?: TxFailure;
}) {
  return (
    <DataTable
      columns={failure ? FAILED_OPERATION_COLUMNS : OPERATION_COLUMNS}
      stacks
    >
      {rows.map(({ id, op }, index) => (
        <DataRow key={id}>
          <DataCell tight>
            <OpTag family={op.family}>{op.label}</OpTag>
          </DataCell>
          <DataCell below>
            <ActionSummary op={op} />
          </DataCell>
          {failure ? (
            <DataCell below className="w-2/5">
              <OperationOutcome index={index} failure={failure} />
            </DataCell>
          ) : null}
        </DataRow>
      ))}
    </DataTable>
  );
}

function SourceOperation({ record }: { record?: OperationRecord }) {
  if (record === undefined) {
    return <NoValue />;
  }
  const op = presentOperation(record);
  return (
    <span className="flex min-w-0 items-center gap-2">
      <OpTag family={op.family}>{op.label}</OpTag>
      {op.detail ? <FunctionChip name={op.detail} /> : null}
    </span>
  );
}

const BALANCE_COLUMNS: Column[] = [
  { label: "Holder" },
  { label: "From operation", below: true },
  { label: "Amount", numeric: true },
];

function BalanceChanges({
  hash,
  ledger,
  operations,
}: {
  hash: string;
  ledger: number;
  operations: OperationRecord[];
}) {
  const effects = useQuery(txEffectsQuery(ACTIVE_NETWORK, hash, ledger));
  if (effects.isPending) {
    return <TabSkeleton tab="balance-changes" />;
  }
  if (effects.isError) {
    return <PartNotLoaded what="the balance changes" query={effects} />;
  }
  const causedBy = new Map(operations.map((record) => [record.id, record]));
  const movements = movementsIn(effects.data);
  if (movements.length === 0) {
    return (
      <Message>No balance changes were recorded for this transaction.</Message>
    );
  }
  return (
    <>
      <Panel title="Net change">
        <NetChanges effects={effects.data} isCall={isCallOf(operations)} />
      </Panel>
      <Panel title="Every change">
        <DataTable columns={BALANCE_COLUMNS} stacks>
          {movements.map((movement, index) => (
            <DataRow key={index}>
              <DataCell>
                <Address value={movement.holder} />
              </DataCell>
              <DataCell below>
                <SourceOperation
                  record={causedBy.get(movement.operationId ?? "")}
                />
              </DataCell>
              <DataCell numeric>
                <Difference
                  change={{
                    ...movement,
                    amount: formatAmount(String(movement.stroops)),
                  }}
                />
              </DataCell>
            </DataRow>
          ))}
        </DataTable>
      </Panel>
    </>
  );
}

// the lab keeps its whole ui state in one query parameter and reads that
// parameter straight off the raw url, so nothing here is percent-encoded.
// its own escape character is a slash, which base64 also uses, so every
// slash in a blob has to be doubled or the value ends short
function labViewerUrl(value: string, type: string): string {
  return `https://lab.stellar.org/xdr/view?$=xdr$blob=${value.replaceAll("/", "//")}&type=${type};;`;
}

// provider data is untrusted; anything that is not plain base64 stays out
// of the raw url entirely
const BASE64_SHAPE = /^[A-Za-z0-9+/]+={0,2}$/;

function XdrBlob({
  label,
  value,
  type,
  description,
}: {
  label: string;
  value?: string;
  type: string;
  description: string;
}) {
  if (value === undefined || value === "") {
    return null;
  }
  return (
    <div className="py-3">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <span className="font-medium text-foreground/80">{label}</span>
        <CopyButton value={value} label={`Copy ${label}`} />
        <span className="text-muted-foreground">
          {Math.floor((value.length * 3) / 4).toLocaleString("en-US")} bytes
        </span>
        {BASE64_SHAPE.test(value) ? (
          <a
            href={labViewerUrl(value, type)}
            target="_blank"
            rel="noopener noreferrer"
            className="ms-auto text-muted-foreground underline underline-offset-4 hover:text-foreground"
          >
            Decode in Stellar Lab
          </a>
        ) : null}
      </div>
      <p className="mt-0.5 text-muted-foreground">{description}</p>
      <pre className="mt-1 max-h-48 overflow-y-auto whitespace-pre-wrap break-all rounded-lg bg-muted/60 p-3 font-mono text-muted-foreground">
        {sanitizeChainText(value)}
      </pre>
    </div>
  );
}

// the raw tab hands the blob to a decoder elsewhere; this one answers
// the same question in place, using the sdk's own json walker so 64-bit
// fields arrive as strings rather than rounded numbers
function DecodedSection({
  label,
  description,
  value,
}: {
  label: string;
  description: string;
  value: unknown;
}) {
  if (value === undefined) {
    return null;
  }
  return (
    <details className="border-b border-border/50 py-3 last:border-b-0" open>
      <summary className="cursor-pointer list-none">
        <span className="font-medium text-foreground/80">{label}</span>
        <p className="mt-0.5 text-muted-foreground">{description}</p>
      </summary>
      <div className="mt-2 overflow-x-auto rounded-lg bg-muted/60 p-3 font-mono text-xs">
        <JsonTree value={value} />
      </div>
    </details>
  );
}

function DecodedPanel({ tx }: { tx: TxDetailRecord }) {
  const decoded = useQuery(
    txDecodedXdrQuery(ACTIVE_NETWORK, tx.hash, {
      envelope: tx.envelope_xdr,
      result: tx.result_xdr,
      feeMeta: tx.fee_meta_xdr,
    }),
  );
  if (decoded.isPending) {
    return <TabSkeleton tab="decoded" />;
  }
  if (decoded.isError) {
    return <Message>Could not decode this transaction&apos;s XDR.</Message>;
  }
  const nothing =
    decoded.data.envelope === undefined &&
    decoded.data.result === undefined &&
    decoded.data.feeMeta === undefined;
  if (nothing) {
    return (
      <Message>
        The public servers sent no XDR of this transaction to decode.
      </Message>
    );
  }
  return (
    <Panel>
      <p className="pb-2 text-muted-foreground">
        The same blobs as the XDR tab, decoded into the structure the network
        stores. Numbers wider than 53 bits stay strings so none of them is
        rounded on the way here.
      </p>
      <DecodedSection
        label="Envelope"
        description="The signed transaction as submitted: source, operations, and signatures."
        value={decoded.data.envelope}
      />
      <DecodedSection
        label="Result"
        description="What the network decided: the outcome code per operation and the fee charged."
        value={decoded.data.result}
      />
      <DecodedSection
        label="Fee meta"
        description="The ledger entries the fee payment itself changed."
        value={decoded.data.feeMeta}
      />
    </Panel>
  );
}

function XdrPanel({ tx }: { tx: TxDetailRecord }) {
  return (
    <Panel>
      <p className="pb-2 text-muted-foreground">
        XDR is the binary format the network itself stores, shown here
        base64-encoded exactly as the public server sent it.
      </p>
      <XdrBlob
        label="Envelope"
        value={tx.envelope_xdr}
        type="TransactionEnvelope"
        description="The signed transaction as submitted: source, operations, and signatures."
      />
      <XdrBlob
        label="Result"
        value={tx.result_xdr}
        type="TransactionResult"
        description="What the network decided: the outcome code per operation and the fee charged."
      />
      <XdrBlob
        label="Fee meta"
        value={tx.fee_meta_xdr}
        type="LedgerEntryChanges"
        description="The ledger entries the fee payment itself changed."
      />
    </Panel>
  );
}

/** The tables a tab holds, once they are in. */
function OperationsPanel({
  operations,
  failure,
}: {
  operations: UseQueryResult<HorizonPage<OperationRecord>>;
  failure?: TxFailure;
}) {
  if (isUnderWay(operations)) {
    return <TabSkeleton tab="operations" />;
  }
  if (!operations.isSuccess) {
    return <PartNotLoaded what="the operations" query={operations} />;
  }
  return (
    <Panel>
      <OperationsTable
        failure={failure}
        rows={operations.data._embedded.records.map((record) => ({
          id: record.id,
          op: presentOperation(record),
        }))}
      />
    </Panel>
  );
}

/**
 * As many lines as most sentences take at each width, so that nothing below
 * drops once the real one arrives.
 */
function SentenceSkeleton() {
  return (
    <div className="flex flex-col gap-1">
      <ValueBar className="w-full max-w-[26rem]" />
      <div className="lg:hidden">
        <ValueBar className="w-3/5 max-w-[18rem]" />
      </div>
      <div className="sm:hidden">
        <ValueBar className="w-2/5" />
      </div>
    </div>
  );
}

const SUCCEEDED: Art = {
  rows: CHECK,
  className: "text-emerald-600 dark:text-emerald-400",
};
const FAILED: Art = { rows: CROSS, className: "text-destructive" };
const PENDING: Art = { rows: WAITING, className: "text-muted-foreground" };

function NoTransaction({ hash }: { hash: string }) {
  const { data: oldest, isPending } = useQuery(
    oldestLedgerQuery(ACTIVE_NETWORK),
  );
  const { data: index } = useQuery(
    transactionLedgersQuery(ACTIVE_NETWORK, hash),
  );
  // the index and Horizon leave out nothing when one begins where the other ends
  const isInNoLedger =
    index != null &&
    isFromStart(index) &&
    (isPending || (oldest !== undefined && reaches(index, oldest.sequence)));
  return (
    <Missing
      found={{ type: "tx", value: hash }}
      title="This transaction cannot be found"
    >
      <p>There are {isInNoLedger ? "two" : "three"} ways this can happen:</p>
      <ul className="flex list-disc flex-col gap-1.5 ps-5">
        <li>
          It was sent just now. This page looks for it again every 10 seconds.
        </li>
        <li>
          The network refused it. Then it changed nothing and left no trace.
        </li>
        {isInNoLedger ? null : (
          <li>
            It is older than the records that Soroscan can reach
            {oldest === undefined
              ? ""
              : `, which begin on ${formatMinute(oldest.closed_at)}`}
            .
          </li>
        )}
      </ul>
    </Missing>
  );
}

function Transaction({ hash, ledger }: { hash: string; ledger?: number }) {
  const tx = useQuery(txQuery(ACTIVE_NETWORK, hash, ledger));
  useKeptLedger(tx.data?.ledger);
  const isMissing = tx.error instanceof NotFoundError;
  const website = reportedWebsiteIn(useLabels(), tx.data?.memo ?? "");
  useSeo({
    ...transactionText(hash),
    noindex: isMissing || !IS_LASTING,
  });
  // asked for at the same time, as they tell what the transaction did
  const operations = useQuery({
    ...txOperationsQuery(ACTIVE_NETWORK, hash, ledger),
    enabled: !tx.isError,
  });
  const records = operations.data?._embedded.records ?? [];
  const firstRecord = tx.isSuccess ? records.at(0) : undefined;
  const invokes =
    firstRecord !== undefined && isContractInvocation(firstRecord);
  const failure = useQuery({
    ...txFailureQuery(ACTIVE_NETWORK, hash, tx.data?.result_xdr ?? ""),
    enabled: tx.data?.successful === false && tx.data.result_xdr !== undefined,
  });
  const soroban = useQuery({
    ...txSorobanQuery(ACTIVE_NETWORK, hash, {
      envelopeXdr: tx.data?.envelope_xdr,
      ledger: tx.data?.ledger,
    }),
    // a refused upload or deployment has its reason in there too, and it is
    // no invocation
    enabled:
      invokes || failure.data?.operations[0]?.type === "invoke_host_function",
  });

  const traceCount =
    soroban.isSuccess && soroban.data.trace !== null
      ? countTraceCalls(soroban.data.trace.calls)
      : 0;
  const primaryOp = firstRecord && presentOperation(firstRecord);

  let title = "Transaction";
  let art = PENDING;
  let tabs: EntityTab[] | undefined;
  let message: ReactNode;
  if (tx.isPending) {
    tabs = PENDING_TABS;
  } else if (tx.isSuccess) {
    const { successful, source_account: source } = tx.data;
    title = successful ? "Transaction succeeded" : "Transaction failed";
    art = successful ? SUCCEEDED : FAILED;
    const contents: Record<string, ReactNode> = {
      details: (
        <>
          {successful ? null : (
            <FailureBanner tx={tx.data} failure={failure} soroban={soroban} />
          )}
          <Panel>
            <TxStats tx={tx.data} operations={records} />
          </Panel>
          <Columns
            aside={
              <About
                tx={tx.data}
                contract={invokes ? primaryOp?.to : undefined}
              />
            }
          >
            {successful ? (
              <WhatChanged
                hash={hash}
                ledger={tx.data.ledger}
                isCall={operations.isError || isCallOf(records)}
                moneyFlow={
                  firstRecord && !tx.data.is_archived
                    ? followPath(firstRecord)
                    : undefined
                }
              />
            ) : null}
            {invokes ? (
              <FunctionCall
                record={firstRecord}
                answer={successful ? soroban.data?.returnValue : undefined}
              />
            ) : null}
            {operations.isError && !isUnderWay(operations) ? (
              <Panel title={successful ? STEPS.done : STEPS.tried}>
                <PartNotLoaded
                  what="what this transaction did"
                  query={operations}
                />
              </Panel>
            ) : null}
            {records.length > 1 ||
            (records.length > 0 && !successful && !invokes) ? (
              <Steps
                title={successful ? STEPS.done : STEPS.tried}
                operations={records}
              />
            ) : null}
          </Columns>
        </>
      ),
      trace: (
        <Trace
          soroban={soroban}
          invoker={source}
          operations={operations}
          invokes={invokes}
        />
      ),
      "balance-changes": (
        <BalanceChanges
          hash={hash}
          ledger={tx.data.ledger}
          operations={records}
        />
      ),
      operations: (
        <OperationsPanel
          operations={operations}
          failure={failure.data ?? undefined}
        />
      ),
      xdr: <XdrPanel tx={tx.data} />,
      decoded: <DecodedPanel tx={tx.data} />,
    };
    // whether a transaction has a trace is only known once its operations
    // arrive, and a tab that appears then would shuffle the strip
    const counts: Record<string, number> = {
      trace: traceCount,
      operations: tx.data.operation_count,
    };
    tabs = TABS.map(({ value, label }) => ({
      value,
      label: (
        <>
          {label}
          {counts[value] > 0 ? (
            <span className="text-xs">{counts[value]}</span>
          ) : null}
        </>
      ),
      content: contents[value],
    }));
  } else if (isMissing) {
    art = UNKNOWN;
    message = <NoTransaction hash={hash} />;
  } else {
    message = <NotLoaded what="this transaction" query={tx} />;
  }

  const isWaiting = tx.isPending || (tx.isSuccess && isUnderWay(operations));
  return (
    <EntityShell
      title={title}
      art={art}
      about={
        <div className="md:text-lg">
          {primaryOp !== undefined ? (
            <ActionSummary op={primaryOp} opCount={tx.data?.operation_count} />
          ) : isWaiting ? (
            <SentenceSkeleton />
          ) : null}
        </div>
      }
      identifier={
        <Address value={hash} full byKind className="text-muted-foreground" />
      }
      notice={
        website && <WebsiteNotice website={website} whose="in the memo" />
      }
      questions={
        isMissing
          ? undefined
          : tx.isPending
            ? []
            : questionsAbout({
                kind: "tx",
                isFailed: tx.data?.successful === false,
              })
      }
      tabs={tabs}
    >
      {message}
    </EntityShell>
  );
}

/** What stands there before it is even known which transaction it is. */
function Unnamed() {
  return (
    <EntityShell
      title="Transaction"
      art={PENDING}
      about={
        <div className="md:text-lg">
          <SentenceSkeleton />
        </div>
      }
      identifier={
        <div>
          <ValueBar className="w-full max-w-[40rem]" />
          <div className="sm:hidden">
            <ValueBar className="w-4/5" />
          </div>
        </div>
      }
      questions={[]}
      tabs={PENDING_TABS}
    />
  );
}

export function TxPage() {
  const { hash = "" } = useParams();
  const [params] = useSearchParams();
  const place = readId(params.get("ledger") ?? "");
  const where = readPlace(hash);
  if (where !== undefined && indexerAvailable(ACTIVE_NETWORK)) {
    return (
      <PlacedTransaction key={hash} where={where}>
        <Unnamed />
      </PlacedTransaction>
    );
  }
  return readId(hash)?.type === "tx" ? (
    <Transaction
      key={hash}
      hash={hash}
      ledger={place?.type === "ledger" ? Number(place.value) : undefined}
    />
  ) : (
    <InvalidEntity expected="tx" value={hash} />
  );
}
