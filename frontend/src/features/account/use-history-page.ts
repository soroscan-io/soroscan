import { useQuery, type UseQueryResult } from "@tanstack/react-query";
import {
  askIndex,
  isPast,
  joinPage,
  NOTHING,
  readPast,
  readRecent,
  type HistoryPage,
  type HistoryStart,
  type Told,
} from "@/lib/account-history";
import { HISTORY_PAGE } from "@/lib/history";
import {
  historyStartQuery,
  pastTransactionsQuery,
} from "@/lib/history-queries";
import { BeforeHistoryError } from "@/lib/horizon/client";
import { indexerAvailable } from "@/lib/indexer/client";
import { ACTIVE_NETWORK } from "@/lib/network";
import { accountOperationsQuery } from "@/lib/queries";

/** Whether anybody knows more of an account than Horizon does. */
export const IS_INDEXED = indexerAvailable(ACTIVE_NETWORK);

/** What Horizon knows of an account, as a reader would call it. */
export const HORIZON_SPAN = IS_INDEXED
  ? "the last year or so"
  : "the public history"; // of these networks nobody has more

/** What a source has to say to a page, or the query that brought nothing. */
interface Answer {
  told?: Told;
  failed?: UseQueryResult<unknown>;
}

function useRecent(address: string, start?: HistoryStart): Answer {
  // Horizon does not look for a time, so the first page of some days has to
  // be searched for
  const isDated = start?.to !== undefined;
  const search = useQuery({
    ...historyStartQuery(ACTIVE_NETWORK, start?.to ?? ""),
    enabled: isDated,
  });
  const beginning = isDated ? search.data : start;
  const isOver = beginning !== undefined && isPast(beginning);
  const page = useQuery({
    ...accountOperationsQuery(
      ACTIVE_NETWORK,
      address,
      HISTORY_PAGE,
      beginning?.cursor,
    ),
    enabled: beginning !== undefined && !isOver,
  });
  if (beginning === undefined) {
    return { failed: search.isError ? search : undefined };
  }
  // the providers keep histories of different length, and one says so when it
  // is asked for what is older than its own
  if (isOver || (IS_INDEXED && page.error instanceof BeforeHistoryError)) {
    return { told: NOTHING };
  }
  return {
    told: page.data && readRecent(page.data._embedded.records),
    failed: page.isError ? page : undefined,
  };
}

function useOlder(address: string, start: HistoryStart = {}): Answer {
  const newest = useQuery({
    ...pastTransactionsQuery(ACTIVE_NETWORK, address),
    enabled: IS_INDEXED,
  });
  const isTop = start.cursor === undefined && start.to === undefined;
  const page = useQuery({
    ...pastTransactionsQuery(
      ACTIVE_NETWORK,
      address,
      askIndex(start, newest.data),
    ),
    // how far the index goes decides what it has to be asked for
    enabled: IS_INDEXED && (isTop || !newest.isPending),
  });
  return IS_INDEXED
    ? {
        told: page.data && readPast(page.data),
        failed: page.isError ? page : undefined,
      }
    : { told: NOTHING };
}

/** A page of an account's history, as far as it is there. */
export interface HistoryLoad {
  page?: HistoryPage;
  /** whether more of the page is on its way */
  isPending: boolean;
  /** Horizon failed, so the newest are missing, and all that only it knows */
  noRecent?: UseQueryResult<unknown>;
  /** the index failed, so the older ones are missing, and what only it knows */
  noOlder?: UseQueryResult<unknown>;
}

const isComing = ({ told, failed }: Answer) =>
  told === undefined && failed === undefined;

/**
 * Loads a page from both sources at once. What the index knows is held back
 * until Horizon has answered, whose rows belong above and between its own.
 * Without a start it waits for one.
 */
export function useHistoryPage(
  address: string,
  start: HistoryStart | undefined,
  /** nothing before this moment is wanted */
  from?: string,
): HistoryLoad {
  const recent = useRecent(address, start);
  const older = useOlder(address, start);
  const isPending = isComing(recent) || isComing(older);
  const isThere =
    recent.told !== undefined ||
    (recent.failed !== undefined && older.told !== undefined);
  const page = isThere ? joinPage(recent.told, older.told, from) : undefined;
  return {
    // where the page ends is only known with both answers
    page: page && isPending ? { ...page, next: undefined } : page,
    isPending,
    noRecent: recent.failed,
    noOlder: older.failed,
  };
}
