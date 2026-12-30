import {
  groupByTransaction,
  HISTORY_PAGE,
  type HistoryEntry,
} from "@/lib/history";
import type { OperationRecord } from "@/lib/horizon/client";
import type {
  PastTransaction,
  PastTransactionsPage,
  PastTransactionsQuery,
} from "@/lib/indexer/client";
import {
  isOlder,
  isToken,
  placeOfToken,
  placeText,
  readPlace,
  tokenOfPlace,
  type LedgerPlace,
} from "@/lib/ledger-place";

/** Where a page of an account's history begins; without either at the top. */
export interface HistoryStart {
  /** all of the page is older: a number of Horizon, or a place for the index */
  cursor?: string;
  /** RFC 3339, the last moment that is wanted */
  to?: string;
}

/** Whether Horizon has nothing on a page any more. */
export function isPast({ cursor = "", to }: HistoryStart): boolean {
  return to !== undefined || readPlace(cursor) !== undefined;
}

/** A transaction of an account, in the words of Horizon or of the index. */
export type HistoryRow = { place: LedgerPlace; at: string } & (
  | { entry: HistoryEntry; past?: undefined }
  | { past: PastTransaction; entry?: undefined }
);

/** What one source tells of the history from a place on, newest first. */
export interface Told {
  rows: HistoryRow[];
  /** the last place it has told about; without one it has told everything */
  downTo?: LedgerPlace;
}

export const NOTHING: Told = { rows: [] };

export function readRecent(records: OperationRecord[]): Told {
  const rows = groupByTransaction(records)
    .filter(({ lastToken }) => isToken(lastToken))
    .map((entry) => ({
      place: placeOfToken(entry.lastToken),
      at: entry.operations[0].created_at ?? "",
      entry,
    }));
  return {
    rows,
    // the rest of a transaction that the page cut is not worth a second row
    downTo: records.length < HISTORY_PAGE ? undefined : rows.at(-1)?.place,
  };
}

export function readPast({ transactions, next }: PastTransactionsPage): Told {
  return {
    rows: transactions.map((past) => ({
      place: { ledger: past.ledger, place: past.place },
      at: past.closedAt,
      past,
    })),
    downTo: next === undefined ? undefined : readPlace(next),
  };
}

/**
 * What to ask the index for, to have what it knows below a start. The newest
 * that it has answers for every page that begins after its last ledger.
 */
export function askIndex(
  { cursor, to }: HistoryStart,
  newest?: PastTransactionsPage,
): PastTransactionsQuery {
  if (cursor === undefined) {
    const end = Date.parse(newest?.lastClosedAt ?? "");
    return to !== undefined && Date.parse(to) >= end ? {} : { to };
  }
  const place = readPlace(cursor) ?? placeOfToken(cursor);
  return newest !== undefined && place.ledger > newest.lastLedger
    ? {}
    : { before: placeText(place) };
}

/** A page of the history, newest first. */
export interface HistoryPage {
  rows: HistoryRow[];
  /** the cursor of the next page, if there is one */
  next?: string;
  /** when the last thing happened before the wanted days began */
  before?: string;
}

const newestFirst = (a: HistoryRow, b: HistoryRow) =>
  isOlder(a.place, b.place) ? 1 : -1;

/**
 * Joins what both sources tell from one start on. Each lacks what the other
 * has, so the page ends where the first of them does, and with the days that
 * were asked for. A source that gave no answer is left out.
 */
export function joinPage(
  recent: Told | undefined,
  older: Told | undefined,
  from = "",
): HistoryPage {
  const [end] = [recent?.downTo, older?.downTo]
    .filter((place) => place !== undefined)
    .toSorted((a, b) => (isOlder(a, b) ? 1 : -1));
  // both can have a transaction, and Horizon knows more about it
  const byPlace = new Map(
    [...(older?.rows ?? []), ...(recent?.rows ?? [])]
      .filter(({ place }) => end === undefined || !isOlder(place, end))
      .map((row) => [placeText(row.place), row]),
  );
  const all = [...byPlace.values()].toSorted(newestFirst);
  const rows = all.slice(0, HISTORY_PAGE);

  const tooOld = rows.findIndex(({ at }) => Date.parse(at) < Date.parse(from));
  if (tooOld !== -1) {
    return { rows: rows.slice(0, tooOld), before: rows[tooOld].at };
  }
  const last = all.length > rows.length ? rows[rows.length - 1].place : end;
  if (last === undefined) {
    return { rows };
  }
  const isRecentOver =
    recent !== undefined &&
    recent.downTo === undefined &&
    !recent.rows.some(({ place }) => isOlder(place, last));
  return { rows, next: isRecentOver ? placeText(last) : tokenOfPlace(last) };
}
