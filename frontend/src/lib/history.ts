import { presentOperation, type PrimaryOp } from "@/lib/activity";
import type { Movement } from "@/lib/balance-changes";
import type { OperationRecord } from "@/lib/horizon/client";

/** Rows on one page of an account's history. */
export const HISTORY_PAGE = 20;

/** How many of an account's newest operations its page shows at a glance. */
export const GLANCE = 100;

/** The operations of one transaction, in the order they were applied. */
export interface HistoryEntry {
  hash: string;
  /** the paging token of the last operation in the group, for the next page */
  lastToken: string;
  operations: OperationRecord[];
  /** more of its operations may be on the page before or after this one */
  isCut?: boolean;
  /** how many it has, where these are only the ones of an account */
  size?: number;
  /** what it moved for that account, where these do not tell all of it */
  moved?: Movement[];
  /** nothing at hand tells what it moved, so its row has to be opened */
  isUntold?: boolean;
  /** its ledger, when nothing but the archive has it any longer */
  archivedIn?: number;
}

/** Whether it can stand in a link or in the path of a request. */
export function isHash(text: string): boolean {
  return /^[0-9a-f]{64}$/.test(text);
}

/** Ids are whole numbers that grow with time, too large for a number. */
function isBefore({ id: a }: OperationRecord, { id: b }: OperationRecord) {
  return a.length === b.length ? a < b : a.length < b.length;
}

function isWhole({ operations }: HistoryEntry): boolean {
  const all = operations[0].transaction?.operation_count;
  return all === undefined || operations.length >= all;
}

/**
 * Groups operations by the transaction they came from. Horizon returns them
 * by time, in one direction or the other, and those of one transaction are
 * adjacent then, so a run of the same hash is one transaction. A
 * transaction can still straddle a page boundary: the tail of it opens the
 * next page as its own entry, which is the honest thing to show, since the
 * page really does start in the middle of it.
 */
export function groupByTransaction(records: OperationRecord[]): HistoryEntry[] {
  const entries: HistoryEntry[] = [];
  for (const record of records) {
    // whatever else a provider sends in its place is not worth a row
    if (!isHash(record.transaction_hash)) {
      continue;
    }
    const current = entries[entries.length - 1];
    if (current !== undefined && current.hash === record.transaction_hash) {
      if (isBefore(record, current.operations[0])) {
        current.operations.unshift(record);
      } else {
        current.operations.push(record);
      }
      current.lastToken = record.paging_token;
      continue;
    }
    entries.push({
      hash: record.transaction_hash,
      lastToken: record.paging_token,
      operations: [record],
    });
  }
  return entries.map((entry, index) =>
    (index === 0 || index === entries.length - 1) && !isWhole(entry)
      ? { ...entry, isCut: true }
      : entry,
  );
}

/** A transaction the way a list shows it, by the first thing it did. */
export interface PresentedEntry {
  entry: HistoryEntry;
  op: PrimaryOp;
  failed: boolean;
}

/** How many operations a row stands for, also when a page holds fewer. */
export function sizeOf({ operations, isCut, size }: HistoryEntry): number {
  const all = isCut ? operations[0].transaction?.operation_count : size;
  return all ?? operations.length;
}

export function presentEntry(entry: HistoryEntry): PresentedEntry {
  const [first] = entry.operations;
  return {
    entry,
    op: presentOperation(first),
    // only an explicit false is a failure: horizon omits the flag on some
    // op shapes, and an unknown outcome must not be branded as one
    failed:
      first.transaction_successful === false ||
      first.transaction?.successful === false,
  };
}

function groupBy(
  rows: PresentedEntry[],
  nameOf: (op: PrimaryOp) => string,
): PresentedEntry[][] {
  const groups = new Map<string, PresentedEntry[]>();
  for (const row of rows) {
    const name = nameOf(row.op);
    groups.set(name, [...(groups.get(name) ?? []), row]);
  }
  return [...groups.values()].toSorted((a, b) => b.length - a.length);
}

/** The same transactions kind by kind, with the failed ones last in each. */
export function byKind(rows: PresentedEntry[]): PresentedEntry[] {
  return groupBy(rows, ({ label }) => label).flatMap((kind) =>
    kind.toSorted((a, b) => Number(a.failed) - Number(b.failed)),
  );
}

/**
 * A few transactions as different from each other as possible: one of each
 * kind, then a second one of each. Where all are contract calls, the functions
 * they called are the kinds.
 */
export function mixOf(rows: PresentedEntry[], most: number): PresentedEntry[] {
  const kinds = groupBy(rows, ({ label }) => label);
  const groups =
    kinds.length > 1
      ? kinds
      : groupBy(rows, ({ label, detail }) => detail ?? label);
  const longest = groups[0]?.length ?? 0;
  return Array.from({ length: longest }, (_, place) =>
    groups.flatMap((group) => group.slice(place, place + 1)),
  )
    .flat()
    .slice(0, most);
}
