import {
  Account,
  Contract,
  StrKey,
  TransactionBuilder,
} from "@stellar/stellar-sdk/base";
import { fetchJsonWithFailover, UpstreamError } from "@/lib/failover";
import { NETWORKS, type NetworkId } from "@/lib/network";

interface JsonRpcResponse<T> {
  id?: number | string;
  result?: T;
  error?: unknown;
}

export interface RpcHealth {
  status: string;
  latestLedger: number;
  latestLedgerCloseTime: number | string; // string on some providers per the wire
  oldestLedger: number;
  oldestLedgerCloseTime: number | string;
  ledgerRetentionWindow: number;
}

let nextRequestId = 1;

function errorMessage(error: unknown) {
  if (error !== null && typeof error === "object" && "message" in error) {
    return String((error as { message: unknown }).message);
  }
  return typeof error === "string" ? error : JSON.stringify(error);
}

const INVALID_PARAMS = -32602;

// every provider refuses the same bad call, so asking the next one is waste
function isCallersFault(error: unknown): boolean {
  return (
    error !== null &&
    typeof error === "object" &&
    "code" in error &&
    error.code === INVALID_PARAMS
  );
}

export async function rpcCall<T>(
  network: NetworkId,
  method: string,
  params?: unknown,
  signal?: AbortSignal,
): Promise<T> {
  const requestId = nextRequestId++;
  const { status, ok, body } = await fetchJsonWithFailover<JsonRpcResponse<T>>(
    NETWORKS[network].rpcUrls,
    "",
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: requestId, method, params }),
    },
    signal,
    (reply) => {
      if (reply.error !== undefined) {
        return isCallersFault(reply.error)
          ? undefined
          : new UpstreamError(`${method}: ${errorMessage(reply.error)}`);
      }
      if (!("result" in reply)) {
        return new UpstreamError(`${method}: response has no result`);
      }
      if (reply.id !== undefined && String(reply.id) !== String(requestId)) {
        return new UpstreamError(`${method}: response id mismatch`);
      }
      return undefined;
    },
  );
  if (!ok) {
    throw new UpstreamError(`rpc ${status} for ${method}`, status);
  }
  if (body.error !== undefined) {
    throw new UpstreamError(`${method}: ${errorMessage(body.error)}`);
  }
  return body.result as T;
}

export interface RpcTransaction {
  status: "SUCCESS" | "FAILED" | "NOT_FOUND";
  resultMetaXdr?: string;
}

/**
 * NOT_FOUND is a valid answer, not a provider failure: it also covers
 * transactions older than the provider's retention window. The caller
 * must validate the hash shape before sending it.
 */
export async function fetchRpcTransaction(
  network: NetworkId,
  hash: string,
  signal?: AbortSignal,
): Promise<RpcTransaction> {
  const tx = await rpcCall<RpcTransaction>(
    network,
    "getTransaction",
    { hash },
    signal,
  );
  if (typeof tx?.status !== "string") {
    throw new UpstreamError("getTransaction: malformed response body");
  }
  return tx;
}

interface FeePercentiles {
  max: string;
  min: string;
  p50: string;
  p90: string;
  p99: string;
}

export interface RpcFeeStats {
  /** over the last ledgers, counting every contract call in them */
  sorobanInclusionFee?: {
    transactionCount?: string;
    ledgerCount?: number;
  };
  inclusionFee: FeePercentiles;
  latestLedger: number;
}

/** How many contract calls a ledger held lately, on average. */
export function callsPerLedger({
  sorobanInclusionFee: { transactionCount, ledgerCount } = {},
}: RpcFeeStats): number | undefined {
  const calls = Number(transactionCount) / Number(ledgerCount);
  return Number.isFinite(calls) ? calls : undefined;
}

export async function fetchFeeStats(
  network: NetworkId,
  signal?: AbortSignal,
): Promise<RpcFeeStats> {
  const stats = await rpcCall<RpcFeeStats>(
    network,
    "getFeeStats",
    undefined,
    signal,
  );
  if (typeof stats?.inclusionFee?.p50 !== "string") {
    throw new UpstreamError("getFeeStats: malformed response body");
  }
  return stats;
}

export async function fetchHealth(
  network: NetworkId,
  signal?: AbortSignal,
): Promise<RpcHealth> {
  const health = await rpcCall<RpcHealth>(
    network,
    "getHealth",
    undefined,
    signal,
  );
  if (
    typeof health?.latestLedger !== "number" ||
    typeof health?.status !== "string"
  ) {
    throw new UpstreamError("getHealth: malformed response body");
  }
  return health;
}

export interface RpcLedgerEntry {
  dataXdr: string;
  lastModifiedLedgerSeq: number;
  liveUntilLedgerSeq?: number;
}

/** What a provider has under some keys, and how far it had read by then. */
export interface RpcLedgerEntries {
  /** only those that exist, in any order */
  entries: RpcLedgerEntry[];
  latestLedger: number;
}

/**
 * A ledger key with no live entry is a valid answer, not a provider
 * failure: the caller learns this from an empty `entries` array, never
 * an error. Reads the current, tip-of-chain ledger state, so a caller
 * should not cache the answer as if it were immutable.
 */
export async function fetchLedgerEntries(
  network: NetworkId,
  keys: string[],
  signal?: AbortSignal,
): Promise<RpcLedgerEntries> {
  const result = await rpcCall<{
    latestLedger?: number;
    entries?: Array<{
      xdr?: string;
      lastModifiedLedgerSeq?: number;
      liveUntilLedgerSeq?: number;
    }>;
  }>(network, "getLedgerEntries", { keys }, signal);
  if (
    !Array.isArray(result?.entries) ||
    typeof result.latestLedger !== "number"
  ) {
    throw new UpstreamError("getLedgerEntries: malformed response body");
  }
  const entries = result.entries.map((entry) => {
    if (
      typeof entry.xdr !== "string" ||
      typeof entry.lastModifiedLedgerSeq !== "number"
    ) {
      throw new UpstreamError("getLedgerEntries: malformed entry");
    }
    return {
      dataXdr: entry.xdr,
      lastModifiedLedgerSeq: entry.lastModifiedLedgerSeq,
      liveUntilLedgerSeq: entry.liveUntilLedgerSeq,
    };
  });
  return { entries, latestLedger: result.latestLedger };
}

/**
 * What a contract answers to a question without arguments, as base64. Nothing
 * is sent to the network, so this needs no account that exists. Undefined when
 * the contract gives no answer.
 */
export async function askContract(
  network: NetworkId,
  contractId: string,
  question: string,
  signal?: AbortSignal,
): Promise<string | undefined> {
  const nobody = StrKey.encodeEd25519PublicKey(new Uint8Array(32));
  const transaction = new TransactionBuilder(new Account(nobody, "0"), {
    fee: "100",
    networkPassphrase: NETWORKS[network].passphrase,
  })
    .addOperation(new Contract(contractId).call(question))
    .setTimeout(0)
    .build()
    .toEnvelope()
    .toXdr("base64");
  const { error, results } = await rpcCall<{
    error?: string;
    results?: { xdr?: string }[];
  }>(network, "simulateTransaction", { transaction }, signal);
  return error === undefined ? results?.[0]?.xdr : undefined;
}
