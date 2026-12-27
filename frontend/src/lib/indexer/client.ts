import { fetchJsonWithFailover, UpstreamError } from "@/lib/failover";
import { NETWORKS, type NetworkId } from "@/lib/network";

export interface IndexedTransaction {
  txHash: string;
  ledger: number;
  closedAt: string;
  functionName: string;
  args: unknown;
  /** stroops as a string: 64-bit values must never touch a js number */
  feeCharged: string;
}

export interface IndexedTransactionsPage {
  transactions: IndexedTransaction[];
  /** a ledger sequence; absent once the history is fully read */
  nextCursor?: string;
}

export const INDEXER_PAGE = 20;

export function indexerAvailable(network: NetworkId): boolean {
  return NETWORKS[network].indexerUrls.length > 0;
}

/** An answer of the indexer, in which any part may be missing. */
async function indexerGet<T>(
  network: NetworkId,
  path: string,
  signal?: AbortSignal,
): Promise<Partial<T>> {
  const urls = NETWORKS[network].indexerUrls;
  if (urls.length === 0) {
    throw new UpstreamError(`no indexer for ${network}`);
  }
  const { ok, status, body } = await fetchJsonWithFailover<
    (Partial<T> & { error?: string }) | null
  >(urls, path, undefined, signal);
  if (!ok) {
    throw new UpstreamError(
      typeof body?.error === "string"
        ? body.error
        : `indexer responded ${status}`,
      status,
    );
  }
  return body ?? {};
}

export interface TransactionsQuery {
  cursor?: string;
  /** keep only invocations of this function */
  functionName?: string;
  /** RFC 3339 lower bound on the ledger close time */
  from?: string;
  /** RFC 3339 upper bound on the ledger close time */
  to?: string;
}

/**
 * Top-level invocations of a contract, newest first, across its full
 * history. A transaction appears only when it invoked the contract
 * directly, never when the contract ran inside a cross-contract call.
 *
 * A filtered page can come back shorter than the page size while still
 * carrying a cursor: the indexer searched part of the history within its
 * budget, and the cursor continues the search where it stopped.
 */
export async function fetchContractTransactions(
  network: NetworkId,
  contractId: string,
  query: TransactionsQuery = {},
  signal?: AbortSignal,
): Promise<IndexedTransactionsPage> {
  const params = new URLSearchParams({ limit: String(INDEXER_PAGE) });
  if (query.cursor !== undefined) {
    params.set("cursor", query.cursor);
  }
  if (query.functionName !== undefined && query.functionName !== "") {
    params.set("function", query.functionName);
  }
  if (query.from !== undefined) {
    params.set("from", query.from);
  }
  if (query.to !== undefined) {
    params.set("to", query.to);
  }
  const body = await indexerGet<{
    transactions: Array<{
      tx_hash?: string;
      ledger?: number;
      closed_at?: string;
      function?: string;
      args?: unknown;
      fee_charged?: string;
    }>;
    next_cursor: string;
  }>(
    network,
    `/contracts/${contractId}/transactions?${params.toString()}`,
    signal,
  );
  if (!Array.isArray(body.transactions)) {
    throw new UpstreamError("indexer: malformed response body");
  }
  const transactions = body.transactions.map((entry) => {
    if (
      typeof entry.tx_hash !== "string" ||
      typeof entry.ledger !== "number" ||
      typeof entry.closed_at !== "string" ||
      typeof entry.function !== "string" ||
      typeof entry.fee_charged !== "string"
    ) {
      throw new UpstreamError("indexer: malformed entry");
    }
    return {
      txHash: entry.tx_hash,
      ledger: entry.ledger,
      closedAt: entry.closed_at,
      functionName: entry.function,
      args: entry.args,
      feeCharged: entry.fee_charged,
    };
  });
  // opaque to this side: the indexer names a row in it and expects it
  // back verbatim
  return {
    transactions,
    nextCursor:
      typeof body.next_cursor === "string" ? body.next_cursor : undefined,
  };
}

/** How far the index had read when it answered. */
export interface IndexStatus {
  ledger: number;
  closedAt: string;
  behindSeconds: number;
}

const LATE_SECONDS = 600; // it normally trails the network by seconds

/** Whether calls of the last minutes are missing in what the index knows. */
export function isLate(status: IndexStatus | undefined): boolean {
  return status !== undefined && status.behindSeconds > LATE_SECONDS;
}

export async function fetchIndexStatus(
  network: NetworkId,
  signal?: AbortSignal,
): Promise<IndexStatus> {
  const body = await indexerGet<{
    last_ledger: number;
    last_closed_at: string;
    behind_seconds: number;
  }>(network, "/status", signal);
  if (
    typeof body.last_ledger !== "number" ||
    typeof body.last_closed_at !== "string" ||
    typeof body.behind_seconds !== "number"
  ) {
    throw new UpstreamError("indexer: malformed response body");
  }
  return {
    ledger: body.last_ledger,
    closedAt: body.last_closed_at,
    behindSeconds: body.behind_seconds,
  };
}

/** One of the contracts that got the most calls. */
export interface BusyContract {
  contract: string;
  calls: number;
  /** what it was called for the most */
  functionName: string;
}

export interface BusiestContracts {
  /** the most called first */
  contracts: BusyContract[];
  /** when the 24 hours end that were counted */
  until: string;
}

/** The contracts that transactions called the most within 24 hours. */
export async function fetchBusiestContracts(
  network: NetworkId,
  signal?: AbortSignal,
): Promise<BusiestContracts> {
  const body = await indexerGet<{
    to: string;
    contracts: Array<{ contract?: string; calls?: number; function?: string }>;
  }>(network, "/contracts/busiest", signal);
  if (typeof body.to !== "string" || !Array.isArray(body.contracts)) {
    throw new UpstreamError("indexer: malformed response body");
  }
  return {
    until: body.to,
    contracts: body.contracts.map((entry) => {
      if (
        typeof entry.contract !== "string" ||
        typeof entry.calls !== "number" ||
        typeof entry.function !== "string"
      ) {
        throw new UpstreamError("indexer: malformed entry");
      }
      return {
        contract: entry.contract,
        calls: entry.calls,
        functionName: entry.function,
      };
    }),
  };
}

/** How far back calls are counted: 24 hours, 7 days, 30 days or 52 weeks. */
export type ActivityPeriod = "day" | "week" | "month" | "year";

/** How often one contract was called within a period. */
export interface ActiveContract {
  contract: string;
  /** what it was called for the most */
  functionName: string;
  calls: number;
  /** in the same length of time before, unless the index begins later */
  callsBefore?: number;
  /** when it was called for the first time, if that was within the period */
  firstCalledAt?: string;
  /** its calls in each step of the period, oldest first */
  steps: number[];
}

interface NewContract extends ActiveContract {
  firstCalledAt: string;
}

/** The totals are of all contracts, also of those that no list names. */
export interface ContractActivity {
  period: ActivityPeriod;
  from: string;
  /** what happened at this moment or later is not in it */
  to: string;
  stepSeconds: number;
  calls: number;
  callsBefore?: number;
  contracts: number;
  newContracts: number;
  steps: number[];
  /** the most called first */
  busiest: ActiveContract[];
  /** not new and called more than before, the largest gain first */
  rising: ActiveContract[];
  /** called for the first time, the most called first */
  newcomers: NewContract[];
  /** called less than before or not at all any more, the largest fall first */
  falling: ActiveContract[];
}

function isCount(value: unknown): value is number {
  return Number.isSafeInteger(value) && Number(value) >= 0;
}

function isMoment(value: unknown): value is string {
  return typeof value === "string" && !Number.isNaN(Date.parse(value));
}

function isListOfCounts(value: unknown): value is number[] {
  return Array.isArray(value) && value.every(isCount);
}

function readActiveContract(
  entry: Record<string, unknown>,
  stepCount: number,
): ActiveContract {
  const { contract, calls, steps } = entry;
  const callsBefore = entry.calls_before ?? undefined;
  const firstCalledAt = entry.first_called_at ?? undefined;
  if (
    typeof contract !== "string" ||
    typeof entry.function !== "string" ||
    !isCount(calls) ||
    !(callsBefore === undefined || isCount(callsBefore)) ||
    !(firstCalledAt === undefined || isMoment(firstCalledAt)) ||
    !isListOfCounts(steps) ||
    steps.length !== stepCount
  ) {
    throw new UpstreamError("indexer: malformed entry");
  }
  return {
    contract,
    functionName: entry.function,
    calls,
    callsBefore,
    firstCalledAt,
    steps,
  };
}

/** Which contracts transactions called, and how that changed. */
export async function fetchContractActivity(
  network: NetworkId,
  period: ActivityPeriod,
  signal?: AbortSignal,
): Promise<ContractActivity> {
  const body = await indexerGet<Record<string, unknown>>(
    network,
    `/contracts/activity?period=${period}`,
    signal,
  );
  const { from, to, step_seconds: stepSeconds, calls, contracts, steps } = body;
  const callsBefore = body.calls_before ?? undefined;
  const newContracts = body.new_contracts;
  if (
    !isMoment(from) ||
    !isMoment(to) ||
    !isCount(stepSeconds) ||
    !isCount(calls) ||
    !(callsBefore === undefined || isCount(callsBefore)) ||
    !isCount(contracts) ||
    !isCount(newContracts) ||
    !isListOfCounts(steps) ||
    steps.length === 0 ||
    Date.parse(from) + steps.length * stepSeconds * 1000 !== Date.parse(to)
  ) {
    throw new UpstreamError("indexer: malformed response body");
  }
  const [busiest, rising, newcomers, falling] = [
    body.busiest,
    body.rising,
    body.new,
    body.falling,
  ].map((list) => {
    if (!Array.isArray(list)) {
      throw new UpstreamError("indexer: malformed response body");
    }
    return list.map((entry) => readActiveContract(entry, steps.length));
  });
  return {
    period,
    from,
    to,
    stepSeconds,
    calls,
    callsBefore,
    contracts,
    newContracts,
    steps,
    busiest,
    rising,
    newcomers: newcomers.map(({ firstCalledAt, ...entry }) => {
      if (firstCalledAt === undefined) {
        throw new UpstreamError("indexer: malformed entry");
      }
      return { ...entry, firstCalledAt };
    }),
    falling,
  };
}

export interface LedgerSorobanStats {
  invocations: number;
  contracts: number;
  functions: number;
  /** false while the worker has not reached this ledger yet */
  indexed: boolean;
}

/** Contract activity inside one closed ledger, from the soroscan index. */
export async function fetchLedgerSoroban(
  network: NetworkId,
  sequence: number,
  signal?: AbortSignal,
): Promise<LedgerSorobanStats> {
  const body = await indexerGet<{
    invocations: number;
    contracts: number;
    functions: number;
    indexed: boolean;
  }>(network, `/ledgers/${sequence}/soroban`, signal);
  if (
    typeof body.invocations !== "number" ||
    typeof body.contracts !== "number" ||
    typeof body.functions !== "number" ||
    typeof body.indexed !== "boolean"
  ) {
    throw new UpstreamError("indexer: malformed response body");
  }
  return {
    invocations: body.invocations,
    contracts: body.contracts,
    functions: body.functions,
    indexed: body.indexed,
  };
}

/**
 * The proxy url for an asset's icon, or undefined where no indexer runs.
 * The service resolves the issuer's own SEP-1 metadata server side, so
 * viewers never talk to issuer infrastructure.
 */
export function assetIconUrl(
  network: NetworkId,
  code: string,
  issuer: string,
): string | undefined {
  const urls = NETWORKS[network].indexerUrls;
  if (urls.length === 0) {
    return undefined;
  }
  return `${urls[0]}/assets/${code}/${issuer}/icon`;
}

export interface AssetMeta {
  /** issuer-written display name; render as untrusted text */
  name?: string;
  /** issuer-written description; render as untrusted text */
  description?: string;
  domain: string;
  /** the proxy holds an icon for this asset */
  icon: boolean;
}

/**
 * The issuer-published identity of an asset, resolved server side from
 * the same SEP-1 chain as the icon. Null when the issuer publishes
 * nothing, which for most junk assets is the final answer.
 */
export async function fetchAssetMeta(
  network: NetworkId,
  code: string,
  issuer: string,
  signal?: AbortSignal,
): Promise<AssetMeta | null> {
  if (!indexerAvailable(network)) {
    return null;
  }
  const body = await indexerGet<{
    name: string;
    description: string;
    domain: string;
    icon: boolean;
  }>(network, `/assets/${code}/${issuer}/meta`, signal).catch((error) => {
    if (error instanceof UpstreamError && error.status === 404) {
      return null;
    }
    throw error;
  });
  if (body === null) {
    return null;
  }
  if (typeof body.domain !== "string" || body.domain === "") {
    throw new UpstreamError("indexer: malformed response body");
  }
  return {
    name: typeof body.name === "string" ? body.name : undefined,
    description:
      typeof body.description === "string" ? body.description : undefined,
    domain: body.domain,
    icon: body.icon === true,
  };
}
