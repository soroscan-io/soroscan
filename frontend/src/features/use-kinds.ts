import { useMemo, useState } from "react";
import type { OpFamily } from "@/lib/activity";
import type { PresentedEntry } from "@/lib/history";
import type { OpTone } from "@/lib/op-colors";

export const FAILED = "Failed";

const NAMES: Record<OpFamily, string> = {
  transfer: "Payments",
  dex: "Trades",
  contract: "Contract calls",
  config: "Settings",
  other: "Other",
};

const familyOf = ({ op }: PresentedEntry) => NAMES[op.family];

export interface Kind {
  name: string;
  tone: OpTone;
  count: number;
}

/**
 * The kinds of transactions in a list, and the one the reader picked. Each
 * transaction is of one kind, and what failed is a kind of its own: it did
 * nothing, whatever it was meant to do.
 */
export function useKinds(
  rows: PresentedEntry[],
  {
    nameOf = familyOf,
    onPick,
  }: {
    nameOf?: (row: PresentedEntry) => string;
    onPick?: () => void;
  } = {},
) {
  const [choice, setPicked] = useState<string>();
  const kindOf = (row: PresentedEntry) => (row.failed ? FAILED : nameOf(row));
  const kinds = useMemo(() => {
    const found = new Map<string, Kind>();
    for (const row of rows) {
      const name = row.failed ? FAILED : nameOf(row);
      const kind = found.get(name) ?? {
        name,
        tone: row.failed ? "failed" : row.op.family,
        count: 0,
      };
      found.set(name, { ...kind, count: kind.count + 1 });
    }
    // failures close the row, however many there are
    return [...found.values()].toSorted(
      (a, b) =>
        Number(a.name === FAILED) - Number(b.name === FAILED) ||
        b.count - a.count,
    );
  }, [rows, nameOf]);
  // a list that changes by itself may have none of that kind any more
  const picked = kinds.find(({ name }) => name === choice)?.name;
  return {
    kinds,
    picked,
    isPicked: (row: PresentedEntry) =>
      picked === undefined || kindOf(row) === picked,
    pick: (name: string) => {
      setPicked(name === picked ? undefined : name);
      onPick?.();
    },
  };
}

export type Kinds = ReturnType<typeof useKinds>;
