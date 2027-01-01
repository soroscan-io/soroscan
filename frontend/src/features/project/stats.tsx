import { Stat, StatSkeleton } from "@/components/stat";
import { OnPeriodBefore } from "@/features/contracts/growth";
import { Skeleton } from "@/components/ui/skeleton";
import { ValueBar } from "@/features/entity-shell";
import { CallsStat } from "@/features/projects/calls-stat";
import { InUseSince } from "@/features/projects/in-use-since";
import { MoneyStats } from "@/features/project/money-stats";
import type { Kept } from "@/features/project/use-kept";
import type { Project } from "@/lib/labels";
import type { TotalUse } from "@/lib/projects";

const STAT = {
  calls: { index: 2 },
  contracts: {
    index: 3,
    label: "Contracts",
    hint: "Those that are known by name. There can be more of them.",
  },
  tokens: { index: 4, label: "Tokens" },
  since: {
    index: 5,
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
      `${use.called} called directly this week`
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

/** The numbers to know first about a project, as far as it has any. */
export function ProjectStats({
  contracts,
  tokens,
  kept,
  use,
  isFailed,
}: {
  contracts: number;
  tokens: Project["tokens"];
  kept: Kept;
  /** how much its contracts are used; missing while it loads */
  use?: TotalUse;
  isFailed: boolean;
}) {
  const isCounted = contracts > 0 && !isFailed;
  // nothing to read moves aside for what is still to come
  const shown = kept.isHolding ? undefined : use;
  return (
    <>
      {kept.hasMoney ? <MoneyStats kept={kept} /> : null}
      {isCounted ? <CallsStat {...STAT.calls} use={shown} /> : null}
      {contracts > 0 ? (
        <Contracts contracts={contracts} use={shown} isFailed={isFailed} />
      ) : null}
      {tokens.length > 0 && !kept.hasMoney ? <Tokens tokens={tokens} /> : null}
      {isCounted ? <InUseSince {...STAT.since} use={shown} /> : null}
    </>
  );
}

export function ProjectStatsSkeleton() {
  // which numbers a project has is not known without the list
  const label = (
    <>
      {/* for the height of its line */}
      {"\u00a0"}
      <Skeleton className="-ms-2.5 h-3.5 w-24" />
    </>
  );
  return (
    <>
      <StatSkeleton
        index={0}
        label={label}
        sub={<OnPeriodBefore period="week" />}
      />
      <StatSkeleton index={1} label={label} />
      <StatSkeleton index={2} label={label} />
      <StatSkeleton index={3} label={label} lines={0} />
    </>
  );
}
