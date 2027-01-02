import { useEffect, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link, useParams } from "react-router";
import {
  ChevronLeft,
  ChevronRight,
  Clock,
  Hash,
  Link as LinkIcon,
  Lock,
  type LucideIcon,
  Maximize,
  ReceiptText,
  Tag,
} from "lucide-react";
import { Address } from "@/components/address";
import { Explanation, NotLoaded } from "@/components/explanation";
import { XlmIcon } from "@/components/icons";
import { Panel } from "@/components/panel";
import { Stat, StatRow, StatSkeleton } from "@/components/stat";
import { EntityShell, Row, ValueBar } from "@/features/entity-shell";
import { HistorySkeleton } from "@/features/history-table";
import { InvalidEntity } from "@/features/invalid-entity";
import { Transactions } from "@/features/ledger/transactions";
import { questionsAbout } from "@/lib/ai/questions";
import { count, formatMinute, formatSpan } from "@/lib/flow/text";
import {
  formatAgo,
  formatAmount,
  formatDecimalDisplay,
  formatTimestamp,
  subtractDecimalStrings,
} from "@/lib/format";
import {
  isAbsence,
  NotFoundError,
  type LedgerRecord,
} from "@/lib/horizon/client";
import { indexerAvailable } from "@/lib/indexer/client";
import { hasMarket } from "@/lib/market-queries";
import { ACTIVE_NETWORK, appPath, IS_LASTING } from "@/lib/network";
import { ledgerText } from "@/lib/page-texts";
import { ENTRIES, UNKNOWN, type Art } from "@/lib/pixel-drawings";
import { isBeforeProtocol } from "@/lib/protocol";
import {
  healthQuery,
  LEDGER_CLOSE_MS,
  ledgerQuery,
  ledgerSorobanQuery,
  oldestLedgerQuery,
} from "@/lib/queries";
import { readId } from "@/lib/search";
import { useSeo } from "@/lib/seo";
import { useKeptLedger } from "@/lib/use-kept-ledger";
import { useNow } from "@/lib/use-now";
import { cn } from "@/lib/utils";

const IS_INDEXED = indexerAvailable(ACTIVE_NETWORK);
const ART: Art = { rows: ENTRIES, className: "text-chart" };

// shared with the placeholder, so the two cannot name a number differently
const STAT = {
  transactions: {
    index: 0,
    label: "Transactions",
    hint: "Everything this ledger applied. A failed transaction changes nothing but still pays its fee, so it stays on the record.",
  },
  operations: {
    index: 1,
    label: "Operations",
    hint: "The single steps of those transactions; one can hold up to 100. Steps of failed transactions were submitted but not applied.",
  },
  calls: {
    index: 2,
    label: "Contract calls",
    hint: "Transactions that called a smart contract directly in this ledger, counted by Soroscan's own index.",
  },
  fees: {
    index: 3,
    label: "Fees",
    hint: "What all of its transactions paid together. The network keeps it, and nobody can spend it again.",
  },
};

function StepLink({
  to,
  label,
  icon: Icon,
  isOff,
}: {
  to: number;
  label: string;
  icon: LucideIcon;
  isOff: boolean;
}) {
  return (
    <Link
      to={appPath(`/ledger/${to}`)}
      aria-label={label}
      aria-disabled={isOff}
      tabIndex={isOff ? -1 : undefined}
      className={cn(
        "flex size-9 items-center justify-center rounded-lg border text-muted-foreground transition-colors hover:bg-muted hover:text-foreground",
        isOff && "pointer-events-none opacity-40",
      )}
    >
      <Icon className="size-4" aria-hidden="true" />
    </Link>
  );
}

function Neighbors({
  sequence,
  latest,
}: {
  sequence: number;
  latest?: number;
}) {
  return (
    <nav aria-label="Next to it" className="flex gap-2">
      <StepLink
        to={sequence - 1}
        label="Previous ledger"
        icon={ChevronLeft}
        isOff={sequence <= 1}
      />
      <StepLink
        to={sequence + 1}
        label="Next ledger"
        icon={ChevronRight}
        isOff={latest !== undefined && sequence >= latest}
      />
    </nav>
  );
}

function secondsBetween(
  ledger: LedgerRecord,
  prev: LedgerRecord | undefined,
): string | undefined {
  if (prev === undefined) {
    return undefined;
  }
  const seconds =
    (Date.parse(ledger.closed_at) - Date.parse(prev.closed_at)) / 1000;
  return seconds > 0 && seconds <= 60 ? seconds.toFixed(1) : undefined;
}

function ContractCalls({ sequence }: { sequence: number }) {
  const {
    data: soroban,
    isPending,
    isError,
  } = useQuery(ledgerSorobanQuery(ACTIVE_NETWORK, sequence));
  if (isPending) {
    return <StatSkeleton {...STAT.calls} />;
  }
  return (
    <Stat
      {...STAT.calls}
      value={
        soroban?.indexed ? soroban.invocations.toLocaleString("en-US") : "-"
      }
      sub={
        soroban?.indexed
          ? count(soroban.contracts, "contract")
          : isError
            ? "could not be loaded"
            : "not counted yet"
      }
    />
  );
}

function LedgerStats({
  ledger,
  prev,
}: {
  ledger: LedgerRecord;
  prev?: LedgerRecord;
}) {
  const {
    successful_transaction_count: succeeded,
    failed_transaction_count: failed,
    operation_count: applied,
    tx_set_operation_count: submitted = applied,
  } = ledger;
  const total = succeeded + failed;
  const fees =
    ledger.fees_paid ??
    subtractDecimalStrings(ledger.fee_pool ?? "", prev?.fee_pool ?? "");
  return (
    <StatRow>
      <Stat
        {...STAT.transactions}
        value={total.toLocaleString("en-US")}
        sub={
          total === 0 ? (
            "nothing happened"
          ) : failed === 0 ? (
            "all succeeded"
          ) : (
            <>
              {succeeded.toLocaleString("en-US")} succeeded,{" "}
              <span className="text-destructive">
                {failed.toLocaleString("en-US")} failed
              </span>
            </>
          )
        }
      />
      <Stat
        {...STAT.operations}
        value={applied.toLocaleString("en-US")}
        sub={
          submitted === 0
            ? undefined
            : submitted === applied
              ? "all applied"
              : `of ${submitted.toLocaleString("en-US")} submitted`
        }
      />
      {!IS_INDEXED ? null : isBeforeProtocol(20, ledger.sequence) ? (
        <Stat {...STAT.calls} value="0" sub="contracts came in 2024" />
      ) : (
        <ContractCalls sequence={ledger.sequence} />
      )}
      <Stat
        {...STAT.fees}
        hint={
          isBeforeProtocol(12, ledger.sequence)
            ? "What all of its transactions paid together. Until October 2019 the network shared it out among accounts once a week."
            : STAT.fees.hint
        }
        value={fees === undefined ? "-" : formatDecimalDisplay(fees)}
        sub="XLM collected"
      />
    </StatRow>
  );
}

function About({ ledger }: { ledger: LedgerRecord }) {
  const room = isBeforeProtocol(11, ledger.sequence)
    ? "transaction"
    : "operation";
  return (
    <Panel title="About this ledger">
      <dl className="grid lg:grid-cols-2 lg:gap-x-12">
        <Row icon={Clock} label="Closed">
          {formatTimestamp(ledger.closed_at)}
        </Row>
        <Row
          icon={Tag}
          label="Protocol"
          hint="The version of the rules the network followed."
        >
          {ledger.protocol_version}
        </Row>
        <Row
          icon={Hash}
          label="Hash"
          hint="The fingerprint of everything in this ledger."
        >
          <Address value={ledger.hash} />
        </Row>
        {ledger.prev_hash === undefined ? null : (
          <Row
            icon={LinkIcon}
            label="Previous hash"
            hint="Each ledger names the one before it, which is what makes them a chain."
          >
            <Link
              to={appPath(`/ledger/${ledger.sequence - 1}`)}
              className="font-mono text-link transition-colors hover:text-link-hover"
            >
              {ledger.prev_hash.slice(0, 4)}...{ledger.prev_hash.slice(-4)}
            </Link>
          </Row>
        )}
        {ledger.total_coins === undefined ? null : (
          <Row
            icon={XlmIcon}
            label="XLM counted"
            hint={
              hasMarket(ACTIVE_NETWORK)
                ? "Every XLM the network knows of. About 55 billion of it are gone for good: Stellar's foundation destroyed them in 2019 by locking the account that holds them."
                : "Every XLM that existed at that moment."
            }
          >
            {formatDecimalDisplay(ledger.total_coins)} XLM
          </Row>
        )}
        {ledger.fee_pool === undefined ? null : (
          <Row
            icon={ReceiptText}
            label="Fee pool"
            hint={
              isBeforeProtocol(12, ledger.sequence)
                ? "Fees and new XLM that were still to be shared out. The network did that once a week until October 2019."
                : "All fees paid up to this ledger. Nobody can spend from it."
            }
          >
            {formatDecimalDisplay(ledger.fee_pool)} XLM
          </Row>
        )}
        {ledger.base_fee_in_stroops === undefined ? null : (
          <Row
            icon={ReceiptText}
            label="Base fee"
            hint="The least each operation had to pay. 1 XLM is 10,000,000 stroops."
          >
            {ledger.base_fee_in_stroops} stroops
          </Row>
        )}
        {ledger.base_reserve_in_stroops === undefined ? null : (
          <Row
            icon={Lock}
            label="Base reserve"
            hint="What an account has to leave untouched for each thing it keeps on the network."
          >
            {formatAmount(String(ledger.base_reserve_in_stroops))} XLM
          </Row>
        )}
        {ledger.max_tx_set_size === undefined ? null : (
          <Row
            icon={Maximize}
            label="Room for"
            hint={`The most ${room}s that fit into one ledger.${
              isBeforeProtocol(20, ledger.sequence)
                ? ""
                : " Contract calls have a limit of their own."
            }`}
          >
            {count(ledger.max_tx_set_size, room)}
          </Row>
        )}
      </dl>
    </Panel>
  );
}

function LedgerSkeleton() {
  return (
    <>
      <StatRow>
        {Object.values(STAT)
          .filter((name) => IS_INDEXED || name !== STAT.calls)
          .map((name) => (
            <StatSkeleton key={name.label} {...name} />
          ))}
      </StatRow>
      <HistorySkeleton />
    </>
  );
}

function Closing({
  ledger,
  prev,
}: {
  ledger: LedgerRecord;
  prev?: LedgerRecord;
}) {
  const now = useNow();
  const seconds = secondsBetween(ledger, prev);
  return (
    <p className="text-muted-foreground">
      The network closed it {formatAgo(ledger.closed_at, now)}
      {seconds === undefined ? "" : `, ${seconds}s after the one before it`}.
    </p>
  );
}

function LedgerLink({
  sequence,
  children,
}: {
  sequence: number;
  children?: ReactNode;
}) {
  return (
    <Link
      to={appPath(`/ledger/${sequence}`)}
      className="text-link transition-colors hover:text-link-hover"
    >
      {children ?? sequence.toLocaleString("en-US")}
    </Link>
  );
}

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const NEW_LEDGERS = 12; // about a minute

function NotYet({ sequence, latest }: { sequence: number; latest: number }) {
  const wait = (sequence - latest) * LEDGER_CLOSE_MS;
  return (
    <Explanation title="This ledger does not exist yet">
      <p>
        The network is at ledger <LedgerLink sequence={latest} />. A new one
        comes about every 5 seconds, so this one is due in{" "}
        {wait < MINUTE ? "a few seconds" : `about ${formatSpan(wait)}`}.
        {wait < HOUR ? " This page opens it by itself." : null}
      </p>
    </Explanation>
  );
}

/** For a ledger that has closed, but that nobody can show yet. */
function NotWritten() {
  return (
    <Explanation title="This ledger is not in the records yet">
      <p>
        It is closed, but the public servers that Soroscan reads have not
        written it down. That takes a few seconds most of the time. This page
        opens it by itself.
      </p>
    </Explanation>
  );
}

function TooOld({ oldest }: { oldest?: LedgerRecord }) {
  return (
    <Explanation
      title="This ledger is older than the records at hand"
      next={
        oldest === undefined ? null : (
          <LedgerLink sequence={oldest.sequence}>
            Open the oldest one
          </LedgerLink>
        )
      }
    >
      <p>
        It exists, but the public servers that Soroscan reads keep only the last
        part of the history.
        {oldest === undefined
          ? null
          : ` Their oldest ledger is ${oldest.sequence.toLocaleString("en-US")}, from ${formatMinute(oldest.closed_at)}.`}
      </p>
    </Explanation>
  );
}

function Ledger({ sequence: seq }: { sequence: number }) {
  const ledger = useQuery(ledgerQuery(ACTIVE_NETWORK, String(seq)));
  useSeo({
    ...ledgerText(seq),
    noindex: ledger.isError || !IS_LASTING,
  });
  const { data: prev } = useQuery({
    ...ledgerQuery(ACTIVE_NETWORK, String(seq - 1)),
    enabled: ledger.isSuccess && seq > 1,
  });
  useKeptLedger(seq);
  const health = useQuery(healthQuery(ACTIVE_NETWORK));

  const latest = health.data?.latestLedger;
  // a number far too high is refused as if it came before the history
  const isMissing = isAbsence(ledger.error);
  const isClosed = latest !== undefined && seq <= latest;
  const oldest = useQuery({
    ...oldestLedgerQuery(ACTIVE_NETWORK),
    enabled: isMissing && isClosed,
  });
  // where the history begins is not needed to tell that of a new one
  const isNew =
    isClosed &&
    (seq > latest - NEW_LEDGERS ||
      (ledger.error instanceof NotFoundError &&
        oldest.isSuccess &&
        seq >= oldest.data.sequence));
  const { refetch } = ledger;
  useEffect(() => {
    if (isMissing && isNew) {
      void refetch(); // it can be there with every ledger that follows
    }
  }, [isMissing, isNew, latest, refetch]);

  const isLoading =
    ledger.isPending ||
    (isMissing &&
      (health.isPending || (isClosed && !isNew && oldest.isPending)));
  let body: ReactNode;
  if (isLoading) {
    body = <LedgerSkeleton />;
  } else if (ledger.isSuccess) {
    body = (
      <>
        <LedgerStats ledger={ledger.data} prev={prev} />
        <Transactions key={seq} sequence={seq} />
        <About ledger={ledger.data} />
      </>
    );
  } else if (isMissing && isNew) {
    body = <NotWritten />;
  } else if (isMissing && isClosed) {
    body = <TooOld oldest={oldest.data} />;
  } else if (latest !== undefined && !isClosed) {
    body = <NotYet sequence={seq} latest={latest} />;
  } else {
    // without the newest one it is not known on which side of the history a
    // missing ledger lies
    body = <NotLoaded what="this ledger" query={isMissing ? health : ledger} />;
  }

  return (
    <EntityShell
      title={`Ledger ${seq.toLocaleString("en-US")}`}
      art={ART}
      action={<Neighbors sequence={seq} latest={latest} />}
      about={
        ledger.isSuccess ? (
          <Closing ledger={ledger.data} prev={prev} />
        ) : isLoading ? (
          <ValueBar className="h-4 w-full max-w-72" />
        ) : null
      }
      questions={
        isMissing && !isLoading ? undefined : questionsAbout({ kind: "ledger" })
      }
    >
      {body}
    </EntityShell>
  );
}

function NoLedger() {
  useSeo({ ...ledgerText(0), noindex: true });
  return (
    <EntityShell title="Ledger 0" art={UNKNOWN}>
      <Explanation
        title="There is no ledger 0"
        next={<LedgerLink sequence={1}>Open ledger 1</LedgerLink>}
      >
        <p>Ledgers are counted from 1.</p>
      </Explanation>
    </EntityShell>
  );
}

/** The one ledger of the public network that no public record holds. */
function FirstLedger() {
  useSeo({ ...ledgerText(1), noindex: true });
  return (
    <EntityShell title="Ledger 1" art={ART} action={<Neighbors sequence={1} />}>
      <Explanation
        title="The ledger that Stellar began with"
        next={<LedgerLink sequence={2}>Open ledger 2</LedgerLink>}
      >
        <p>
          It was set up before the network ran: one account with all 100 billion
          XLM, and no transactions. The public records begin with ledger 2.
        </p>
      </Explanation>
    </EntityShell>
  );
}

export function LedgerPage() {
  const { sequence = "" } = useParams();
  if (readId(sequence)?.type !== "ledger") {
    return <InvalidEntity expected="ledger" value={sequence} />;
  }
  if (sequence === "0") {
    return <NoLedger />;
  }
  return sequence === "1" && ACTIVE_NETWORK === "mainnet" ? (
    <FirstLedger />
  ) : (
    <Ledger sequence={Number(sequence)} />
  );
}
