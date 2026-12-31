import { hash, StrKey } from "@stellar/stellar-sdk/base";
import type {
  ContractEvent,
  LedgerCloseMetaV0,
  LedgerCloseMetaV1,
  LedgerCloseMetaV2,
  LedgerEntryChange,
  OperationBody,
  OperationResult,
  OperationResultTr,
  Transaction,
  TransactionEnvelope,
  TransactionMeta,
  TransactionResult,
  TransactionV0,
} from "@stellar/stellar-sdk/xdr";
import { baseAccount } from "@/lib/archive/values";
import { UpstreamError } from "@/lib/failover";
import { hexOf } from "@/lib/hex";
import { NETWORKS } from "@/lib/network";

export type LedgerClose =
  LedgerCloseMetaV0 | LedgerCloseMetaV1 | LedgerCloseMetaV2;

/** A transaction, by what it asked for and how it ended. */
export interface EndedTransaction {
  closedAt: string;
  /** grows through the whole history, and is one of a kind in it */
  id: bigint;
  hash: string;
  envelope: TransactionEnvelope;
  result: TransactionResult;
  /** what it changed, which a list of transactions does not tell */
  meta?: TransactionMeta;
}

/** The same, and all that the ledger that applied it says about it. */
export interface AppliedTransaction extends EndedTransaction {
  ledger: number;
  protocol: number;
  /** of the transaction inside, where another account pays the fee for it */
  innerHash?: string;
  feeChanges: LedgerEntryChange[];
  meta: TransactionMeta;
}

/** A step of a transaction. */
export interface AppliedOperation {
  id: bigint;
  /** the account it acts for */
  source: string;
  body: OperationBody;
  /** missing where the transaction failed, because then nothing came of it */
  outcome?: OperationOutcome;
}

interface OperationTrail {
  changes: LedgerEntryChange[];
  events: ContractEvent[];
}

export interface OperationOutcome {
  result: OperationResultTr;
  /** missing where the transaction has no meta */
  trail?: OperationTrail;
}

export class UnreadableLedgerError extends UpstreamError {
  constructor(problem: string) {
    super(`ledger archive: ${problem}`);
    this.name = "UnreadableLedgerError";
  }
}

export const NETWORK_ID = hash(NETWORKS.mainnet.passphrase);
// the signature of a transaction, and so its hash, begins with the network it
// is meant for and with what is signed
const TRANSACTION = [0, 0, 0, 2];
const FEE_BUMP = [0, 0, 0, 5];
// the oldest kind of transaction has only the key of its account, and is
// hashed as if it said which kind of key that is
const ED25519 = [0, 0, 0, 0];

function hashOf(...parts: Array<Uint8Array | number[]>): string {
  return hexOf(
    hash(Uint8Array.from([NETWORK_ID, ...parts].flatMap((part) => [...part]))),
  );
}

function envelopeHash(envelope: TransactionEnvelope): string {
  switch (envelope.type) {
    case "envelopeTypeTxV0":
      return hashOf(TRANSACTION, ED25519, envelope.v0.tx.toXdr());
    case "envelopeTypeTx":
      return hashOf(TRANSACTION, envelope.v1.tx.toXdr());
    case "envelopeTypeTxFeeBump":
      return hashOf(FEE_BUMP, envelope.feeBump.tx.toXdr());
  }
}

/** All transactions of a ledger, in the order of their hashes. */
function envelopesIn({ txSet }: LedgerClose): TransactionEnvelope[] {
  if (!("v1TxSet" in txSet)) {
    return txSet.txs;
  }
  return txSet.v1TxSet.phases.flatMap((phase) =>
    phase.type === "v0Components"
      ? phase.v0Components.flatMap(
          ({ txsMaybeDiscountedFee }) => txsMaybeDiscountedFee.txs,
        )
      : phase.parallelTxsComponent.executionStages.flat(2),
  );
}

export function isoTime(seconds: bigint): string {
  return new Date(Number(seconds) * 1000).toISOString().replace(".000Z", "Z");
}

const LEDGER_BITS = 32n;
const TRANSACTION_BITS = 12n;

/** The transactions of a ledger, in the order in which it applied them. */
export function appliedTransactions(close: LedgerClose): AppliedTransaction[] {
  const { ledgerSeq, ledgerVersion, scpValue } = close.ledgerHeader.header;
  const envelopes = new Map(
    envelopesIn(close).map((envelope) => [envelopeHash(envelope), envelope]),
  );
  if (envelopes.size !== close.txProcessing.length) {
    throw new UnreadableLedgerError(
      `${envelopes.size} transactions, ${close.txProcessing.length} results`,
    );
  }
  return close.txProcessing.map((applied, index) => {
    const name = hexOf(applied.result.transactionHash.value);
    const envelope = envelopes.get(name);
    if (envelope === undefined) {
      throw new UnreadableLedgerError(`no transaction for the result ${name}`);
    }
    envelopes.delete(name); // so that none can stand for two results
    return {
      ledger: ledgerSeq,
      protocol: ledgerVersion,
      closedAt: isoTime(scpValue.closeTime),
      id:
        (BigInt(ledgerSeq) << LEDGER_BITS) |
        (BigInt(index + 1) << TRANSACTION_BITS),
      hash: name,
      innerHash:
        envelope.type === "envelopeTypeTxFeeBump"
          ? hashOf(TRANSACTION, envelope.feeBump.tx.innerTx.v1.tx.toXdr())
          : undefined,
      envelope,
      result: applied.result.result,
      feeChanges: applied.feeProcessing,
      meta: applied.txApplyProcessing,
    };
  });
}

/** What is to be done, without who pays for it. */
export function innerTransaction(
  envelope: TransactionEnvelope,
): Transaction | TransactionV0 {
  switch (envelope.type) {
    case "envelopeTypeTxV0":
      return envelope.v0.tx;
    case "envelopeTypeTx":
      return envelope.v1.tx;
    case "envelopeTypeTxFeeBump":
      return envelope.feeBump.tx.innerTx.v1.tx;
  }
}

export function senderOf(tx: Transaction | TransactionV0): string {
  return "sourceAccount" in tx
    ? baseAccount(tx.sourceAccount)
    : StrKey.encodeEd25519PublicKey(tx.sourceAccountEd25519.value);
}

/** One for each operation, or undefined where the transaction failed. */
function successIn({
  result,
}: TransactionResult): OperationResult[] | undefined {
  const own =
    result.type === "txFeeBumpInnerSuccess"
      ? result.innerResultPair.result.result
      : result;
  return own.type === "txSuccess" ? own.results : undefined;
}

export function hasSucceeded({ result }: AppliedTransaction): boolean {
  return successIn(result) !== undefined;
}

function trailsIn(meta: TransactionMeta): OperationTrail[] {
  switch (meta.type) {
    case "operations":
      return meta.operations.map(({ changes }) => ({ changes, events: [] }));
    case "v1":
      return meta.v1.operations.map(({ changes }) => ({ changes, events: [] }));
    case "v2":
      return meta.v2.operations.map(({ changes }) => ({ changes, events: [] }));
    case "v3": {
      // what calls a contract does nothing else, so all events are its own
      const events = meta.v3.sorobanMeta?.events ?? [];
      return meta.v3.operations.map(({ changes }) => ({ changes, events }));
    }
    case "v4":
      return meta.v4.operations;
  }
}

function outcomeOf(
  own: OperationResult,
  trail?: OperationTrail,
): OperationOutcome {
  if (own.type !== "opInner") {
    throw new UnreadableLedgerError(`a step ended with ${own.type}`);
  }
  return { result: own.tr, trail };
}

export function operationsOf(
  transaction: EndedTransaction,
): AppliedOperation[] {
  const inner = innerTransaction(transaction.envelope);
  const sender = senderOf(inner);
  const results = successIn(transaction.result);
  const trails = transaction.meta && trailsIn(transaction.meta);
  const { length } = inner.operations;
  if (
    results &&
    (results.length !== length || (trails && trails.length !== length))
  ) {
    throw new UnreadableLedgerError(
      `${transaction.hash} has ${length} steps, ${results.length} results and ${trails?.length ?? "no"} trails`,
    );
  }
  return inner.operations.map(({ sourceAccount, body }, index) => ({
    id: transaction.id + BigInt(index + 1),
    source: sourceAccount === null ? sender : baseAccount(sourceAccount),
    body,
    outcome: results && outcomeOf(results[index], trails?.[index]),
  }));
}
