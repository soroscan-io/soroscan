import { truncateMiddle } from "@/lib/format";

/**
 * Accounts that read the same as another one once their address is
 * shortened, each with the account it resembles. That is never chance:
 * scammers make such addresses and send dust from them, so that people later
 * copy the wrong one from their history. The account that moved the most
 * money is taken for the original.
 */
export function lookAlikesIn(
  moved: Array<{ address: string; total: bigint }>,
): Map<string, string> {
  const originals = new Map<string, string>();
  const lookAlikes = new Map<string, string>();
  const largestFirst = moved.toSorted((a, b) =>
    a.total === b.total ? 0 : a.total > b.total ? -1 : 1,
  );
  for (const { address } of largestFirst) {
    const short = truncateMiddle(address);
    const original = originals.get(short);
    if (original === undefined) {
      originals.set(short, address);
    } else if (original !== address) {
      lookAlikes.set(address, original);
    }
  }
  return lookAlikes;
}
