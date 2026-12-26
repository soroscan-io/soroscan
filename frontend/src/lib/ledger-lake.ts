import { StrKey } from "@stellar/stellar-sdk/base";
import type {
  GeneralizedTransactionSet,
  MuxedAccount,
  TransactionEnvelope,
  TransactionSet,
} from "@stellar/stellar-sdk/xdr";
import { UpstreamError, withTimeout } from "@/lib/failover";
import { hexOf } from "@/lib/hex";
import type { NetworkId } from "@/lib/network";

// the public archive of Stellar ledger metadata, served by the AWS Open
// Data program. Unlike RPC it keeps the whole history, and unlike Horizon
// its meta carries the diagnostic events a call tree is built from
const LAKE_BASE =
  "https://aws-public-blockchain.s3.amazonaws.com/v1.1/stellar/ledgers/pubnet";

// SEP-54 layout, as the pubnet lake is written: one ledger per file, in
// partitions of 64000
const LEDGERS_PER_PARTITION = 64000;

const LAKE_TIMEOUT_MS = 30_000; // one file can be several MB on a slow line

const MAX_UINT32 = 0xffffffff;

// the archive names files by the complement of the sequence, so a plain
// lexicographic listing walks backwards in time
function complement(sequence: number): string {
  return (MAX_UINT32 - sequence).toString(16).toUpperCase().padStart(8, "0");
}

/** Where one ledger sits in the archive, relative to the pubnet root. */
export function lakeObjectKey(sequence: number): string {
  const start =
    Math.floor(sequence / LEDGERS_PER_PARTITION) * LEDGERS_PER_PARTITION;
  const end = start + LEDGERS_PER_PARTITION - 1;
  return (
    `${complement(start)}--${start}-${end}/` +
    `${complement(sequence)}--${sequence}.xdr.zst`
  );
}

const NOT_FOUND = 404;

/** The ledgers in the archive file of a sequence. */
async function readArchive(sequence: number, signal?: AbortSignal) {
  const response = await fetch(`${LAKE_BASE}/${lakeObjectKey(sequence)}`, {
    signal: withTimeout(signal, LAKE_TIMEOUT_MS),
  });
  if (!response.ok) {
    throw new UpstreamError(
      `ledger archive answered ${response.status}`,
      response.status,
    );
  }
  // the decompressor and the generated XDR classes are both dead weight
  // for a reader who never looks this far back, so neither is in the bundle
  // the page starts with
  const [{ decompress }, xdr] = await Promise.all([
    import("fzstd"),
    import("@stellar/stellar-sdk/xdr"),
  ]);
  const raw = decompress(new Uint8Array(await response.arrayBuffer()));
  return xdr.LedgerCloseMetaBatch.fromXdr(raw).ledgerCloseMetas.map((close) =>
    close.type === "v0" ? close.v0 : close.type === "v1" ? close.v1 : close.v2,
  );
}

/**
 * The execution meta of one transaction, read from the public ledger
 * archive. This is the only source that still has diagnostic events for a
 * transaction older than RPC retention, and those events are what a nested
 * call tree is built from.
 *
 * A ledger is one compressed file of a few hundred KB, so this is worth
 * doing when a reader opens an old transaction and not before.
 */
export async function fetchArchivedMeta(
  network: NetworkId,
  sequence: number,
  hash: string,
  signal?: AbortSignal,
): Promise<string | undefined> {
  // only the public network is published under this program
  if (network !== "mainnet" || !Number.isSafeInteger(sequence)) {
    return undefined;
  }
  try {
    for (const ledger of await readArchive(sequence, signal)) {
      for (const applied of ledger.txProcessing) {
        if (hexOf(applied.result.transactionHash.toXdr()) === hash) {
          return applied.txApplyProcessing.toXdr("base64");
        }
      }
    }
    return undefined;
  } catch {
    // the archive is a third party. Unreachable, or serving something this
    // cannot read, it costs the trace nothing that was not already missing
    return undefined;
  }
}

/** When an account was opened, and which account or contract paid for it. */
export interface AccountOpening {
  /** ISO 8601 */
  at: string;
  /** undefined when the ledger does not single one out */
  by?: string;
}

/** The transactions of a ledger that can hold a create account operation. */
function envelopesOf(
  set: TransactionSet | GeneralizedTransactionSet,
): TransactionEnvelope[] {
  if (!("v1TxSet" in set)) {
    return set.txs;
  }
  // the other kind of phase holds contract calls alone
  return set.v1TxSet.phases.flatMap((phase) =>
    phase.type === "v0Components"
      ? phase.v0Components.flatMap(
          ({ txsMaybeDiscountedFee }) => txsMaybeDiscountedFee.txs,
        )
      : [],
  );
}

function accountOf(source: MuxedAccount): string {
  const key =
    source.type === "keyTypeEd25519" ? source.ed25519 : source.med25519.ed25519;
  return StrKey.encodeEd25519PublicKey(key.toXdr());
}

/** Every account that asked in this transaction to open the address. */
function openersIn(envelope: TransactionEnvelope, address: string): string[] {
  const { tx } =
    envelope.type === "envelopeTypeTxV0"
      ? envelope.v0
      : envelope.type === "envelopeTypeTx"
        ? envelope.v1
        : envelope.feeBump.tx.innerTx.v1;
  const sender =
    "sourceAccount" in tx
      ? accountOf(tx.sourceAccount)
      : StrKey.encodeEd25519PublicKey(tx.sourceAccountEd25519.toXdr());
  return tx.operations
    .filter(
      ({ body }) =>
        body.type === "createAccount" &&
        StrKey.encodeEd25519PublicKey(
          body.createAccountOp.destination.ed25519.toXdr(),
        ) === address,
    )
    .map(({ sourceAccount }) =>
      sourceAccount === null ? sender : accountOf(sourceAccount),
    );
}

/**
 * Who opened an account, from the archive file of the ledger that did.
 * Undefined when nothing in that ledger opened it. An archive that cannot be
 * read throws, because the two answers mean different things to a reader.
 */
export async function fetchArchivedOpening(
  network: NetworkId,
  sequence: number,
  address: string,
  signal?: AbortSignal,
): Promise<AccountOpening | undefined> {
  if (network !== "mainnet") {
    return undefined;
  }
  const ledgers = await readArchive(sequence, signal).catch((cause) => {
    // an account can name a ledger that the network has not reached yet
    if (cause instanceof UpstreamError && cause.status === NOT_FOUND) {
      return [];
    }
    throw cause;
  });
  for (const { ledgerHeader, txSet } of ledgers) {
    const openers = new Set(
      envelopesOf(txSet).flatMap((envelope) => openersIn(envelope, address)),
    );
    if (openers.size > 0) {
      const closedAt = Number(ledgerHeader.header.scpValue.closeTime);
      return {
        at: new Date(closedAt * 1000).toISOString(),
        // two tried in the same ledger, and the order they ran in is not here
        by: openers.size === 1 ? [...openers][0] : undefined,
      };
    }
  }
  return undefined;
}
