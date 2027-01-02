import { queryOptions } from "@tanstack/react-query";
import { UpstreamError, withTimeout } from "@/lib/failover";
import {
  NOTHING_FLOWED,
  shareOf,
  type Flowed,
  type Party,
  type Side,
} from "@/lib/flow/parties";
import type { Mark, Money, Transfer } from "@/lib/flow/transfers";
import {
  indexerGet,
  isFromStart,
  type IndexedLedgers,
} from "@/lib/indexer/client";
import { NETWORKS, type NetworkId } from "@/lib/network";

/** Everything an account gave and got as one asset, from the own table. */
export interface TableFlow extends IndexedLedgers {
  address: string;
  asset: string;
  /** all that it moved, the most used first */
  assets: string[];
  in: Flowed;
  out: Flowed;
  /** how many payments and trades there are in any asset */
  count: number;
  /** the newest of them, and the oldest */
  first?: Mark;
  last?: Mark;
  /** there were too many to add up all of them */
  hasMore: boolean;
  /** the table knows nothing from outside of these moments */
  since?: string;
  until: string;
}

/** Which part of the past counts, by the ids of operations. */
export interface Past {
  /** this one and all later ones */
  from?: string;
  /** all that came before this one */
  before?: string;
}

export function hasTable(network: NetworkId): boolean {
  return NETWORKS[network].trailUrls.length > 0;
}

const WAIT_MS = 3000;
const REST_MS = 60_000;
const NO_FAULT = new Set([400, 404]);

const restsUntil = new Map<NetworkId, number>();

/** False for a while after it failed, so that not every hop waits for it. */
export function isTableUp(network: NetworkId): boolean {
  return hasTable(network) && Date.now() >= (restsUntil.get(network) ?? 0);
}

export function resetTableState() {
  restsUntil.clear();
}

/** Whether the table has the ledger of the moment that was asked about. */
export function covers(
  { firstLedger, lastLedger }: IndexedLedgers,
  { from, before }: Past,
): boolean {
  const moment = from ?? before;
  if (moment === undefined) {
    return true;
  }
  const ledger = BigInt(moment) >> 32n;
  return ledger >= BigInt(firstLedger) && ledger <= BigInt(lastLedger);
}

/** The ledger, transaction and operation that an operation id stands for. */
export function placeOfOperation(id: string): string {
  const number = BigInt(id);
  // both are counted from 1 in an id, and 0 is the start of a ledger
  const fromZero = (count: bigint) => (count === 0n ? 0n : count - 1n);
  const transaction = fromZero((number >> 12n) & 0xfffffn);
  const operation = fromZero(number & 0xfffn);
  return `${number >> 32n}-${transaction}-${operation}`;
}

interface MarkBody {
  operation_id?: string;
  closed_at?: string;
}

interface PartyBody {
  address?: string;
  token?: string;
  amount?: string;
  other_amount?: string;
  count?: number;
  oldest?: MarkBody;
  newest?: MarkBody;
}

interface SideBody {
  total?: string;
  count?: number;
  party_count?: number;
  parties?: PartyBody[];
}

interface FlowBody {
  first_ledger: number;
  last_ledger: number;
  first_closed_at: string;
  last_closed_at: string;
  token: string;
  tokens: string[];
  is_complete: boolean;
  count: number;
  oldest: MarkBody;
  newest: MarkBody;
  sent: SideBody;
  received: SideBody;
}

function given<T>(value: T | undefined): T {
  if (value === undefined) {
    throw new UpstreamError("flow: malformed response body");
  }
  return value;
}

const WHOLE = /^-?\d+$/;

function readStroops(text: string | undefined): bigint {
  return BigInt(
    given(text !== undefined && WHOLE.test(text) ? text : undefined),
  );
}

function readMark({ operation_id, closed_at }: MarkBody): Mark {
  return { id: given(operation_id), at: given(closed_at) };
}

function readSide(body: SideBody | undefined): Flowed {
  const { total, count, party_count, parties } = given(body);
  const all = readStroops(total);
  return {
    total: all,
    count: given(count),
    partyCount: given(party_count),
    parties: given(parties).map((party): Party => {
      const amount = readStroops(party.amount);
      return {
        address: given(party.address),
        asset: given(party.token),
        total: amount,
        otherTotal: readStroops(party.other_amount),
        share: shareOf(amount, all),
        count: given(party.count),
        oldest: readMark(given(party.oldest)),
        newest: readMark(given(party.newest)),
      };
    }),
  };
}

// how many digits the amount of a contract's own token has is not known here
function isFollowed(asset: string): boolean {
  return asset === "XLM" || asset.includes("-");
}

export function readFlow(address: string, body: Partial<FlowBody>): TableFlow {
  const ledgers = {
    firstLedger: given(body.first_ledger),
    lastLedger: given(body.last_ledger),
  };
  const asset = body.token ?? "XLM";
  return {
    ...ledgers,
    address,
    asset,
    assets: given(body.tokens).filter(isFollowed),
    in: isFollowed(asset) ? readSide(body.received) : NOTHING_FLOWED,
    out: isFollowed(asset) ? readSide(body.sent) : NOTHING_FLOWED,
    count: given(body.count),
    first: body.newest && readMark(body.newest),
    last: body.oldest && readMark(body.oldest),
    hasMore: !given(body.is_complete),
    since: isFromStart(ledgers) ? undefined : given(body.first_closed_at),
    until: given(body.last_closed_at),
  };
}

function paramsOf({ from, before }: Past): URLSearchParams {
  const params = new URLSearchParams();
  if (from !== undefined) {
    params.set("from", placeOfOperation(from));
  }
  if (before !== undefined) {
    params.set("before", placeOfOperation(before));
  }
  return params;
}

export async function fetchFlow(
  network: NetworkId,
  address: string,
  past: Past,
  asset: string | undefined,
  signal: AbortSignal,
): Promise<TableFlow> {
  const params = paramsOf(past);
  if (asset !== undefined) {
    params.set("token", asset);
  }
  try {
    const body = await indexerGet<FlowBody>(
      network,
      `/accounts/${address}/flow?${params}`,
      withTimeout(signal, WAIT_MS),
      NETWORKS[network].trailUrls,
    );
    const flow = readFlow(address, body);
    // it says nothing about what came after the moment that it was asked for
    return past.before === undefined || flow.first === undefined
      ? flow
      : { ...flow, until: flow.first.at };
  } catch (error) {
    const status = error instanceof UpstreamError ? error.status : undefined;
    if (!signal.aborted && !(status !== undefined && NO_FAULT.has(status))) {
      restsUntil.set(network, Date.now() + REST_MS);
    }
    throw error;
  }
}

/** One card: everything between an account and somebody in a pair of assets. */
export interface Between {
  address: string;
  side: Side;
  asset: string;
  party: Pick<Party, "address" | "asset">;
  past: Past;
}

export function betweenParams({ side, asset, party, past }: Between) {
  const params = paramsOf(past);
  params.set("side", side === "out" ? "sent" : "received");
  params.set("token", asset);
  params.set("with", party.address);
  params.set("with_token", party.asset);
  return params;
}

interface PaymentBody extends MarkBody {
  sent?: { token?: string; amount?: string };
  received?: { token?: string; amount?: string };
}

function readMoney(body: PaymentBody["sent"]): Money {
  const { token, amount } = given(body);
  return { asset: given(token), stroops: readStroops(amount) };
}

/** The newest payments or trades behind a card. */
export interface NewestPayments {
  transfers: Transfer[];
  /** false where there were too many to look through */
  isComplete: boolean;
}

export function betweenQuery(network: NetworkId, between: Between) {
  const { address, side, party } = between;
  const path = `/accounts/${address}/flow/payments?${betweenParams(between)}`;
  return queryOptions({
    queryKey: [network, "flow-between", path],
    queryFn: async ({ signal }): Promise<NewestPayments> => {
      const { payments, is_complete } = await indexerGet<{
        payments: PaymentBody[];
        is_complete: boolean;
      }>(network, path, signal, NETWORKS[network].trailUrls);
      const [from, to] =
        side === "out" ? [address, party.address] : [party.address, address];
      const transfers = given(payments).map((payment) => {
        const { id, at } = readMark(payment);
        const txHash = placeOfOperation(id).split("-").slice(0, 2).join("-");
        const sent = readMoney(payment.sent);
        return {
          id,
          at,
          txHash,
          from,
          to,
          sent,
          received: readMoney(payment.received),
        };
      });
      return { transfers, isComplete: given(is_complete) };
    },
    staleTime: 60_000,
  });
}
