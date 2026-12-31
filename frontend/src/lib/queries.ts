import {
  QueryClient,
  queryOptions,
  type Query,
  type QueryCache,
  type QueryFunctionContext,
  type QueryState,
} from "@tanstack/react-query";
import {
  fetchAccount,
  fetchAccountOffers,
  fetchAccountOperations,
  fetchAccountTransactions,
  fetchAssetStat,
  fetchTransactionMeta,
  fetchLatestOperations,
  fetchLedger,
  fetchLedgerOperations,
  fetchOldestLedger,
  fetchTransaction,
  fetchTransactionEffects,
  fetchTransactionOperations,
  isAbsence,
  NotFoundError,
  type AssetRef,
  type EffectRecord,
} from "@/lib/horizon/client";
import {
  archivedLedgerQuery,
  askOrOpen,
  findArchived,
} from "@/lib/archive-queries";
import { chainNow } from "@/lib/clock";
import {
  fetchFeeStats,
  fetchHealth,
  fetchLedgerEntries,
  fetchRpcTransaction,
} from "@/lib/rpc/client";
import { groupByTransaction, type HistoryEntry } from "@/lib/history";
import {
  fetchBusiestContracts,
  fetchContractActivity,
  fetchContractCounts,
  fetchContractLife,
  fetchContractTransactions,
  fetchIndexStatus,
  fetchLedgerSoroban,
  fetchPostQuantumUse,
  fetchSignatures,
  type ActivityPeriod,
  type IndexedTransaction,
  type IndexStatus,
  type LifeQuery,
  type TransactionsQuery,
} from "@/lib/indexer/client";
import {
  contractCodeKey,
  contractInstanceKey,
  contractInterface,
  decodeContractCode,
  decodeContractInstance,
  decodeLentCode,
  type BorrowedCode,
  type ContractCode,
  type ContractExecutable,
  type ContractInstance,
  type ContractInterfaceInfo,
} from "@/lib/contract";
import { canReplaceCode } from "@/lib/code-change";
import { contractNotes, type ContractNotes } from "@/lib/contract-notes";
import { fetchAccountOpening, openingLedger } from "@/lib/account-opening";
import { decodeReturnValue } from "@/lib/tx-meta";
import { builtInError } from "@/lib/failure-text";
import { UpstreamError } from "@/lib/failover";
import { fetchRecentLife, type LifeGap } from "@/lib/recent-life";
import { fetchBuildProof } from "@/lib/github/client";
import { signatureChecks } from "@/lib/signature-checks";
import type { SignatureKind } from "@/lib/signature-kinds";
import { countSignatures } from "@/lib/given-signatures";
import { hexOf } from "@/lib/hex";
import { fetchHoldings, tokensToCheck, type Holdings } from "@/lib/holdings";
import { labelsQuery, NO_LABELS } from "@/lib/labels";
import {
  decodeHostError,
  decodeTxFailure,
  type HostError,
} from "@/lib/tx-failure";
import { decodeTrace, type TxTrace } from "@/lib/tx-trace";
import { decodeXdrJson } from "@/lib/xdr-decode";
import type { ScDisplay } from "@/lib/scval";
import type { NetworkId } from "@/lib/network";

export const LEDGER_CLOSE_MS = 5000;
const INDEX_WAIT_TRIES = 12;
export const ERROR_BACKOFF_MS = 30_000;

/** Whether the last try failed, also where an earlier one did not. */
function hasFailed(state: QueryState<unknown>): boolean {
  return state.errorUpdatedAt > state.dataUpdatedAt && !isAbsence(state.error);
}

const LATELY_MS = 10 * 60_000;

/**
 * Whether there was an answer or a failure just now. Otherwise old numbers may
 * only be old because nobody has asked, as in a tab that was hidden for hours.
 */
export function wasAskedLately(
  {
    dataUpdatedAt,
    errorUpdatedAt,
  }: Pick<QueryState<unknown>, "dataUpdatedAt" | "errorUpdatedAt">,
  now: number,
): boolean {
  return now - Math.max(dataUpdatedAt, errorUpdatedAt) < LATELY_MS;
}

/** When to ask again for what could not be loaded, while it is on screen. */
function retryDelay({ state }: { state: QueryState<unknown> }): number | false {
  return hasFailed(state) ? ERROR_BACKOFF_MS : false;
}

/** Asks again at this pace while something is on screen, or sooner after a failure. */
export function refreshEvery(pace: number, isPaused: boolean) {
  return ({ state }: { state: QueryState<unknown> }): number | false =>
    isPaused ? false : hasFailed(state) ? ERROR_BACKOFF_MS : pace;
}

/**
 * Asking again changes nothing on screen until there is an answer. The library
 * drops a failure as soon as it asks again, so a page would jump between its
 * message and an empty outline. And it calls failed what only could not be
 * refreshed, so a page would take back what it shows.
 */
function keepWhatIsShown(cache: QueryCache) {
  const failures = new WeakMap<Query, Error>();
  cache.subscribe((event) => {
    const { query } = event;
    if (event.type === "observerRemoved" && query.getObserversCount() === 0) {
      failures.delete(query); // whoever comes back starts anew
    }
    if (event.type !== "updated") {
      return;
    }
    const { action } = event;
    const isEmpty = query.state.data === undefined;
    if (action.type === "error" && isEmpty) {
      failures.set(query, action.error);
    } else if (action.type === "error" && !isAbsence(action.error)) {
      query.setState({ status: "success", error: null });
    } else if (action.type === "fetch" && isEmpty && failures.has(query)) {
      query.setState({ status: "error", error: failures.get(query) });
    }
  });
}

export function createQueryClient(): QueryClient {
  const client = new QueryClient({
    defaultOptions: {
      queries: {
        retry: false, // one attempt already rotates through every provider
        refetchOnWindowFocus: false,
        refetchInterval: retryDelay,
      },
    },
  });
  keepWhatIsShown(client.getQueryCache());
  return client;
}

const EXPECTED_DETECT_MS = 7500; // one cadence (~5.5s) + RPC ingest lag (~2s)

/**
 * Cadence-locked polling: aim one poll at the moment the next ledger
 * should be visible to RPC, then burst every 500ms only while overdue.
 * Faster detection than a fixed grid with fewer requests overall.
 */
export function nextHealthPollDelay(
  closeTimeSec: number,
  nowMs: number,
): number {
  if (!Number.isFinite(closeTimeSec)) {
    return 2500;
  }
  const nextDetectMs = closeTimeSec * 1000 + EXPECTED_DETECT_MS;
  return Math.min(8000, Math.max(500, nextDetectMs - nowMs));
}

// RPC detects a new ledger ~2s after close while Horizon SSE delivers it
// ~5s after, so this is the low-latency heartbeat for the ring and the
// latest-ledger number
export function healthQuery(network: NetworkId) {
  return queryOptions({
    queryKey: [network, "rpc", "health"],
    queryFn: ({ signal }) => fetchHealth(network, signal),
    refetchInterval: (query) => {
      if (hasFailed(query.state)) {
        return ERROR_BACKOFF_MS;
      }
      const data = query.state.data;
      if (!data) {
        return 2000;
      }
      return nextHealthPollDelay(
        Number(data.latestLedgerCloseTime),
        chainNow(),
      );
    },
    staleTime: 400,
  });
}

export function feeStatsQuery(network: NetworkId) {
  return queryOptions({
    queryKey: [network, "rpc", "fee-stats"],
    queryFn: ({ signal }) => fetchFeeStats(network, signal),
    refetchInterval: refreshEvery(30_000, false),
    staleTime: 25_000,
  });
}

export function ledgerQuery(network: NetworkId, sequence: string) {
  return queryOptions({
    queryKey: [network, "horizon", "ledger", sequence],
    queryFn: ({ client, signal }) =>
      askOrOpen(
        () => fetchLedger(network, sequence, signal),
        async () => {
          const opened = await client.fetchQuery(
            archivedLedgerQuery(network, Number(sequence)),
          );
          return opened.record;
        },
      ),
    staleTime: Infinity, // a closed ledger is immutable
  });
}

/** Where the history that can be read begins. */
export function oldestLedgerQuery(network: NetworkId) {
  return queryOptions({
    queryKey: [network, "horizon", "ledger", "oldest"],
    queryFn: ({ signal }) => fetchOldestLedger(network, signal),
    staleTime: 60 * 60 * 1000,
  });
}

/**
 * The ledger is where an old transaction is, for a caller that knows. It is no
 * part of the identity: whatever is found by a hash is the same everywhere.
 */
export function txQuery(network: NetworkId, hash: string, ledger?: number) {
  return queryOptions({
    queryKey: [network, "horizon", "tx", hash],
    queryFn: ({ client, signal }) =>
      askOrOpen(
        () => fetchTransaction(network, hash, signal),
        async () => {
          const found = await findArchived(client, { network, hash, ledger });
          return { ...found.record(), is_archived: true };
        },
      ),
    staleTime: Infinity, // a confirmed transaction is immutable
    // a just-submitted transaction reaches Horizon within seconds; keep
    // looking while the page is open instead of leaving a stale 404
    refetchInterval: (query) =>
      query.state.error instanceof NotFoundError ? 10_000 : retryDelay(query),
  });
}

export function txOperationsQuery(
  network: NetworkId,
  hash: string,
  ledger?: number,
) {
  return queryOptions({
    queryKey: [network, "horizon", "tx", hash, "operations"],
    queryFn: ({ client, signal }) =>
      askOrOpen(
        () => fetchTransactionOperations(network, hash, 200, signal),
        async () => {
          const found = await findArchived(client, { network, hash, ledger });
          return { _embedded: { records: found.operations() } };
        },
      ),
    staleTime: Infinity,
    // every transaction has some, so whoever knows of none is a bit behind
    refetchInterval: (query) =>
      query.state.error instanceof NotFoundError
        ? LEDGER_CLOSE_MS
        : retryDelay(query),
  });
}

/** Which operations of a failed transaction were refused, and why. */
export function txFailureQuery(
  network: NetworkId,
  hash: string,
  resultXdr: string,
) {
  return queryOptions({
    queryKey: [network, "xdr", "failure", hash],
    queryFn: async () => (await decodeTxFailure(resultXdr)) ?? null,
    staleTime: Infinity,
  });
}

export interface SorobanDetails {
  returnValue: ScDisplay | null;
  trace: TxTrace | null;
  /** the last error raised; in a failed transaction, the one that ended it */
  lastError: HostError | null;
}

export interface TxSources {
  /** lets a trace fall back to the signed authorization entries */
  envelopeXdr?: string;
  /** lets the public archive be asked for meta RPC no longer has */
  ledger?: number;
}

/** The archive is a third party, and without its answer there are others. */
async function fetchArchivedMeta(
  client: QueryClient,
  network: NetworkId,
  hash: string,
  ledger: number,
): Promise<string | undefined> {
  try {
    const opened = await client.fetchQuery(
      archivedLedgerQuery(network, ledger),
    );
    return opened.find(hash)?.metaXdr();
  } catch {
    return undefined;
  }
}

export function txSorobanQuery(
  network: NetworkId,
  hash: string,
  sources: TxSources = {},
) {
  const { envelopeXdr, ledger } = sources;
  return queryOptions({
    // the envelope is part of the identity: without it a trace cannot fall
    // back to the authorization entries, so a caller that has no envelope
    // must not leave its thinner answer in the cache for one that does
    queryKey: [
      network,
      "rpc",
      "tx",
      hash,
      "soroban",
      envelopeXdr === undefined ? "meta" : "meta+envelope",
      ledger === undefined ? "live" : "archived",
    ],
    queryFn: async ({ client, signal }): Promise<SorobanDetails> => {
      const tx = await fetchRpcTransaction(network, hash, signal);
      // RPC drops meta after about a week. The public ledger archive keeps
      // the whole history and, unlike Horizon, its meta still carries the
      // diagnostic events a nested call tree is built from, so it is asked
      // first and Horizon is the last resort
      const live = tx.status === "NOT_FOUND" ? undefined : tx.resultMetaXdr;
      const metaXdr =
        live ??
        (ledger === undefined
          ? undefined
          : await fetchArchivedMeta(client, network, hash, ledger)) ??
        (await fetchTransactionMeta(network, hash, signal));
      // a failed call answered nothing, and its meta holds a filler there
      const returnValue =
        tx.status === "FAILED" || metaXdr === undefined
          ? undefined
          : await decodeReturnValue(metaXdr);
      const trace = await decodeTrace(metaXdr, envelopeXdr);
      const lastError =
        metaXdr === undefined ? undefined : await decodeHostError(metaXdr);
      return {
        returnValue: returnValue ?? null,
        trace: trace ?? null,
        lastError: lastError ?? null,
      };
    },
    staleTime: Infinity, // a confirmed transaction's meta is immutable
  });
}

export interface DecodedXdr {
  envelope: unknown;
  result: unknown;
  feeMeta: unknown;
}

// a confirmed transaction never changes, so its decoded form is worth
// keeping once the xdr chunk has been paid for
export function txDecodedXdrQuery(
  network: NetworkId,
  hash: string,
  blobs: { envelope?: string; result?: string; feeMeta?: string },
) {
  return queryOptions({
    queryKey: [network, "xdr", "decoded", hash],
    queryFn: async (): Promise<DecodedXdr> => ({
      envelope:
        blobs.envelope === undefined
          ? undefined
          : await decodeXdrJson(blobs.envelope, "TransactionEnvelope"),
      result:
        blobs.result === undefined
          ? undefined
          : await decodeXdrJson(blobs.result, "TransactionResult"),
      feeMeta:
        blobs.feeMeta === undefined
          ? undefined
          : await decodeXdrJson(blobs.feeMeta, "LedgerEntryChanges"),
    }),
    staleTime: Infinity,
  });
}

const EFFECTS_AT_ONCE = 200; // the most Horizon gives per request

/** How many effects are read. Hardly any transaction has more. */
export const MAX_TX_EFFECTS = 1000;

async function fetchEffects(
  network: NetworkId,
  hash: string,
  signal: AbortSignal,
): Promise<EffectRecord[]> {
  const effects: EffectRecord[] = [];
  let cursor: string | undefined;
  do {
    const page = await fetchTransactionEffects(
      network,
      hash,
      EFFECTS_AT_ONCE,
      cursor,
      signal,
    );
    const { records } = page._embedded;
    effects.push(...records);
    cursor =
      records.length < EFFECTS_AT_ONCE
        ? undefined
        : records.at(-1)?.paging_token;
  } while (cursor !== undefined && effects.length < MAX_TX_EFFECTS);
  return effects;
}

/** All effects of a transaction, because totals need every one of them. */
export function txEffectsQuery(
  network: NetworkId,
  hash: string,
  ledger?: number,
) {
  return queryOptions({
    queryKey: [network, "horizon", "tx", hash, "effects"],
    queryFn: ({ client, signal }) =>
      askOrOpen(
        () => fetchEffects(network, hash, signal),
        async () => {
          const found = await findArchived(client, { network, hash, ledger });
          return found.effects().slice(0, MAX_TX_EFFECTS);
        },
      ),
    staleTime: Infinity,
  });
}

// an account is tip-of-chain: its balances and sequence move with the
// network, so it gets a short staleness rather than the permanent cache a
// confirmed transaction earns
export function accountQuery(network: NetworkId, address: string) {
  return queryOptions({
    queryKey: [network, "horizon", "account", address],
    queryFn: ({ signal }) => fetchAccount(network, address, signal),
    staleTime: LEDGER_CLOSE_MS,
  });
}

export function assetStatQuery(
  network: NetworkId,
  { code, issuer }: Required<AssetRef>,
) {
  return queryOptions({
    queryKey: [network, "horizon", "asset", code, issuer],
    queryFn: ({ signal }) => fetchAssetStat(network, code, issuer, signal),
    staleTime: 60 * 1000,
  });
}

// an opening never changes. The ledger in the key tells the lives of an
// address apart when it was closed and opened again
export function accountOpeningQuery(
  network: NetworkId,
  address: string,
  sequence: string,
) {
  const ledger = openingLedger(sequence);
  return queryOptions({
    queryKey: [network, "account", address, "opening", ledger],
    queryFn: async ({ signal }) =>
      (await fetchAccountOpening(network, address, ledger, signal)) ?? null,
    staleTime: Infinity,
  });
}

// history is walked page by page rather than accumulated, so each page is
// its own cache entry and going back is free
export function accountOperationsQuery(
  network: NetworkId,
  address: string,
  limit: number,
) {
  return queryOptions({
    queryKey: [network, "horizon", "account", address, "operations", limit],
    queryFn: ({ signal }) =>
      fetchAccountOperations(
        network,
        address,
        { limit, hasTransactions: true },
        signal,
      ),
    staleTime: LEDGER_CLOSE_MS,
  });
}

/** When the newest transaction of an account was, or null without any. */
export function newestTransactionQuery(network: NetworkId, address: string) {
  return queryOptions({
    queryKey: [network, "horizon", "account", address, "newest-transaction"],
    queryFn: async ({ signal }) => {
      const page = await fetchAccountTransactions(
        network,
        address,
        { limit: 1 },
        signal,
      );
      return page._embedded.records.at(0)?.created_at ?? null;
    },
    staleTime: LEDGER_CLOSE_MS,
  });
}

// an open offer is live state: it can be taken or cancelled at any moment,
// so it gets the same short staleness the account itself does
export function accountOffersQuery(
  network: NetworkId,
  address: string,
  limit: number,
  cursor?: string,
) {
  return queryOptions({
    queryKey: [network, "horizon", "account", address, "offers", cursor],
    queryFn: ({ signal }) =>
      fetchAccountOffers(network, address, limit, cursor, signal),
    staleTime: LEDGER_CLOSE_MS,
  });
}

export interface ContractInstanceDetails {
  /** undefined when no live entry exists: never deployed, or deployed and
   * since archived for going unread past its ttl */
  instance: ContractInstance | undefined;
  lastModifiedLedgerSeq?: number;
  liveUntilLedgerSeq?: number;
  /** the newest one when this was read */
  latestLedger: number;
}

/** Finds out which code a contract runs that leaves this to another one. */
async function resolveBorrowed(
  network: NetworkId,
  { lender, key }: BorrowedCode,
  signal: AbortSignal,
): Promise<ContractExecutable> {
  const { entries } = await fetchLedgerEntries(network, [key], signal);
  const wasmHash = entries[0] && (await decodeLentCode(entries[0].dataXdr));
  if (wasmHash === undefined) {
    throw new Error("the code that the contract borrows could not be found");
  }
  return { kind: "wasm", wasmHash, lender };
}

// the instance is live ledger state, not a historical lookup: it does not
// age out the way a transaction's meta does, so this reads current state
// on the same short cadence account balances do
export function contractInstanceQuery(network: NetworkId, contractId: string) {
  return queryOptions({
    queryKey: [network, "rpc", "contract", contractId, "instance"],
    queryFn: async ({ signal }): Promise<ContractInstanceDetails> => {
      const key = await contractInstanceKey(contractId);
      const { entries, latestLedger } = await fetchLedgerEntries(
        network,
        [key],
        signal,
      );
      const [entry] = entries;
      if (entry === undefined) {
        return { instance: undefined, latestLedger };
      }
      const decoded = await decodeContractInstance(entry.dataXdr);
      if (decoded === undefined) {
        throw new Error("the contract's ledger entry could not be decoded");
      }
      const { executable, storage } = decoded;
      return {
        instance: {
          executable:
            executable.kind === "borrowed"
              ? await resolveBorrowed(network, executable, signal)
              : executable,
          storage,
        },
        lastModifiedLedgerSeq: entry.lastModifiedLedgerSeq,
        liveUntilLedgerSeq: entry.liveUntilLedgerSeq,
        latestLedger,
      };
    },
    staleTime: LEDGER_CLOSE_MS,
  });
}

export interface ContractCodeDetails {
  code: ContractCode | undefined;
  /** undefined when the wasm has no spec section, or is too malformed to parse */
  interface: ContractInterfaceInfo | undefined;
  notes: ContractNotes;
  /** whether a contract with this code can replace it; missing if unknown */
  canChange?: boolean;
  /** the signatures that it can check by itself; missing without code */
  checks?: SignatureKind[];
}

// keyed by hash alone, not by contract id: every contract deployed from
// the same wasm shares this entry, and the wasm at a given hash never
// changes once it exists
export function contractCodeQuery(network: NetworkId, wasmHash: string) {
  return queryOptions({
    queryKey: [network, "rpc", "contract-code", wasmHash],
    queryFn: async ({ signal }): Promise<ContractCodeDetails> => {
      const key = await contractCodeKey(wasmHash);
      const { entries } = await fetchLedgerEntries(network, [key], signal);
      const code = entries[0] && (await decodeContractCode(entries[0].dataXdr));
      if (code === undefined) {
        return { code, interface: undefined, notes: {} };
      }
      return {
        code,
        interface: await contractInterface(code.wasmBytes),
        notes: contractNotes(code.wasmBytes),
        canChange: canReplaceCode(code.wasmBytes),
        checks: signatureChecks(code.wasmBytes),
      };
    },
    staleTime: Infinity,
  });
}

const REFUSED = [403, 429];

function isRefused(error: Error | null): boolean {
  return error instanceof UpstreamError && REFUSED.includes(error.status ?? 0);
}

/** Whether GitHub built the code with this hash from a repository. */
export function buildProofQuery(repository: string, hash: string) {
  return queryOptions({
    queryKey: ["github", "build", repository, hash],
    queryFn: ({ signal }) => fetchBuildProof(repository, hash, signal),
    staleTime: 60 * 60 * 1000,
    // whoever asked too often has to wait for up to an hour
    refetchInterval: (query) =>
      isRefused(query.state.error) ? false : retryDelay(query),
  });
}

export interface ContractHoldings extends Holdings {
  /** whether the list of known tokens was there to look for them */
  hasList: boolean;
}

/** What a contract holds, of the tokens that somebody can think of. */
export function holdingsQuery(
  network: NetworkId,
  contractId: string,
  instance: ContractInstance,
) {
  return queryOptions({
    queryKey: [network, "rpc", "contract", contractId, "holdings"],
    queryFn: async ({ client, signal }): Promise<ContractHoldings> => {
      const labels = await client
        .fetchQuery(labelsQuery(network))
        .catch(() => undefined);
      const tokens = tokensToCheck(network, instance, labels ?? NO_LABELS);
      return {
        ...(await fetchHoldings(network, contractId, tokens, signal)),
        hasList: labels !== undefined,
      };
    },
    staleTime: LEDGER_CLOSE_MS,
    refetchInterval: (query) =>
      query.state.data?.hasList === false
        ? ERROR_BACKOFF_MS
        : retryDelay(query),
  });
}

export interface NamedContractError {
  name: string;
  /** plain words for an error of the contracts built into the network */
  reason?: string;
  /** what the contract's author wrote about it; untrusted text */
  doc?: string;
}

function envelopeHolds(envelopeXdr: string, hash: string): boolean {
  const bytes = Uint8Array.from(atob(envelopeXdr), (char) =>
    char.charCodeAt(0),
  );
  return hexOf(bytes).includes(hash);
}

/**
 * What a contract calls one of its own numbered errors. An upgrade can
 * renumber them, so the name only counts when the transaction's envelope
 * lists the code the contract runs today as something it was going to read.
 */
export function contractErrorQuery(
  network: NetworkId,
  contractId: string,
  code: string,
  tx: { hash: string; envelopeXdr: string },
) {
  return queryOptions({
    queryKey: [network, "rpc", "contract", contractId, "error", code, tx.hash],
    queryFn: async ({ client }): Promise<NamedContractError | null> => {
      const { instance } = await client.fetchQuery(
        contractInstanceQuery(network, contractId),
      );
      if (instance === undefined) {
        return null;
      }
      if (instance.executable.kind === "stellarAsset") {
        return builtInError(code) ?? null;
      }
      const { wasmHash } = instance.executable;
      if (!envelopeHolds(tx.envelopeXdr, wasmHash)) {
        return null;
      }
      const details = await client.fetchQuery(
        contractCodeQuery(network, wasmHash),
      );
      const named = details.interface?.errors
        .flatMap(({ cases }) => cases)
        .find(({ value }) => String(value) === code);
      return named === undefined
        ? null
        : { name: named.name, doc: named.doc || undefined };
    },
    staleTime: Infinity,
  });
}

export interface ContractInvocations {
  /** one row per top-level invocation of the contract, most recent first */
  entries: HistoryEntry[];
  /** all of them as the index has them, also those Horizon did not answer for */
  indexed: IndexedTransaction[];
  nextCursor?: string;
  /** how far the index had read when it gave this page */
  indexStatus?: IndexStatus;
}

const LEDGER_OPS_PAGE = 200;
// the whole ledger loads up front so its summary covers every transaction;
// the cap only guards against a pathological set, far above normal ledgers
const LEDGER_OPS_MAX_PAGES = 8;

export interface LedgerActivity {
  /** one row per transaction, in the order the ledger applied them */
  entries: HistoryEntry[];
  /** true when the ledger held more operations than the load cap */
  truncated: boolean;
}

async function fetchLedgerActivity(
  network: NetworkId,
  sequence: string,
  hasFees: boolean,
  signal: AbortSignal,
): Promise<LedgerActivity> {
  const records = [];
  let cursor: string | undefined;
  let truncated = false;
  for (let page = 0; page < LEDGER_OPS_MAX_PAGES; page++) {
    const batch = await fetchLedgerOperations(
      network,
      sequence,
      { limit: LEDGER_OPS_PAGE, cursor, hasTransactions: hasFees },
      signal,
    );
    records.push(...batch._embedded.records);
    if (batch._embedded.records.length < LEDGER_OPS_PAGE) {
      break;
    }
    cursor = records[records.length - 1].paging_token;
    truncated = page === LEDGER_OPS_MAX_PAGES - 1;
  }
  return {
    entries: groupByTransaction(records),
    truncated,
  };
}

/**
 * What a ledger did. The fees are part of the transactions, which take four
 * times as much data, so a page that shows no fees does without them.
 */
export function ledgerOperationsQuery(
  network: NetworkId,
  sequence: string,
  hasFees = true,
) {
  return queryOptions({
    queryKey: [network, "horizon", "ledger", sequence, "operations", hasFees],
    queryFn: ({ client, signal }) =>
      askOrOpen<LedgerActivity>(
        () => fetchLedgerActivity(network, sequence, hasFees, signal),
        async () => {
          const ledger = Number(sequence);
          const opened = await client.fetchQuery(
            archivedLedgerQuery(network, ledger),
          );
          return {
            entries: groupByTransaction(opened.operations()).map((entry) => ({
              ...entry,
              archivedIn: ledger,
            })),
            truncated: false,
          };
        },
      ),
    staleTime: Infinity, // a closed ledger's contents never change
  });
}

/** What happened last on the whole network, the newest first. */
export function latestOperationsQuery(network: NetworkId) {
  return queryOptions({
    queryKey: [network, "horizon", "operations", "latest"],
    queryFn: async ({ signal }): Promise<LedgerActivity> => {
      const page = await fetchLatestOperations(
        network,
        LEDGER_OPS_PAGE,
        signal,
      );
      return {
        entries: groupByTransaction(page._embedded.records),
        truncated: false,
      };
    },
    staleTime: LEDGER_CLOSE_MS,
  });
}

const COUNT_FAILED = 500;
const COUNT_REST_MS = 5000;
const restsUntil = new WeakMap<Query, number>();

/** Asks for a count. The index takes a rest after one that failed. */
function askForCount<Count>(ask: (signal: AbortSignal) => Promise<Count>) {
  return async ({ client, queryKey, signal }: QueryFunctionContext) => {
    const query = client.getQueryCache().find({ queryKey })!;
    const rest = (restsUntil.get(query) ?? 0) - Date.now();
    if (rest > 0) {
      await new Promise((isOver) => setTimeout(isOver, rest));
    }
    try {
      return await ask(signal);
    } catch (error) {
      if (error instanceof UpstreamError && error.status === COUNT_FAILED) {
        restsUntil.set(query, Date.now() + COUNT_REST_MS);
      }
      throw error;
    }
  };
}

export function busiestContractsQuery(network: NetworkId) {
  return queryOptions({
    queryKey: [network, "indexer", "busiest-contracts"],
    queryFn: askForCount((signal) => fetchBusiestContracts(network, signal)),
    staleTime: 60_000,
  });
}

/** Which contracts can check post-quantum signatures, and what was signed. */
export function postQuantumQuery(network: NetworkId) {
  return queryOptions({
    queryKey: [network, "indexer", "post-quantum"],
    queryFn: ({ signal }) => fetchPostQuantumUse(network, signal),
    staleTime: 60_000,
  });
}

/**
 * What accounts signed beside the envelope, and with which kind of signature.
 * Most transactions have nothing of it, which the envelope itself can tell.
 */
export function givenSignaturesQuery(
  network: NetworkId,
  hash: string,
  envelopeXdr = "",
) {
  return queryOptions({
    queryKey: [network, "indexer", "tx", hash, "given-signatures"],
    queryFn: async ({ signal }) => {
      const { onEnvelope, hasMore } = await countSignatures(envelopeXdr);
      return hasMore
        ? (await fetchSignatures(network, hash, signal)).slice(onEnvelope)
        : [];
    },
    staleTime: Infinity, // a confirmed transaction is immutable
  });
}

/** Which contracts are called, over a period. */
export function contractActivityQuery(
  network: NetworkId,
  period: ActivityPeriod,
) {
  return queryOptions({
    queryKey: [network, "indexer", "contract-activity", period],
    queryFn: askForCount((signal) =>
      fetchContractActivity(network, period, signal),
    ),
    refetchInterval: refreshEvery(5 * 60_000, false),
    refetchOnWindowFocus: true,
    staleTime: 60_000,
  });
}

/** How often certain contracts were called, if there are any. */
export function contractCountsQuery(
  network: NetworkId,
  contracts: string[],
  period: ActivityPeriod = "week",
) {
  return queryOptions({
    queryKey: [network, "indexer", "contract-counts", period, contracts],
    queryFn: askForCount((signal) =>
      fetchContractCounts(network, contracts, period, signal),
    ),
    enabled: contracts.length > 0,
    refetchInterval: refreshEvery(5 * 60_000, false),
    refetchOnWindowFocus: true,
    staleTime: 60_000,
  });
}

export function ledgerSorobanQuery(network: NetworkId, sequence: number) {
  return queryOptions({
    queryKey: [network, "indexer", "ledger", sequence, "soroban"],
    queryFn: ({ signal }) => fetchLedgerSoroban(network, sequence, signal),
    // the answer is final once indexed; until then the worker may catch up,
    // which takes seconds for a new ledger, so asking again soon is enough
    staleTime: LEDGER_CLOSE_MS,
    refetchInterval: (query) =>
      query.state.data?.indexed === false &&
      query.state.dataUpdateCount < INDEX_WAIT_TRIES
        ? LEDGER_CLOSE_MS
        : retryDelay(query),
  });
}

/** What happened to a contract itself, a page at a time, newest first. */
export function contractLifeQuery(
  network: NetworkId,
  contractId: string,
  { what, cursor }: LifeQuery = {},
) {
  return queryOptions({
    queryKey: [
      network,
      "indexer",
      "contract",
      contractId,
      "life",
      what ?? "",
      cursor,
    ],
    queryFn: ({ signal }) =>
      fetchContractLife(network, contractId, { what, cursor }, signal),
    staleTime: cursor === undefined ? 60_000 : Infinity,
  });
}

/** What happened to it since, where the index ends before its last change. */
export function recentLifeQuery(
  network: NetworkId,
  contractId: string,
  gap: LifeGap,
) {
  return queryOptions({
    queryKey: [network, "archive", "contract", contractId, "life", gap],
    queryFn: ({ signal }) => fetchRecentLife(network, contractId, gap, signal),
    staleTime: Infinity, // closed ledgers are immutable
  });
}

/**
 * Transactions that invoked this contract directly, newest first, across
 * the contract's entire history. A cross-contract call does not appear
 * here: the contract the transaction invoked directly is the one indexed.
 */
export function contractInvocationsQuery(
  network: NetworkId,
  contractId: string,
  query: TransactionsQuery,
) {
  return queryOptions({
    queryKey: [
      network,
      "indexer",
      "contract",
      contractId,
      "invocations",
      query.functionName ?? "",
      query.from ?? "",
      query.to ?? "",
      query.cursor,
    ],
    queryFn: async ({ signal }): Promise<ContractInvocations> => {
      const [page, indexStatus] = await Promise.all([
        fetchContractTransactions(network, contractId, query, signal),
        // the page is worth showing even when nothing says how fresh it is
        fetchIndexStatus(network, signal).catch(() => undefined),
      ]);
      const operations = await Promise.all(
        page.transactions.map(async (transaction) => {
          try {
            const operationsPage = await fetchTransactionOperations(
              network,
              transaction.txHash,
              1,
              signal,
            );
            return operationsPage._embedded.records[0];
          } catch {
            return undefined; // one unreachable transaction should not sink the page
          }
        }),
      );
      const entries: HistoryEntry[] = [];
      page.transactions.forEach((transaction, index) => {
        const operation = operations[index];
        if (operation !== undefined) {
          entries.push({
            hash: transaction.txHash,
            lastToken: operation.paging_token,
            operations: [operation],
          });
        }
      });
      if (entries.length === 0 && page.transactions.length > 0) {
        throw new Error("no indexed transaction could be loaded");
      }
      return {
        entries,
        indexed: page.transactions,
        nextCursor: page.nextCursor,
        indexStatus,
      };
    },
    // pages behind a cursor are settled history; only the newest page moves
    staleTime: query.cursor === undefined ? LEDGER_CLOSE_MS : Infinity,
  });
}
