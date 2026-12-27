import type { ReactNode } from "react";
import { useQuery, type UseQueryResult } from "@tanstack/react-query";
import { Check } from "lucide-react";
import { Stat, StatNote, StatRow, StatSkeleton } from "@/components/stat";
import { When } from "@/components/when";
import { useBuildProof } from "@/features/contract/use-build-proof";
import { useLatestCalls } from "@/features/contract/use-latest-calls";
import { ValueBar } from "@/features/entity-shell";
import { CallsStat } from "@/features/projects/calls-stat";
import { InUseSince } from "@/features/projects/in-use-since";
import type { ContractExecutable } from "@/lib/contract";
import { indexerAvailable, isLate } from "@/lib/indexer/client";
import { ACTIVE_NETWORK } from "@/lib/network";
import { addUp } from "@/lib/projects";
import { contractCountsQuery, type ContractCodeDetails } from "@/lib/queries";

// shared with the placeholder, so the two cannot name a number differently
const STAT = {
  change: {
    index: 0,
    label: "Code can change",
    hint: "Many contracts can replace their own code, to fix a mistake or to do something else from then on. Whether this one can is read from the code itself. Other contracts that it uses can still change.",
  },
  source: {
    index: 1,
    label: "Source code",
    hint: "Proven means that GitHub built exactly this code from source code that everybody can read, and signed a record of it. Partly proven means that the author also wrote the steps of that build, which can put in other code. Neither is a promise that the contract is safe.",
  },
  calls: { index: 2 },
  since: {
    index: 3,
    hint: "When a transaction called this contract directly for the first time.",
  },
};

const WAITING = (
  <StatNote>
    <ValueBar className="h-4 w-36 max-w-full" />
  </StatNote>
);

const LAST_CALLED = <ValueBar className="h-4 w-32 max-w-full" />;

const UNREADABLE = "its code cannot be read";

interface TrustProps {
  executable: ContractExecutable;
  code: UseQueryResult<ContractCodeDetails>;
}

function ChangeStat({ executable, code }: TrustProps) {
  const answer = (value: string, note: string) => (
    <Stat {...STAT.change} value={value} sub={<StatNote>{note}</StatNote>} />
  );
  if (executable.kind === "stellarAsset") {
    return answer("No", "only with the network");
  }
  if (executable.lender !== undefined) {
    return answer("Yes", "another contract decides");
  }
  if (code.isPending) {
    return <StatSkeleton {...STAT.change} sub={WAITING} />;
  }
  if (code.isError) {
    return answer("-", "could not be loaded");
  }
  switch (code.data.canChange) {
    case true:
      return answer("Yes", "its own code decides who may");
    case false:
      return answer("No", "not even its author can");
    default:
      return answer("-", UNREADABLE);
  }
}

function SourceStat({ executable, code }: TrustProps) {
  const notes = code.data?.notes;
  const proof = useBuildProof(executable, notes);
  const answer = (value: ReactNode, note: string) => (
    <Stat {...STAT.source} value={value} sub={<StatNote>{note}</StatNote>} />
  );
  if (executable.kind === "stellarAsset") {
    return answer("Public", "part of the network");
  }
  if (code.isError) {
    return answer("-", "could not be loaded");
  }
  if (code.data !== undefined && code.data.code === undefined) {
    return answer("-", UNREADABLE);
  }
  if (notes !== undefined && notes.repository === undefined) {
    return answer("Not named", "the code does not say where");
  }
  if (proof.isPending) {
    return <StatSkeleton {...STAT.source} sub={WAITING} />;
  }
  switch (proof.data?.kind) {
    case "built":
      return proof.data.ownSteps === undefined
        ? answer(
            <span className="flex h-[1lh] items-center gap-1.5 text-emerald-800 dark:text-emerald-400">
              <Check className="size-5 shrink-0" aria-hidden="true" />
              Proven
            </span>,
            "built by GitHub",
          )
        : answer("Partly proven", "its author wrote the build steps");
    case "none":
      return answer("Claimed", "only its author says so");
    case "unclear":
      return answer("-", "it could not be checked");
    default:
      return answer("-", "GitHub did not answer");
  }
}

function UseStats({ contractId }: { contractId: string }) {
  const counts = useQuery(contractCountsQuery(ACTIVE_NETWORK, [contractId]));
  const { query: calls } = useLatestCalls(contractId);
  const { indexed = [], indexStatus } = calls.data ?? {};
  const isCurrent = calls.isSuccess && !isLate(indexStatus);

  let use = counts.data && addUp([contractId], counts.data.contracts);
  if (use !== undefined && use.inUseSince === undefined) {
    // the calls are asked for more often, so the first one can be there already
    const first = indexed.at(-1)?.closedAt;
    use = { ...use, firstCalledAt: first, inUseSince: first };
  }
  const unused = isCurrent ? "never called directly" : "no call known so far";
  const last =
    isCurrent && indexed.length > 0 ? (
      <>
        last called <When at={indexed[0].closedAt} isShort />
      </>
    ) : null;
  return (
    <>
      <CallsStat {...STAT.calls} use={use} isFailed={counts.isError} />
      <InUseSince
        {...STAT.since}
        use={use}
        isFailed={counts.isError}
        unused={calls.isPending ? LAST_CALLED : unused}
        sub={calls.isPending ? LAST_CALLED : last}
      />
    </>
  );
}

/** Whether a contract can be trusted, and how much it is used. */
export function ContractStats({
  contractId,
  ...trust
}: TrustProps & { contractId: string }) {
  return (
    <StatRow>
      <ChangeStat {...trust} />
      <SourceStat {...trust} />
      {indexerAvailable(ACTIVE_NETWORK) ? (
        <UseStats contractId={contractId} />
      ) : null}
    </StatRow>
  );
}

export function ContractStatsSkeleton() {
  return (
    <StatRow>
      <StatSkeleton {...STAT.change} sub={WAITING} />
      <StatSkeleton {...STAT.source} sub={WAITING} />
      {indexerAvailable(ACTIVE_NETWORK) ? (
        <>
          <CallsStat {...STAT.calls} />
          <InUseSince {...STAT.since} sub={LAST_CALLED} />
        </>
      ) : null}
    </StatRow>
  );
}
