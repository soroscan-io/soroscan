import { fetchJsonWithFailover, UpstreamError } from "@/lib/failover";
import { readPlace, type LedgerPlace } from "@/lib/ledger-place";
import { NETWORKS, type NetworkId } from "@/lib/network";
import {
  isPostQuantumKind,
  isSignatureKind,
  type PostQuantumKind,
  type SignatureKind,
} from "@/lib/signature-kinds";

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

/** Whether soroscan tells how a transaction was signed. */
export function signaturesAvailable(network: NetworkId): boolean {
  return NETWORKS[network].signatureUrls.length > 0;
}

/** An answer of the indexer, in which any part may be missing. */
export async function indexerGet<T>(
  network: NetworkId,
  path: string,
  signal?: AbortSignal,
  urls = NETWORKS[network].indexerUrls,
): Promise<Partial<T>> {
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

/** The ledgers that the index has, without a gap from the first to the last. */
export interface IndexedLedgers {
  firstLedger: number;
  lastLedger: number;
}

const FIRST_USED_LEDGER = 3; // there are no transactions before it

export function isFromStart({ firstLedger }: IndexedLedgers): boolean {
  return firstLedger <= FIRST_USED_LEDGER;
}

/** Whether the index goes on until another history begins, or further. */
export function reaches({ lastLedger }: IndexedLedgers, oldest: number) {
  return lastLedger + 1 >= oldest;
}

/** Where the index found a hash. */
export interface TransactionLedgers extends IndexedLedgers {
  /** it keeps a part of each hash, so another one can be in there instead */
  ledgers: number[];
}

/** The caller must validate the hash shape before interpolating it. */
export async function fetchTransactionLedgers(
  network: NetworkId,
  hash: string,
  signal?: AbortSignal,
): Promise<TransactionLedgers> {
  const {
    ledgers,
    first_ledger: firstLedger,
    last_ledger: lastLedger,
  } = await indexerGet<{
    ledgers: number[];
    first_ledger: number;
    last_ledger: number;
  }>(network, `/transactions/${hash}/ledgers`, signal);
  if (
    !isListOfCounts(ledgers) ||
    !isCount(firstLedger) ||
    !isCount(lastLedger)
  ) {
    throw new UpstreamError("indexer: malformed response body");
  }
  return { ledgers, firstLedger, lastLedger };
}

/** How much of a token went one way. */
export interface PastAmount {
  /** XLM, CODE-ISSUER or the contract of a token; its code is untrusted text */
  token: string;
  /** in the smallest unit; missing where a failed transaction left it open */
  amount?: string;
}

/** A transaction as the index keeps it, which tells its main operation. */
export interface PastTransaction extends LedgerPlace {
  closedAt: string;
  succeeded: boolean;
  /** what the main operation was; there can be kinds this site has no name for */
  kind: string;
  /** how many operations there are in all */
  operations: number;
  /** the account that the main operation acts for */
  source: string;
  other?: string;
  sent?: PastAmount;
  received?: PastAmount;
  functionName?: string;
}

/** Some transactions of one account. */
export interface PastTransactionsPage extends IndexedLedgers {
  /** newest first */
  transactions: PastTransaction[];
  /** the place that everything on the next page is older than, if there is one */
  next?: string;
  /**
   * how many the index does not list, in the whole history, of those whose
   * main operation was the account's own. What failed or only placed an offer
   * can be missing uncounted where the account sent or paid for it only
   */
  leftOut: number;
  /** when the last of its ledgers closed */
  lastClosedAt?: string;
  /** the oldest one of the account that is listed */
  first?: PastTransaction;
}

export interface PastTransactionsQuery {
  /** a place, to go on with what is older */
  before?: string;
  /** RFC 3339 upper bound on the ledger close time */
  to?: string;
}

/**
 * What an account did or took part in since the first ledger, newest first.
 * The caller must validate the address shape before interpolating it.
 */
export async function fetchAccountTransactions(
  network: NetworkId,
  address: string,
  { before, to }: PastTransactionsQuery = {},
  signal?: AbortSignal,
): Promise<PastTransactionsPage> {
  const params = new URLSearchParams({ limit: String(INDEXER_PAGE) });
  if (before !== undefined) {
    params.set("before", before);
  }
  if (to !== undefined) {
    params.set("to", to);
  }
  const body = await indexerGet<{
    transactions: Entry[];
    next: string | null;
    left_out: number;
    first_ledger: number;
    last_ledger: number;
    last_closed_at: string | null;
    first: Entry | null;
  }>(network, `/accounts/${address}/transactions?${params}`, signal);
  const {
    transactions,
    left_out: leftOut,
    first_ledger: firstLedger,
    last_ledger: lastLedger,
  } = body;
  const next = body.next ?? undefined;
  const lastClosedAt = body.last_closed_at ?? undefined;
  if (
    !Array.isArray(transactions) ||
    !isCount(leftOut) ||
    !isCount(firstLedger) ||
    !isCount(lastLedger) ||
    !(next === undefined || isPlace(next)) ||
    !(lastClosedAt === undefined || isMoment(lastClosedAt))
  ) {
    throw new UpstreamError("indexer: malformed response body");
  }
  const page = {
    transactions: transactions.map(readPastTransaction),
    next,
    leftOut,
    firstLedger,
    lastLedger,
    lastClosedAt,
    first: body.first == null ? undefined : readPastTransaction(body.first),
  };
  const newest = page.transactions.at(0);
  if (to && newest && Date.parse(newest.closedAt) > Date.parse(to)) {
    // a server that does not know this bound passes over it in silence
    throw new UpstreamError("indexer: no answer for this time");
  }
  return page;
}

function isPlace(value: unknown): value is string {
  return typeof value === "string" && readPlace(value) !== undefined;
}

export function isTextOrNone(
  value: unknown,
): value is string | null | undefined {
  return value == null || typeof value === "string";
}

function readPastTransaction(entry: Entry): PastTransaction {
  const { ledger, place, closed_at: closedAt, succeeded, kind } = entry;
  const { operations, source, other, function: functionName } = entry;
  if (
    !isPlace(`${ledger}-${place}`) ||
    !isCount(ledger) ||
    !isCount(place) ||
    !isMoment(closedAt) ||
    typeof succeeded !== "boolean" ||
    typeof kind !== "string" ||
    !isCount(operations) ||
    typeof source !== "string" ||
    !isTextOrNone(other) ||
    !isTextOrNone(functionName)
  ) {
    throw new UpstreamError("indexer: malformed entry");
  }
  return {
    ledger,
    place,
    closedAt,
    succeeded,
    kind,
    operations,
    source,
    other: other ?? undefined,
    sent: readPastAmount(entry.sent),
    received: readPastAmount(entry.received),
    functionName: functionName ?? undefined,
  };
}

function readPastAmount(value: unknown): PastAmount | undefined {
  if (value == null) {
    return undefined;
  }
  const { token, amount } = value as Entry;
  if (
    typeof token !== "string" ||
    !isTextOrNone(amount) ||
    (amount != null && !/^\d+$/.test(amount))
  ) {
    throw new UpstreamError("indexer: malformed amount");
  }
  return { token, amount: amount ?? undefined };
}

// what can happen to a contract itself, in the words of the index
const LIFE_KINDS = ["created", "changed", "restored", "extended"] as const;

export type LifeKind = (typeof LIFE_KINDS)[number];

/** Something that happened to a contract itself: it was made, for example. */
export interface LifeEvent {
  what: LifeKind;
  ledger: number;
  closedAt: string;
  txHash: string;
  /** the account that asked for it */
  source: string;
  /** the contract that it called for this, missing when it needed none */
  called?: string;
  functionName?: string;
  /** whose address that of a new contract is made from, where they said so */
  deployer?: string;
  /** what it runs from then on: a hash, "token", or OWNER:TAG */
  code?: string;
  /** the last ledger for which it is kept from then on */
  until?: number;
}

export interface LifeQuery {
  /** keep only what is of this kind */
  what?: LifeKind;
  cursor?: string;
}

/** A part of all that happened to a contract, the newest first. */
export interface LifePage {
  events: LifeEvent[];
  nextCursor?: string;
  /** how it began; missing when it is younger than the index */
  made?: LifeEvent;
  /** how often each happened in all */
  counts: Record<LifeKind, number>;
  /** the newest ledger that the index has */
  lastLedger: number;
  lastClosedAt: string;
}

function readLifeEvent(entry: Entry): LifeEvent {
  const { ledger, closed_at: closedAt, hash: txHash, source, called } = entry;
  const { function: functionName, deployer, code, until } = entry;
  const what = LIFE_KINDS.find((kind) => kind === entry.what);
  if (
    what === undefined ||
    !isCount(ledger) ||
    !isMoment(closedAt) ||
    typeof txHash !== "string" ||
    typeof source !== "string" ||
    !isTextOrNone(called) ||
    !isTextOrNone(functionName) ||
    !isTextOrNone(deployer) ||
    !isTextOrNone(code) ||
    !(until === undefined || isCount(until))
  ) {
    throw new UpstreamError("indexer: malformed event");
  }
  return {
    what,
    ledger,
    closedAt,
    txHash,
    source,
    called: called ?? undefined,
    functionName: functionName ?? undefined,
    deployer: deployer ?? undefined,
    code: code ?? undefined,
    until,
  };
}

function readLifeCounts(counts: Entry): Record<LifeKind, number> {
  const { created, changed, restored, extended } = counts;
  if (
    !isCount(created) ||
    !isCount(changed) ||
    !isCount(restored) ||
    !isCount(extended)
  ) {
    throw new UpstreamError("indexer: malformed counts");
  }
  return { created, changed, restored, extended };
}

/**
 * What happened to a contract itself, newest first: when it was made, when it
 * got other code, and who paid to keep it. What it did when somebody called it
 * is no part of this.
 */
export async function fetchContractLife(
  network: NetworkId,
  contractId: string,
  query: LifeQuery = {},
  signal?: AbortSignal,
): Promise<LifePage> {
  const params = new URLSearchParams({ limit: String(INDEXER_PAGE) });
  if (query.what !== undefined) {
    params.set("what", query.what);
  }
  if (query.cursor !== undefined) {
    params.set("before", query.cursor);
  }
  const { events, made, counts, next, ...covered } = await indexerGet<{
    events: Entry[];
    made: Entry;
    counts: Entry;
    next: string;
    last_ledger: number;
    last_closed_at: string;
  }>(network, `/contracts/${contractId}/life?${params.toString()}`, signal);
  const { last_ledger: lastLedger, last_closed_at: lastClosedAt } = covered;
  if (
    !Array.isArray(events) ||
    !counts ||
    !isCount(lastLedger) ||
    !isMoment(lastClosedAt)
  ) {
    throw new UpstreamError("indexer: malformed response body");
  }
  return {
    events: events.map(readLifeEvent),
    nextCursor: typeof next === "string" ? next : undefined,
    made: made ? readLifeEvent(made) : undefined,
    counts: readLifeCounts(counts),
    lastLedger,
    lastClosedAt,
  };
}

export interface MadeSignature {
  /** missing for a key that the transaction does not name */
  signer?: string;
  kind: SignatureKind;
}

/**
 * Those of the envelope first, in its order, then those that contracts asked
 * for.
 */
export async function fetchSignatures(
  network: NetworkId,
  hash: string,
  signal?: AbortSignal,
): Promise<MadeSignature[]> {
  const { signatures } = await indexerGet<{
    signatures: { signer?: string | null; type?: string }[];
  }>(network, `/transactions/${hash}`, signal, NETWORKS[network].signatureUrls);
  if (!Array.isArray(signatures)) {
    throw new UpstreamError("indexer: malformed response body");
  }
  return signatures.map(({ signer, type }) => ({
    signer: signer ?? undefined,
    // the API can learn of a kind before this site does
    kind: isSignatureKind(type) ? type : "unknown",
  }));
}

/** A smart account that signed with a post-quantum signature. */
export interface PostQuantumAccount {
  account: string;
  /** what it signed with, at least one */
  kinds: PostQuantumKind[];
  signatures: number;
  lastSignedAt: string;
}

/** A post-quantum signature that the network accepted. */
export interface PostQuantumSignature {
  txHash: string;
  closedAt: string;
  account: string;
  /** what the transaction called, missing when it made a new contract */
  contract?: string;
  functionName?: string;
  kind: PostQuantumKind;
}

/** A contract whose code can check post-quantum signatures. */
export interface PostQuantumContract {
  contract: string;
  /** the hash of its code, which many contracts can share */
  program: string;
  /** at least one */
  kinds: PostQuantumKind[];
  /** when it took up that code */
  since: string;
}

/** The newest of each, which can be fewer than there are. */
export interface PostQuantumLists {
  accounts: PostQuantumAccount[];
  signatures: PostQuantumSignature[];
  contracts: PostQuantumContract[];
}

export interface PostQuantumUse extends PostQuantumLists {
  /** how many there are in all */
  totals: Record<keyof PostQuantumLists | "programs", number>;
}

export type Entry = Record<string, unknown>;

export async function fetchPostQuantumUse(
  network: NetworkId,
  signal?: AbortSignal,
): Promise<PostQuantumUse> {
  const body = await indexerGet<
    Record<keyof PostQuantumLists, Entry[]> & { totals: Entry }
  >(network, "/post-quantum", signal);
  const { totals, accounts, signatures, contracts } = body;
  if (
    !Array.isArray(accounts) ||
    !Array.isArray(signatures) ||
    !Array.isArray(contracts)
  ) {
    throw new UpstreamError("indexer: malformed response body");
  }
  const total = (name: string) => {
    const value = totals?.[name];
    if (!isCount(value)) {
      throw new UpstreamError("indexer: malformed totals");
    }
    return value;
  };
  return {
    totals: {
      accounts: total("accounts"),
      signatures: total("signatures"),
      contracts: total("contracts"),
      programs: total("programs"),
    },
    accounts: accounts.map(readAccount),
    signatures: signatures.map(readSignature),
    contracts: contracts.map(readContract),
  };
}

function readAccount(entry: Entry): PostQuantumAccount {
  const { account, types, signatures, last_signed_at: lastSignedAt } = entry;
  if (
    typeof account !== "string" ||
    !Array.isArray(types) ||
    !isCount(signatures) ||
    !isMoment(lastSignedAt)
  ) {
    throw new UpstreamError("indexer: malformed account");
  }
  const kinds = types.filter(isPostQuantumKind);
  return { account, kinds, signatures, lastSignedAt };
}

function readSignature(entry: Entry): PostQuantumSignature {
  const { transaction_hash: txHash, closed_at: closedAt } = entry;
  const { account, contract, function: functionName, type: kind } = entry;
  const isTextOrNull = (value: unknown): value is string | null =>
    value === null || typeof value === "string";
  if (
    typeof txHash !== "string" ||
    !isMoment(closedAt) ||
    typeof account !== "string" ||
    !isTextOrNull(contract) ||
    !isTextOrNull(functionName) ||
    !isPostQuantumKind(kind)
  ) {
    throw new UpstreamError("indexer: malformed signature");
  }
  return {
    txHash,
    closedAt,
    account,
    contract: contract ?? undefined,
    functionName: functionName ?? undefined,
    kind,
  };
}

function readContract(entry: Entry): PostQuantumContract {
  const { contract, program, types, since } = entry;
  if (
    typeof contract !== "string" ||
    typeof program !== "string" ||
    !Array.isArray(types) ||
    !isMoment(since)
  ) {
    throw new UpstreamError("indexer: malformed contract");
  }
  return { contract, program, kinds: types.filter(isPostQuantumKind), since };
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
export interface ContractUse {
  contract: string;
  /** what it was called for the most, unless nobody called it */
  functionName?: string;
  calls: number;
  /** in the same length of time before, unless the index begins later */
  callsBefore?: number;
  /** when it was called for the first time, if that was within the period */
  firstCalledAt?: string;
  /** its calls in each step of the period, oldest first */
  steps: number[];
}

/** A contract of a list, which only names those that are called. */
export interface ActiveContract extends ContractUse {
  functionName: string;
}

/** A contract that was asked for, called or not. */
export interface CountedContract extends ContractUse {
  /** when it was called for the first time, whenever that was */
  inUseSince?: string;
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

export function isCount(value: unknown): value is number {
  return Number.isSafeInteger(value) && Number(value) >= 0;
}

export function isMoment(value: unknown): value is string {
  return typeof value === "string" && !Number.isNaN(Date.parse(value));
}

function isListOfCounts(value: unknown): value is number[] {
  return Array.isArray(value) && value.every(isCount);
}

function readUse(
  entry: Record<string, unknown>,
  firstCall: unknown,
  stepCount: number,
): ContractUse {
  const { contract, calls, steps, function: functionName } = entry;
  const callsBefore = entry.calls_before ?? undefined;
  const firstCalledAt = firstCall ?? undefined;
  if (
    typeof contract !== "string" ||
    !(functionName === undefined || typeof functionName === "string") ||
    !isCount(calls) ||
    !(callsBefore === undefined || isCount(callsBefore)) ||
    !(firstCalledAt === undefined || isMoment(firstCalledAt)) ||
    !isListOfCounts(steps) ||
    steps.length !== stepCount
  ) {
    throw new UpstreamError("indexer: malformed entry");
  }
  return { contract, functionName, calls, callsBefore, firstCalledAt, steps };
}

function readActiveContract(
  entry: Record<string, unknown>,
  stepCount: number,
): ActiveContract {
  const { functionName, ...use } = readUse(
    entry,
    entry.first_called_at,
    stepCount,
  );
  if (functionName === undefined) {
    throw new UpstreamError("indexer: malformed entry");
  }
  return { ...use, functionName };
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

/** How often certain contracts were called within a period. */
export interface ContractCounts extends Pick<
  ContractActivity,
  "period" | "from" | "to" | "stepSeconds"
> {
  /** by their address, also those that nobody called */
  contracts: ReadonlyMap<string, CountedContract>;
}

const MOST_COUNTED = 100; // the API takes no more contracts at once

async function fetchCountsOf(
  network: NetworkId,
  contracts: string[],
  period: ActivityPeriod,
  signal?: AbortSignal,
) {
  const body = await indexerGet<Record<string, unknown>>(
    network,
    `/contracts/counts?period=${period}&contracts=${contracts.join(",")}`,
    signal,
  );
  const { from, to, step_seconds: stepSeconds, contracts: entries } = body;
  if (
    !isMoment(from) ||
    !isMoment(to) ||
    !isCount(stepSeconds) ||
    Date.parse(from) >= Date.parse(to) ||
    !Array.isArray(entries) ||
    entries.length !== contracts.length
  ) {
    throw new UpstreamError("indexer: malformed response body");
  }
  const start = Date.parse(from);
  const stepCount = (Date.parse(to) - start) / (stepSeconds * 1000);
  const counted = entries.map((entry, index): CountedContract => {
    const { firstCalledAt: inUseSince, ...use } = readUse(
      entry,
      entry.first_hour,
      stepCount,
    );
    if (use.contract !== contracts[index]) {
      throw new UpstreamError("indexer: malformed entry");
    }
    const isNew = inUseSince !== undefined && Date.parse(inUseSince) >= start;
    return {
      ...use,
      // the API names one also for calls of the period before
      functionName: use.calls === 0 ? undefined : use.functionName,
      firstCalledAt: isNew ? inUseSince : undefined,
      inUseSince,
    };
  });
  return { from, to, stepSeconds, counted };
}

/** Counts at least one contract, and all of them up to the same moment. */
export async function fetchContractCounts(
  network: NetworkId,
  contracts: string[],
  period: ActivityPeriod,
  signal?: AbortSignal,
): Promise<ContractCounts> {
  const requests = [];
  for (let start = 0; start < contracts.length; start += MOST_COUNTED) {
    const some = contracts.slice(start, start + MOST_COUNTED);
    requests.push(fetchCountsOf(network, some, period, signal));
  }
  const answers = await Promise.all(requests);
  const [{ from, to, stepSeconds }] = answers;
  if (answers.some((answer) => answer.to !== to)) {
    // the index went on between two of them, and their steps do not add up
    throw new UpstreamError("indexer: counts of different times");
  }
  const counted = answers.flatMap((answer) => answer.counted);
  return {
    period,
    from,
    to,
    stepSeconds,
    contracts: new Map(counted.map((entry) => [entry.contract, entry])),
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
