import type {
  LedgerEntryChange,
  LedgerEntryData,
  PoolId,
} from "@stellar/stellar-sdk/xdr";
import { UnreadableLedgerError } from "@/lib/archive/applied";
import { amountText, assetText } from "@/lib/archive/values";

/** One thing the ledger keeps, before and after an operation. */
interface EntryChange {
  /** missing for what is new */
  before?: LedgerEntryData;
  /** missing for what is gone */
  after?: LedgerEntryData;
}

/** Reads the pairs in which a ledger writes what was and what came of it. */
export function entryChanges(changes: LedgerEntryChange[]): EntryChange[] {
  const found: EntryChange[] = [];
  let before: LedgerEntryData | undefined;
  for (const change of changes) {
    switch (change.type) {
      case "ledgerEntryState":
        before = change.state.data;
        break;
      case "ledgerEntryRestored":
        before = change.restored.data;
        break;
      case "ledgerEntryCreated":
        found.push({ after: change.created.data });
        break;
      case "ledgerEntryUpdated":
        found.push({ before, after: change.updated.data });
        break;
      case "ledgerEntryRemoved":
        found.push({ before });
        break;
    }
  }
  return found;
}

function poolIn(entry: LedgerEntryData | undefined, id: PoolId) {
  return entry?.type === "liquidityPool" &&
    entry.liquidityPool.liquidityPoolId.equals(id)
    ? entry.liquidityPool.body.constantProduct
    : undefined;
}

/**
 * What an operation put into a pool, or with a sign of -1 what it took out,
 * told by what the pool had before and has now.
 */
export function reservesMoved(
  changes: LedgerEntryChange[],
  id: PoolId,
  sign: 1n | -1n,
): Array<{ asset: string; amount: string }> {
  for (const change of entryChanges(changes)) {
    const before = poolIn(change.before, id);
    const after = poolIn(change.after, id);
    const params = (after ?? before)?.params;
    if (params !== undefined) {
      const a = (after?.reserveA ?? 0n) - (before?.reserveA ?? 0n);
      const b = (after?.reserveB ?? 0n) - (before?.reserveB ?? 0n);
      return [
        { asset: assetText(params.assetA), amount: amountText(sign * a) },
        { asset: assetText(params.assetB), amount: amountText(sign * b) },
      ];
    }
  }
  throw new UnreadableLedgerError("a pool was used and did not change");
}
