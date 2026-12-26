import { useQuery } from "@tanstack/react-query";
import { Stat, StatRow, StatSkeleton } from "@/components/stat";
import { UntrustedText } from "@/components/untrusted-text";
import { When } from "@/components/when";
import { TabLink } from "@/features/entity-shell";
import { useLatestCalls } from "@/features/contract/use-latest-calls";
import { chainNow } from "@/lib/clock";
import { contractLife } from "@/lib/contract-life";
import { count, formatSpan } from "@/lib/flow/text";
import { indexerAvailable, isLate } from "@/lib/indexer/client";
import { ACTIVE_NETWORK } from "@/lib/network";
import {
  healthQuery,
  type ContractCodeDetails,
  type ContractInstanceDetails,
} from "@/lib/queries";

// shared with the placeholder, so the two cannot name a number differently
const STAT = {
  last: {
    index: 0,
    label: "Last called",
    hint: "When a transaction called this contract directly for the last time. Calls that came from other contracts are not in it.",
  },
  latest: {
    index: 1,
    label: "Latest calls",
    hint: "How long its newest calls took to come in, which shows how busy it is.",
  },
  functions: {
    index: 2,
    label: "Functions",
    hint: "What others can ask this contract to do.",
  },
  life: {
    index: 3,
    label: "Stays active for",
    hint: "A contract pays to be kept ready. When that runs out it is archived, not gone: it can be brought back, and anybody can pay to keep it for longer.",
  },
};

function CallStats({ contractId }: { contractId: string }) {
  const { query } = useLatestCalls(contractId);
  if (!indexerAvailable(ACTIVE_NETWORK)) {
    return null;
  }
  if (query.isPending) {
    return (
      <>
        <StatSkeleton {...STAT.last} />
        <StatSkeleton {...STAT.latest} />
      </>
    );
  }
  if (query.isError) {
    return (
      <>
        <Stat {...STAT.last} value="-" sub="could not be loaded" />
        <Stat {...STAT.latest} value="-" />
      </>
    );
  }
  const { indexed, nextCursor, indexStatus } = query.data;
  const [newest, oldest] = [indexed.at(0), indexed.at(-1)];
  if (newest === undefined || oldest === undefined) {
    const sub = isLate(indexStatus) ? "none known so far" : "never directly";
    return (
      <>
        <Stat {...STAT.last} value="-" sub={sub} />
        <Stat {...STAT.latest} value="0" />
      </>
    );
  }
  const span = formatSpan(chainNow() - Date.parse(oldest.closedAt));
  return (
    <>
      <Stat
        {...STAT.last}
        value={<When at={newest.closedAt} />}
        sub={<UntrustedText value={newest.functionName} maxLength={32} />}
      />
      <Stat
        {...STAT.latest}
        value={count(indexed.length, "call")}
        sub={
          nextCursor !== undefined
            ? `in the last ${span}`
            : isLate(indexStatus)
              ? "known so far"
              : "in its whole history"
        }
      />
    </>
  );
}

function LifeStat({ liveUntil }: { liveUntil: number }) {
  // one answer is enough, a contract is kept for weeks
  const health = useQuery({
    ...healthQuery(ACTIVE_NETWORK),
    refetchInterval: false,
  });
  if (health.isPending) {
    return <StatSkeleton {...STAT.life} />;
  }
  if (health.isError) {
    return <Stat {...STAT.life} value="-" sub="could not be loaded" />;
  }
  const left = contractLife(liveUntil, health.data.latestLedger);
  return left === null ? (
    <Stat
      {...STAT.life}
      label="State"
      value="Archived"
      sub="until it is brought back"
    />
  ) : (
    <Stat
      {...STAT.life}
      value={`~${formatSpan(left)}`}
      sub="unless somebody pays for more"
    />
  );
}

/** The numbers to know first about a contract. */
export function ContractStats({
  contractId,
  data: { instance, liveUntilLedgerSeq },
  code,
}: {
  contractId: string;
  data: ContractInstanceDetails;
  code?: ContractCodeDetails;
}) {
  const functions = code?.interface?.functions;
  return (
    <StatRow>
      <CallStats contractId={contractId} />
      {instance?.executable.kind === "stellarAsset" ? (
        <Stat
          {...STAT.functions}
          value="Standard"
          sub="the same for every token"
        />
      ) : functions === undefined ? null : (
        <Stat
          {...STAT.functions}
          value={functions.length}
          sub={<TabLink tab="interface">See all of them</TabLink>}
        />
      )}
      {liveUntilLedgerSeq === undefined ? null : (
        <LifeStat liveUntil={liveUntilLedgerSeq} />
      )}
    </StatRow>
  );
}

export function ContractStatsSkeleton() {
  return (
    <StatRow>
      {Object.values(STAT).map((name) => (
        <StatSkeleton key={name.label} {...name} />
      ))}
    </StatRow>
  );
}
