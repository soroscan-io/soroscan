import type { OpFamily } from "@/lib/activity";
import type { PresentedEntry } from "@/lib/history";

// the hues of the kinds of transactions, for the functions called the most
const HUES: OpFamily[] = ["contract", "transfer", "dex"];

/**
 * The calls of one contract are all of the same kind, so what tells them
 * apart is the function: it takes the place of the kind, in name and color.
 */
export function byFunction(calls: PresentedEntry[]): PresentedEntry[] {
  const counts = new Map<string, number>();
  for (const { op } of calls) {
    const name = op.detail ?? op.label;
    counts.set(name, (counts.get(name) ?? 0) + 1);
  }
  const ranking = [...counts]
    .toSorted(([, left], [, right]) => right - left)
    .map(([name]) => name);
  return calls.map((call) => {
    const label = call.op.detail ?? call.op.label;
    const family = HUES[ranking.indexOf(label)] ?? "other";
    return { ...call, op: { ...call.op, label, family } };
  });
}
