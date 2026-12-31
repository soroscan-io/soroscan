import {
  fetchJsonWithFailover,
  PER_ATTEMPT_TIMEOUT_MS,
  UpstreamError,
  withTimeout,
} from "@/lib/failover";
import { decimalToStroops } from "@/lib/format";
import { NETWORKS, type NetworkId } from "@/lib/network";

/** Horizon's 410: the record predates this instance's recorded history. */
export class BeforeHistoryError extends Error {
  constructor(path: string) {
    super(`before recorded history: ${path}`);
    this.name = "BeforeHistoryError";
  }
}

export class NotFoundError extends Error {
  constructor(path: string) {
    super(`not found: ${path}`);
    this.name = "NotFoundError";
  }
}

/** Whether it says that something is not there: an answer, not a failure. */
export function isAbsence(error: unknown): boolean {
  return error instanceof NotFoundError || error instanceof BeforeHistoryError;
}

export interface HorizonPage<T> {
  _embedded: { records: T[] };
}

// Horizon string-encodes int64 fields; future record types must keep them typed string
export interface LedgerRecord {
  sequence: number;
  hash: string;
  closed_at: string;
  successful_transaction_count: number;
  failed_transaction_count: number;
  operation_count: number;
  protocol_version: number;
  paging_token: string;
  fee_pool?: string;
  prev_hash?: string;
  total_coins?: string;
  base_fee_in_stroops?: number;
  base_reserve_in_stroops?: number;
  max_tx_set_size?: number;
  /** operations submitted in the tx set, before failed ones were dropped */
  tx_set_operation_count?: number;
  /** what its transactions paid together; Horizon leaves that to the fee pool */
  fees_paid?: string;
}

type Params = Record<string, string | number>;

/**
 * Asks each provider in turn until one gives an answer. A body that `isAnswer`
 * does not know counts as none, because a page that reads it would break.
 */
async function horizonGet<T>(
  network: NetworkId,
  path: string,
  isAnswer: (body: unknown) => body is T,
  params?: Params,
  signal?: AbortSignal,
  priority?: RequestPriority,
): Promise<T> {
  const query = params
    ? "?" +
      new URLSearchParams(
        Object.entries(params).map(([name, value]) => [name, String(value)]),
      ).toString()
    : "";
  const { status, ok, body } = await fetchJsonWithFailover<T>(
    NETWORKS[network].horizonUrls,
    path + query,
    { headers: { Accept: "application/json" }, priority },
    signal,
    (body) =>
      isAnswer(body)
        ? undefined
        : new UpstreamError(`malformed response body for ${path}`),
  );
  if (status === 404) {
    throw new NotFoundError(path);
  }
  if (status === 410) {
    throw new BeforeHistoryError(path);
  }
  if (!ok) {
    throw new UpstreamError(`horizon ${status} for ${path}`, status);
  }
  return body;
}

function isPage<T>(body: unknown): body is HorizonPage<T> {
  return Array.isArray(
    (body as Partial<HorizonPage<T>> | null)?._embedded?.records,
  );
}

function horizonPage<T>(
  network: NetworkId,
  path: string,
  params: Params,
  signal?: AbortSignal,
  priority?: RequestPriority,
): Promise<HorizonPage<T>> {
  return horizonGet(network, path, isPage<T>, params, signal, priority);
}

export interface TxRecord {
  hash: string;
  paging_token: string;
  successful: boolean;
  source_account: string;
  operation_count: number;
  created_at: string;
  fee_charged: string;
  envelope_xdr?: string;
  result_xdr?: string;
}

export function isLedger(body: unknown): body is LedgerRecord {
  const ledger = body as LedgerRecord | null;
  return (
    typeof ledger === "object" &&
    ledger !== null &&
    typeof ledger.hash === "string" &&
    typeof ledger.closed_at === "string" &&
    typeof ledger.sequence === "number"
  );
}

/** The caller must validate the sequence shape before interpolating it. */
export function fetchLedger(
  network: NetworkId,
  sequence: string,
  signal?: AbortSignal,
): Promise<LedgerRecord> {
  return horizonGet(
    network,
    `/ledgers/${sequence}`,
    isLedger,
    undefined,
    signal,
  );
}

/** The newest ledgers, or the newest ones before a sequence. */
export function fetchLatestLedgers(
  network: NetworkId,
  limit: number,
  signal?: AbortSignal,
) {
  return horizonPage<LedgerRecord>(
    network,
    "/ledgers",
    { order: "desc", limit },
    signal,
  );
}

/** Where the history of whoever answers begins. */
export async function fetchOldestLedger(
  network: NetworkId,
  signal?: AbortSignal,
): Promise<LedgerRecord> {
  const page = await horizonPage<unknown>(
    network,
    "/ledgers",
    { order: "asc", limit: 1 },
    signal,
  );
  const ledger = page._embedded.records.at(0);
  if (!isLedger(ledger)) {
    throw new UpstreamError("oldest ledger: malformed response body");
  }
  return ledger;
}

// operation records are polymorphic per type; the optional fields cover
// the variants the activity feed presents, unknown types pass through
export interface OperationRecord {
  id: string;
  paging_token: string;
  transaction_hash: string;
  type: string;
  source_account: string;
  created_at?: string;
  transaction_successful?: boolean;
  /** present when the operation was asked for with its transaction joined */
  transaction?: TxRecord;
  from?: string;
  to?: string;
  amount?: string;
  asset_type?: string;
  asset_code?: string;
  funder?: string;
  account?: string;
  starting_balance?: string;
  into?: string;
  /** whose deposits somebody else begins to pay, or who paid them */
  sponsored_id?: string;
  begin_sponsor?: string;
  address?: string;
  function?: string;
  parameters?: Array<{ type?: string; value: string }>;
  asset_balance_changes?: Array<{
    type: string;
    from?: string;
    to?: string;
    amount?: string;
    asset_type?: string;
    asset_code?: string;
    asset_issuer?: string;
  }>;
  /** what a pool took in or gave back, each asset as "CODE:ISSUER" */
  reserves_deposited?: Array<{ asset: string; amount: string }>;
  reserves_received?: Array<{ asset: string; amount: string }>;
  source_asset_issuer?: string;
  selling_asset_type?: string;
  selling_asset_code?: string;
  selling_asset_issuer?: string;
  buying_asset_type?: string;
  buying_asset_code?: string;
  buying_asset_issuer?: string;
  trustor?: string;
  trustee?: string;
  asset_issuer?: string;
  asset?: string;
  limit?: string;
  price?: string;
  offer_id?: string;
  source_amount?: string;
  /** the least a strict send path payment accepts */
  destination_min?: string;
  /** the most a strict receive path payment pays */
  source_max?: string;
  source_asset_type?: string;
  source_asset_code?: string;
  path?: Array<{
    asset_type?: string;
    asset_code?: string;
    asset_issuer?: string;
  }>;
}

// the detail view needs more of the record than the feed does
export interface TxDetailRecord extends TxRecord {
  /** set when Horizon has it no longer, and nothing of what came after it */
  is_archived?: boolean;
  ledger: number;
  max_fee: string;
  memo_type: string;
  memo?: string;
  source_account_sequence: string;
  fee_account?: string;
  signatures?: string[];
  /** both are there when another account paid the fee, whoever is asked for */
  fee_bump_transaction?: { signatures?: string[] };
  inner_transaction?: { signatures?: string[] };
  /** absent from providers that run with transaction meta turned off */
  result_meta_xdr?: string;
  fee_meta_xdr?: string;
}

// effects are horizon's decoded balance movements for a transaction
export interface EffectRecord {
  id: string;
  paging_token?: string;
  type: string;
  account?: string;
  amount?: string;
  asset_type?: string;
  asset_code?: string;
  asset_issuer?: string;
  /** set on contract effects: the balance that moved belongs to this contract */
  contract?: string;
  /** what a new account begins with */
  starting_balance?: string;
  /** both sides of a trade, as the account of the effect sees them */
  bought_amount?: string;
  bought_asset_type?: string;
  bought_asset_code?: string;
  bought_asset_issuer?: string;
  sold_amount?: string;
  sold_asset_type?: string;
  sold_asset_code?: string;
  sold_asset_issuer?: string;
  /** what an account put into a liquidity pool, or took out of it */
  reserves_deposited?: Array<{ asset: string; amount: string }>;
  reserves_received?: Array<{ asset: string; amount: string }>;
  _links?: { operation?: { href?: string } };
}

export function fetchTransactionEffects(
  network: NetworkId,
  hash: string,
  limit: number,
  cursor?: string,
  signal?: AbortSignal,
) {
  return horizonPage<EffectRecord>(
    network,
    `/transactions/${hash}/effects`,
    { order: "asc", limit, ...(cursor && { cursor }) },
    signal,
  );
}

// the detail page renders these fields without further guarding, so a
// body missing them has to fail the query here rather than reach the
// page and throw from inside a formatter
function isTxDetail(body: unknown): body is TxDetailRecord {
  const tx = body as TxDetailRecord | null;
  return (
    typeof tx === "object" &&
    tx !== null &&
    typeof tx.hash === "string" &&
    typeof tx.successful === "boolean" &&
    typeof tx.source_account === "string" &&
    typeof tx.source_account_sequence === "string" &&
    typeof tx.created_at === "string" &&
    typeof tx.fee_charged === "string" &&
    typeof tx.max_fee === "string" &&
    typeof tx.memo_type === "string" &&
    typeof tx.operation_count === "number"
  );
}

/** The caller must validate the hash shape before interpolating it. */
export function fetchTransaction(
  network: NetworkId,
  hash: string,
  signal?: AbortSignal,
): Promise<TxDetailRecord> {
  return horizonGet(
    network,
    `/transactions/${hash}`,
    isTxDetail,
    undefined,
    signal,
  );
}

export function fetchTransactionOperations(
  network: NetworkId,
  hash: string,
  limit: number,
  signal?: AbortSignal,
) {
  return horizonPage<OperationRecord>(
    network,
    `/transactions/${hash}/operations`,
    // the fee belongs to the transaction, not to the operation, and
    // joining it here is what keeps a fee column one request
    { order: "asc", limit, join: "transactions" },
    signal,
  );
}

/**
 * Every operation a closed ledger applied, oldest first. With transactions,
 * each comes with the whole one it belongs to, and so with its fee.
 */
export function fetchLedgerOperations(
  network: NetworkId,
  sequence: string,
  {
    limit,
    cursor,
    hasTransactions,
  }: { limit: number; cursor?: string; hasTransactions: boolean },
  signal?: AbortSignal,
) {
  const params: Record<string, string | number> = {
    order: "asc",
    limit,
    include_failed: "true",
  };
  if (hasTransactions) {
    params.join = "transactions";
  }
  if (cursor !== undefined) {
    params.cursor = cursor;
  }
  return horizonPage<OperationRecord>(
    network,
    `/ledgers/${sequence}/operations`,
    params,
    signal,
  );
}

/** The newest operations of the whole network, failed ones too. */
export function fetchLatestOperations(
  network: NetworkId,
  limit: number,
  signal?: AbortSignal,
) {
  return horizonPage<OperationRecord>(
    network,
    "/operations",
    { order: "desc", limit, include_failed: "true" },
    signal,
  );
}

// balances are string decimals; a native balance carries no code or issuer,
// and a liquidity pool share carries neither but a pool id instead
export interface BalanceRecord {
  balance: string;
  asset_type: string;
  asset_code?: string;
  asset_issuer?: string;
  limit?: string;
  buying_liabilities?: string;
  selling_liabilities?: string;
  liquidity_pool_id?: string;
  is_authorized?: boolean;
  is_authorized_to_maintain_liabilities?: boolean;
}

export interface SignerRecord {
  key: string;
  weight: number;
  type: string;
}

export interface AccountRecord {
  id: string;
  account_id: string;
  sequence: string;
  subentry_count: number;
  last_modified_ledger: number;
  balances: BalanceRecord[];
  signers: SignerRecord[];
  thresholds: {
    low_threshold: number;
    med_threshold: number;
    high_threshold: number;
  };
  flags: {
    auth_required: boolean;
    auth_revocable: boolean;
    auth_immutable: boolean;
    auth_clawback_enabled: boolean;
  };
  data?: Record<string, string>;
  home_domain?: string;
  num_sponsoring?: number;
  num_sponsored?: number;
  sponsor?: string;
}

function isAccount(body: unknown): body is AccountRecord {
  const account = body as AccountRecord | null;
  return (
    typeof account === "object" &&
    account !== null &&
    typeof account.account_id === "string" &&
    typeof account.sequence === "string" &&
    typeof account.subentry_count === "number" &&
    Array.isArray(account.balances) &&
    Array.isArray(account.signers) &&
    typeof account.thresholds === "object" &&
    account.thresholds !== null
  );
}

/** The caller must validate the address shape before interpolating it. */
export function fetchAccount(
  network: NetworkId,
  address: string,
  signal?: AbortSignal,
): Promise<AccountRecord> {
  return horizonGet(
    network,
    `/accounts/${address}`,
    isAccount,
    undefined,
    signal,
  );
}

/**
 * One page of what an account did. An account whose activity is all older
 * than Horizon's history gets the same 404 as an address nobody ever used,
 * so that answer reads as an empty page.
 */
async function accountHistoryPage<T = OperationRecord>(
  network: NetworkId,
  path: string,
  params: Record<string, string | number>,
  signal?: AbortSignal,
): Promise<HorizonPage<T>> {
  try {
    return await horizonPage(network, path, params, signal);
  } catch (error) {
    if (error instanceof NotFoundError) {
      return { _embedded: { records: [] } };
    }
    throw error;
  }
}

interface HistorySpan {
  limit: number;
  /** all of it is older: the paging token of what the caller already holds */
  cursor?: string;
}

const newestFirst = ({ limit, cursor }: HistorySpan) => ({
  order: "desc",
  limit,
  include_failed: "true",
  ...(cursor === undefined ? {} : { cursor }),
});

/**
 * The newest operations that an account took part in. With transactions, each
 * comes with the whole one it belongs to, and so with its fee.
 */
export function fetchAccountOperations(
  network: NetworkId,
  address: string,
  { hasTransactions, ...span }: HistorySpan & { hasTransactions: boolean },
  signal?: AbortSignal,
) {
  return accountHistoryPage(
    network,
    `/accounts/${address}/operations`,
    {
      ...newestFirst(span),
      ...(hasTransactions ? { join: "transactions" } : {}),
    },
    signal,
  );
}

/** The newest transactions that an account took part in, sent or paid for. */
export function fetchAccountTransactions(
  network: NetworkId,
  address: string,
  span: HistorySpan,
  signal?: AbortSignal,
) {
  return accountHistoryPage<TxRecord>(
    network,
    `/accounts/${address}/transactions`,
    newestFirst(span),
    signal,
  );
}

// a sponsor announces itself before it opens an account, so the operation
// that opened one is near the start of its history and not always the first
const OPENING_OPERATIONS = 10;

/** The oldest successful operations Horizon still has of an account. */
export function fetchFirstOperations(
  network: NetworkId,
  address: string,
  signal?: AbortSignal,
) {
  return accountHistoryPage(
    network,
    `/accounts/${address}/operations`,
    { order: "asc", limit: OPENING_OPERATIONS, include_failed: "false" },
    signal,
  );
}

/** Horizon's page limit. */
export const PAYMENTS_PAGE = 200;

/** Newest or oldest first; the cursor is an operation id and exclusive. */
export type PaymentOrder = "desc" | "asc";

/**
 * Every record that moved money to or from an account, successful ones only.
 * Joining the transactions makes a page about seven times as heavy.
 */
export function fetchAccountPayments(
  network: NetworkId,
  address: string,
  order: PaymentOrder,
  cursor: string | undefined,
  joinTransactions: boolean,
  signal?: AbortSignal,
) {
  return accountHistoryPage(
    network,
    `/accounts/${address}/payments`,
    {
      order,
      limit: PAYMENTS_PAGE,
      ...(cursor === undefined ? {} : { cursor }),
      ...(joinTransactions ? { join: "transactions" } : {}),
    },
    signal,
  );
}

/**
 * The execution meta for a transaction, from whichever Horizon provider
 * still keeps it. SDF's Horizon runs with transaction meta turned off, so
 * its answer never carries one; other providers do keep it, and theirs
 * outlives the roughly one-week window RPC holds meta for. Providers are
 * tried in turn because the first to answer is not necessarily the one
 * that answers with a meta.
 */
export async function fetchTransactionMeta(
  network: NetworkId,
  hash: string,
  signal?: AbortSignal,
): Promise<string | undefined> {
  for (const base of NETWORKS[network].horizonUrls) {
    try {
      const response = await fetch(`${base}/transactions/${hash}`, {
        headers: { Accept: "application/json" },
        signal: withTimeout(signal, PER_ATTEMPT_TIMEOUT_MS),
      });
      if (!response.ok) {
        continue;
      }
      const body: unknown = await response.json();
      const meta = (body as TxDetailRecord | null)?.result_meta_xdr;
      if (typeof meta === "string" && meta !== "") {
        return meta;
      }
    } catch {
      continue; // an unreachable provider is one fewer place to look
    }
  }
  return undefined;
}

/** One asset as Horizon nests it inside an offer. */
export interface OfferAsset {
  asset_type: string;
  asset_code?: string;
  asset_issuer?: string;
}

/** A standing order on the order book, still waiting to be taken. */
export interface OfferRecord {
  id: string;
  paging_token: string;
  seller: string;
  selling: OfferAsset;
  buying: OfferAsset;
  /** decimal strings; an offer can be far larger than a JS number holds */
  amount: string;
  price: string;
  last_modified_time?: string;
}

export interface AssetStatRecord {
  asset_type: string;
  asset_code: string;
  asset_issuer: string;
  /** the sep-41 contract this asset resolves to, when one exists */
  contract_id?: string;
  num_claimable_balances?: number;
  num_liquidity_pools?: number;
  num_contracts?: number;
  accounts?: {
    authorized?: number;
    authorized_to_maintain_liabilities?: number;
    unauthorized?: number;
  };
  // every amount is a decimal string and must stay one
  balances?: {
    authorized?: string;
    authorized_to_maintain_liabilities?: string;
    unauthorized?: string;
  };
  claimable_balances_amount?: string;
  liquidity_pools_amount?: string;
  contracts_amount?: string;
  flags?: {
    auth_required?: boolean;
    auth_revocable?: boolean;
    auth_immutable?: boolean;
    auth_clawback_enabled?: boolean;
  };
}

/** Network-wide standing of one issued asset, from Horizon's asset stats. */
export async function fetchAssetStat(
  network: NetworkId,
  code: string,
  issuer: string,
  signal?: AbortSignal,
): Promise<AssetStatRecord> {
  const page = await horizonPage<AssetStatRecord>(
    network,
    "/assets",
    { asset_code: code, asset_issuer: issuer, limit: 1 },
    signal,
  );
  const record = page._embedded.records[0];
  // the assets endpoint answers an unknown pair with an empty page, not 404
  if (record === undefined) {
    throw new NotFoundError(`/assets/${code}-${issuer}`);
  }
  return record;
}

export function fetchAccountOffers(
  network: NetworkId,
  address: string,
  limit: number,
  cursor?: string,
  signal?: AbortSignal,
) {
  return horizonPage<OfferRecord>(
    network,
    `/accounts/${address}/offers`,
    {
      order: "desc",
      limit,
      ...(cursor === undefined ? {} : { cursor }),
    },
    signal,
  );
}

/** An asset by its code and issuer; without an issuer it is XLM. */
export interface AssetRef {
  code: string;
  issuer?: string;
}

function assetParams(
  role: "base" | "counter" | "source",
  { code, issuer }: AssetRef,
): Record<string, string> {
  if (issuer === undefined) {
    return { [`${role}_asset_type`]: "native" };
  }
  return {
    [`${role}_asset_type`]:
      code.length > 4 ? "credit_alphanum12" : "credit_alphanum4",
    [`${role}_asset_code`]: code,
    [`${role}_asset_issuer`]: issuer,
  };
}

/** The most assets Horizon lists at once. */
export const ASSETS_PAGE = 200;

/**
 * The assets of one issuer or of one code, up to a full page. A browser opens
 * only six connections to Horizon, so many of these at once should let the
 * rest of a page go first.
 */
export async function fetchAssetStats(
  network: NetworkId,
  filter: { asset_issuer: string } | { asset_code: string; cursor?: string },
  signal?: AbortSignal,
  priority?: RequestPriority,
): Promise<AssetStatRecord[]> {
  const page = await horizonPage<AssetStatRecord>(
    network,
    "/assets",
    { ...filter, limit: ASSETS_PAGE },
    signal,
    priority,
  );
  return page._embedded.records;
}

/** The records about trades, none when Horizon never saw the asset traded. */
async function tradesOf<T>(page: Promise<HorizonPage<T>>): Promise<T[]> {
  try {
    return (await page)._embedded.records;
  } catch (error) {
    if (error instanceof NotFoundError) {
      return [];
    }
    throw error;
  }
}

/** What happened between two assets on the network's exchange in one step. */
export interface CandleRecord {
  /** when the step began, in milliseconds */
  timestamp: string;
  trade_count: string;
  base_volume: string;
  counter_volume: string;
  /** the price of the last trade, exact */
  close_r?: { n?: string; d?: string };
}

/** Steps with at least one trade, oldest first. */
export function fetchCandles(
  network: NetworkId,
  base: AssetRef,
  counter: AssetRef,
  { start, end, step }: { start: number; end: number; step: number },
  signal?: AbortSignal,
): Promise<CandleRecord[]> {
  return tradesOf(
    horizonPage<CandleRecord>(
      network,
      "/trade_aggregations",
      {
        ...assetParams("base", base),
        ...assetParams("counter", counter),
        resolution: step,
        start_time: start,
        end_time: end,
        order: "asc",
        limit: 200,
      },
      signal,
    ),
  );
}

/** One exchange of two assets, against an offer or a liquidity pool. */
export interface TradeRecord {
  id: string;
  ledger_close_time: string;
  trade_type?: string;
  base_account?: string;
  base_amount: string;
  counter_account?: string;
  counter_amount: string;
  /** true when the side that gave the base asset was taken from */
  base_is_seller?: boolean;
  _links?: { operation?: { href?: string } };
}

/** The newest trades between two assets. */
export function fetchTrades(
  network: NetworkId,
  base: AssetRef,
  counter: AssetRef,
  limit: number,
  signal?: AbortSignal,
): Promise<TradeRecord[]> {
  return tradesOf(
    horizonPage<TradeRecord>(
      network,
      "/trades",
      {
        ...assetParams("base", base),
        ...assetParams("counter", counter),
        order: "desc",
        limit,
      },
      signal,
    ),
  );
}

/** What a sale brings, and who made the token that its first buyer pays with. */
export interface Sale {
  amount: string;
  /** undefined for XLM */
  paidWithTokenOf: string | undefined;
}

/**
 * The most the network's own exchange pays for all of an amount right now.
 * Null when nobody there would take that much.
 */
export async function fetchBestSale(
  network: NetworkId,
  sold: AssetRef,
  amount: string,
  wanted: AssetRef,
  signal?: AbortSignal,
): Promise<Sale | null> {
  const page = await horizonPage<{
    destination_amount: string;
    path: { asset_issuer?: string }[];
  }>(
    network,
    "/paths/strict-send",
    {
      ...assetParams("source", sold),
      source_amount: amount,
      destination_assets:
        wanted.issuer === undefined
          ? "native"
          : `${wanted.code}:${wanted.issuer}`,
    },
    signal,
  );
  let best: Sale | null = null;
  let most = 0n;
  for (const { destination_amount: offered, path } of page._embedded.records) {
    const stroops = decimalToStroops(offered) ?? 0n;
    if (stroops > most) {
      const [first = { asset_issuer: wanted.issuer }] = path;
      best = { amount: offered, paidWithTokenOf: first.asset_issuer };
      most = stroops;
    }
  }
  return best;
}
