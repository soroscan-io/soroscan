import { Stat, StatSkeleton } from "@/components/stat";
import { ValueBar } from "@/features/entity-shell";
import { CallsStat } from "@/features/projects/calls-stat";
import { formatMonth } from "@/lib/format";
import type { Project } from "@/lib/labels";
import type { TotalUse } from "@/lib/projects";

const STAT = {
  calls: { index: 0 },
  contracts: {
    index: 1,
    label: "Contracts",
    hint: "Those that are known by name. There can be more of them.",
  },
  tokens: { index: 2, label: "Tokens" },
  since: {
    index: 3,
    label: "In use since",
    hint: "When a transaction called one of its contracts directly for the first time.",
  },
};

const FEW_TOKENS = 3;

function Contracts({
  contracts,
  use,
  isFailed,
}: {
  contracts: number;
  use?: TotalUse;
  isFailed: boolean;
}) {
  const called =
    use === undefined ? (
      <ValueBar className="h-4 w-32 max-w-full" />
    ) : (
      `${use.called} called this week`
    );
  return (
    <Stat
      {...STAT.contracts}
      value={contracts}
      sub={isFailed ? undefined : called}
    />
  );
}

/** The only token by its name, and several by how many they are. */
function Tokens({ tokens }: Pick<Project, "tokens">) {
  const codes = tokens.map(({ code }) => code);
  const rest = tokens.length - FEW_TOKENS;
  return tokens.length === 1 ? (
    <Stat {...STAT.tokens} value={codes[0]} />
  ) : (
    <Stat
      {...STAT.tokens}
      value={tokens.length}
      sub={
        codes.slice(0, FEW_TOKENS).join(", ") +
        (rest > 0 ? ` and ${rest} more` : "")
      }
    />
  );
}

function InUseSince({ use }: { use?: TotalUse }) {
  if (use === undefined) {
    return <StatSkeleton {...STAT.since} lines={0} />;
  }
  const { inUseSince } = use;
  return inUseSince === undefined ? (
    <Stat {...STAT.since} value="-" sub="never called directly" />
  ) : (
    <Stat {...STAT.since} value={formatMonth(Date.parse(inUseSince))} />
  );
}

/** The numbers to know first about a project, as far as it has any. */
export function ProjectStats({
  contracts,
  tokens,
  use,
  isFailed,
}: {
  contracts: number;
  tokens: Project["tokens"];
  /** how much its contracts are used; missing while it loads */
  use?: TotalUse;
  isFailed: boolean;
}) {
  const isCounted = contracts > 0 && !isFailed;
  return (
    <>
      {isCounted ? <CallsStat {...STAT.calls} use={use} /> : null}
      {contracts > 0 ? (
        <Contracts contracts={contracts} use={use} isFailed={isFailed} />
      ) : null}
      {tokens.length > 0 ? <Tokens tokens={tokens} /> : null}
      {isCounted ? <InUseSince use={use} /> : null}
    </>
  );
}

export function ProjectStatsSkeleton() {
  return (
    <>
      <CallsStat {...STAT.calls} />
      <StatSkeleton {...STAT.contracts} />
      <StatSkeleton {...STAT.tokens} />
      <InUseSince />
    </>
  );
}
