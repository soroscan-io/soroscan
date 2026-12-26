import { queryOptions } from "@tanstack/react-query";
import { fetchNames } from "@/lib/directory";
import { joinTrades } from "@/lib/flow/parties";
import type { Step } from "@/lib/flow/trail";
import {
  mergedStroops,
  transfersOf,
  type Transfer,
} from "@/lib/flow/transfers";
import {
  fetchAccountPayments,
  PAYMENTS_PAGE,
  type OperationRecord,
  type PaymentOrder,
} from "@/lib/horizon/client";
import type { NetworkId } from "@/lib/network";
import { decodeXdrJson } from "@/lib/xdr-decode";

const MINUTE_MS = 60_000;
const DAY_MS = 24 * 60 * MINUTE_MS;

interface PaymentsPage {
  records: OperationRecord[];
  transfers: Transfer[];
}

async function transfersIn(record: OperationRecord): Promise<Transfer[]> {
  const result = record.transaction?.result_xdr;
  if (record.type !== "account_merge" || result === undefined) {
    return transfersOf(record);
  }
  const decoded = await decodeXdrJson(result, "TransactionResult");
  return transfersOf(record, mergedStroops(decoded, record.id));
}

async function readPage(
  network: NetworkId,
  address: string,
  order: PaymentOrder,
  cursor: string | undefined,
  signal: AbortSignal,
): Promise<PaymentsPage> {
  const read = (joinTransactions: boolean) =>
    fetchAccountPayments(
      network,
      address,
      order,
      cursor,
      joinTransactions,
      signal,
    );
  let { records } = (await read(false))._embedded;
  if (records.some((record) => record.type === "account_merge")) {
    records = (await read(true))._embedded.records;
  }
  const transfers = (await Promise.all(records.map(transfersIn))).flat();
  return { records, transfers: joinTrades(transfers, address) };
}

// what happened before a given operation never changes
function staleTimeOf(order: PaymentOrder, cursor: string | undefined) {
  return order === "desc" && cursor !== undefined ? Infinity : MINUTE_MS;
}

function pageQuery(
  network: NetworkId,
  address: string,
  order: PaymentOrder,
  cursor: string | undefined,
) {
  return queryOptions({
    queryKey: [
      network,
      "horizon",
      "account",
      address,
      "payments",
      order,
      cursor,
    ],
    queryFn: ({ signal }) => readPage(network, address, order, cursor, signal),
    staleTime: staleTimeOf(order, cursor),
  });
}

/** Where to start reading an account's payments, and how far to go. */
export interface PaymentRange {
  address: string;
  order: PaymentOrder;
  /** leaves out this operation and everything on the other side of it */
  cursor?: string;
  pages: number;
}

/** The payments that can be the money of a step: after it came, or before. */
export function rangeOf(
  { address, side, since }: Step,
  pages: number,
): PaymentRange {
  return side === "out"
    ? { address, order: "asc", cursor: String(BigInt(since) - 1n), pages }
    : { address, order: "desc", cursor: String(BigInt(since) + 1n), pages };
}

/** A payment record by its operation id and time. */
interface Mark {
  id: string;
  at: string;
}

export interface Payments {
  transfers: Transfer[];
  /** how many records were read, and the first and last of them */
  count: number;
  first?: Mark;
  last?: Mark;
  /** there are more payments than the ones read */
  hasMore: boolean;
}

function markOf(record: OperationRecord | undefined): Mark | undefined {
  return record && { id: record.id, at: record.created_at ?? "" };
}

export function paymentsQuery(
  network: NetworkId,
  { address, order, cursor, pages }: PaymentRange,
) {
  return queryOptions({
    queryKey: [network, "flow", address, order, cursor, pages],
    queryFn: async ({ client }): Promise<Payments> => {
      const records: OperationRecord[] = [];
      const transfers: Transfer[] = [];
      let next = cursor;
      let hasMore = true;
      for (let page = 0; page < pages && hasMore; page++) {
        const read = await client.fetchQuery(
          pageQuery(network, address, order, next),
        );
        records.push(...read.records);
        transfers.push(...read.transfers);
        next = records.at(-1)?.id;
        hasMore = read.records.length === PAYMENTS_PAGE;
      }
      return {
        transfers,
        count: records.length,
        first: markOf(records[0]),
        last: markOf(records.at(-1)),
        hasMore,
      };
    },
    staleTime: staleTimeOf(order, cursor),
  });
}

/**
 * True for an account that fills a whole page of payments within a day. The
 * money of many people passes through such an account at the same time.
 */
export function isBusy({ hasMore, first, last }: Payments): boolean {
  return (
    hasMore &&
    first !== undefined &&
    last !== undefined &&
    Math.abs(Date.parse(first.at) - Date.parse(last.at)) < DAY_MS
  );
}

export function namesQuery(network: NetworkId, addresses: string[]) {
  return queryOptions({
    queryKey: [network, "directory", ...addresses],
    queryFn: ({ signal }) => fetchNames(network, addresses, signal),
    // the directory refuses quick requests, and works again moments later
    retry: 1,
    retryDelay: 3000,
    staleTime: Infinity,
  });
}
