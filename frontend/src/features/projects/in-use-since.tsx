import type { ReactNode } from "react";
import { Stat, StatSkeleton } from "@/components/stat";
import { formatMonth } from "@/lib/format";
import type { TotalUse } from "@/lib/projects";

/** Since when some contracts are used, all of them taken together. */
export function InUseSince({
  index,
  hint,
  use,
  isFailed = false,
  unused = "never called directly",
  sub,
}: {
  index: number;
  hint: string;
  /** missing while it loads */
  use?: TotalUse;
  isFailed?: boolean;
  /** what to say when no use of them is known */
  unused?: ReactNode;
  /** what else there is to say about their use */
  sub?: ReactNode;
}) {
  const name = { index, label: "In use since", hint };
  if (isFailed) {
    return <Stat {...name} value="-" sub={sub} />;
  }
  if (use === undefined) {
    return <StatSkeleton {...name} lines={0} sub={sub} />;
  }
  const { inUseSince } = use;
  return inUseSince === undefined ? (
    <Stat {...name} value="-" sub={unused} />
  ) : (
    <Stat {...name} value={formatMonth(Date.parse(inUseSince))} sub={sub} />
  );
}
