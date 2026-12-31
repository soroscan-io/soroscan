import type { HistoryRow, Told } from "@/lib/account-history";
import { groupByTransaction, HISTORY_PAGE, isHash } from "@/lib/history";
import {
  fetchAccountOperations,
  fetchAccountTransactions,
  type OperationRecord,
  type TxRecord,
} from "@/lib/horizon/client";
import { isToken, placeOfToken } from "@/lib/ledger-place";
import type { NetworkId } from "@/lib/network";

// two for each transaction, which is all that most accounts did. The others
// are read from what was signed, which costs less than a longer list
const OPERATIONS = 2 * HISTORY_PAGE;

/** Gives the operations of a transaction, if all of them are in a list. */
function ownOperationsIn(records: OperationRecord[]) {
  const groups = new Map(
    groupByTransaction(records).map(({ hash, operations }) => [
      hash,
      operations,
    ]),
  );
  // a full list can end in the middle of a transaction
  const last =
    records.length < OPERATIONS ? undefined : records.at(-1)?.transaction_hash;
  return ({ hash, operation_count: count }: TxRecord) => {
    const own = groups.get(hash);
    return hash === last && own?.length !== count ? undefined : own;
  };
}

/** Joins the transactions of a page with what they did for the account. */
export async function readRecent(
  account: string,
  transactions: TxRecord[],
  operations: OperationRecord[] = [],
): Promise<Told> {
  const ownOperationsOf = ownOperationsIn(operations);
  const rowOf = async (transaction: TxRecord): Promise<HistoryRow> => {
    const own = ownOperationsOf(transaction);
    const { operations, ...told } = own
      ? { operations: own }
      : (await import("@/lib/archive/listed")).readListed(transaction, account);
    return {
      place: placeOfToken(transaction.paging_token),
      at: transaction.created_at,
      entry: {
        ...told,
        hash: transaction.hash,
        lastToken: transaction.paging_token,
        operations: operations.map((record) => ({ ...record, transaction })),
        size: transaction.operation_count,
      },
    };
  };
  const rows = await Promise.all(
    transactions
      .filter(({ hash, paging_token: id }) => isHash(hash) && isToken(id))
      .map(rowOf),
  );
  return {
    rows,
    downTo: transactions.length < HISTORY_PAGE ? undefined : rows.at(-1)?.place,
  };
}

/** What Horizon has of an account below a cursor, or else from the newest on. */
export async function fetchRecent(
  network: NetworkId,
  account: string,
  cursor?: string,
  signal?: AbortSignal,
): Promise<Told> {
  const [transactions, operations] = await Promise.all([
    fetchAccountTransactions(
      network,
      account,
      { limit: HISTORY_PAGE, cursor },
      signal,
    ),
    fetchAccountOperations(
      network,
      account,
      { limit: OPERATIONS, cursor, hasTransactions: false },
      signal,
    ).catch(() => undefined), // the transactions alone tell most of it
  ]);
  return readRecent(
    account,
    transactions._embedded.records,
    operations?._embedded.records,
  );
}
